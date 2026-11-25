// xterm selects with document mousemove/mouseup listeners and an auto-scroll
// timer. It does not check buttons on move or stop on window/pointer cancellation.
// Scrollbars use pointer capture instead. End both through their normal release
// paths, preserving selections and notifying mouse-aware programs without
// private APIs. Capture listeners run before other panes can consume the events.
export function installTerminalPointerRecovery(host: HTMLElement) {
  const doc = host.ownerDocument;
  const win = doc.defaultView!;
  let cancel: (() => void) | undefined;
  let mouseDown: ((event: MouseEvent) => void) | undefined;
  const begin = (event: MouseEvent) => {
    cancel?.();
    const id = event instanceof PointerEvent ? event.pointerId : undefined;
    const source = event.composedPath()[0] as Element;
    const mask = [1, 4, 2, 8, 16][event.button];
    if (!mask) return;
    let last = event;
    let mouseStarted = id === undefined;
    let ended = false;
    let releaseTimer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      ended = true;
      clearTimeout(releaseTimer);
      cancel = undefined;
      mouseDown = undefined;
      doc.removeEventListener("mouseup", up);
      doc.removeEventListener("visibilitychange", visibility);
      win.removeEventListener("pointerup", released, true);
      win.removeEventListener("pointercancel", lost, true);
      win.removeEventListener("lostpointercapture", lost, true);
      win.removeEventListener("pointermove", move, true);
      win.removeEventListener("mousemove", move, true);
      win.removeEventListener("pointerdown", nextPointer, true);
      win.removeEventListener("mousedown", nextMouse, true);
      win.removeEventListener("keydown", key, true);
      win.removeEventListener("blur", finish);
      win.removeEventListener("pagehide", finish);
    };
    const finish = () => {
      if (ended) return;
      cleanup();
      const release = {
        bubbles: true,
        button: event.button,
        buttons: 0,
        clientX: last.clientX,
        clientY: last.clientY,
        // Cancelled gestures must not trigger xterm's Alt-click cursor move.
        altKey: false,
      };
      if (id !== undefined) {
        source.dispatchEvent(
          new PointerEvent("pointerup", {
            ...release,
            pointerId: id,
            pointerType: (event as PointerEvent).pointerType,
            isPrimary: (event as PointerEvent).isPrimary,
          }),
        );
      }
      if (mouseStarted)
        doc.dispatchEvent(
          new MouseEvent("mouseup", {
            ...release,
          }),
        );
    };
    const matches = (event: PointerEvent) =>
      id === undefined || event.pointerId === id;
    const up = (next: MouseEvent) => {
      if (next.button === event.button) cleanup();
    };
    const released = (next: PointerEvent) => {
      if (!matches(next) || next.button !== event.button) return;
      last = next;
      // Trusted pointerup and its compatibility mouseup can have a microtask
      // checkpoint between them. Wait until the whole input task completes;
      // otherwise a synthetic release would precede the real mouseup.
      releaseTimer = setTimeout(finish, 0);
    };
    const lost = (event: PointerEvent) => {
      if (
        matches(event) &&
        (event.type !== "lostpointercapture" || event.target === source)
      )
        finish();
    };
    const move = (event: MouseEvent) => {
      if (event instanceof PointerEvent && !matches(event)) return;
      last = event;
      if (!(event.buttons & mask)) finish();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") finish();
    };
    const visibility = () => {
      if (doc.hidden) finish();
    };
    const nextPointer = (event: PointerEvent) => {
      if (matches(event)) finish();
    };
    const nextMouse = (event: MouseEvent) => {
      // The compatibility mousedown belongs to this pointerdown. A later press
      // starts a new session and must not inherit old selection listeners.
      if (
        !mouseStarted &&
        event.button === last.button &&
        source === event.composedPath()[0]
      )
        return;
      finish();
    };
    mouseDown = (event) => {
      mouseStarted = true;
      last = event;
    };
    cancel = finish;
    doc.addEventListener("mouseup", up);
    doc.addEventListener("visibilitychange", visibility);
    win.addEventListener("pointerup", released, true);
    win.addEventListener("pointercancel", lost, true);
    win.addEventListener("lostpointercapture", lost, true);
    win.addEventListener("pointermove", move, true);
    win.addEventListener("mousemove", move, true);
    win.addEventListener("pointerdown", nextPointer, true);
    win.addEventListener("mousedown", nextMouse, true);
    win.addEventListener("keydown", key, true);
    win.addEventListener("blur", finish);
    win.addEventListener("pagehide", finish);
  };
  const onMouseDown = (event: MouseEvent) => {
    if (mouseDown) mouseDown(event);
    else begin(event);
  };
  host.addEventListener("pointerdown", begin, true);
  host.addEventListener("mousedown", onMouseDown, true);
  return () => {
    cancel?.();
    host.removeEventListener("pointerdown", begin, true);
    host.removeEventListener("mousedown", onMouseDown, true);
  };
}
