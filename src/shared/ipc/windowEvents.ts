import {
  listen,
  type EventCallback,
  type UnlistenFn,
} from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

type WindowEvent =
  | "folder-requested"
  | "files-requested"
  | "workspace-notice"
  | "editor-view-command"
  | "workspace-edit-command"
  | "workspace-agent-command"
  | "workspace-native-file"
  | "workspace-native-file-end";

// Global listen() accepts events from every window. Match the native bridge's
// explicit WebviewWindow target for project actions, drag sessions and notices.
export function listenWindow<T>(
  event: WindowEvent,
  handler: EventCallback<T>,
): Promise<UnlistenFn> {
  return listen(event, handler, {
    target: { kind: "WebviewWindow", label: getCurrentWebviewWindow().label },
  });
}
