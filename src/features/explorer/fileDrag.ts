import { listenWindow } from "../../shared/ipc/windowEvents";
import { notice, useApp } from "../../shared/state/store";
import { rpc } from "../../shared/ipc/client";
import type { Entry } from "../../generated/protocol";
export type FileDrag = { scope: string; entries: Entry[] };
export type NativeFileEvent = {
  phase: "enter" | "over" | "leave" | "drop";
  error?: string | null;
  x: number;
  y: number;
  offer: string | null;
  folder: string | null;
};
export type FileDrop = {
  target: Element | null;
  drag: FileDrag | null;
  offer: string | null;
  folder: string | null;
};
let activeDrag: FileDrag | null = null;
let activeRequest: { id: string; canceled: boolean } | null = null;
let ignoreNativeDrops = false;
export async function startFileDrag(scope: string, entries: Entry[]) {
  if (activeDrag) return;
  if (entries.length > 100)
    throw new Error("Drag up to 100 files or folders at a time.");
  const drag = { scope, entries };
  activeDrag = drag;
  const request = { id: crypto.randomUUID(), canceled: false };
  activeRequest = request;
  ignoreNativeDrops = false;
  try {
    await rpc({
      type: "startFileDrag",
      scope,
      entries: entries.map((entry) => entry.id),
      gesture: request.id,
    });
  } catch (error) {
    if (activeDrag === drag) {
      activeDrag = null;
      activeRequest = null;
    }
    if (!request.canceled) throw error;
  }
}
export function nativeFileTarget(event: NativeFileEvent) {
  // The native bridge normalizes platform coordinates to CSS pixels.
  return document.elementFromPoint(event.x, event.y);
}
export async function installFileDrops(open: (drop: FileDrop) => void) {
  const stops: (() => void)[] = [];
  let nativeOver = false;
  const clearHover = () =>
    window.dispatchEvent(
      new CustomEvent<FileDrop>("workspace-file-hover", {
        detail: { target: null, drag: null, offer: null, folder: null },
      }),
    );
  const key = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || (!activeDrag && !nativeOver)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const scope = activeDrag?.scope ?? useApp.getState().project?.id;
    const gesture = activeRequest?.id ?? null;
    if (activeRequest) activeRequest.canceled = true;
    ignoreNativeDrops = true;
    activeDrag = null;
    activeRequest = null;
    nativeOver = false;
    clearHover();
    if (scope)
      void rpc({ type: "cancelFileDrag", scope, gesture }).catch(() => {});
  };
  // Register before awaiting native listeners so Escape is available even
  // while a queued start is resolving paths or the OS drag is being created.
  window.addEventListener("keydown", key, true);
  stops.push(() => window.removeEventListener("keydown", key, true));
  try {
    stops.push(
      await listenWindow<NativeFileEvent>(
        "workspace-native-file",
        ({ payload }) => {
          if (payload.phase === "enter") ignoreNativeDrops = false;
          if (payload.phase === "leave") nativeOver = false;
          else nativeOver = true;
          if (ignoreNativeDrops) return;
          if (payload.error) {
            notice(payload.error);
            return;
          }
          const target =
            payload.phase === "leave" ? null : nativeFileTarget(payload);
          const drop = {
            target,
            drag: activeDrag,
            offer: payload.offer,
            folder: payload.folder,
          };
          if (payload.phase === "drop") {
            nativeOver = false;
            // Capture the selection before the OS drag-end callback clears it.
            if (
              !target?.closest(".terminal-surface") &&
              target?.closest(
                ".editor-area, .split-editor, .welcome:not(.startup-repair)",
              )
            )
              open(drop);
            else
              window.dispatchEvent(
                new CustomEvent<FileDrop>("workspace-file-drop", {
                  detail: drop,
                }),
              );
          }
          window.dispatchEvent(
            new CustomEvent<FileDrop>("workspace-file-hover", {
              detail:
                payload.phase === "over" || payload.phase === "enter"
                  ? drop
                  : { ...drop, target: null },
            }),
          );
        },
      ),
    );
    stops.push(
      await listenWindow<{ gesture?: string } | null>(
        "workspace-native-file-end",
        ({ payload }) => {
          if (
            payload?.gesture &&
            activeRequest &&
            payload.gesture !== activeRequest.id
          )
            return;
          activeDrag = null;
          activeRequest = null;
          nativeOver = false;
          clearHover();
        },
      ),
    );
  } catch (error) {
    stops.forEach((stop) => stop());
    throw error;
  }
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    stops.forEach((stop) => stop());
    if (activeRequest) activeRequest.canceled = true;
    activeDrag = null;
    activeRequest = null;
    ignoreNativeDrops = false;
  };
}
// Only a real held pointer passing the movement threshold starts an OS session.
export function armFileDrag(event: PointerEvent, start: () => void) {
  if (event.button !== 0 || event.pointerType === "touch") return () => {};
  const pointer = event.pointerId,
    x = event.clientX,
    y = event.clientY;
  const clear = () => {
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", end, true);
    window.removeEventListener("pointercancel", end, true);
    window.removeEventListener("lostpointercapture", end, true);
    window.removeEventListener("blur", clear);
    window.removeEventListener("pagehide", clear);
    window.removeEventListener("keydown", key, true);
    document.removeEventListener("visibilitychange", visibility);
  };
  const end = (event: PointerEvent) => {
    if (event.pointerId === pointer) clear();
  };
  const visibility = () => {
    if (document.hidden) clear();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape") clear();
  };
  const move = (e: PointerEvent) => {
    if (e.pointerId !== pointer) return;
    if (!(e.buttons & 1)) {
      clear();
      return;
    }
    if (Math.hypot(e.clientX - x, e.clientY - y) < 6) return;
    e.preventDefault();
    clear();
    start();
  };
  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", end, true);
  window.addEventListener("pointercancel", end, true);
  window.addEventListener("lostpointercapture", end, true);
  window.addEventListener("blur", clear);
  window.addEventListener("pagehide", clear);
  window.addEventListener("keydown", key, true);
  document.addEventListener("visibilitychange", visibility);
  return clear;
}
