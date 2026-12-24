"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

import {
  Plus,
  FolderKanban,
  Loader2,
  AlertCircle,
  Trash2,
  AlertTriangle,
} from "lucide-react";
import {
  Art,
  Profile,
  ContinueBar,
  Gauge,
  Meter,
  eventLabel,
  spacesURL,
  destinations,
} from "@/components/study/workspace";

interface ProjectItem {
  id: string;
  name: string;
  description: string | null;
  learning_goal: string | null;
  space_id: string;
  created_at: string;
  updated_at: string;
  spaces?: { name: string } | null;
  materials?: Array<{
    id: string;
    status: string;
    file_name: string;
    page_count: number | null;
  }>;
  concepts?: Array<{ id: string }>;
}

interface SpaceItem {
  id: string;
  name: string;
  description: string | null;
  created_at: string;
  projects?: Array<{
    id: string;
    name: string;
    description: string | null;
    created_at: string;
    updated_at: string;
  }>;
}

interface ActivityEvent {
  project_id?: string | null;
  id: string;
  event_type: string;
  payload: Record<string, unknown> | null;
  created_at: string;
}

interface RecommendationItem {
  id: string;
  project_id: string;
  concept_id: string | null;
  priority: string;
  action_type: string;
  reasoning: string | null;
  projects?: { id: string; name: string } | null;
  concepts?: { id: string; name: string } | null;
}

interface SnapshotData {
  totalConcepts: number;
  avgScore: number | null;
  quizzesTaken: number;
  overallMastery: number | null;
}

export interface RecentProjectItem extends ProjectItem {
  averageMastery?: number;
}

export interface AttentionConceptItem {
  conceptId: string;
  projectId: string;
  conceptName: string;
  projectName: string;
  masteryScore: number;
  trend: string;
  assessmentCount: number;
}

interface DashboardContentProps {
  avatar?: string | null;
  spaceView: boolean;
  scores: { score: number; date: string; project: string }[];
  userId: string;
  userName: string;
  spaces: SpaceItem[];
  projects: ProjectItem[];
  recentProjects?: RecentProjectItem[];
  continueProject: ProjectItem | null;
  continueProjectMastery: number | null;
  latestActivity?: ActivityEvent | null;
  attentionItems?: AttentionConceptItem[];
  snapshot: SnapshotData;
  topRecommendation: RecommendationItem | null;
  recentActivity: ActivityEvent[];
}

function formatRelativeTime(dateString: string): string {
  const date = new Date(dateString);
  const now = new Date();
  const diffSec = Math.floor((now.getTime() - date.getTime()) / 1000);

  if (diffSec < 60) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) return `${diffDays}d ago`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function DashboardContent({
  userName,
  spaces,
  projects,
  recentProjects = [],
  continueProject,
  attentionItems = [],
  snapshot,
  topRecommendation,
  recentActivity,
  scores,
  spaceView,
  avatar,
}: DashboardContentProps) {
  const router = useRouter();
  const [createSpaceOpen, setCreateSpaceOpen] = useState(false);
  const [spaceName, setSpaceName] = useState("");
  const [spaceDescription, setSpaceDescription] = useState("");
  const [creatingSpace, setCreatingSpace] = useState(false);
  const [createSpaceError, setCreateSpaceError] = useState<string | null>(null);
  const [spaceToDelete, setSpaceToDelete] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [deletingSpace, setDeletingSpace] = useState(false);
  const [deleteSpaceError, setDeleteSpaceError] = useState<string | null>(null);

  async function handleCreateSpace(e: React.FormEvent) {
    e.preventDefault();
    const trimmedName = spaceName.trim();
    if (!trimmedName || creatingSpace) return;
    setCreatingSpace(true);
    setCreateSpaceError(null);

    try {
      const res = await fetch("/api/spaces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: trimmedName,
          description: spaceDescription.trim() || null,
        }),
      });

      const data = await res.json().catch(() => null);

      if (!res.ok) {
        setCreateSpaceError(
          data?.error || "Unable to create Space. Please try again.",
        );
        return;
      }

      setCreateSpaceOpen(false);
      setSpaceName("");
      setSpaceDescription("");
      setCreateSpaceError(null);
      router.refresh();
    } catch {
      setCreateSpaceError(
        "Network error. Please check your connection and try again.",
      );
    } finally {
      setCreatingSpace(false);
    }
  }

  async function handleDeleteSpace() {
    if (!spaceToDelete || deletingSpace) return;
    setDeletingSpace(true);
    setDeleteSpaceError(null);

    try {
      const res = await fetch(`/api/spaces/${spaceToDelete.id}`, {
        method: "DELETE",
      });

      const data = await res.json().catch(() => null);

      if (!res.ok) {
        setDeleteSpaceError(
          data?.error || "Unable to delete Space. Please try again.",
        );
        return;
      }

      setSpaceToDelete(null);
      setDeleteSpaceError(null);
      router.refresh();
    } catch {
      setDeleteSpaceError(
        "Network error. Please check your connection and try again.",
      );
    } finally {
      setDeletingSpace(false);
    }
  }

  const project = continueProject ?? projects[0],
    urls = project ? destinations(project.id).map((x) => x[1]) : [];
  const latest = scores[0],
    goals = recentProjects.filter((p) => p.learning_goal);
  const dates = new Set(recentActivity.map((e) => e.created_at.slice(0, 10)));
  const today = new Date(),
    day = (offset: number) =>
      new Date(today.valueOf() - 86400000 * offset).toISOString().slice(0, 10);
  const end = dates.has(day(0)) ? 0 : 1;
  let streak = 0;
  while (dates.has(day(end + streak))) streak++;
  const next = topRecommendation,
    focus = attentionItems[0],
    total = projects.reduce((n, p) => n + (p.materials?.length ?? 0), 0);
  const start = !spaces.length
    ? spacesURL
    : !project
      ? "/projects"
      : !project.materials?.length
        ? urls[1]
        : urls[0];
  const target = next?.project_id ?? focus?.projectId ?? project?.id;
  const actionUrl = !target
    ? start
    : next?.action_type === "PRACTICE" || next?.action_type === "REASSESS"
      ? "/quiz?projectId=" + target
      : !next && !focus
        ? start
        : "/tutor?projectId=" + target;
  const icon = (type: string) =>
    type.includes("MATERIAL")
      ? "7954"
      : type.includes("MASTERY")
        ? "7956"
        : type.includes("RECOMMEND")
          ? "7957"
          : type.includes("CHAT") || type.includes("TUTOR")
            ? "chat"
            : "7955";
  if (spaceView)
    return (
      <div className="space-view">
        <div className="study-intro">
          <div>
            <h1>Study Spaces</h1>
            <p>Organize related projects and learning materials.</p>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <Dialog
              open={createSpaceOpen}
              onOpenChange={(open) => {
                setCreateSpaceOpen(open);
                if (!open) {
                  setCreateSpaceError(null);
                }
              }}
            >
              <DialogTrigger render={<Button variant="outline" size="sm" />}>
                {" "}
                <Plus className="h-3.5 w-3.5 mr-1.5 text-neutral-500" />
                New Space
              </DialogTrigger>
              <DialogContent className="bg-white border border-black/10 text-ink max-w-md rounded-[24px] p-6 shadow-xl">
                <DialogHeader className="space-y-1">
                  <DialogTitle className="display text-2xl font-bold text-ink">
                    Create a Study Space
                  </DialogTitle>
                  <DialogDescription className="text-neutral-500 text-xs leading-relaxed">
                    Spaces organize multiple related projects (e.g.
                    &ldquo;Computer Science&rdquo; or &ldquo;Biology
                    101&rdquo;).
                  </DialogDescription>
                </DialogHeader>
                <form onSubmit={handleCreateSpace} className="space-y-4 pt-2">
                  {createSpaceError && (
                    <div className="flex items-center gap-2 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
                      <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
                      <span>{createSpaceError}</span>
                    </div>
                  )}
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold uppercase tracking-wider text-neutral-500">
                      Name
                    </Label>
                    <Input
                      value={spaceName}
                      onChange={(e) => {
                        setSpaceName(e.target.value);
                        if (createSpaceError) setCreateSpaceError(null);
                      }}
                      placeholder="e.g., Artificial Intelligence"
                      required
                      disabled={creatingSpace}
                      maxLength={100}
                      className="bg-white border-black/15 text-ink text-sm rounded-xl h-10 placeholder:text-neutral-400 focus-visible:ring-1 focus-visible:ring-orange focus-visible:border-orange"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold uppercase tracking-wider text-neutral-500">
                      Description (optional)
                    </Label>
                    <Textarea
                      value={spaceDescription}
                      onChange={(e) => setSpaceDescription(e.target.value)}
                      placeholder="What will you study in this space?"
                      rows={2}
                      disabled={creatingSpace}
                      className="bg-white border-black/15 text-ink text-sm rounded-xl resize-none placeholder:text-neutral-400 focus-visible:ring-1 focus-visible:ring-orange focus-visible:border-orange"
                    />
                  </div>
                  <Button
                    type="submit"
                    disabled={creatingSpace || !spaceName.trim()}
                    className="w-full bg-orange hover:bg-[#D44F19] text-white text-xs font-medium h-10 rounded-xl cursor-pointer shadow-xs transition-colors"
                  >
                    {creatingSpace ? (
                      <>
                        <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                        Creating space…
                      </>
                    ) : (
                      "Create Space"
                    )}
                  </Button>
                </form>
              </DialogContent>
            </Dialog>

            <Link
              href="/projects"
              className="inline-flex items-center bg-ink hover:bg-neutral-800 text-white text-xs h-9 px-3.5 rounded-xl shadow-xs"
            >
              <FolderKanban className="h-3.5 w-3.5 mr-1.5" /> All Projects
            </Link>
          </div>
        </div>

        {/* Delete Space Confirmation Dialog */}
        <Dialog
          open={spaceToDelete !== null}
          onOpenChange={(open) => {
            if (!open && !deletingSpace) {
              setSpaceToDelete(null);
              setDeleteSpaceError(null);
            }
          }}
        >
          <DialogContent className="bg-white border border-black/10 text-ink max-w-md rounded-[24px] p-6 shadow-xl">
            <DialogHeader className="space-y-1">
              <DialogTitle className="display text-2xl font-bold text-rose-600 flex items-center gap-2">
                <AlertTriangle className="h-5 w-5 text-rose-600" />
                Delete this Study Space?
              </DialogTitle>
              <DialogDescription className="text-neutral-600 text-xs pt-1.5 leading-relaxed">
                This will permanently delete the Space{" "}
                <strong className="text-ink font-semibold">
                  &ldquo;{spaceToDelete?.name}&rdquo;
                </strong>{" "}
                and any data that is configured to be removed with it. This
                action cannot be undone.
              </DialogDescription>
            </DialogHeader>

            {deleteSpaceError && (
              <div className="flex items-center gap-2 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
                <span>{deleteSpaceError}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-3 pt-3">
              <Button
                type="button"
                variant="outline"
                disabled={deletingSpace}
                onClick={() => {
                  setSpaceToDelete(null);
                  setDeleteSpaceError(null);
                }}
                className="border-black/10 bg-white hover:bg-neutral-50 text-neutral-700 text-xs h-9 rounded-xl cursor-pointer"
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={deletingSpace}
                onClick={handleDeleteSpace}
                className="bg-rose-600 hover:bg-rose-700 text-white text-xs h-9 px-4 rounded-xl cursor-pointer font-medium shadow-xs"
              >
                {deletingSpace ? (
                  <>
                    <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                    Deleting Space…
                  </>
                ) : (
                  <>
                    <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                    Delete Space
                  </>
                )}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
        <div className="space-cards">
          {spaces.map((s, i) => (
            <article key={s.id} className="study-card">
              <Link href={"/projects?space=" + s.id}>
                <span className={"folder-tile tint" + (i % 4)}>
                  <Art name="Folder" />
                </span>
                <h2>{s.name}</h2>
                <p>{s.description || "Explore your projects"}</p>
                <strong>
                  {s.projects?.length ?? 0} projects <Art name="ChevronRight" />
                </strong>
              </Link>
              <button
                aria-label={"Delete " + s.name}
                onClick={() => setSpaceToDelete(s)}
              >
                <Trash2 size={17} />
              </button>
            </article>
          ))}
          <button
            className="space-new"
            onClick={() => setCreateSpaceOpen(true)}
          >
            <Plus />
            New Space
          </button>
        </div>
        <ContinueBar
          name={project?.name ?? "Study spaces"}
          url={project ? urls[0] : "/projects"}
        />
      </div>
    );
  return (
    <div className="study-home">
      <div className="study-intro">
        <div>
          <h1>
            Welcome back, {userName} <Art name="EmojioneWavingHand" />
          </h1>
          <p>
            {project
              ? "Keep going! Here’s what’s happening with your learning."
              : "Create a study space to start learning."}
          </p>
        </div>
        <div className="study-stats">
          {[
            [projects.length, "Active Projects", "/projects"],
            [total, "Total Materials", spacesURL],
            [
              snapshot.overallMastery === null
                ? "—"
                : snapshot.overallMastery + "%",
              "Overall Mastery",
              "/growth",
            ],
            [snapshot.quizzesTaken, "Quizzes Taken", "/analytics"],
          ].map(([v, k, url]) => (
            <Link key={k} href={String(url)}>
              <b>{v}</b>
              {k}
            </Link>
          ))}
        </div>
      </div>
      <div className="home-layout">
        <div className="home-left">
          <div className="home-top">
            <Profile name={userName} avatar={avatar} count={projects.length} />
            <Link href="/analytics" className="study-card streak">
              <h2>
                Study Streak <Art name="EvaArrowIosForwardFill" />
              </h2>
              <div
                className="streak-disc"
                style={
                  {
                    "--days": (Math.min(7, streak) / 7) * 360 + "deg",
                  } as React.CSSProperties
                }
              >
                <strong>{streak}</strong>
                <small>{streak === 1 ? "Day" : "Days"}</small>
              </div>
              <div className="week">
                {Array.from("SMTWTFS").map((l, i) => (
                  <span
                    key={i}
                    className={
                      dates.has(day(today.getUTCDay() - i)) ? "studied" : ""
                    }
                  >
                    {l}
                  </span>
                ))}
              </div>
            </Link>
            <article className="study-card scorecard">
              <h2>
                <Link href="/analytics">
                  Recent Quiz Performance <Art name="EvaArrowIosForwardFill" />
                </Link>
              </h2>
              {latest ? (
                <div className="quiz-plot">
                  <div className="axis">
                    {[100, 80, 60, 40, 20, 0].map((v) => (
                      <small key={v}>{v}%</small>
                    ))}
                  </div>
                  <div className="bars">
                    {scores
                      .slice()
                      .reverse()
                      .map((s, i) => (
                        <div
                          key={i}
                          aria-label={s.score + "%"}
                          title={s.score + "%"}
                        >
                          <i style={{ height: "max(3px," + s.score + "%)" }} />
                          <small>
                            {new Date(s.date).toLocaleDateString("en-US", {
                              month: "short",
                              day: "numeric",
                            })}
                          </small>
                        </div>
                      ))}
                  </div>
                  <Link
                    className="latest"
                    href={"/projects/" + latest.project + "/analytics"}
                  >
                    <b>
                      Latest Result <Art name="EvaArrowIosForwardFill" />
                    </b>
                    <small>
                      {projects.find((p) => p.id === latest.project)?.name}
                    </small>
                    <strong>{latest.score}%</strong>
                    <span>View analytics</span>
                  </Link>
                </div>
              ) : (
                <div className="study-empty">
                  <p>Your quiz scores will appear here.</p>
                  <Link
                    className="study-button"
                    href={project ? urls[3] : start}
                  >
                    {project ? "Take Quiz" : "Get started"}
                  </Link>
                </div>
              )}
            </article>
          </div>
          <div className="home-bottom">
            <article className="study-card feed">
              <h2>
                <Link href="/analytics">
                  Recent Activity <Art name="EvaArrowIosForwardFill" />
                </Link>
              </h2>
              {recentActivity.slice(0, 5).map((e) => (
                <Link
                  key={e.id}
                  href={
                    e.project_id ? "/projects/" + e.project_id : "/analytics"
                  }
                >
                  <Art
                    name={
                      icon(e.event_type) === "chat"
                        ? "Group2"
                        : "Frame100000" + icon(e.event_type)
                    }
                  />
                  <div>
                    {eventLabel(e.event_type)}
                    <small>{formatRelativeTime(e.created_at)}</small>
                  </div>
                  {typeof e.payload?.score === "number" ? (
                    <em>{e.payload.score}%</em>
                  ) : e.event_type === "MATERIAL_READY" ? (
                    <em>Ready</em>
                  ) : (
                    <Art name="EvaArrowIosForwardFill" />
                  )}
                </Link>
              ))}
              {!recentActivity.length && (
                <p>Uploads and quiz results will appear here.</p>
              )}
            </article>
            <article className="study-card goals">
              <h2>
                <Link href="/projects">
                  Overall Goals <Art name="EvaArrowIosForwardFill" />
                </Link>
              </h2>
              {goals.map((p) => (
                <Link
                  key={p.id}
                  href={"/projects/" + p.id}
                  title={"Project mastery · " + p.name}
                >
                  <Meter
                    name={p.learning_goal || p.name}
                    value={p.averageMastery ?? null}
                  />
                </Link>
              ))}
              {!goals.length && (
                <>
                  <p>
                    Set a learning goal when creating a project. Track its
                    mastery here.
                  </p>
                  <Link
                    href={spaces.length ? "/projects" : spacesURL}
                    className="study-button"
                  >
                    {spaces.length ? "New project" : "Create space"}
                  </Link>
                </>
              )}
            </article>
            <article className="study-card next-up">
              <h2>
                <Link href="/recommendations">
                  Recommended Next Action <Art name="EvaArrowIosForwardFill" />
                </Link>
              </h2>
              <div className="focus-card">
                <Art name="FluentTargetArrow16Filled" />
                <small>
                  <Art name="IconoirSparksSolid" /> Focus Area
                </small>
                <strong>
                  {next?.concepts?.name ??
                    focus?.conceptName ??
                    project?.name ??
                    "Your first study space"}
                </strong>
                <p>
                  {next?.reasoning ??
                    (focus
                      ? "Your mastery is " +
                        focus.masteryScore +
                        "%. Review this concept."
                      : project
                        ? "Continue working toward your learning goal."
                        : "Group your projects by subject.")}
                </p>
                <Link href={actionUrl}>
                  {next?.action_type === "PRACTICE" ||
                  next?.action_type === "REASSESS"
                    ? "Take Quiz"
                    : next || focus
                      ? "Review Concept"
                      : "Get started"}{" "}
                  →
                </Link>
              </div>
              <p>Quick Access</p>
              <div className="quick">
                {[
                  "Ask Tutor",
                  "Take Quiz",
                  "View Materials",
                  "See Analytics",
                ].map((label, i) => (
                  <Link
                    key={label}
                    href={
                      [
                        urls[2] || "/tutor",
                        urls[3] || "/quiz",
                        urls[1] || spacesURL,
                        "/analytics",
                      ][i]
                    }
                  >
                    <Art
                      name={
                        [
                          "Group3",
                          "Frame1000007958",
                          "Frame1000007959",
                          "Frame1000007960",
                        ][i]
                      }
                    />
                    {label}
                  </Link>
                ))}
              </div>
            </article>
          </div>
        </div>
        <article className="study-card learning">
          <h2>Your Learning Progress</h2>
          <Gauge score={snapshot.overallMastery} />
          <p>
            {snapshot.overallMastery == null
              ? "Complete a quiz to measure mastery."
              : "Your project mastery"}
          </p>
          {snapshot.avgScore !== null && (
            <small>Average quiz score · {snapshot.avgScore}%</small>
          )}
          {recentProjects.map((p) => (
            <Link key={p.id} href={destinations(p.id)[4][1]}>
              <Meter name={p.name} value={p.averageMastery ?? null} />
            </Link>
          ))}
          {!recentProjects.length && (
            <Link className="study-button" href={start}>
              Get started
            </Link>
          )}
        </article>
      </div>
      <ContinueBar url={start} name={project?.name ?? "Start with a space"} />
    </div>
  );
}
