import { createAdminClient } from "@/lib/supabase/admin";
import { NextResponse } from "next/server";

export async function checkLimit(
  userId: string,
  feature: "generate" | "grade" | "growth" | "tutor" | "upload",
) {
  const { data, error } = await createAdminClient().rpc("reserve_request", {
    p_user: userId,
    p_feature: feature,
  });
  if (error) throw error;
  if (data === true) return null;
  return NextResponse.json(
    { error: "Hourly request limit reached. Try again next hour." },
    { status: 429 },
  );
}
