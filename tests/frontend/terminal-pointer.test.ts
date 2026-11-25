import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installTerminalPointerRecovery } from "../../src/features/terminal/pointer";

let host: HTMLElement;
let other: HTMLElement;
let dispose: () => void;
let dragging = false;
let moves = 0;
let ups: MouseEvent[];
const pointer = (type: string, init: PointerEventInit = {}) =>
  new PointerEvent(type, {
    bubbles: true,
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
    buttons: 1,
    ...init,
  });
const move = (event: MouseEvent) => {
  if (dragging) {
    moves++;
    event.stopImmediatePropagation();
  }
};
const up = (event: MouseEvent) => {
  if (dragging) ups.push(event);
  dragging = false;
};
function begin() {
  host.dispatchEvent(pointer("pointerdown"));
  host.dispatchEvent(
    new MouseEvent("mousedown", { bubbles: true, buttons: 1, altKey: true }),
  );
}
beforeEach(() => {
  host = document.createElement("div");
  other = document.createElement("div");
  document.body.append(host, other);
  dispose = installTerminalPointerRecovery(host);
  dragging = false;
  moves = 0;
  ups = [];
  host.addEventListener("mousedown", () => (dragging = true));
  // Match xterm's document listeners, including its unconditional move handler.
  document.addEventListener("mousemove", move);
  document.addEventListener("mouseup", up);
});
afterEach(() => {
  dispose();
  document.removeEventListener("mousemove", move);
  document.removeEventListener("mouseup", up);
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it.each([
  "blur",
  "pagehide",
  "pointercancel",
  "lostpointercapture",
  "hidden",
  "Escape",
  "pointermove",
  "mousemove",
  "new-press",
  "dispose",
])(
  "stops a terminal mouse session on %s before a hover can select/scroll",
  (reason) => {
    begin();
    other.dispatchEvent(
      new MouseEvent("mousemove", { bubbles: true, buttons: 1 }),
    );
    expect(moves).toBe(1);
    if (reason === "hidden") {
      vi.spyOn(document, "hidden", "get").mockReturnValue(true);
      document.dispatchEvent(new Event("visibilitychange"));
    } else if (reason === "Escape") {
      other.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }),
      );
    } else if (reason === "dispose") dispose();
    else if (reason === "new-press") {
      other.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, buttons: 1 }),
      );
    } else if (reason === "blur" || reason === "pagehide") {
      window.dispatchEvent(new Event(reason));
    } else {
      (reason === "lostpointercapture" ? host : other).dispatchEvent(
        pointer(reason, { buttons: reason.endsWith("move") ? 0 : 1 }),
      );
    }
    expect(dragging).toBe(false);
    expect(ups).toHaveLength(1);
    expect(ups[0].altKey).toBe(false);
    other.dispatchEvent(
      new MouseEvent("mousemove", { bubbles: true, buttons: 0 }),
    );
    expect(moves).toBe(1);
    window.dispatchEvent(new Event("blur"));
    expect(ups).toHaveLength(1);
  },
);

it.each([false, true])(
  "finishes a release in another pane even if mouseup is consumed (%s)",
  async (consume) => {
    begin();
    other.dispatchEvent(pointer("pointerup", { buttons: 0 }));
    if (consume)
      other.addEventListener("mouseup", (event) => event.stopPropagation());
    other.dispatchEvent(
      new MouseEvent("mouseup", { bubbles: true, buttons: 0 }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(dragging).toBe(false);
    expect(ups).toHaveLength(1);
  },
);

it("waits past pointerup microtasks for the browser's real compatibility mouseup", async () => {
  begin();
  other.dispatchEvent(pointer("pointerup", { buttons: 0, shiftKey: true }));
  await Promise.resolve();
  expect(dragging).toBe(true);
  expect(ups).toHaveLength(0);
  other.dispatchEvent(
    new MouseEvent("mouseup", {
      bubbles: true,
      buttons: 0,
      shiftKey: true,
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(ups).toHaveLength(1);
  expect(ups[0].shiftKey).toBe(true);
});

it("ignores hover and foreign pointers, then permits another selection", () => {
  other.dispatchEvent(pointer("pointermove", { buttons: 0 }));
  expect(ups).toHaveLength(0);
  begin();
  other.dispatchEvent(pointer("pointercancel", { pointerId: 2 }));
  other.dispatchEvent(pointer("pointermove", { pointerId: 2, buttons: 0 }));
  other.dispatchEvent(pointer("lostpointercapture"));
  document.dispatchEvent(new Event("visibilitychange"));
  expect(dragging).toBe(true);
  expect(ups).toHaveLength(0);
  window.dispatchEvent(new Event("blur"));
  expect(ups).toHaveLength(1);
  begin();
  other.dispatchEvent(
    new MouseEvent("mousemove", { bubbles: true, buttons: 1 }),
  );
  expect(moves).toBe(1);
  other.dispatchEvent(
    new MouseEvent("mousemove", { bubbles: true, buttons: 2 }),
  );
  expect(dragging).toBe(false);
  expect(moves).toBe(1);
});

it("ends captured scrollbar gestures even when pointerdown suppresses mousedown", () => {
  const release = vi.fn();
  host.addEventListener("pointerup", release);
  host.dispatchEvent(pointer("pointerdown"));
  window.dispatchEvent(new Event("blur"));
  expect(release).toHaveBeenCalledOnce();
  expect(release.mock.calls[0][0].pointerId).toBe(1);
  expect(ups).toHaveLength(0);
  host.dispatchEvent(pointer("pointerdown"));
  other.dispatchEvent(pointer("pointercancel"));
  expect(release).toHaveBeenCalledTimes(2);
});
