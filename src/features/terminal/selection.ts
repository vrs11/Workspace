import type { Terminal } from "@xterm/xterm";
import {
  fileQueryFromText,
  registerSelectionReader,
} from "../../shared/selection";

type SelectionTerminal = Pick<
  Terminal,
  "getSelection" | "clearSelection" | "modes" | "options"
>;

// Ordinary gestures belong to the running program. Shift-selection belongs to
// Workspace: xterm supplies both the visible highlight and the exact text.
export function installTerminalSelection(
  host: HTMLElement,
  term: SelectionTerminal,
  open: (query: string) => void,
) {
  const doc = host.ownerDocument;
  const win = doc.defaultView!;
  const mac = /Mac/.test(win.navigator.platform);
  let replaying = false;
  let gesture:
    | {
        released: boolean;
        completion?: number;
        restore: () => void;
      }
    | undefined;
  const finish = () => {
    win.clearTimeout(gesture?.completion);
    gesture?.restore();
    gesture = undefined;
    delete host.dataset.terminalSelecting;
  };
  const cancel = () => {
    if (!gesture) return;
    finish();
    term.clearSelection();
  };
  const begin = (event: MouseEvent) => {
    if (replaying) return;
    cancel();
    if (
      event.button !== 0 ||
      !event.shiftKey ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      !(event.target instanceof Element) ||
      !event.target.closest(".xterm-screen")
    )
      return;
    term.clearSelection();
    const reporting = term.modes.mouseTrackingMode !== "none";
    const forceSelection = term.options.macOptionClickForcesSelection;
    const moveCursor = term.options.altClickMovesCursor;
    if (mac && reporting) term.options.macOptionClickForcesSelection = true;
    term.options.altClickMovesCursor = false;
    gesture = {
      released: false,
      restore: () => {
        if (mac && reporting)
          term.options.macOptionClickForcesSelection = forceSelection;
        term.options.altClickMovesCursor = moveCursor;
      },
    };
    host.dataset.terminalSelecting = "true";
    event.preventDefault();
    event.stopImmediatePropagation();
    // xterm forces selection with Option on macOS and Shift elsewhere when
    // reporting mouse input. With reporting off, omit Shift so a new drag
    // starts here instead of extending an earlier selection. Install before
    // pointer recovery so only this routed down starts its mouse session.
    replaying = true;
    try {
      event.target.dispatchEvent(
        new MouseEvent(event.type, {
          bubbles: event.bubbles,
          cancelable: event.cancelable,
          composed: event.composed,
          view: event.view,
          detail: event.detail,
          screenX: event.screenX,
          screenY: event.screenY,
          clientX: event.clientX,
          clientY: event.clientY,
          button: event.button,
          buttons: event.buttons,
          ctrlKey: false,
          metaKey: false,
          altKey: mac && reporting,
          shiftKey: !mac && reporting,
          relatedTarget: event.relatedTarget,
        }),
      );
    } finally {
      replaying = false;
    }
  };
  const end = (event: MouseEvent) => {
    if (!gesture || gesture.released || event.button !== 0) return;
    if (!event.shiftKey) {
      cancel();
      return;
    }
    const completed = gesture;
    completed.released = true;
    // Read after xterm's document mouseup handler has finished, before moving
    // focus to Quick open. A cancellation or a new gesture invalidates this up.
    completed.completion = win.setTimeout(() => {
      if (gesture !== completed) return;
      finish();
      if (
        !host.isConnected ||
        !host.contains(doc.activeElement) ||
        host.closest("[hidden], .minimized-pane")
      )
        return;
      const query = fileQueryFromText(term.getSelection());
      if (query) open(query);
    }, 0);
  };
  const move = (event: MouseEvent) => {
    if (
      gesture &&
      !gesture.released &&
      (!(event.buttons & 1) || !event.shiftKey)
    )
      cancel();
  };
  const key = (event: KeyboardEvent) => {
    if (
      event.type === "keyup"
        ? event.key === "Shift" && !gesture?.released
        : event.key !== "Shift"
    )
      cancel();
  };
  const pointerCancelled = () => {
    if (!gesture?.released) cancel();
  };
  const hidden = () => {
    if (doc.hidden) cancel();
  };
  host.addEventListener("mousedown", begin, true);
  doc.addEventListener("mouseup", end, true);
  win.addEventListener("mousemove", move, true);
  win.addEventListener("pointermove", move, true);
  win.addEventListener("pointerdown", cancel, true);
  win.addEventListener("pointercancel", pointerCancelled, true);
  win.addEventListener("lostpointercapture", pointerCancelled, true);
  win.addEventListener("keydown", key, true);
  win.addEventListener("keyup", key, true);
  win.addEventListener("blur", cancel);
  win.addEventListener("pagehide", cancel);
  doc.addEventListener("visibilitychange", hidden, true);
  const stop = registerSelectionReader(() =>
    host.contains(doc.activeElement) ? term.getSelection() : null,
  );
  return () => {
    cancel();
    stop();
    host.removeEventListener("mousedown", begin, true);
    doc.removeEventListener("mouseup", end, true);
    win.removeEventListener("mousemove", move, true);
    win.removeEventListener("pointermove", move, true);
    win.removeEventListener("pointerdown", cancel, true);
    win.removeEventListener("pointercancel", pointerCancelled, true);
    win.removeEventListener("lostpointercapture", pointerCancelled, true);
    win.removeEventListener("keydown", key, true);
    win.removeEventListener("keyup", key, true);
    win.removeEventListener("blur", cancel);
    win.removeEventListener("pagehide", cancel);
    doc.removeEventListener("visibilitychange", hidden, true);
  };
}
