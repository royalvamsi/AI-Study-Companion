import { createAdminClient } from "@/lib/supabase/admin";

// Page past the REST row limit with a stable unique ordering.
export async function usageFor(userId: string | null, projectId?: string) {
  const db = createAdminClient();
  const rows = [];
  for (;;) {
    let request = db
      .from("ai_usage_logs")
      .select(
        "id,user_id,feature,model,latency_ms,input_tokens,output_tokens,estimated_cost_usd,status,created_at",
      );
    if (userId !== null) request = request.eq("user_id", userId);
    if (projectId) request = request.eq("project_id", projectId);
    const { data, error } = await request
      .order("created_at", { ascending: false })
      .order("id")
      .range(rows.length, rows.length + 499);
    if (error) throw error;
    if (!data.length) return rows;
    rows.push(...data);
    if (data.length < 500) return rows;
  }
}
