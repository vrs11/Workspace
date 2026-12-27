import { beforeEach, expect, it, vi } from "vitest";
import { listen } from "@tauri-apps/api/event";
import { listenWindow } from "../../src/shared/ipc/windowEvents";

const current = vi.hoisted(() => ({ label: "main" }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ label: current.label }),
}));
beforeEach(() => {
  vi.clearAllMocks();
  current.label = "main";
});

it.each([
  "folder-requested",
  "files-requested",
  "workspace-notice",
  "editor-view-command",
  "workspace-edit-command",
  "workspace-agent-command",
  "workspace-native-file",
  "workspace-native-file-end",
] as const)(
  "binds %s to the current native window and retains listener cleanup",
  async (event) => {
    const stop = vi.fn();
    vi.mocked(listen).mockResolvedValue(stop);
    const handler = vi.fn();
    const unsubscribe = await listenWindow(event, handler);
    expect(listen).toHaveBeenLastCalledWith(event, handler, {
      target: { kind: "WebviewWindow", label: "main" },
    });
    unsubscribe();
    expect(stop).toHaveBeenCalledOnce();
    current.label = "workspace-second";
    await listenWindow(event, handler);
    expect(listen).toHaveBeenLastCalledWith(event, handler, {
      target: { kind: "WebviewWindow", label: "workspace-second" },
    });
  },
);
