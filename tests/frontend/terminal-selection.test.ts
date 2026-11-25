import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installTerminalSelection } from "../../src/features/terminal/selection";
import { installTerminalPointerRecovery } from "../../src/features/terminal/pointer";
import { selectedFileQuery } from "../../src/shared/selection";
import type { Terminal } from "@xterm/xterm";

const stops: (() => void)[] = [];
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  stops
    .splice(0)
    .reverse()
    .forEach((stop) => stop());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
function fixture(platform = "MacIntel", tracking = "any") {
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  document.body.innerHTML =
    '<div class="terminal-emulator"><div class="xterm"><div class="xterm-screen"></div><textarea></textarea></div></div><button>Other pane</button>';
  const host = document.querySelector<HTMLElement>(".terminal-emulator")!;
  const screen = host.querySelector<HTMLElement>(".xterm-screen")!;
  const input = host.querySelector("textarea")!;
  input.focus();
  let selection = "";
  const term = {
    getSelection: () => selection,
    clearSelection: vi.fn(() => {
      selection = "";
    }),
    modes: { mouseTrackingMode: tracking },
    options: {
      macOptionClickForcesSelection: false,
      altClickMovesCursor: true,
    },
  } as unknown as Terminal;
  const open = vi.fn();
  const stop = installTerminalSelection(host, term, open);
  stops.push(stop);
  const send = (type: string, init: MouseEventInit = {}) => {
    const event = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      detail: 1,
      button: 0,
      shiftKey: true,
      buttons: type === "mouseup" ? 0 : 1,
      ...init,
    });
    screen.dispatchEvent(event);
    return event;
  };
  return {
    host,
    screen,
    input,
    term,
    open,
    stop,
    send,
    select: (text: string) => {
      selection = text;
    },
  };
}
it("reads the live native selection for Double Shift without a cached query", () => {
  const f = fixture();
  f.select("src/日本語-file.ts");
  expect(selectedFileQuery()).toBe("src/日本語-file.ts");
  f.select("changed.ts");
  expect(selectedFileQuery()).toBe("changed.ts");
  f.select("");
  expect(selectedFileQuery()).toBe("");
  document.querySelector("button")!.focus();
  f.select("inactive.ts");
  expect(selectedFileQuery()).toBe("");
  f.input.focus();
  f.stop();
  expect(selectedFileQuery()).toBe("");
});
it.each([
  ["MacIntel", "any", true, false],
  ["Linux x86_64", "any", false, true],
  ["MacIntel", "none", false, false],
  ["Linux x86_64", "none", false, false],
] as const)(
  "routes only Shift selection on %s with tracking %s through xterm",
  async (platform, tracking, altKey, shiftKey) => {
    const f = fixture(platform, tracking);
    const received: MouseEvent[] = [];
    f.host.addEventListener("mousedown", (event) => received.push(event));
    const original = f.send("mousedown", {
      detail: 2,
      clientX: 123,
      clientY: 45,
      screenX: 223,
      screenY: 145,
    });
    expect(original.defaultPrevented).toBe(true);
    expect(received).toHaveLength(1);
    expect(received[0]).not.toBe(original);
    expect(received[0]).toMatchObject({
      detail: 2,
      clientX: 123,
      clientY: 45,
      screenX: 223,
      screenY: 145,
      button: 0,
      buttons: 1,
      altKey,
      shiftKey,
    });
    expect(f.term.options.altClickMovesCursor).toBe(false);
    expect(f.host.dataset.terminalSelecting).toBe("true");
    f.send("mouseup");
    await vi.runOnlyPendingTimersAsync();
    expect(f.open).not.toHaveBeenCalled();
    expect(f.term.options.altClickMovesCursor).toBe(true);
    expect(f.term.options.macOptionClickForcesSelection).toBe(false);
    expect(f.host.dataset.terminalSelecting).toBeUndefined();
  },
);
it.each([
  "plain",
  "shell",
  "right-click",
  "outside-screen",
  "ctrl",
  "alt",
  "meta",
])(
  "leaves the original %s gesture untouched and never opens the picker",
  async (mode) => {
    const f = fixture("MacIntel", mode === "shell" ? "none" : "any");
    f.select("old.ts");
    const received = vi.fn();
    f.host.addEventListener("mousedown", received);
    const event = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
      buttons: 1,
      detail: 1,
      shiftKey: !["plain", "shell"].includes(mode),
      button: mode === "right-click" ? 2 : 0,
      ctrlKey: mode === "ctrl",
      altKey: mode === "alt",
      metaKey: mode === "meta",
    });
    (mode === "outside-screen" ? f.input : f.screen).dispatchEvent(event);
    expect(received).toHaveBeenCalledExactlyOnceWith(event);
    expect(event.defaultPrevented).toBe(false);
    expect(f.term.clearSelection).not.toHaveBeenCalled();
    f.send("mouseup");
    await vi.runOnlyPendingTimersAsync();
    expect(f.open).not.toHaveBeenCalled();
    expect(f.term.options.altClickMovesCursor).toBe(true);
  },
);
it("opens once with xterm's final selection after mouseup, before picker focus", async () => {
  const f = fixture();
  f.select("previous selection");
  f.send("mousedown");
  expect(selectedFileQuery()).toBe("");
  f.select("in progress");
  const finalize = () => f.select("src/日本語-file.ts\nsecond line");
  document.addEventListener("mouseup", finalize, { once: true });
  f.send("mouseup");
  expect(f.open).not.toHaveBeenCalled();
  f.open.mockImplementation(() => document.querySelector("button")!.focus());
  await vi.runOnlyPendingTimersAsync();
  expect(f.open).toHaveBeenCalledExactlyOnceWith("src/日本語-file.ts");
  expect(selectedFileQuery()).toBe("");
  f.send("mouseup");
  await vi.runOnlyPendingTimersAsync();
  expect(f.open).toHaveBeenCalledOnce();
});
it("opens after a valid mouse release even when Shift is released immediately afterwards", async () => {
  const f = fixture();
  f.send("mousedown");
  f.select("selected.ts");
  f.send("mouseup");
  f.input.dispatchEvent(
    new KeyboardEvent("keyup", { key: "Shift", bubbles: true }),
  );
  await vi.runOnlyPendingTimersAsync();
  expect(f.open).toHaveBeenCalledExactlyOnceWith("selected.ts");
});
it("does not reuse an old selection for an empty click or whitespace drag", async () => {
  const f = fixture();
  f.select("old.ts");
  f.send("mousedown");
  f.send("mouseup");
  await vi.runOnlyPendingTimersAsync();
  expect(f.open).not.toHaveBeenCalled();
  f.send("mousedown");
  f.select(" \n  ");
  f.send("mouseup");
  await vi.runOnlyPendingTimersAsync();
  expect(f.open).not.toHaveBeenCalled();
});
it.each([
  "blur",
  "pagehide",
  "hidden",
  "dispose",
  "Escape",
  "shift-up",
  "unshifted-up",
  "pointercancel",
  "lostpointercapture",
  "new-press",
  "hover",
])(
  "cancels %s without opening, even after recovery sends mouseup",
  async (reason) => {
    const f = fixture();
    stops.push(installTerminalPointerRecovery(f.host));
    f.send("mousedown");
    f.select("cancelled.ts");
    if (reason === "dispose") f.stop();
    else if (reason === "hidden") {
      vi.spyOn(document, "hidden", "get").mockReturnValue(true);
      document.dispatchEvent(new Event("visibilitychange"));
    } else if (reason === "Escape" || reason === "shift-up") {
      f.input.dispatchEvent(
        new KeyboardEvent(reason === "Escape" ? "keydown" : "keyup", {
          key: reason === "Escape" ? "Escape" : "Shift",
          bubbles: true,
        }),
      );
    } else if (reason === "unshifted-up")
      f.send("mouseup", { shiftKey: false });
    else if (reason === "new-press")
      document
        .querySelector("button")!
        .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    else if (reason === "hover") f.send("mousemove", { buttons: 0 });
    else window.dispatchEvent(new Event(reason));
    f.send("mouseup");
    await vi.runOnlyPendingTimersAsync();
    expect(f.open).not.toHaveBeenCalled();
    expect(f.term.options.altClickMovesCursor).toBe(true);
    expect(f.term.options.macOptionClickForcesSelection).toBe(false);
  },
);
it("invalidates a deferred release when a new gesture starts in the same task", async () => {
  const f = fixture();
  f.send("mousedown");
  f.select("previous.ts");
  f.send("mouseup");
  f.send("mousedown");
  f.select("current.ts");
  await vi.runOnlyPendingTimersAsync();
  expect(f.open).not.toHaveBeenCalled();
  expect(f.term.options.macOptionClickForcesSelection).toBe(true);
  f.send("mouseup");
  await vi.runOnlyPendingTimersAsync();
  expect(f.open).toHaveBeenCalledExactlyOnceWith("current.ts");
  expect(f.term.options.macOptionClickForcesSelection).toBe(false);
});
it("cooperates with pointer recovery and cancels before its synthetic release", async () => {
  const f = fixture();
  stops.push(installTerminalPointerRecovery(f.host));
  const down = vi.fn(),
    up = vi.fn();
  f.screen.addEventListener("mousedown", down);
  document.addEventListener("mouseup", up);
  stops.push(() => document.removeEventListener("mouseup", up));
  f.screen.dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      buttons: 1,
    }),
  );
  f.send("mousedown");
  f.select("cancelled.ts");
  expect(down).toHaveBeenCalledOnce();
  expect(up).not.toHaveBeenCalled();
  window.dispatchEvent(new Event("blur"));
  await vi.runOnlyPendingTimersAsync();
  expect(up).toHaveBeenCalledOnce();
  expect(f.open).not.toHaveBeenCalled();
});
