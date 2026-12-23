import { expect, it, vi } from "vitest";
import { drainCleanup } from "./storage-cleanup";

it.each(["lookup", "referenced", "storage", "success"])(
  "cleanup handles %s safely",
  async (scenario) => {
    const remove = vi.fn().mockResolvedValue({ error: scenario === "storage" });
    const update = vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValue({ error: null }) });
    const queue = {
      select: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: async () => ({ data: [{ path: "object" }] }),
      update,
    };
    const materials = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      limit: async () => ({
        data: scenario === "referenced" ? [{ id: "m" }] : [],
        error: scenario === "lookup",
      }),
    };
    const db = {
      from: (table: string) => (table === "materials" ? materials : queue),
      storage: { from: () => ({ remove }) },
    };
    const result = drainCleanup(db as unknown as Parameters<typeof drainCleanup>[0]);
    if (scenario === "success") await expect(result).resolves.toBe(1);
    else await expect(result).rejects.toThrow("pending retry");
    expect(remove).toHaveBeenCalledTimes(["storage", "success"].includes(scenario) ? 1 : 0);
    expect(update.mock.calls[0][0]).toHaveProperty(scenario === "success" ? "removed_at" : "queued_at");
  },
);
