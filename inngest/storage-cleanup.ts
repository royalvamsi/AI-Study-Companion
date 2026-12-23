import { inngest } from "./client";
import { createAdminClient } from "@/lib/supabase/admin";

export async function drainCleanup(db = createAdminClient()) {
  const { data, error } = await db
    .from("storage_cleanup")
    .select("path")
    .is("removed_at", null)
    .order("queued_at")
    .limit(50);
  if (error) throw error;
  let failures = 0;
  for (const { path } of data ?? []) {
    try {
      const check = await db.from("materials").select("id").eq("file_path", path).limit(1);
      if (check.error || check.data?.length || !check.data) throw new Error("Reference check failed");
      const deletion = await db.storage.from("materials").remove([path]);
      if (deletion.error) throw deletion.error;
      const ack = await db
        .from("storage_cleanup")
        .update({ removed_at: new Date().toISOString() })
        .eq("path", path);
      if (ack.error) throw ack.error;
    } catch {
      failures++;
      // Move failed work to the back so one batch cannot block other deletions.
      await db.from("storage_cleanup").update({ queued_at: new Date().toISOString() }).eq("path", path);
    }
  }
  if (failures) throw new Error(String(failures) + " storage deletions pending retry");
  return data?.length ?? 0;
}

export const storageCleanup = inngest.createFunction(
  {
    id: "drain-storage-cleanup",
    retries: 2,
    concurrency: { limit: 1 },
    triggers: [{ cron: "*/15 * * * *" }],
  },
  async () => drainCleanup(),
);
