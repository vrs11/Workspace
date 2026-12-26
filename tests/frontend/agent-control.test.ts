import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  executeAgentCommand,
  installAgentControl,
} from "../../src/features/agent/control";
import { loadDocument } from "../../src/features/editor/models";
import { useApp, type Tab } from "../../src/shared/state/store";
import { listenWindow } from "../../src/shared/ipc/windowEvents";
vi.mock("../../src/features/editor/models", () => ({ loadDocument: vi.fn() }));
vi.mock("../../src/shared/ipc/windowEvents", () => ({ listenWindow: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const project = { id: "A", root: "/project", name: "Project", trusted: true };
const tab = (id: string): Tab => ({ id, entry: id, title: id, kind: "editor" });
const command = (
  action: "open" | "activate" | "close" | "list" | "reveal",
  extra = {},
) => ({
  action,
  request: "request",
  scope: "A",
  entry: null,
  tabId: null,
  line: null,
  ...extra,
});
beforeEach(() => {
  vi.resetAllMocks();
  useApp.setState({
    project,
    tabs: [tab("one"), tab("two")],
    active: "one",
    docs: {},
    explorerReveal: null,
  });
});
afterEach(() =>
  useApp.setState({
    project: null,
    tabs: [],
    active: null,
    docs: {},
    explorerReveal: null,
  }),
);
it("lists only this window's tabs, activates an existing tab and rejects a missing tab", async () => {
  const close = vi.fn();
  expect(await executeAgentCommand(command("list"), close)).toMatchObject({
    activeTab: "one",
    tabs: [
      { tabId: "one", active: true, dirty: false },
      { tabId: "two", active: false },
    ],
  });
  expect(
    await executeAgentCommand(command("activate", { tabId: "two" }), close),
  ).toEqual({ activated: true, tabId: "two" });
  expect(useApp.getState().active).toBe("two");
  await expect(
    executeAgentCommand(command("activate", { tabId: "missing" }), close),
  ).rejects.toThrow("not open");
  expect(loadDocument).not.toHaveBeenCalled();
});
it("opens and navigates to a line, and detects an intervening project switch", async () => {
  vi.mocked(loadDocument).mockImplementation(async (entry) =>
    useApp.setState({ tabs: [tab(entry)], active: entry }),
  );
  expect(
    await executeAgentCommand(
      command("open", { entry: "file", line: 7 }),
      vi.fn(),
    ),
  ).toEqual({ opened: true, tabId: "file" });
  expect(useApp.getState().navigate).toEqual({ entry: "file", line: 7 });
  vi.mocked(loadDocument).mockImplementation(async () =>
    useApp.setState({ project: { ...project, id: "B" } }),
  );
  await expect(
    executeAgentCommand(command("open", { entry: "other" }), vi.fn()),
  ).rejects.toThrow("no longer owns");
});
it("routes closes through normal handling and retains canceled tabs", async () => {
  const close = vi.fn().mockResolvedValue(false);
  await expect(
    executeAgentCommand(command("close", { entry: "two" }), close),
  ).rejects.toThrow("canceled");
  expect(close).toHaveBeenCalledWith("two");
  expect(useApp.getState().tabs).toHaveLength(2);
  close.mockImplementation(async (id: string) => {
    useApp.setState((s) => ({ tabs: s.tabs.filter((t) => t.id !== id) }));
    return true;
  });
  expect(
    await executeAgentCommand(command("close", { tabId: "two" }), close),
  ).toEqual({ closed: true, tabId: "two" });
});
it("waits for Explorer selection to finish without activating the file, and reports reveal errors", async () => {
  const operation = executeAgentCommand(
    command("reveal", { entry: "nested" }),
    vi.fn(),
  );
  expect(useApp.getState().explorerReveal).toMatchObject({
    scope: "A",
    entry: "nested",
  });
  expect(useApp.getState().active).toBe("one");
  useApp.getState().explorerReveal!.complete!();
  await expect(operation).resolves.toEqual({ revealed: true, entry: "nested" });
  const failed = executeAgentCommand(
    command("reveal", { entry: "gone" }),
    vi.fn(),
  );
  useApp.getState().explorerReveal!.complete!("File moved");
  await expect(failed).rejects.toThrow("File moved");
});
it("rejects other project and untrusted commands before changing state", async () => {
  await expect(
    executeAgentCommand(
      { ...command("activate", { tabId: "two" }), scope: "B" },
      vi.fn(),
    ),
  ).rejects.toThrow("no longer owns");
  useApp.setState({ project: { ...project, trusted: false } });
  await expect(
    executeAgentCommand(command("activate", { tabId: "two" }), vi.fn()),
  ).rejects.toThrow("no longer owns");
  expect(useApp.getState().active).toBe("one");
});
it("claims requests through this window's native IPC before executing events", async () => {
  const stop = vi.fn();
  vi.mocked(listenWindow).mockResolvedValue(stop);
  vi.mocked(invoke).mockRejectedValue(
    new Error("Wrong window or forged request"),
  );
  const cleanup = await installAgentControl(vi.fn());
  const handler = vi.mocked(listenWindow).mock.calls[0][1];
  handler({
    event: "workspace-agent-command",
    id: 1,
    payload: { request: "forged", scope: "A" },
  });
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("agent_claim", {
      request: "forged",
      scope: "A",
    }),
  );
  expect(useApp.getState().active).toBe("one");
  expect(loadDocument).not.toHaveBeenCalled();
  cleanup();
  expect(stop).toHaveBeenCalledOnce();
});
it("executes a claimed request and acknowledges its actual result", async () => {
  vi.mocked(listenWindow).mockResolvedValue(vi.fn());
  vi.mocked(invoke).mockImplementation(async (name) =>
    name === "agent_claim" ? command("activate", { tabId: "two" }) : undefined,
  );
  const cleanup = await installAgentControl(vi.fn());
  const handler = vi.mocked(listenWindow).mock.calls[0][1];
  handler({
    event: "workspace-agent-command",
    id: 1,
    payload: { request: "request", scope: "A" },
  });
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("agent_reply", {
      request: "request",
      scope: "A",
      result: { activated: true, tabId: "two" },
      error: null,
    }),
  );
  expect(useApp.getState().active).toBe("two");
  cleanup();
});
