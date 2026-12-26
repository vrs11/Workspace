import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  Entry,
  Settings,
  TerminalInfo,
} from "../../src/generated/protocol";
import type { FileDrop } from "../../src/features/explorer/fileDrag";
import { installTerminalFileDrops } from "../../src/features/terminal/fileDrop";
import { createRenderer } from "../../src/features/terminal/emulator";
import {
  installFileDrops,
  startFileDrag,
} from "../../src/features/explorer/fileDrag";
import { listen } from "@tauri-apps/api/event";
import { call, rpc } from "../../src/shared/ipc/client";
import { useApp } from "../../src/shared/state/store";

vi.mock("../../src/shared/ipc/client", async (original) => ({
  ...(await original<object>()),
  call: vi.fn(),
  rpc: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ label: "main" }),
}));
const engine = vi.hoisted(() => ({ paste: vi.fn(), focus: vi.fn() }));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options = {};
    textarea = document.createElement("textarea");
    modes = { mouseTrackingMode: "none" };
    clearSelection() {}
    parser = { registerOscHandler: () => ({ dispose() {} }) };
    onData = () => ({ dispose() {} });
    onKey = () => ({ dispose() {} });
    onBinary = () => ({ dispose() {} });
    onSelectionChange = () => ({ dispose() {} });
    getSelection = () => "";
    loadAddon() {}
    open() {}
    attachCustomKeyEventHandler() {}
    dispose() {}
    paste = engine.paste;
    focus = engine.focus;
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class {} }));
vi.mock("@xterm/addon-search", () => ({ SearchAddon: class {} }));
vi.mock("../../src/features/terminal/graphics", () => ({
  terminalGraphics: () => ({ fit() {}, dispose() {} }),
}));

const stops: (() => void)[] = [];
const entries: Entry[] = ["a", "b"].map((id) => ({
  id,
  name: id,
  path: "display/" + id,
  kind: "file",
}));
function fixture() {
  const surface = document.createElement("div");
  surface.className = "terminal-surface";
  const host = document.createElement("div"),
    target = document.createElement("span");
  host.append(target);
  surface.append(host);
  document.body.append(surface);
  const paste = vi.fn().mockResolvedValue(undefined),
    acceptsInput = vi.fn(() => true);
  const stop = installTerminalFileDrops(host, "p", paste, acceptsInput);
  stops.push(stop);
  return { host, target, surface, paste, acceptsInput, stop };
}
function send(
  target: Element | null,
  selection = entries,
  patch: Partial<FileDrop> = {},
  name = "workspace-file-drop",
) {
  window.dispatchEvent(
    new CustomEvent<FileDrop>(name, {
      detail: {
        target,
        drag: { scope: "p", entries: selection },
        offer: null,
        folder: "/untrusted-display-parent",
        ...patch,
      },
    }),
  );
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const flush = async () => {
  for (let n = 0; n < 12; n++) await Promise.resolve();
};
beforeEach(() => {
  vi.clearAllMocks();
  useApp.setState({
    project: { id: "p", root: "/project", name: "fixture", trusted: true },
    notice: "",
  });
  vi.mocked(call).mockImplementation(async (request) => {
    if (request.type === "filePath")
      return {
        type: "text",
        text:
          request.entry === "a"
            ? "/native root/é a.txt"
            : "/native root/sub/b.txt",
      } as never;
    throw Error("Unexpected call: " + request.type);
  });
});
afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("inserts one native absolute path without altering the clipboard, moving a file or adding Enter", async () => {
  const f = fixture();
  send(f.target, entries.slice(0, 1));
  await vi.waitFor(() =>
    expect(f.paste).toHaveBeenCalledExactlyOnceWith("/native root/é a.txt"),
  );
  expect(call).toHaveBeenCalledExactlyOnceWith(
    { type: "filePath", scope: "p", entry: "a", kind: "absolute" },
    "text",
  );
  expect(rpc).not.toHaveBeenCalled();
});

it("pastes a comma-separated multi-selection in selection order despite out-of-order path responses", async () => {
  const f = fixture(),
    first = deferred<{ type: "text"; text: string }>();
  vi.mocked(call).mockImplementation(async (request) =>
    request.type === "filePath" && request.entry === "a"
      ? (first.promise as never)
      : ({ type: "text", text: "C:\\Project Files\\b.txt" } as never),
  );
  send(f.target);
  await flush();
  expect(f.paste).not.toHaveBeenCalled();
  first.resolve({ type: "text", text: "C:\\Project Files\\a.txt" });
  await vi.waitFor(() =>
    expect(f.paste).toHaveBeenCalledExactlyOnceWith(
      "C:\\Project Files\\a.txt, C:\\Project Files\\b.txt",
    ),
  );
});

it("targets only the terminal split under the drop and clears its hover feedback", async () => {
  const a = fixture(),
    b = fixture();
  send(b.target, entries, {}, "workspace-file-hover");
  expect(b.host.classList.contains("drop-target")).toBe(true);
  expect(a.host.classList.contains("drop-target")).toBe(false);
  send(b.target);
  await vi.waitFor(() => expect(b.paste).toHaveBeenCalledOnce());
  expect(a.paste).not.toHaveBeenCalled();
  expect(b.host.classList.contains("drop-target")).toBe(false);
  send(b.target, entries, {}, "workspace-file-hover");
  send(null, entries, {}, "workspace-file-hover");
  expect(b.host.classList.contains("drop-target")).toBe(false);
});

it("ignores missing offers, other project scopes, empty selections, unrelated targets and inactive sessions", async () => {
  const f = fixture();
  send(f.target, [], { drag: null });
  send(f.target, entries, { drag: { scope: "other", entries } });
  send(f.target, []);
  send(document.body);
  f.acceptsInput.mockReturnValue(false);
  send(f.target);
  await flush();
  expect(call).not.toHaveBeenCalled();
  expect(f.paste).not.toHaveBeenCalled();
});

it("pastes the OS offer after native drag-end clears the selection, including terminal padding inside an editor dock", async () => {
  const f = fixture();
  const editor = document.createElement("div");
  editor.className = "editor-area";
  f.surface.replaceWith(editor);
  editor.append(f.surface);
  const callbacks = new Map<string, (event: { payload: unknown }) => void>();
  vi.mocked(listen).mockImplementation(async (name, callback) => {
    callbacks.set(name, callback as (event: { payload: unknown }) => void);
    return () => {};
  });
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => f.surface,
  });
  vi.mocked(call).mockResolvedValue({
    type: "text",
    text: "/native/a.txt, /native/b.txt",
  });
  const open = vi.fn(),
    stop = await installFileDrops(open);
  stops.push(stop);
  await startFileDrag("p", entries);
  callbacks.get("workspace-native-file-end")!({ payload: null });
  callbacks.get("workspace-native-file")!({
    payload: {
      phase: "drop",
      x: 50,
      y: 75,
      offer: "real-window-offer",
      folder: null,
    },
  });
  await vi.waitFor(() =>
    expect(f.paste).toHaveBeenCalledExactlyOnceWith(
      "/native/a.txt, /native/b.txt",
    ),
  );
  expect(call).toHaveBeenCalledExactlyOnceWith(
    { type: "droppedFilePaths", scope: "p", offer: "real-window-offer" },
    "text",
  );
  expect(open).not.toHaveBeenCalled();
});

it.each(["project switch", "close", "hide"])(
  "discards late paths after %s",
  async (reason) => {
    const f = fixture(),
      ready = deferred<{ type: "text"; text: string }>();
    vi.mocked(call).mockReturnValue(ready.promise as never);
    send(f.target);
    await vi.waitFor(() => expect(call).toHaveBeenCalled());
    if (reason === "project switch")
      useApp.setState({
        project: { ...useApp.getState().project!, id: "next" },
      });
    if (reason === "close") f.stop();
    if (reason === "hide") f.acceptsInput.mockReturnValue(false);
    ready.resolve({ type: "text", text: "/old/file" });
    await flush();
    expect(f.paste).not.toHaveBeenCalled();
    expect(useApp.getState().notice).toBe("");
  },
);

it("serializes consecutive drops and keeps the queue usable after a failed path read", async () => {
  const f = fixture(),
    ready = deferred<{ type: "text"; text: string }>();
  vi.mocked(call)
    .mockReturnValueOnce(ready.promise as never)
    .mockRejectedValueOnce(new Error("File moved"));
  send(f.target, entries.slice(0, 1));
  send(f.target, entries.slice(1));
  send(f.target, entries.slice(0, 1));
  await flush();
  expect(call).toHaveBeenCalledTimes(1);
  ready.resolve({ type: "text", text: "/first.txt" });
  await vi.waitFor(() => expect(f.paste).toHaveBeenCalledTimes(2));
  expect(f.paste.mock.calls).toEqual([
    ["/first.txt"],
    ["/native root/é a.txt"],
  ]);
  expect(useApp.getState().notice).toContain("File moved");
});

it("rejects oversized selections before reading paths and never partially pastes a failed selection", async () => {
  const f = fixture();
  send(
    f.target,
    Array.from({ length: 101 }, () => entries[0]),
  );
  await vi.waitFor(() => expect(useApp.getState().notice).toContain("100"));
  expect(call).not.toHaveBeenCalled();
  vi.mocked(call).mockRejectedValueOnce(new Error("Cannot resolve file"));
  send(f.target);
  await vi.waitFor(() =>
    expect(useApp.getState().notice).toContain("Cannot resolve file"),
  );
  expect(f.paste).not.toHaveBeenCalled();
});

it.each(["/a\ncommand", "/a\rcommand", "/a\u001b[31m"])(
  "does not turn control characters in a filename into terminal input: %j",
  async (path) => {
    const f = fixture();
    vi.mocked(call).mockResolvedValue({ type: "text", text: path });
    send(f.target);
    await vi.waitFor(() =>
      expect(useApp.getState().notice).toContain("control characters"),
    );
    expect(f.paste).not.toHaveBeenCalled();
  },
);

it("wires native file drops through the renderer's normal xterm paste and removes listeners on disposal", async () => {
  const info = {
    id: "pty",
    scope: "p",
    exited: false,
    error: null,
  } as TerminalInfo;
  const original = vi.mocked(call).getMockImplementation()!;
  vi.mocked(call).mockImplementation(async (request, type) =>
    request.type === "terminalRead"
      ? ({
          type: "terminalData",
          chunk: { info, data: [], done: true },
        } as never)
      : original(request, type),
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const renderer = await createRenderer(
    info,
    {
      terminalFontSize: 14,
      terminalScrollback: 100,
      theme: "dark",
    } as Settings,
    () => false,
    "attachment",
  );
  stops.push(renderer.dispose);
  const surface = document.createElement("div");
  surface.className = "terminal-surface";
  document.body.append(surface);
  surface.append(renderer.host);
  vi.spyOn(renderer.host, "getClientRects").mockReturnValue([
    new DOMRect(),
  ] as unknown as DOMRectList);
  // Renderers initialize before the pane mounts their hosts. Padding must still
  // resolve to the correct surface after that later mount/reparenting.
  send(surface);
  await vi.waitFor(() =>
    expect(engine.paste).toHaveBeenCalledExactlyOnceWith(
      "/native root/é a.txt, /native root/sub/b.txt",
    ),
  );
  expect(engine.focus).toHaveBeenCalled();
  stops.pop();
  renderer.dispose();
  engine.paste.mockClear();
  send(renderer.host);
  await flush();
  expect(engine.paste).not.toHaveBeenCalled();
});
