import { lazy, Suspense } from "react";
import { ShieldCheck, ShieldAlert, CircleAlert } from "lucide-react";
import { useApp } from "../shared/state/store";
const LanguageMode = lazy(() => import("../features/editor/LanguageMode"));
function Cursor() {
  const position = useApp((s) => s.cursor);
  return <span className="cursor-position">{position}</span>;
}
function Recovery() {
  const document = useApp((s) => s.docs[s.active ?? ""]);
  if (!document?.dirty) return null;
  return (
    <span
      className="recovery-status"
      title={`Unsaved · recovery ${document.acknowledged}/${document.revision}`}
    >
      Unsaved
    </span>
  );
}
export function TabIndicator({ entry }: { entry: string }) {
  const indicator = useApp((s) =>
    s.docs[entry]?.recoveryError || s.docs[entry]?.saveError
      ? "⚠ "
      : s.docs[entry]?.dirty
        ? "● "
        : "",
  );
  return <>{indicator}</>;
}
export function WorkspaceStatus() {
  const project = useApp((s) => s.project),
    busy = useApp((s) => s.busy);
  const recoveryError = useApp((s) =>
    Object.values(s.docs).some((d) => d.recoveryError),
  );
  const trust = project
    ? project.trusted
      ? "Trusted"
      : "Restricted"
    : "No project";
  const activity = recoveryError
    ? "Recovery needs attention"
    : busy
      ? "Working…"
      : "Ready";
  return (
    <div className="workspace-status">
      <span
        className="project-trust"
        role="img"
        aria-label={project ? `${trust} project` : trust}
        data-trusted={project?.trusted}
        title={project ? `${trust} project · ${project.root}` : trust}
      >
        {project &&
          (project.trusted ? (
            <ShieldCheck size={14} aria-hidden="true" />
          ) : (
            <ShieldAlert size={14} aria-hidden="true" />
          ))}
        <span className="project-trust-label">{trust}</span>
      </span>
      <span
        className="workspace-activity"
        data-warning={recoveryError || undefined}
        title={activity}
      >
        {recoveryError && <CircleAlert size={13} aria-hidden="true" />}
        <span>{activity}</span>
      </span>
    </div>
  );
}
export default function StatusBar() {
  const textView = useApp((s) => {
    const active = s.tabs.find((tab) => tab.id === s.active);
    return !!active && active.kind !== "media";
  });
  const entry = useApp((s) => s.docs[s.active ?? ""]?.id),
    encoding = useApp((s) => s.docs[s.active ?? ""]?.encoding),
    eol = useApp((s) => s.docs[s.active ?? ""]?.eol);
  if (!textView) return null;
  return (
    <div
      className="status-bar"
      role="group"
      aria-label="Editor status"
      title={[encoding, eol].filter(Boolean).join(" · ") || undefined}
    >
      {entry && (
        <Suspense fallback={null}>
          <LanguageMode entry={entry} />
        </Suspense>
      )}
      {(encoding || eol) && (
        <span className="file-format">
          {encoding} {eol}
        </span>
      )}
      <Recovery />
      <Cursor />
    </div>
  );
}
