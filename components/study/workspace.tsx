"use client";
import Link from "next/link";
import Image from "next/image";
import { usePathname, useSearchParams, useRouter } from "next/navigation";
import { useState, useEffect, useRef } from "react";
import { ChevronDown, LogOut, Moon, Menu, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";

export function Art({ name }: { name: string }) {
  return (
    <span
      aria-hidden="true"
      className="study-art"
      style={{ backgroundImage: "url(/study/" + name + ".svg)" }}
    />
  );
}
export const spacesURL = "/dashboard?view=spaces";
export function destinations(id: string) {
  const root = "/projects/" + id;
  return [
    ["Overview", root],
    ["Materials", root + "?tab=materials"],
    ["AI Tutor", "/tutor?projectId=" + id],
    ["Quiz", "/quiz?projectId=" + id],
    ["Mastery", root + "?tab=mastery"],
    ["Growth", "/growth?projectId=" + id],
    ["Analytics", root + "/analytics"],
    ["Recommendations", "/recommendations?projectId=" + id],
  ];
}
export function StudyNav({
  projects,
  user,
  updates,
}: {
  projects: { id: string; name: string }[];
  user: { name: string; email: string };
  updates: {
    id: string;
    event_type: string;
    project_id: string | null;
    created_at: string;
  }[];
}) {
  const pathname = usePathname(),
    params = useSearchParams(),
    router = useRouter();
  const selected =
    pathname.split("/")[2] || params.get("projectId") || params.get("project");
  const current = projects.find((p) => p.id === selected) ?? projects[0];
  const [panel, setPanel] = useState(""),
    [mobile, setMobile] = useState(false),
    [night, setNight] = useState(false);
  const header = useRef<HTMLElement>(null);
  useEffect(() => {
    const close = (e: PointerEvent) => {
      if (!header.current?.contains(e.target as Node)) {
        setPanel("");
        setMobile(false);
      }
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPanel("");
        setMobile(false);
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", esc);
    };
  }, []);
  const spaces = params.get("view") === "spaces" || pathname === "/projects";
  const nav = [
    ["Home", "/dashboard", pathname === "/dashboard" && !spaces],
    ["Spaces", spacesURL, spaces],
    ["Analytics", "/analytics", pathname === "/analytics"],
    ["Mastery", "/growth", pathname === "/growth" && !selected],
  ] as const;
  const toggle = (s: string) => setPanel(panel === s ? "" : s);
  const close = () => {
    setPanel("");
    setMobile(false);
  };
  return (
    <header ref={header} className="study-head">
      <Link
        href="/dashboard"
        className="study-logo"
        aria-label="AI Student Companion home"
      >
        <Image
          src="/study/Logo.png"
          priority
          unoptimized
          alt=""
          width={100}
          height={100}
        />
      </Link>
      <button
        aria-label="Open navigation"
        className="study-icon study-menu"
        aria-expanded={mobile}
        onClick={() => setMobile(!mobile)}
      >
        {mobile ? <X /> : <Menu />}
      </button>
      <nav
        className={"study-links " + (mobile ? "open" : "")}
        aria-label="Learner navigation"
      >
        {nav.map(([label, url, active]) => (
          <Link
            key={url}
            href={url}
            aria-current={active ? "page" : undefined}
            onClick={close}
          >
            {label}
          </Link>
        ))}
        <button
          onClick={() => toggle("projects")}
          aria-expanded={panel === "projects"}
        >
          Current Project <ChevronDown size={16} />
        </button>
      </nav>
      <button
        className="study-icon"
        aria-label="Recent notifications"
        aria-expanded={panel === "updates"}
        onClick={() => toggle("updates")}
      >
        <Art name="ClarityNotificationSolidBadged" />
      </button>
      <button
        className="study-icon"
        aria-label="Toggle evening theme"
        aria-pressed={night}
        onClick={() => {
          setNight(!night);
          header.current
            ?.closest(".learner")
            ?.classList.toggle("evening", !night);
        }}
      >
        {night ? <Moon /> : <Art name="Group1" />}
      </button>
      {panel && (
        <div
          className="study-pop"
          onClick={(e) => {
            if ((e.target as HTMLElement).closest("a")) close();
          }}
        >
          {panel === "projects" ? (
            <>
              <strong>{current?.name || "Study workspace"}</strong>
              {current ? (
                destinations(current.id).map(([label, url]) => (
                  <Link key={url} href={url}>
                    {label}
                  </Link>
                ))
              ) : (
                <Link href={spacesURL}>Create your first space</Link>
              )}
              <hr />
              <Link href="/projects">All projects</Link>
              {projects
                .filter((p) => p.id !== current?.id)
                .slice(0, 5)
                .map((p) => (
                  <Link key={p.id} href={"/projects/" + p.id}>
                    {p.name}
                  </Link>
                ))}
            </>
          ) : (
            <>
              <strong>Recent notifications</strong>
              {updates.length === 0 && <p>No activity yet.</p>}
              {updates.map((e) => (
                <Link
                  key={e.id}
                  href={
                    e.project_id ? "/projects/" + e.project_id : "/analytics"
                  }
                >
                  {eventLabel(e.event_type)} ·{" "}
                  {new Date(e.created_at).toLocaleDateString()}
                </Link>
              ))}
            </>
          )}
          <hr />
          <strong>{user.name}</strong>
          <small>{user.email}</small>
          <button
            onClick={async () => {
              const { error } = await createClient().auth.signOut();
              if (!error) {
                router.replace("/login");
                router.refresh();
              }
            }}
          >
            <LogOut size={16} /> Sign out
          </button>
        </div>
      )}
    </header>
  );
}
export function eventLabel(type: string) {
  return type.charAt(0) + type.slice(1).toLowerCase().replaceAll("_", " ");
}
export function ProjectTabs({ id, active }: { id: string; active: string }) {
  return (
    <nav className="project-tabs" aria-label="Project navigation">
      {destinations(id).map(([label, url]) => (
        <Link
          key={url}
          href={url}
          aria-current={active === label ? "page" : undefined}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
export function Profile({
  name,
  avatar,
  count,
}: {
  name: string;
  avatar?: string | null;
  count: number;
}) {
  const router = useRouter();
  const [show, setShow] = useState(false);
  return (
    <div className="study-profile">
      <Image
        src={avatar?.startsWith("https://") ? avatar : "/study/Portrait.png"}
        unoptimized
        fill
        alt=""
        priority
      />
      <div>
        <span>Student Profile</span>
        <button onClick={() => setShow(true)}>
          View <Art name="EvaArrowIosForwardFill" />
        </button>
      </div>
      <Dialog open={show} onOpenChange={setShow}>
        <DialogContent>
          <DialogTitle>{name}</DialogTitle>
          <DialogDescription>
            Student profile · {count} projects
          </DialogDescription>
          <Link className="study-button" href={spacesURL}>
            My study spaces
          </Link>
          <button
            onClick={async () => {
              const { error } = await createClient().auth.signOut();
              if (!error) router.replace("/login");
            }}
          >
            Sign out
          </button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
export function Gauge({ score }: { score: number | null }) {
  return (
    <div className="study-gauge">
      <svg viewBox="0 0 220 117" aria-hidden="true">
        <path
          d="M19 106 A91 91 0 0 1 201 106"
          fill="none"
          stroke="#faf5e3"
          strokeWidth="36"
        />
        <path
          d="M19 106 A91 91 0 0 1 201 106"
          fill="none"
          stroke="#ffc100"
          strokeWidth="36"
          pathLength="100"
          strokeDasharray={String(score ?? 0) + " 100"}
        />
      </svg>
      <b>{score == null ? "—" : score + "%"}</b>
      <span>Overall Mastery</span>
    </div>
  );
}
export function Meter({ name, value }: { name: string; value: number | null }) {
  return (
    <div className="study-meter">
      <span>{name}</span>
      <small>{value == null ? "Unrated" : value + "%"}</small>
      <progress aria-label={name} value={value ?? 0} max="100" />
    </div>
  );
}
export function ContinueBar({ name, url }: { name: string; url: string }) {
  return (
    <footer className="study-footer">
      <Art name="BoxiconsLightBulbAltFilled" />
      <div>
        <b>
          Learn <i /> Ask <i /> Understand <i /> Improve
        </b>
        <small>{name}</small>
      </div>
      <Link className="study-button" href={url}>
        Continue Learning <Art name="MaterialSymbolsArrowForward" />
      </Link>
    </footer>
  );
}
