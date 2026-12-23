import { checkLimit } from "@/lib/auth/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/types/database";
import { z } from "zod";
import { NextResponse } from "next/server";
import { createServerClient } from "@/lib/supabase/server";
import { gradeOpenEndedAnswer } from "@/lib/ai/grading";
import { inngest } from "@/inngest/client";
import { refreshAndGetTopRecommendation } from "@/lib/learning/recommendations";

/**
 * POST /api/projects/[projectId]/quiz/submit
 * Submit an answer to a quiz question, get deterministic/Gemini grading + structured feedback.
 */
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await params;
    const supabase = await createServerClient();

    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const input = z
      .object({
        assessmentId: z.string().uuid(),
        questionId: z.string().uuid(),
        answer: z.string().trim().min(1).max(8000),
      })
      .safeParse(await request.json().catch(() => null));
    if (!input.success) return NextResponse.json({ error: "Invalid answer" }, { status: 400 });
    const { assessmentId, questionId, answer } = input.data;
    const admin = createAdminClient();
    const { data: attempt, error: attemptError } = await admin
      .from("assessments")
      .select("id,status")
      .eq("id", assessmentId)
      .eq("project_id", projectId)
      .eq("user_id", user.id)
      .maybeSingle();
    if (attemptError) throw attemptError;
    if (!attempt) return NextResponse.json({ error: "Assessment not found" }, { status: 404 });
    if (attempt.status !== "in_progress")
      return NextResponse.json({ error: "Assessment closed" }, { status: 409 });
    const { data: question, error: questionError } = await admin
      .from("assessment_questions")
      .select("id, question_type, question_text, correct_answer, options, concept_id, answered_at")
      .eq("id", questionId)
      .eq("assessment_id", assessmentId)
      .maybeSingle();
    if (questionError) throw questionError;
    if (!question?.correct_answer)
      return NextResponse.json({ error: "Question unavailable" }, { status: 404 });
    if (question.answered_at) return NextResponse.json({ error: "Already answered" }, { status: 409 });
    const limited = await checkLimit(user.id, "grade");
    if (limited) return limited;
    let isCorrect: boolean;
    let score: number;
    let feedback: string;
    let rubricDetails: Record<string, unknown> | null = null;

    if (question.question_type === "mcq") {
      // ── Robust MCQ Answer Verification ─────────────────────────────────────
      const normAnswer = String(answer).trim().toLowerCase();
      const normCorrect = String(question.correct_answer ?? "")
        .trim()
        .toLowerCase();
      const options = Array.isArray(question.options) ? (question.options as string[]) : [];

      // Check direct equality
      if (normAnswer === normCorrect) {
        isCorrect = true;
      } else {
        // Handle letter-based answers ("A", "B", "C", "D")
        const letters = ["a", "b", "c", "d"];
        const answerIdx = letters.indexOf(normAnswer);
        const correctIdx = letters.indexOf(normCorrect);

        const answerText =
          answerIdx >= 0 && options[answerIdx] ? options[answerIdx].trim().toLowerCase() : normAnswer;
        const correctText =
          correctIdx >= 0 && options[correctIdx]
            ? options[correctIdx].trim().toLowerCase()
            : normCorrect;

        isCorrect = answerText === correctText;
      }

      score = isCorrect ? 100 : 0;
      feedback = isCorrect
        ? "Correct! Well done."
        : `Incorrect. The correct answer is: ${question.correct_answer}`;
    } else {
      // ── Open-ended Grading via Gemini ──────────────────────────────────────
      const concept = question.concept_id
        ? await admin
            .from("concepts")
            .select("name")
            .eq("project_id", projectId)
            .eq("id", question.concept_id)
            .maybeSingle()
        : null;
      if (concept?.error) throw concept.error;
      const gradingResult = await gradeOpenEndedAnswer({
        userId: user.id,
        projectId,
        questionText: question.question_text,
        modelAnswer: question.correct_answer,
        studentAnswer: answer,
        conceptName: concept?.data?.name,
      });

      isCorrect = gradingResult.is_correct;
      score = gradingResult.score;
      feedback = gradingResult.feedback;
      rubricDetails = {
        understanding: gradingResult.understanding,
        strengths: gradingResult.strengths,
        missingConcepts: gradingResult.missingConcepts,
        reasoning: gradingResult.reasoning,
      };
    }

    const { data: saved, error } = await admin.rpc("record_answer", {
      p_user: user.id,
      p_project: projectId,
      p_assessment: assessmentId,
      p_question: questionId,
      p_answer: answer,
      p_score: score,
      p_correct: isCorrect,
      p_feedback: feedback,
      p_rubric: rubricDetails as Json,
    });
    if (error) throw error;
    if (!saved)
      return NextResponse.json(
        { error: "Answer already recorded or assessment closed" },
        { status: 409 },
      );
    const { isComplete, totalScore: finalAverageScore, masteryDeltas } = saved;
    let newRecommendation = null;
    if (isComplete) {
      // The grade is committed. Follow-up outages must not prompt a second submission.
      try {
        newRecommendation = await refreshAndGetTopRecommendation(projectId, user.id);
      } catch (err) {
        console.error("Recommendation refresh pending", err);
      }
      try {
        await inngest.send({
          name: "quiz/completed",
          data: { assessmentId, projectId, userId: user.id },
        });
      } catch (err) {
        console.error("Quiz follow-up dispatch failed", err);
      }
    }

    return NextResponse.json({
      questionId,
      isCorrect,
      score,
      feedback,
      isComplete,
      assessmentComplete: isComplete, // Support both client property names
      totalScore: finalAverageScore,
      correctAnswer: question.correct_answer,
      rubric: rubricDetails,
      masteryDeltas,
      newRecommendation,
    });
  } catch (error) {
    console.error("Quiz submit error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
