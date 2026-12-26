import { invoke } from "@tauri-apps/api/core";
import { listenWindow } from "../../shared/ipc/windowEvents";
import { useApp } from "../../shared/state/store";
import { errorText } from "../../shared/errors";
import { loadDocument } from "../editor/models";
import { tabEntry } from "../../shared/fileTargets";

type AgentCommand = {
  request: string;
  scope: string;
  action: "open" | "activate" | "close" | "reveal" | "list";
  entry: string | null;
  tabId: string | null;
  line: number | null;
};
export async function executeAgentCommand(
  command: AgentCommand,
  closeTab: (id: string) => Promise<boolean>,
): Promise<Record<string, unknown>> {
  const current = () => {
    const state = useApp.getState();
    if (state.project?.id !== command.scope || !state.project.trusted)
      throw new Error("This terminal no longer owns a trusted project");
    return state;
  };
  const state = current();
  switch (command.action) {
    case "list":
      return {
        project: state.project!.root,
        activeTab: state.active,
        tabs: state.tabs.map((tab) => {
          const entry = tabEntry(tab);
          return {
            tabId: tab.id,
            entry,
            title: tab.title,
            kind: tab.kind,
            active: tab.id === state.active,
            dirty: !!(entry && state.docs[entry]?.dirty),
          };
        }),
      };
    case "open": {
      if (!command.entry) throw new Error("Missing file entry");
      await loadDocument(command.entry);
      const next = current();
      const tab = next.tabs.find((tab) => tab.id === command.entry);
      if (!tab || next.active !== tab.id)
        throw new Error("File could not be opened and activated");
      if (command.line && tab.kind === "editor")
        next.set({ navigate: { entry: command.entry, line: command.line } });
      return { opened: true, tabId: tab.id };
    }
    case "activate":
    case "close": {
      const tab = state.tabs.find((tab) =>
        command.tabId
          ? tab.id === command.tabId
          : tab.kind === "editor" || tab.kind === "media"
            ? tab.entry === command.entry
            : false,
      );
      if (!tab)
        throw new Error(
          "That tab is not open in this window; use list_open_tabs",
        );
      if (command.action === "activate") {
        state.set({ active: tab.id });
        window.dispatchEvent(new Event("workspace-reveal-editor"));
        return { activated: true, tabId: tab.id };
      }
      if (!(await closeTab(tab.id)))
        throw new Error("Tab close was canceled; the tab was kept open");
      if (current().tabs.some((item) => item.id === tab.id))
        throw new Error("Tab could not be closed");
      return { closed: true, tabId: tab.id };
    }
    case "reveal": {
      if (!command.entry) throw new Error("Missing file entry");
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const finish = (error?: string) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          unsubscribe();
          if (error) reject(new Error(error));
          else resolve();
        };
        const unsubscribe = useApp.subscribe((next) => {
          if (next.project?.id !== command.scope || !next.project.trusted)
            finish("Workspace changed while revealing the file");
        });
        const timer = setTimeout(
          () => finish("Explorer did not finish selecting the file"),
          15000,
        );
        state.set({
          explorerReveal: {
            scope: command.scope,
            entry: command.entry!,
            complete: finish,
          },
        });
      });
      current();
      return { revealed: true, entry: command.entry };
    }
  }
}

export async function installAgentControl(
  closeTab: (id: string) => Promise<boolean>,
) {
  let disposed = false;
  let queue = Promise.resolve();
  // The event only wakes the renderer. Retrieve and claim the original command
  // from native pending state before doing anything, using this window's IPC.
  const unlisten = await listenWindow<{ request: string; scope: string }>(
    "workspace-agent-command",
    ({ payload }) => {
      queue = queue.then(async () => {
        let claimed = false;
        try {
          const command = await invoke<AgentCommand>("agent_claim", {
            request: payload.request,
            scope: payload.scope,
          });
          claimed = true;
          if (disposed) throw new Error("Workspace editor is closing");
          const result = await executeAgentCommand(command, closeTab);
          await invoke("agent_reply", {
            request: command.request,
            scope: command.scope,
            result,
            error: null,
          });
        } catch (error) {
          if (claimed)
            await invoke("agent_reply", {
              request: payload.request,
              scope: payload.scope,
              result: null,
              error: errorText(error),
            }).catch(() => {});
        }
      });
    },
  );
  return () => {
    disposed = true;
    unlisten();
  };
}
