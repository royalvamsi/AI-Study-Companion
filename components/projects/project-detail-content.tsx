"use client";

import { useMemo, useState, useCallback, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import {
  resolveCanonicalFileType,
  MAX_MATERIAL_FILE_SIZE,
} from "@/lib/materials/validation";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Art,
  ProjectTabs,
  ContinueBar,
  Meter,
  Gauge,
  destinations,
  eventLabel,
} from "@/components/study/workspace";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  FileText,
  Lightbulb,
  MessageSquare,
  ClipboardCheck,
  Loader2,
  CheckCircle2,
  AlertCircle,
  ArrowRight,
  Trash2,
  AlertTriangle,
} from "lucide-react";

interface Material {
  id: string;
  file_name: string;
  file_type: string;
  status: string;
  page_count: number | null;
  error_message: string | null;
  created_at: string;
}

interface Concept {
  id: string;
  name: string;
  description: string | null;
}

interface MasteryData {
  concept_id: string;
  mastery_score: number;
  trend: string | null;
}

interface Project {
  id: string;
  name: string;
  description: string | null;
  learning_goal: string | null;
  space_id: string;
}

interface ProjectDetailContentProps {
  spaceName?: string;
  tab?: "materials" | "overview" | "mastery";
  events?: { id: string; event_type: string; created_at: string }[];
  attempts?: number;
  project: Project;
  materials: Material[];
  concepts: Concept[];
  mastery: MasteryData[];
  userId: string;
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
  return `${diffDays}d ago`;
}

export function ProjectDetailContent({
  tab = "materials",
  events = [],
  attempts = 0,
  spaceName,
  project,
  materials,
  concepts,
  mastery,
}: ProjectDetailContentProps) {
  const router = useRouter();
  const [deletedIds, setDeletedIds] = useState<string[]>([]);
  const currentMaterials = useMemo(
    () => materials.filter((m) => !deletedIds.includes(m.id)),
    [materials, deletedIds],
  );
  const [materialToDelete, setMaterialToDelete] = useState<Material | null>(
    null,
  );
  const [deletingMaterial, setDeletingMaterial] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteSuccessMessage, setDeleteSuccessMessage] = useState<
    string | null
  >(null);

  const [uploading, setUploading] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const masteryMap = new Map(mastery.map((m) => [m.concept_id, m]));
  const avgMastery =
    mastery.length > 0
      ? Math.round(
          mastery.reduce((sum, m) => sum + m.mastery_score, 0) / mastery.length,
        )
      : 0;

  // Auto-refresh when materials are queued or processing
  useEffect(() => {
    const hasPending = currentMaterials.some(
      (m) => m.status === "queued" || m.status === "processing",
    );
    if (!hasPending) return;

    const timer = setInterval(() => {
      router.refresh();
    }, 3000);

    return () => clearInterval(timer);
  }, [currentMaterials, router]);

  const handleDeleteMaterial = useCallback(async () => {
    if (!materialToDelete || deletingMaterial) return;
    setDeletingMaterial(true);
    setDeleteError(null);

    try {
      const res = await fetch(
        `/api/projects/${project.id}/materials/${materialToDelete.id}`,
        { method: "DELETE" },
      );

      const data = await res.json();

      if (!res.ok || !data.success) {
        setDeleteError(data.error || "Failed to delete material.");
        setDeletingMaterial(false);
        return;
      }

      const deletedId = materialToDelete.id;
      const deletedName = materialToDelete.file_name;
      setDeletedIds((prev) => [...prev, deletedId]);
      setDeleteSuccessMessage(
        `Material "${deletedName}" was successfully deleted.`,
      );
      setMaterialToDelete(null);
      setDeletingMaterial(false);

      // Refresh server state for updated statistics and concepts
      router.refresh();

      setTimeout(() => {
        setDeleteSuccessMessage((prev) =>
          prev?.includes(deletedName) ? null : prev,
        );
      }, 5000);
    } catch (err) {
      console.error("Error deleting material:", err);
      setDeleteError(
        "A network error occurred while deleting the material. Please try again.",
      );
      setDeletingMaterial(false);
    }
  }, [materialToDelete, deletingMaterial, project.id, router]);

  const handleUpload = useCallback(
    async (file: File) => {
      setUploadError(null);
      const resolvedFileType = resolveCanonicalFileType(file.name, file.type);

      if (!resolvedFileType) {
        setUploadError(
          "Only PDF (.pdf), Word (.docx), PowerPoint (.pptx), Markdown (.md), and plain text (.txt) files are supported.",
        );
        return;
      }

      if (file.size > MAX_MATERIAL_FILE_SIZE) {
        setUploadError("File too large. Maximum size is 50MB.");
        return;
      }

      setUploading(true);
      let targetFilePath: string | null = null;
      const supabase = createClient();

      try {
        // Step 1: Initialize upload and get signed upload target
        const initRes = await fetch(
          `/api/projects/${project.id}/materials/upload-url`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              fileName: file.name,
              fileType: resolvedFileType,
              fileSize: file.size,
            }),
          },
        );

        if (!initRes.ok) {
          const err = await initRes.json().catch(() => ({
            error: `Upload initialization failed (${initRes.status})`,
          }));
          setUploadError(
            err.error || "Upload initialization failed. Please try again.",
          );
          return;
        }

        const { materialId, filePath, token, path } = await initRes.json();
        targetFilePath = filePath;

        // Step 2: Direct browser-to-storage upload (bypassing Vercel Function payload limits)
        let storageError = null;

        if (token && path) {
          const { error } = await supabase.storage
            .from("materials")
            .uploadToSignedUrl(path, token, file, {
              contentType: resolvedFileType,
            });
          storageError = error;
        } else {
          // Fallback to authenticated direct upload if signed token was not returned
          const { error } = await supabase.storage
            .from("materials")
            .upload(filePath, file, {
              contentType: resolvedFileType,
              upsert: false,
            });
          storageError = error;
        }

        if (storageError) {
          setUploadError(`Storage upload failed: ${storageError.message}`);
          return;
        }

        // Step 3: Finalize metadata (small JSON payload)
        const finalizeRes = await fetch(
          `/api/projects/${project.id}/materials/finalize`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              materialId,
              fileName: file.name,
              filePath,
              fileType: resolvedFileType,
              fileSize: file.size,
            }),
          },
        );

        if (!finalizeRes.ok) {
          const err = await finalizeRes.json().catch(() => ({
            error: `Finalize failed (${finalizeRes.status})`,
          }));
          setUploadError(
            err.error || "Material finalization failed. Please try again.",
          );

          // If finalize failed with a 4xx validation error (before DB insert), request safe server-side cleanup.
          // The server-side contract guarantees the object will never be deleted if any material record references it.
          if (
            finalizeRes.status >= 400 &&
            finalizeRes.status < 500 &&
            targetFilePath
          ) {
            try {
              await fetch(`/api/projects/${project.id}/materials/finalize`, {
                method: "DELETE",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ materialId, filePath: targetFilePath }),
              });
            } catch (cleanupErr) {
              console.warn("Server safe-cleanup request error:", cleanupErr);
            }
          }
          return;
        }

        router.refresh();
      } catch (err) {
        console.error("Upload error:", err);
        // Do NOT blindly delete the Storage object from the browser after finalize failures
        // because DB insertion may already have succeeded while the network response was lost.
        setUploadError(
          err instanceof Error
            ? err.message
            : "Network error during upload. Please check your connection.",
        );
      } finally {
        setUploading(false);
      }
    },
    [project.id, router],
  );

  const readyMaterials = currentMaterials.filter((m) => m.status === "ready");
  const links = destinations(project.id);
  const values = concepts.map((c) => ({
    name: c.name,
    id: c.id,
    value: masteryMap.get(c.id)?.mastery_score ?? null,
  }));
  const strong = values.filter((c) => c.value !== null && c.value >= 80);
  const medium = values.filter(
    (c) => c.value !== null && c.value >= 60 && c.value < 80,
  );
  const weak = values.filter((c) => c.value !== null && c.value < 60);
  const rating = mastery.length ? avgMastery : null;
  const meters = (
    <section className="study-card">
      <h2>Mastery by Concept</h2>
      <p>See how well you understand each concept.</p>
      {values.length ? (
        values.map((c) => <Meter key={c.id} name={c.name} value={c.value} />)
      ) : (
        <Link href={links[1][1]}>Upload a document to discover concepts →</Link>
      )}
    </section>
  );
  return (
    <div className="project-view">
      <div className="study-intro">
        <div>
          <Link href={"/projects?space=" + project.space_id}>
            Spaces / {spaceName || "Projects"} /
          </Link>
          <h1>
            {project.name}
            {tab === "materials"
              ? " · Project Materials"
              : tab === "mastery"
                ? " · Mastery"
                : ""}
          </h1>
          <p>
            {tab === "materials"
              ? "Upload and manage your study materials."
              : project.description}
          </p>
          {project.learning_goal && (
            <small>Goal · {project.learning_goal}</small>
          )}
        </div>
        {tab !== "mastery" && (
          <div className="study-stats">
            {[
              [
                readyMaterials.length + "/" + currentMaterials.length,
                "Materials Ready",
              ],
              [
                readyMaterials.reduce((sum, m) => sum + (m.page_count ?? 0), 0),
                "Pages Indexed",
              ],
              [attempts, "Quiz Attempts"],
              [rating === null ? "—" : rating + "%", "Mastery"],
            ].map(([n, k]) => (
              <div key={k}>
                <b>{n}</b>
                <span>{k}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <ProjectTabs
        id={project.id}
        active={
          tab === "mastery"
            ? "Mastery"
            : tab === "materials"
              ? "Materials"
              : "Overview"
        }
      />
      {tab === "overview" && (
        <>
          <div className="project-overview">
            <section className="study-card">
              <h2>Your Learning Progress</h2>
              <Gauge score={rating} />
              <p>
                {rating === null
                  ? "Complete a quiz to measure your progress."
                  : mastery.length + " assessed concepts"}
              </p>
            </section>
            <section className="study-card">
              <h2>Mastery Summary</h2>
              {values
                .slice()
                .sort((a, b) => (b.value ?? -1) - (a.value ?? -1))
                .slice(0, 6)
                .map((c) => (
                  <Meter key={c.id} name={c.name} value={c.value} />
                ))}
              {!values.length && <p>No concepts extracted yet.</p>}
              <Link href={links[4][1]}>View full mastery →</Link>
            </section>
            <section className="study-card">
              <h2>Quick Actions</h2>
              {["Materials", "AI Tutor", "Take Quiz", "View Mastery"].map(
                (name, i) => (
                  <Link
                    className="action-row"
                    key={name}
                    href={links[i + 1][1]}
                  >
                    <Art
                      name={["Folder", "Bot", "HelpCircle", "BarChart2"][i]}
                    />
                    <div>
                      <b>{name}</b>
                      <small>
                        {
                          [
                            "Browse and manage your materials",
                            "Ask questions about your files",
                            "Test your knowledge",
                            "See detailed mastery analytics",
                          ][i]
                        }
                      </small>
                    </div>
                    <Art name="ChevronRight" />
                  </Link>
                ),
              )}
            </section>
          </div>
          <div className="project-pair">
            <section className="study-card">
              <h2>Recent Activity</h2>
              {events.slice(0, 4).map((e) => (
                <div className="action-row" key={e.id}>
                  <Art
                    name={
                      e.event_type.includes("MATERIAL")
                        ? "FileText"
                        : e.event_type.includes("CHAT")
                          ? "MessageSquare"
                          : "CheckCircle"
                    }
                  />
                  {eventLabel(e.event_type)}
                  <small>{e.created_at.slice(0, 10)}</small>
                </div>
              ))}
              {!events.length && (
                <p>Your learning activity will appear here.</p>
              )}
              <Link href={links[6][1]}>View all activity →</Link>
            </section>
            <section className="study-card">
              <h2>Recommended Next Action</h2>
              <strong>
                {weak[0]?.name || project.learning_goal || project.name}
              </strong>
              <p>
                {!readyMaterials.length
                  ? "Add your study materials to get started."
                  : weak.length
                    ? "Revisit this topic with your AI tutor."
                    : "Check your understanding with an adaptive quiz."}
              </p>
              <Link
                className="study-button"
                href={
                  links[!readyMaterials.length ? 1 : weak.length ? 2 : 3][1]
                }
              >
                {!readyMaterials.length
                  ? "Upload materials"
                  : weak.length
                    ? "Ask Tutor"
                    : "Take Quiz"}
              </Link>
            </section>
          </div>
          <ContinueBar
            name={project.name}
            url={links[readyMaterials.length ? 2 : 1][1]}
          />
        </>
      )}
      {tab === "mastery" && (
        <>
          <div className="project-overview">
            <article className="study-card">
              <h2>Overall Mastery</h2>
              <Gauge score={rating} />
              <p>
                Your current understanding of {project.name} across assessed
                concepts.
              </p>
            </article>
            {meters}
            <article className="study-card">
              <h2>Mastery Distribution</h2>
              {[
                ["Strong", strong.length],
                ["Developing", medium.length],
                ["Needs attention", weak.length],
                ["Unrated", values.length - mastery.length],
              ].map(([label, n]) => (
                <div key={label} className="action-row">
                  {label}
                  <b>{n}</b>
                </div>
              ))}
              <Link href={links[3][1]} className="study-button">
                Take Quiz
              </Link>
            </article>
          </div>
          <div className="project-pair">
            {[strong, [...weak, ...medium]].map((items, i) => (
              <article className="study-card" key={i}>
                <h2>{i ? "Areas to Improve" : "Your Strongest Areas"}</h2>
                {items.map((c) => (
                  <Meter key={c.id} name={c.name} value={c.value} />
                ))}
                {!items.length && <p>No assessed concepts in this group.</p>}
              </article>
            ))}
          </div>
        </>
      )}
      {tab === "materials" && (
        <>
          {/* Upload Error Banner */}
          {uploadError && (
            <Alert className="border-rose-200 bg-rose-50 text-rose-800 text-xs py-3 rounded-2xl flex items-center justify-between">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
                <AlertDescription className="text-rose-800">
                  {uploadError}
                </AlertDescription>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setUploadError(null)}
                className="h-6 px-2 text-rose-700 hover:text-rose-900 text-xs cursor-pointer"
              >
                Dismiss
              </Button>
            </Alert>
          )}
          {/* Main Content Layout: Materials & Concepts */}
          <div className="material-layout">
            {/* Materials List & Upload Zone */}
            <div className="lg:col-span-2 space-y-4">
              <div className="flex items-center gap-2">
                <span className="w-1.5 h-1.5 rounded-full bg-orange" />
                <h2 className="text-[11px] font-semibold uppercase tracking-[.18em] text-neutral-500">
                  Study Materials ({currentMaterials.length})
                </h2>
              </div>

              {deleteSuccessMessage && (
                <div className="flex items-center justify-between gap-2 p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                    <span>{deleteSuccessMessage}</span>
                  </div>
                  <button
                    onClick={() => setDeleteSuccessMessage(null)}
                    className="text-emerald-700 hover:text-emerald-900 text-xs font-semibold cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
              )}

              {/* Upload Dropzone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  const file = e.dataTransfer.files[0];
                  if (file) handleUpload(file);
                }}
                className={`border border-dashed rounded-[24px] p-6 sm:p-8 text-center transition-all bg-white subtle-shadow ${
                  dragActive
                    ? "border-orange bg-orange/5"
                    : "border-black/15 hover:border-black/30"
                }`}
              >
                <div className="w-10 h-10 rounded-xl bg-[#F5F3EE] border border-black/10 text-ink flex items-center justify-center mx-auto mb-3 shadow-xs">
                  <Art name="AntDesignCloudUploadOutlined" />
                </div>
                <p className="text-xs sm:text-sm text-ink font-medium mb-1">
                  Drag & drop lecture notes, PDFs, or Markdown here, or{" "}
                  <label className="text-orange hover:underline cursor-pointer font-semibold">
                    browse files
                    <input
                      type="file"
                      accept="application/pdf,.pdf,text/plain,.txt,text/markdown,.md,.markdown,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.docx,application/vnd.openxmlformats-officedocument.presentationml.presentation,.pptx"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleUpload(file);
                      }}
                    />
                  </label>
                </p>
                <p className="text-[11px] text-neutral-500 max-w-md mx-auto leading-relaxed">
                  Supports PDF, Word (.docx), PowerPoint (.pptx), Markdown, and
                  text files up to 50MB • Chunks & concepts indexed
                </p>
                {uploading && (
                  <div className="mt-4 flex items-center justify-center gap-2 text-orange bg-orange/10 border border-orange/20 py-2 px-4 rounded-xl max-w-xs mx-auto text-xs font-medium">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Uploading and queuing document…</span>
                  </div>
                )}
              </div>

              {/* Materials Cards List */}
              {currentMaterials.length === 0 ? (
                <div className="p-8 rounded-2xl border border-black/10 bg-white subtle-shadow text-center text-xs text-neutral-500">
                  No materials uploaded yet. Add a PDF above to extract
                  knowledge concepts.
                </div>
              ) : (
                <div className="file-grid">
                  {currentMaterials.map((mat) => {
                    const isReady = mat.status === "ready";
                    const isProcessing = mat.status === "processing";
                    const isQueued = mat.status === "queued";
                    const isFailed = mat.status === "failed";

                    return (
                      <div key={mat.id} className={"study-file " + mat.status}>
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-start gap-3 min-w-0">
                            <div className="p-2 rounded-xl bg-[#F5F3EE] border border-black/5 text-ink shrink-0 mt-0.5">
                              <FileText className="h-4 w-4 text-neutral-700" />
                            </div>
                            <div className="min-w-0">
                              <h4 className="text-sm font-semibold text-ink truncate font-sans">
                                {mat.file_name}
                              </h4>
                              <div className="flex flex-wrap items-center gap-2 text-[11px] text-neutral-400 mt-0.5">
                                {mat.page_count && (
                                  <span>{mat.page_count} pages</span>
                                )}
                                {mat.page_count && <span>•</span>}
                                <span>
                                  Added {formatRelativeTime(mat.created_at)}
                                </span>
                              </div>
                            </div>
                          </div>

                          {/* Status Badge & Delete Action */}
                          <div className="shrink-0 flex items-center gap-2">
                            {isReady && (
                              <span className="inline-flex items-center text-[10px] px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 font-medium">
                                <CheckCircle2 className="h-3 w-3 mr-1 text-emerald-600" />
                                Ready
                              </span>
                            )}
                            {isProcessing && (
                              <span className="inline-flex items-center text-[10px] px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 font-medium">
                                <Loader2 className="h-3 w-3 mr-1 animate-spin text-amber-600" />
                                Processing
                              </span>
                            )}
                            {isQueued && (
                              <span className="inline-flex items-center text-[10px] px-2.5 py-0.5 rounded-full bg-neutral-100 text-neutral-700 border border-black/5 font-medium">
                                <Art name="Clock" />
                                Queued
                              </span>
                            )}
                            {isFailed && (
                              <span className="inline-flex items-center text-[10px] px-2.5 py-0.5 rounded-full bg-rose-50 text-rose-800 border border-rose-200 font-medium">
                                <Art name="CircleAlert" />
                                Failed
                              </span>
                            )}
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                setDeleteError(null);
                                setMaterialToDelete(mat);
                              }}
                              className="h-7 w-7 p-0 text-neutral-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer transition-colors"
                              title="Delete material"
                              aria-label={`Delete ${mat.file_name}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </div>

                        {/* Processing Progressive Experience */}
                        {isProcessing && (
                          <div className="p-3.5 rounded-xl bg-[#F9F8F5] border border-black/5 text-xs space-y-1.5">
                            <p className="text-neutral-700 font-medium text-[11px] mb-2">
                              Background Knowledge Ingestion:
                            </p>
                            <div className="grid grid-cols-2 gap-2 text-[11px]">
                              <div className="flex items-center gap-1.5 text-emerald-700 font-medium">
                                <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-600" />
                                <span>Upload complete</span>
                              </div>
                              <div className="flex items-center gap-1.5 text-emerald-700 font-medium">
                                <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-600" />
                                <span>Extracting content</span>
                              </div>
                              <div className="flex items-center gap-1.5 text-amber-700 font-medium">
                                <Loader2 className="h-3 w-3 animate-spin shrink-0 text-amber-600" />
                                <span>Building representations</span>
                              </div>
                              <div className="flex items-center gap-1.5 text-neutral-400">
                                <span className="w-2.5 h-2.5 rounded-full border border-neutral-300 shrink-0 ml-0.5" />
                                <span>Indexing concepts</span>
                              </div>
                            </div>
                          </div>
                        )}

                        {/* Failure Explanation */}
                        {isFailed && (
                          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 space-y-1">
                            <p className="font-semibold">
                              Processing could not be completed:
                            </p>
                            <p className="text-[11px] text-rose-700">
                              {mat.error_message ||
                                "The file structure could not be parsed. Ensure the file contains readable text."}
                            </p>
                          </div>
                        )}

                        {/* Material Actions */}
                        {isReady && (
                          <div className="flex items-center justify-end gap-2 pt-2 border-t hairline">
                            <Link
                              href={`/quiz?projectId=${project.id}&materialId=${mat.id}`}
                            >
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 text-xs text-orange hover:text-[#D44F19] hover:bg-orange/10 px-2.5 rounded-lg font-medium cursor-pointer"
                              >
                                <ClipboardCheck className="h-3 w-3 mr-1" />
                                Quiz this doc
                              </Button>
                            </Link>
                            <Link
                              href={`/tutor?projectId=${project.id}&materialId=${mat.id}`}
                            >
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 text-xs text-neutral-700 hover:text-ink hover:bg-neutral-100 px-2.5 rounded-lg font-medium cursor-pointer"
                              >
                                <MessageSquare className="h-3 w-3 mr-1 text-neutral-500" />
                                Ask Tutor
                              </Button>
                            </Link>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Extracted Concepts Sidebar */}
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <span className="w-1.5 h-1.5 rounded-full bg-neutral-400" />
                <h2 className="text-[11px] font-semibold uppercase tracking-[.18em] text-neutral-500">
                  Concepts ({concepts.length})
                </h2>
              </div>

              {concepts.length === 0 ? (
                <div className="bg-white rounded-2xl border border-black/10 p-6 text-center subtle-shadow">
                  <Lightbulb className="h-8 w-8 text-neutral-300 mx-auto mb-2" />
                  <p className="text-xs font-semibold text-ink">
                    No concepts extracted yet
                  </p>
                  <p className="text-[11px] text-neutral-500 mt-1 leading-relaxed">
                    Upload and process a material to automatically extract and
                    track concept mastery.
                  </p>
                </div>
              ) : (
                <div className="space-y-3 max-h-[600px] overflow-y-auto pr-1">
                  {concepts.map((concept) => {
                    const cm = masteryMap.get(concept.id);
                    const score = cm?.mastery_score ?? 0;
                    const trend = cm?.trend;

                    return (
                      <div
                        key={concept.id}
                        className="bg-white rounded-2xl border border-black/10 p-4 subtle-shadow space-y-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <h4 className="text-xs font-semibold text-ink truncate font-sans">
                            {concept.name}
                          </h4>
                          <span className="text-[11px] font-bold text-neutral-700 shrink-0">
                            {cm ? `${score.toFixed(0)}%` : "Unrated"}
                          </span>
                        </div>

                        <div className="h-1.5 w-full rounded-full bg-neutral-100 overflow-hidden">
                          <div
                            className="h-full bg-ink rounded-full transition-all"
                            style={{
                              width: `${Math.min(100, Math.max(0, score))}%`,
                            }}
                          />
                        </div>

                        {concept.description && (
                          <p className="text-[11px] text-neutral-500 line-clamp-2 leading-relaxed">
                            {concept.description}
                          </p>
                        )}

                        {trend && (
                          <div className="flex items-center justify-between pt-1 border-t hairline text-[10px] text-neutral-400">
                            <span>Trend: {trend.replace(/_/g, " ")}</span>
                            <Link
                              href={`/quiz?projectId=${project.id}`}
                              className="text-orange hover:underline font-medium flex items-center gap-0.5"
                            >
                              Practice <ArrowRight className="h-2.5 w-2.5" />
                            </Link>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </>
      )}
      {/* Delete Material Confirmation Dialog */}
      <Dialog
        open={materialToDelete !== null}
        onOpenChange={(open) => {
          if (!open && !deletingMaterial) {
            setMaterialToDelete(null);
            setDeleteError(null);
          }
        }}
      >
        <DialogContent className="bg-white border border-black/10 text-ink max-w-md rounded-[24px] p-6 shadow-xl">
          <DialogHeader className="space-y-1">
            <DialogTitle className="display text-2xl font-bold text-rose-600 flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-rose-600" />
              Delete Material?
            </DialogTitle>
            <DialogDescription className="text-neutral-600 text-xs pt-1.5 leading-relaxed">
              Are you sure you want to delete{" "}
              <strong className="text-ink font-semibold">
                &ldquo;{materialToDelete?.file_name}&rdquo;
              </strong>
              ? This will permanently remove the material file, its extracted
              content, and any material-specific concept data. This action
              cannot be undone.
            </DialogDescription>
          </DialogHeader>

          {deleteError && (
            <div className="flex items-center gap-2 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
              <span>{deleteError}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-3">
            <Button
              type="button"
              variant="outline"
              disabled={deletingMaterial}
              onClick={() => {
                setMaterialToDelete(null);
                setDeleteError(null);
              }}
              className="border-black/10 bg-white hover:bg-neutral-50 text-neutral-700 text-xs h-9 rounded-xl cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={deletingMaterial}
              onClick={handleDeleteMaterial}
              className="bg-rose-600 hover:bg-rose-700 text-white text-xs h-9 px-4 rounded-xl cursor-pointer font-medium shadow-xs"
            >
              {deletingMaterial ? (
                <>
                  <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                  Deleting…
                </>
              ) : (
                <>
                  <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                  Delete Material
                </>
              )}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
