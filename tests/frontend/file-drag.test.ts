import { afterEach, expect, it, vi } from "vitest";
import {
  armFileDrag,
  installFileDrops,
  nativeFileTarget,
  startFileDrag,
  type NativeFileEvent,
} from "../../src/features/explorer/fileDrag";
import { listen } from "@tauri-apps/api/event";
import { rpc } from "../../src/shared/ipc/client";
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ label: "main" }),
}));
vi.mock("../../src/shared/ipc/client", () => ({ rpc: vi.fn() }));
afterEach(() => vi.restoreAllMocks());
it("uses normalized client coordinates for OS drop hit testing", () => {
  const target = document.createElement("div");
  const hit = vi.fn().mockReturnValue(target);
  vi.stubGlobal("devicePixelRatio", 2);
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: hit,
  });
  expect(nativeFileTarget({ x: 50, y: 75 } as NativeFileEvent)).toBe(target);
  expect(hit).toHaveBeenCalledWith(50, 75);
  vi.unstubAllGlobals();
});
it("routes editor drops and retains a multi-file selection until native drag end", async () => {
  const callbacks = new Map<string, (event: { payload: unknown }) => void>();
  const unlisten = vi.fn();
  vi.mocked(listen).mockImplementation(async (name, handler) => {
    callbacks.set(name, handler as (event: { payload: unknown }) => void);
    return unlisten;
  });
  const target = document.createElement("div");
  target.className = "editor-area";
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => target,
  });
  vi.mocked(rpc).mockResolvedValue({ type: "ok" });
  const open = vi.fn();
  const stop = await installFileDrops(open);
  const entries = ["a", "b"].map((id) => ({
    id,
    name: id,
    path: id,
    kind: "file",
  }));
  await startFileDrag("project", entries);
  expect(rpc).toHaveBeenCalledWith({
    type: "startFileDrag",
    scope: "project",
    entries: ["a", "b"],
    gesture: expect.any(String),
  });
  callbacks.get("workspace-native-file")!({
    payload: { phase: "drop", x: 10, y: 20, offer: "os-offer", folder: null },
  });
  callbacks.get("workspace-native-file-end")!({ payload: null });
  expect(open).toHaveBeenCalledWith(
    expect.objectContaining({ drag: { scope: "project", entries } }),
  );
  callbacks.get("workspace-native-file")!({
    payload: {
      phase: "drop",
      x: 10,
      y: 20,
      offer: "external-offer",
      folder: null,
    },
  });
  expect(open).toHaveBeenLastCalledWith(
    expect.objectContaining({ drag: null, offer: "external-offer" }),
  );
  stop();
  expect(unlisten).toHaveBeenCalledTimes(2);
});
it("starts only held pointer gestures and cleans up cancelled drags", () => {
  const event = (values: object) =>
    Object.assign(new Event("pointermove", { cancelable: true }), {
      pointerId: 1,
      buttons: 1,
      clientX: 0,
      clientY: 0,
      ...values,
    });
  const initial = {
    pointerId: 1,
    button: 0,
    pointerType: "mouse",
    clientX: 0,
    clientY: 0,
  } as PointerEvent;
  const start = vi.fn();
  const clear = armFileDrag(initial, start);
  window.dispatchEvent(event({ clientX: 4 }));
  expect(start).not.toHaveBeenCalled();
  window.dispatchEvent(event({ clientX: 8 }));
  expect(start).toHaveBeenCalledTimes(1);
  window.dispatchEvent(event({ clientX: 12 }));
  expect(start).toHaveBeenCalledTimes(1);
  clear();
  armFileDrag(initial, start);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  window.dispatchEvent(event({ clientX: 8 }));
  expect(start).toHaveBeenCalledTimes(1);
  armFileDrag(initial, start);
  window.dispatchEvent(event({ buttons: 0 }));
  window.dispatchEvent(event({ clientX: 8 }));
  expect(start).toHaveBeenCalledTimes(1);
});

it("routes native terminal drops with the frozen Explorer selection before drag-end clears it", async () => {
  const callbacks = new Map<string, (event: { payload: unknown }) => void>();
  vi.mocked(listen).mockImplementation(async (name, handler) => {
    callbacks.set(name, handler as (event: { payload: unknown }) => void);
    return () => {};
  });
  const host = document.createElement("div"),
    target = document.createElement("span");
  host.className = "terminal-emulator";
  host.append(target);
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => target,
  });
  vi.mocked(rpc).mockResolvedValue({ type: "ok" });
  const open = vi.fn(),
    drop = vi.fn();
  window.addEventListener("workspace-file-drop", drop);
  const stop = await installFileDrops(open);
  try {
    const entries = ["a", "b"].map((id) => ({
      id,
      name: id,
      path: id,
      kind: "file",
    }));
    await startFileDrag("project", entries);
    callbacks.get("workspace-native-file")!({
      payload: { phase: "drop", x: 10, y: 20, offer: "os-offer", folder: null },
    });
    callbacks.get("workspace-native-file-end")!({ payload: null });
    expect(open).not.toHaveBeenCalled();
    expect(drop).toHaveBeenCalledOnce();
    expect((drop.mock.calls[0][0] as CustomEvent).detail).toEqual({
      target,
      drag: { scope: "project", entries },
      offer: "os-offer",
      folder: null,
    });
  } finally {
    stop();
    window.removeEventListener("workspace-file-drop", drop);
  }
});

it.each(["hidden", "lostpointercapture"])(
  "disarms pending file drags on %s",
  (reason) => {
    const initial = new PointerEvent("pointerdown", {
      pointerId: 1,
      button: 0,
      pointerType: "mouse",
    });
    const start = vi.fn();
    const clear = armFileDrag(initial, start);
    try {
      if (reason === "hidden") {
        vi.spyOn(document, "hidden", "get").mockReturnValue(true);
        document.dispatchEvent(new Event("visibilitychange"));
      } else {
        window.dispatchEvent(new PointerEvent(reason, { pointerId: 1 }));
      }
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          pointerId: 1,
          buttons: 1,
          clientX: 30,
        }),
      );
      expect(start).not.toHaveBeenCalled();
    } finally {
      clear();
    }
  },
);

it("Escape cancels a queued file drag, clears hover and ignores its late drop and failure", async () => {
  const callbacks = new Map<string, (event: { payload: unknown }) => void>();
  vi.mocked(listen).mockImplementation(async (name, handler) => {
    callbacks.set(name, handler as (event: { payload: unknown }) => void);
    return () => {};
  });
  const target = document.createElement("div");
  target.className = "editor-area";
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => target,
  });
  let reject!: (error: Error) => void;
  vi.mocked(rpc).mockImplementation((request) =>
    request.type === "startFileDrag"
      ? new Promise((_, no) => {
          reject = no;
        })
      : Promise.resolve({ type: "ok" }),
  );
  const open = vi.fn(),
    hover = vi.fn();
  window.addEventListener("workspace-file-hover", hover);
  const stop = await installFileDrops(open);
  try {
    const operation = startFileDrag("project", [
      { id: "one", name: "one", path: "one", kind: "file" },
    ]);
    const start = vi.mocked(rpc).mock.calls.at(-1)![0];
    callbacks.get("workspace-native-file")!({
      payload: { phase: "over", x: 1, y: 1, offer: null, folder: null },
    });
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      cancelable: true,
    });
    window.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(rpc).toHaveBeenLastCalledWith({
      type: "cancelFileDrag",
      scope: "project",
      gesture: "gesture" in start ? start.gesture : undefined,
    });
    expect(
      (hover.mock.calls.at(-1)![0] as CustomEvent).detail.target,
    ).toBeNull();
    callbacks.get("workspace-native-file")!({
      payload: { phase: "drop", x: 1, y: 1, offer: "stale", folder: null },
    });
    expect(open).not.toHaveBeenCalled();
    reject(new Error("Canceled native launch"));
    await expect(operation).resolves.toBeUndefined();
    callbacks.get("workspace-native-file")!({
      payload: { phase: "enter", x: 1, y: 1, offer: null, folder: null },
    });
    callbacks.get("workspace-native-file")!({
      payload: { phase: "drop", x: 1, y: 1, offer: "fresh", folder: null },
    });
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ offer: "fresh", drag: null }),
    );
  } finally {
    stop();
    window.removeEventListener("workspace-file-hover", hover);
  }
});

it("a canceled drag's late end cannot clear a newer file selection", async () => {
  const callbacks = new Map<string, (event: { payload: unknown }) => void>();
  vi.mocked(listen).mockImplementation(async (name, handler) => {
    callbacks.set(name, handler as (event: { payload: unknown }) => void);
    return () => {};
  });
  vi.mocked(rpc).mockResolvedValue({ type: "ok" });
  const target = document.createElement("div");
  target.className = "editor-area";
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => target,
  });
  const open = vi.fn(),
    stop = await installFileDrops(open);
  try {
    await startFileDrag("project", [
      { id: "old", name: "old", path: "old", kind: "file" },
    ]);
    const old = vi.mocked(rpc).mock.calls.at(-1)![0];
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    const entries = [{ id: "new", name: "new", path: "new", kind: "file" }];
    await startFileDrag("project", entries);
    callbacks.get("workspace-native-file-end")!({
      payload: { gesture: "gesture" in old ? old.gesture : undefined },
    });
    callbacks.get("workspace-native-file")!({
      payload: { phase: "drop", x: 1, y: 1, offer: "new", folder: null },
    });
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ drag: { scope: "project", entries } }),
    );
  } finally {
    stop();
  }
});
it("reports a real native start failure even if its end callback arrives before the RPC rejects", async () => {
  const callbacks = new Map<string, (event: { payload: unknown }) => void>();
  vi.mocked(listen).mockImplementation(async (name, handler) => {
    callbacks.set(name, handler as (event: { payload: unknown }) => void);
    return () => {};
  });
  let reject!: (error: Error) => void;
  vi.mocked(rpc).mockImplementation(
    () =>
      new Promise((_, no) => {
        reject = no;
      }),
  );
  const stop = await installFileDrops(vi.fn());
  try {
    const operation = startFileDrag("project", [
      { id: "file", name: "file", path: "file", kind: "file" },
    ]);
    const request = vi.mocked(rpc).mock.calls.at(-1)![0];
    callbacks.get("workspace-native-file-end")!({
      payload: { gesture: "gesture" in request ? request.gesture : undefined },
    });
    reject(new Error("Native drag unavailable"));
    await expect(operation).rejects.toThrow("Native drag unavailable");
  } finally {
    stop();
  }
});
