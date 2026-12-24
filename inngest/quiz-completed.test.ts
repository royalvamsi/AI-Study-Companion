import { describe, it, expect, vi, beforeEach } from "vitest";
import { onQuizCompleted } from "./quiz-completed";

// Mock Supabase admin client and dependencies
const mockFrom = vi.fn();
const mockEmitActivityEvent = vi.fn();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: mockFrom,
  }),
}));

vi.mock("@/lib/activity/events", () => ({
  ActivityEventType: {
    MASTERY_UPDATED: "MASTERY_UPDATED",
  },
  emitActivityEvent: (...args: unknown[]) => mockEmitActivityEvent(...args),
}));

describe("Quiz Completed Function - Idempotency & Duplicate-Run Guard (Section A)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("configures idempotency key on onQuizCompleted scoped to event.data.assessmentId", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const fnConfig = (onQuizCompleted as any)?.opts;
    expect(fnConfig).toBeDefined();
    expect(fnConfig.idempotency).toBe("event.data.assessmentId");
  });

  it.each([true, false])("only emits follow-ups for committed quizzes (%s)", async (committed) => {
    const sendEvent = vi.fn();
    const update = vi.fn().mockReturnThis();
    const insert = vi.fn();
    const upsert = vi.fn();
    mockFrom.mockImplementation((table: string) => {
      const builder = {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        in: vi.fn().mockReturnThis(),
        update,
        insert,
        upsert,
        maybeSingle: async () => ({ data: committed ? { mastery_processed_at: "now" } : null }),
        data: table === "assessment_questions" ? [{ concept_id: "c" }] : [],
        gte: async () => ({ data: [{ concept_id: "c", occurrence_count: 3 }] }),
      };
      return builder;
    });
    const handler = (onQuizCompleted as unknown as { fn: (ctx: unknown) => Promise<unknown> }).fn;
    const ctx = {
      event: { data: { assessmentId: "a", projectId: "p", userId: "u" } },
      step: { run: (_name: string, fn: () => unknown) => fn(), sendEvent },
    };
    await handler(ctx);
    await handler(ctx);
    expect(sendEvent).toHaveBeenCalledTimes(committed ? 4 : 0);
    for (const [values] of update.mock.calls) expect(values).toEqual({ followup_pending: false });
    for (const write of [insert, upsert]) expect(write).not.toHaveBeenCalled();
  });
});
