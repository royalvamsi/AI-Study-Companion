import { createAdminClient } from "@/lib/supabase/admin";
import { resolveConceptForQuestion } from "@/lib/learning/concept-resolver";

type AssessmentWithQuestions = {
  id: string;
  assessment_questions: Array<{
    concept_id: string | null;
    is_correct: boolean | null;
    score: number | null;
  }>;
};

interface MasteryRecord {
  mastery_score: number;
  assessment_count: number;
}

export interface ConceptMasteryDelta {
  conceptId: string;
  conceptName?: string;
  previousScore: number;
  newScore: number;
  scoreDelta: number;
  trend: "IMPROVING" | "NEEDS_ATTENTION" | "STABLE";
}

/**
 * Deterministically compute trend:
 * When assessmentCount === 1:
 *   score < 40  -> NEEDS_ATTENTION
 *   score >= 70 -> IMPROVING
 *   otherwise   -> STABLE
 * When assessmentCount > 1:
 *   delta > 5   -> IMPROVING
 *   delta < -5  -> NEEDS_ATTENTION
 *   otherwise   -> STABLE
 */
export function computeMasteryTrend(
  assessmentCount: number,
  score: number,
  scoreDelta: number
): "IMPROVING" | "NEEDS_ATTENTION" | "STABLE" {
  if (assessmentCount === 1) {
    if (score < 40) return "NEEDS_ATTENTION";
    if (score >= 70) return "IMPROVING";
    return "STABLE";
  }
  if (scoreDelta > 5) return "IMPROVING";
  if (scoreDelta < -5) return "NEEDS_ATTENTION";
  return "STABLE";
}

export function calculateMasteryUpdate(
  existing: MasteryRecord | null,
  recentPerformance: number
): {
  newScore: number;
  previousScore: number;
  assessmentCount: number;
  trend: "IMPROVING" | "NEEDS_ATTENTION" | "STABLE";
  scoreDelta: number;
} {
  const previousScore = existing?.mastery_score ?? 0;
  const assessmentCount = (existing?.assessment_count ?? 0) + 1;

  const historyWeight = assessmentCount > 1 ? 0.6 : 0;
  const recentWeight = assessmentCount > 1 ? 0.4 : 1.0;
  const newScore = previousScore * historyWeight + recentPerformance * recentWeight;
  const roundedNewScore = Math.round(newScore * 100) / 100;
  const scoreDelta = Math.round((roundedNewScore - previousScore) * 100) / 100;

  const trend = computeMasteryTrend(assessmentCount, roundedNewScore, scoreDelta);

  return {
    newScore: roundedNewScore,
    previousScore,
    assessmentCount,
    trend,
    scoreDelta,
  };
}

/**
 * Update concept mastery after a completed assessment.
 *
 * Formula (transparent weighted score):
 *   newScore = previousScore * 0.6 + recentPerformance * 0.4
 */
export async function updateMasteryAfterAssessment(
  assessment: AssessmentWithQuestions,
  userId: string,
  projectId: string
): Promise<ConceptMasteryDelta[]> {
  const supabase = createAdminClient();

  const byConceptId = new Map<string, Array<{ is_correct: boolean | null; score: number | null }>>();

  for (const q of assessment.assessment_questions) {
    if (!q.concept_id) continue;
    const existing = byConceptId.get(q.concept_id) ?? [];
    existing.push({ is_correct: q.is_correct, score: q.score });
    byConceptId.set(q.concept_id, existing);
  }

  const deltas: ConceptMasteryDelta[] = [];

  for (const [conceptId, questions] of byConceptId.entries()) {
    const answered = questions.filter((q) => q.is_correct !== null);
    if (answered.length === 0) continue;

    const recentPerformance =
      answered.reduce((sum, q) => {
        if (q.score !== null) return sum + q.score;
        return sum + (q.is_correct ? 100 : 0);
      }, 0) / answered.length;

    const { data: existingData } = await supabase
      .from("concept_mastery")
      .select("mastery_score, assessment_count")
      .eq("project_id", projectId)
      .eq("user_id", userId)
      .eq("concept_id", conceptId)
      .maybeSingle();

    const existing = existingData as MasteryRecord | null;
    const update = calculateMasteryUpdate(existing, recentPerformance);

    // Fetch concept name for reporting
    const { data: conceptData } = await supabase
      .from("concepts")
      .select("name")
      .eq("id", conceptId)
      .maybeSingle();

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (supabase.from("concept_mastery") as any).upsert(
      [
        {
          project_id: projectId,
          user_id: userId,
          concept_id: conceptId,
          mastery_score: update.newScore,
          previous_score: update.previousScore,
          trend: update.trend,
          assessment_count: update.assessmentCount,
          last_assessed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ],
      { onConflict: "project_id,user_id,concept_id" }
    );

    deltas.push({
      conceptId,
      conceptName: (conceptData as { name?: string } | null)?.name ?? undefined,
      previousScore: update.previousScore,
      newScore: update.newScore,
      scoreDelta: update.scoreDelta,
      trend: update.trend,
    });
  }

  return deltas;
}

/**
 * Get overall project mastery (average across all concepts).
 */
export async function getProjectMastery(
  projectId: string,
  userId: string
): Promise<number> {
  const supabase = createAdminClient();
  const { data } = await supabase
    .from("concept_mastery")
    .select("mastery_score")
    .eq("project_id", projectId)
    .eq("user_id", userId);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = data as Array<{ mastery_score: number }> | null;
  if (!rows || rows.length === 0) return 0;
  const avg = rows.reduce((sum, m) => sum + m.mastery_score, 0) / rows.length;
  return Math.round(avg * 100) / 100;
}

/**
 * Safely recover concept associations for an assessment whose questions have concept_id = null.
 * Only resolves when an unambiguous deterministic match against project concepts exists.
 * Does NOT invent synthetic concepts or guess.
 */
export async function recoverAssessmentConcepts(
  assessmentId: string,
  projectId: string,
  userId: string
): Promise<{ recoveredCount: number; updatedDeltas: ConceptMasteryDelta[] }> {
  const supabase = createAdminClient();

  // 1. Fetch unlinked questions for this assessment
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: questions } = await (supabase.from("assessment_questions") as any)
    .select("id, question_text, concept_id, llm_response")
    .eq("assessment_id", assessmentId)
    .is("concept_id", null);

  if (!questions || questions.length === 0) {
    return { recoveredCount: 0, updatedDeltas: [] };
  }

  // 2. Fetch project concepts
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: projectConcepts } = await (supabase.from("concepts") as any)
    .select("id, name")
    .eq("project_id", projectId);

  if (!projectConcepts || projectConcepts.length === 0) {
    return { recoveredCount: 0, updatedDeltas: [] };
  }

  // 3. Attempt deterministic resolution
  let recoveredCount = 0;
  for (const q of questions) {
    const rawConceptName =
      q.llm_response?.concept_name ||
      q.llm_response?.conceptName ||
      null;

    if (!rawConceptName) continue;

    const resolution = resolveConceptForQuestion(rawConceptName, projectConcepts);
    if (resolution.conceptId) {
      // Update assessment question
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (supabase.from("assessment_questions") as any)
        .update({
          concept_id: resolution.conceptId,
          llm_response: {
            ...(typeof q.llm_response === "object" ? q.llm_response : {}),
            concept_resolution: resolution,
            recovered_at: new Date().toISOString(),
          },
        })
        .eq("id", q.id);

      recoveredCount++;
    }
  }

  // 4. If any questions were recovered, recalculate mastery
  let updatedDeltas: ConceptMasteryDelta[] = [];
  if (recoveredCount > 0) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: fullAssessment } = await (supabase.from("assessments") as any)
      .select(`*, assessment_questions (*)`)
      .eq("id", assessmentId)
      .single();

    if (fullAssessment) {
      updatedDeltas = await updateMasteryAfterAssessment(fullAssessment, userId, projectId);
    }
  }

  return { recoveredCount, updatedDeltas };
}
