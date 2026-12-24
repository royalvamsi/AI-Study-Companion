import { Lato, Poppins } from "next/font/google";
import { StudyNav } from "@/components/study/workspace";
import "./study.css";
const lato = Lato({
  weight: ["400", "700", "900"],
  variable: "--study-lato",
  subsets: ["latin"],
});
const poppins = Poppins({
  weight: ["500", "600"],
  variable: "--study-heading",
  subsets: ["latin"],
});
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { createServerClient } from "@/lib/supabase/server";
import { AppSidebar } from "@/components/layout/app-sidebar";

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/login");

  const { data: profile } = await supabase
    .from("profiles")
    .select("display_name, avatar_url, is_admin")
    .eq("id", user.id)
    .single();

  let systemHealth:
    { status: "HEALTHY" | "DEGRADED"; issuesCount: number } | undefined;
  if (profile?.is_admin) {
    const { count: failedMaterialsCount } = await supabase
      .from("materials")
      .select("id", { count: "exact", head: true })
      .eq("status", "failed");
    const issues = failedMaterialsCount || 0;
    systemHealth = {
      status: issues > 0 ? "DEGRADED" : "HEALTHY",
      issuesCount: issues,
    };
  }

  if (profile && !profile.is_admin) {
    const [projects, updates] = await Promise.all([
      supabase
        .from("projects")
        .select("id,name")
        .eq("user_id", user.id)
        .order("updated_at", { ascending: false }),
      supabase
        .from("activity_events")
        .select("id,event_type,project_id,created_at")
        .eq("user_id", user.id)
        .order("created_at", { ascending: false })
        .limit(5),
    ]);
    return (
      <div className={[lato.variable, poppins.variable, "learner"].join(" ")}>
        <div className="study-wrap">
          <Suspense>
            <StudyNav
              projects={projects.data ?? []}
              updates={updates.data ?? []}
              user={{
                name:
                  profile.display_name ||
                  user.email?.split("@")[0] ||
                  "Student",
                email: user.email || "",
              }}
            />
          </Suspense>
          <main className="study-main">{children}</main>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col md:flex-row h-screen overflow-hidden bg-[#F5F3EE]">
      <Suspense
        fallback={
          <aside className="hidden md:flex w-64 border-r border-black/10 bg-[#F5F3EE] shrink-0" />
        }
      >
        <AppSidebar
          user={{
            id: user.id,
            email: user.email ?? "",
            displayName:
              profile?.display_name ?? user.email?.split("@")[0] ?? "User",
            avatarUrl: profile?.avatar_url ?? null,
            isAdmin: profile?.is_admin ?? false,
          }}
          systemHealth={systemHealth}
        />
      </Suspense>
      <main className="flex-1 overflow-y-auto min-w-0 bg-[#F5F3EE]">
        {children}
      </main>
    </div>
  );
}
