import { expect, it, vi } from "vitest";
import { usageFor } from "./usage";
const query = vi.hoisted(() => ({
  select: vi.fn().mockReturnThis(),
  eq: vi.fn().mockReturnThis(),
  order: vi.fn().mockReturnThis(),
  range: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: () => query }) }));
it("collects all user and project usage beyond the 1000 row REST cap", async () => {
  const rows = Array.from({ length: 1001 }, (_, id) => ({ id }));
  query.range.mockImplementation((start: number, end: number) => ({ data: rows.slice(start, end + 1) }));
  expect(await usageFor("learner", "math")).toEqual(rows);
  expect(query.eq).toHaveBeenCalledWith("user_id", "learner");
  expect(query.eq).toHaveBeenCalledWith("project_id", "math");
});
it("fails instead of reporting incomplete totals", async () => {
  query.range.mockResolvedValueOnce({ error: new Error("offline") });
  await expect(usageFor("learner")).rejects.toThrow("offline");
});
