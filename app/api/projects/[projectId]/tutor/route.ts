import { checkLimit } from "@/lib/auth/rate-limit";
import { NextRequest, NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/api-auth";
import { streamTutorResponse } from "@/lib/ai/tutor";
import {
  retrieveChunks,
  classifyEvidenceState,
  buildTutorSystemPrompt,
  INSUFFICIENT_EVIDENCE_MESSAGE,
} from "@/lib/rag/retrieve";
import { buildCitations } from "@/lib/rag/citations";
import { createAdminClient } from "@/lib/supabase/admin";
import { TutorMessageSchema } from "@/lib/validation/schemas";
import { AIError } from "@/lib/ai/provider";
import {
  getPersistentLearningContext,
  generateTutorOpeningMessage,
  shouldTriggerComprehensionCheck,
  formatComprehensionCheck,
} from "@/lib/learning/learning-context";

// In-memory set tracking comprehension checks triggered per conversation session
const sessionCheckedConcepts = new Map<string, Set<string>>();

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ projectId: string }> }
) {
  const { projectId } = await context.params;
  try {
    const user = await getAuthenticatedUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const supabase = createAdminClient();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: project } = await (supabase.from("projects") as any)
      .select("id")
      .eq("id", projectId)
      .eq("user_id", user.id)
      .single();

    if (!project) {
      return NextResponse.json({ error: "Project not found or unauthorized" }, { status: 404 });
    }

    const limited = await checkLimit(user.id, "tutor");
    if (limited) return limited;
    const learningContext = await getPersistentLearningContext(user.id, projectId);
    const openingMessage = await generateTutorOpeningMessage(user.id, projectId, learningContext);

    return NextResponse.json({
      openingMessage,
      learningContext,
    });
  } catch (error) {
    console.error("Tutor GET opening message error:", error);
    return NextResponse.json(
      { error: "Failed to load tutor opening message" },
      { status: 500 }
    );
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ projectId: string }> }
) {
  const { projectId } = await context.params;

  try {
    const user = await getAuthenticatedUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json().catch(() => ({}));
    const parsed = TutorMessageSchema.safeParse({ ...body, projectId });
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
    }

    const { message, conversationId, materialId } = parsed.data;
    const supabase = createAdminClient();

    // Verify project access
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: project } = await (supabase.from("projects") as any)
      .select("id, name")
      .eq("id", projectId)
      .eq("user_id", user.id)
      .single();

    if (!project) {
      return NextResponse.json({ error: "Project not found or unauthorized" }, { status: 404 });
    }

    // Verify material access if specified
    if (materialId) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: material } = await (supabase.from("materials") as any)
        .select("id, file_name, status")
        .eq("id", materialId)
        .eq("project_id", projectId)
        .eq("user_id", user.id)
        .single();

      if (!material || material.status !== "ready") {
        return NextResponse.json(
          { error: "Material not found in project or unauthorized" },
          { status: 404 }
        );
      }
    }

    if (conversationId) {
      const {data, error} = await supabase.from("conversations").select("id")
        .eq("id", conversationId).eq("user_id", user.id).eq("project_id", projectId).maybeSingle();
      if (error) throw error;
      if (!data) return NextResponse.json({error:"Conversation not found"}, {status:404});
    }
    const limited = await checkLimit(user.id, "tutor");
    if (limited) return limited;
    // 1. Retrieve relevant RAG chunks — scoped strictly to this project (and target material if specified)
    const retrievedChunks = await retrieveChunks(message, projectId, {
      userId: user.id,
      matchCount: 6,
      materialId: materialId ?? undefined,
    });

    // 2. Build citations and determine evidence state
    const citations = await buildCitations(retrievedChunks);
    const evidenceState = classifyEvidenceState(retrievedChunks);

    // 3. If INSUFFICIENT_EVIDENCE, return explicit refusal immediately without LLM world knowledge
    if (evidenceState === "INSUFFICIENT_EVIDENCE") {
      const responseMessage = INSUFFICIENT_EVIDENCE_MESSAGE;
      const encoder = new TextEncoder();

      const readable = new ReadableStream({
        async start(controller) {
          if (conversationId) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const { error: saveError } = await (supabase.from("messages") as any).insert([
              {
                conversation_id: conversationId,
                role: "user",
                content: message,
              },
              {
                conversation_id: conversationId,
                role: "assistant",
                content: responseMessage,
                sources: [],
                evidence_state: "INSUFFICIENT_EVIDENCE",
              },
            ]);
            if (saveError) throw new Error("Unable to save tutor conversation");
          }

          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify({ content: responseMessage })}\n\n`)
          );
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                done: true,
                evidenceState: "INSUFFICIENT_EVIDENCE",
                citations: [],
              })}\n\n`
            )
          );
          controller.close();

        },
      });

      return new Response(readable, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        },
      });
    }

    // 4. Fetch conversation history if continuing an existing thread
    let history: Array<{ role: string; content: string }> = [];

    if (conversationId) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: messages, error: messagesError } = await (supabase.from("messages") as any)
        .select("role, content")
        .eq("conversation_id", conversationId)
        .order("created_at", { ascending: false })
        .limit(10);
    if (messagesError) throw messagesError;

      history = (messages ?? []).reverse();
    }

    // 5. Fetch structured persistent learning context (strengths, weaknesses, recurring mistakes, recent quiz performance)
    const learningContext = await getPersistentLearningContext(user.id, projectId);

    // 6. Construct Grounded System Prompt
    const systemPrompt = buildTutorSystemPrompt({
      retrievedChunks,
      evidenceState,
      masteryContext: learningContext.formattedContext,
    });

    // 6. Initiate Tutor Streaming via Gemini
    const tutorStream = await streamTutorResponse({
      userId: user.id,
      projectId,
      systemPrompt,
      history,
      userMessage: message,
    });

    const encoder = new TextEncoder();
    let fullResponse = "";

    const readable = new ReadableStream({
      async start(controller) {
        try {
          for await (const chunk of tutorStream.textStream) {
            if (chunk) {
              fullResponse += chunk;
              controller.enqueue(
                encoder.encode(`data: ${JSON.stringify({ content: chunk })}\n\n`)
              );
            }
          }

          // ── Section 2: Occasional Comprehension Checks ─────────────────────
          const sessionKey = conversationId || `${user.id}_${projectId}`;
          if (!sessionCheckedConcepts.has(sessionKey)) {
            sessionCheckedConcepts.set(sessionKey, new Set<string>());
          }
          const checkedSet = sessionCheckedConcepts.get(sessionKey)!;

          // Find candidate project concepts
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const { data: projectConceptsData } = await (supabase.from("concepts") as any)
            .select("id, name")
            .eq("project_id", projectId);

          const projectConcepts: Array<{ id: string; name: string }> = projectConceptsData ?? [];
          const lowerCorpus = `${message} ${fullResponse}`.toLowerCase();

          let explainedConcept: { id: string; name: string } | null = null;
          for (const c of projectConcepts) {
            if (c.name && lowerCorpus.includes(c.name.toLowerCase())) {
              explainedConcept = c;
              break;
            }
          }

          if (explainedConcept && !checkedSet.has(explainedConcept.id)) {
            // Check concept_mastery score
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const { data: cmRow } = await (supabase.from("concept_mastery") as any)
              .select("mastery_score")
              .eq("project_id", projectId)
              .eq("user_id", user.id)
              .eq("concept_id", explainedConcept.id)
              .maybeSingle();

            const masteryScore = cmRow?.mastery_score ?? null;
            const shouldCheck = shouldTriggerComprehensionCheck({
              concept: {
                conceptId: explainedConcept.id,
                conceptName: explainedConcept.name,
                masteryScore,
              },
              evidenceState,
              isSubstantive: fullResponse.trim().length >= 100,
              alreadyCheckedConceptsInSession: checkedSet,
            });

            if (shouldCheck) {
              const checkPrompt = `\n\n**${formatComprehensionCheck(explainedConcept.name)}**`;
              fullResponse += checkPrompt;
              controller.enqueue(
                encoder.encode(`data: ${JSON.stringify({ content: checkPrompt })}\n\n`)
              );
              checkedSet.add(explainedConcept.id);
            }
          }

          if (conversationId) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const { error: saveError } = await (supabase.from("messages") as any).insert([
              {
                conversation_id: conversationId,
                role: "user",
                content: message,
              },
              {
                conversation_id: conversationId,
                role: "assistant",
                content: fullResponse,
                sources: citations,
                evidence_state: evidenceState,
              },
            ]);
            if (saveError) throw new Error("Unable to save tutor conversation");
          }

          // Send citations and evidence state as final structured event
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                done: true,
                evidenceState,
                citations,
              })}\n\n`
            )
          );

          controller.close();

          // Log usage asynchronously
          tutorStream.logUsage(true).catch(() => {});

        } catch (err) {
          tutorStream.logUsage(false, err instanceof Error ? err.message : String(err)).catch(() => {});
          controller.error(err);
        }
      },
    });

    return new Response(readable, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  } catch (error) {
    console.error("Tutor API error:", error);
    if (error instanceof AIError) {
      const statusCode =
        error.status ||
        (error.code === "UNAVAILABLE" ? 503 : error.code === "RATE_LIMIT" ? 429 : 500);
      return NextResponse.json({ error: error.message }, { status: statusCode });
    }
    return NextResponse.json(
      { error: "The AI Tutor is temporarily unavailable. Please try again in a few moments." },
      { status: 500 }
    );
  }
}
