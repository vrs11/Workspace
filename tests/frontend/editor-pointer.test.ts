import { afterEach, beforeEach, expect, it, vi } from "vitest";
// @ts-expect-error Monaco's internal monitor has no declaration; test the pinned dependency patch directly.
import { GlobalPointerMoveMonitor } from "monaco-editor/base/browser/globalPointerMoveMonitor.js";

let source: HTMLElement;
let other: HTMLElement;
let monitor: InstanceType<typeof GlobalPointerMoveMonitor>;
const pointer = (type: string, init: PointerEventInit = {}) =>
  new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
    buttons: 1,
    ...init,
  });
beforeEach(() => {
  source = document.createElement("div");
  other = document.createElement("div");
  document.body.append(source, other);
  source.setPointerCapture = vi.fn();
  source.releasePointerCapture = vi.fn(() =>
    source.dispatchEvent(pointer("lostpointercapture")),
  );
  monitor = new GlobalPointerMoveMonitor();
});
afterEach(() => {
  monitor.dispose();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it.each([
  "pointerup",
  "pointercancel",
  "lostpointercapture",
  "pointermove",
  "pointerdown",
  "blur",
  "pagehide",
  "hidden",
])(
  "ends editor selection/auto-scroll on %s even when the other pane stops propagation",
  (reason) => {
    const move = vi.fn(),
      stop = vi.fn();
    monitor.startMonitoring(source, 1, 1, move, stop);
    source.dispatchEvent(pointer("pointermove"));
    expect(move).toHaveBeenCalledOnce();
    if (reason === "hidden") {
      vi.spyOn(document, "hidden", "get").mockReturnValue(true);
      document.dispatchEvent(new Event("visibilitychange"));
    } else if (reason === "blur" || reason === "pagehide") {
      window.dispatchEvent(new Event(reason));
    } else {
      const target = reason === "lostpointercapture" ? source : other;
      target.addEventListener(reason, (event) => event.stopPropagation());
      target.dispatchEvent(
        pointer(reason, { buttons: reason === "pointermove" ? 0 : 1 }),
      );
    }
    expect(stop).toHaveBeenCalledOnce();
    expect(stop.mock.calls[0][0].type).toBe(
      reason === "hidden" ? "visibilitychange" : reason,
    );
    expect(monitor.isMonitoring()).toBe(false);
    expect(source.releasePointerCapture).toHaveBeenCalledOnce();
    source.dispatchEvent(pointer("pointermove"));
    window.dispatchEvent(new Event("blur"));
    expect(move).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
  },
);

it("ignores other pointers, supports capture failure, and starts a fresh gesture after cancellation", () => {
  source.setPointerCapture = vi.fn(() => {
    throw new DOMException("expired", "NotFoundError");
  });
  const move = vi.fn(),
    stop = vi.fn();
  monitor.startMonitoring(source, 1, 1, move, stop);
  for (const type of [
    "pointercancel",
    "pointerup",
    "pointermove",
    "lostpointercapture",
    "pointerdown",
  ])
    other.dispatchEvent(pointer(type, { pointerId: 2, buttons: 0 }));
  expect(stop).not.toHaveBeenCalled();
  expect(move).not.toHaveBeenCalled();
  other.dispatchEvent(pointer("lostpointercapture"));
  expect(stop).not.toHaveBeenCalled();
  other.dispatchEvent(pointer("pointermove"));
  expect(move).toHaveBeenCalledOnce();
  window.dispatchEvent(new Event("blur"));
  expect(stop).toHaveBeenCalledOnce();
  monitor.startMonitoring(source, 1, 1, move, stop);
  other.dispatchEvent(pointer("pointermove"));
  other.dispatchEvent(pointer("pointerup", { buttons: 0 }));
  expect(move).toHaveBeenCalledTimes(2);
  expect(stop).toHaveBeenCalledTimes(2);
});
