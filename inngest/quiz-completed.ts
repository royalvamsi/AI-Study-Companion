import { inngest } from "@/inngest/client";
import { createAdminClient } from "@/lib/supabase/admin";
export const onQuizCompleted = inngest.createFunction(
  {
    id: "quiz-completed",
    name: "Quiz Completed: Refresh Learning Recommendations",
    retries: 3,
    idempotency: "event.data.assessmentId",
    triggers: [{ event: "quiz/completed" }],
  },
  async ({
    event,
    step,
  }: {
    event: { data: { assessmentId: string; projectId: string; userId: string } };
    step: {
      run: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
      sendEvent: (id: string, event: { name: string; data: Record<string, unknown> }) => Promise<void>;
    };
  }) => {
    const { assessmentId, projectId, userId } = event.data;
    // record_answer owns grading, mastery and mistakes in one transaction.
    const supabase = createAdminClient();
    const repeatedMistakes = await step.run("load-committed-result", async () => {
      const { data: assessment, error } = await supabase
        .from("assessments")
        .select("mastery_processed_at")
        .eq("id", assessmentId)
        .eq("project_id", projectId)
        .eq("user_id", userId)
        .eq("status", "completed")
        .maybeSingle();
      if (error) throw error;
      if (!assessment?.mastery_processed_at) return null;
      const { data: questions, error: qError } = await supabase
        .from("assessment_questions")
        .select("concept_id")
        .eq("assessment_id", assessmentId)
        .eq("is_correct", false);
      if (qError) throw qError;
      const ids = [...new Set((questions ?? []).flatMap((q) => (q.concept_id ? [q.concept_id] : [])))];
      if (!ids.length) return [];
      const { data: mistakes, error: mError } = await supabase
        .from("mistakes")
        .select("concept_id,occurrence_count")
        .eq("project_id", projectId)
        .eq("user_id", userId)
        .in("concept_id", ids)
        .gte("occurrence_count", 3);
      if (mError) throw mError;
      return (mistakes ?? []).flatMap((m) =>
        m.concept_id ? [{ conceptId: m.concept_id, count: m.occurrence_count }] : [],
      );
    });
    if (!repeatedMistakes) return { assessmentId, skipped: true };

    // ── Step 4: Fire repeated-mistake events ─────────────────────────────────
    for (const { conceptId, count } of repeatedMistakes) {
      await step.sendEvent(`repeated-mistake-${conceptId}`, {
        name: "learning/repeated-mistake",
        data: { projectId, userId, conceptId, mistakeCount: count },
      });
    }

    // ── Step 5: Request recommendation refresh ────────────────────────────────
    await step.sendEvent("request-recommendations", {
      name: "learning/recommendation-requested",
      data: { projectId, userId, trigger: "quiz_completed" },
    });

    await step.run("acknowledge-followup", async () => {
      const { error } = await supabase
        .from("assessments")
        .update({ followup_pending: false })
        .eq("id", assessmentId)
        .eq("project_id", projectId)
        .eq("user_id", userId);
      if (error) throw error;
    });

    return { assessmentId, repeatedMistakeCount: repeatedMistakes.length };
  },
);

// Recover committed results when the HTTP process stopped before dispatch.
export const retryQuizFollowups = inngest.createFunction(
  {
    id: "retry-quiz-followups",
    triggers: [{ cron: "*/15 * * * *" }],
    concurrency: { limit: 1 },
  },
  async () => {
    const { data, error } = await createAdminClient()
      .from("assessments")
      .select("id,user_id,project_id")
      .eq("followup_pending", true)
      .lt("completed_at", new Date(Date.now() - 300000).toISOString())
      .order("completed_at")
      .limit(100);
    if (error) throw error;
    if (data.length)
      await inngest.send(
        data.map((a) => ({
          name: "quiz/completed",
          data: { assessmentId: a.id, userId: a.user_id, projectId: a.project_id },
        })),
      );
    return { queued: data.length };
  },
);
