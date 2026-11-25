import type { FileDrop } from "../explorer/fileDrag";
import { call } from "../../shared/ipc/client";
import { reportError, useApp } from "../../shared/state/store";

// Use native scoped paths, never display names or the drag's parent directory.
// Keeping this with the renderer also preserves the exact split as panes move.
export function installTerminalFileDrops(
  host: HTMLElement,
  scope: string,
  paste: (text: string) => Promise<void>,
  acceptsInput: () => boolean,
) {
  let stopped = false;
  let highlighted = false;
  let queue = Promise.resolve();
  const highlight = (value: boolean) => {
    if (highlighted === value) return;
    highlighted = value;
    host.classList.toggle("drop-target", value);
  };
  const current = () =>
    !stopped &&
    host.isConnected &&
    useApp.getState().project?.id === scope &&
    acceptsInput();
  const accepts = (drop: FileDrop) =>
    !!drop.target &&
    (host.closest(".terminal-surface") ?? host).contains(drop.target) &&
    (!!drop.offer ||
      (drop.drag?.scope === scope && !!drop.drag.entries.length)) &&
    current();
  const hover = (event: Event) => {
    highlight(accepts((event as CustomEvent<FileDrop>).detail));
  };
  const drop = (event: Event) => {
    const detail = (event as CustomEvent<FileDrop>).detail;
    if (!accepts(detail)) return;
    highlight(false);
    // Native drag-end may arrive before drop. The OS offer survives that event;
    // scoped entries also support local keyboard/test drop routes without an offer.
    const offer = detail.offer;
    const entries = detail.drag?.entries.map((entry) => entry.id) ?? [];
    queue = queue
      .then(async () => {
        if (!current()) return;
        if (entries.length > 100)
          throw new Error("Drop up to 100 files or folders at a time.");
        const text = offer
          ? (await call({ type: "droppedFilePaths", scope, offer }, "text"))
              .text
          : (
              await Promise.all(
                entries.map(
                  async (entry) =>
                    (
                      await call(
                        { type: "filePath", scope, entry, kind: "absolute" },
                        "text",
                      )
                    ).text,
                ),
              )
            ).join(", ");
        if (!current()) return;
        // A native filename can contain Return or terminal control bytes. Never
        // let a path-only drop turn into submitted commands or terminal controls.
        if (
          [...text].some((character) => {
            const code = character.codePointAt(0)!;
            return code < 32 || (code >= 127 && code <= 159);
          })
        )
          throw new Error(
            "This filename contains control characters and cannot be pasted into a terminal. Rename the file first.",
          );
        await paste(text);
      })
      .catch((error) => {
        if (current()) reportError(error);
      });
  };
  window.addEventListener("workspace-file-hover", hover);
  window.addEventListener("workspace-file-drop", drop);
  return () => {
    stopped = true;
    highlight(false);
    window.removeEventListener("workspace-file-hover", hover);
    window.removeEventListener("workspace-file-drop", drop);
  };
}
