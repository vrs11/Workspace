import { errorText } from "../../shared/errors";
import { call } from "../../shared/ipc/client";
import { notice, perform, useApp } from "../../shared/state/store";
import { listenWindow } from "../../shared/ipc/windowEvents";
import { coalesceRefresh } from "../../shared/state/refresh";
import { loadDocument } from "../editor/models";

export async function openNativeFileOffer(
  request: { scope: string; offer: string },
  restore: (root: string) => Promise<void>,
) {
  if (!useApp.getState().project) {
    const boot = await call({ type: "bootstrap" }, "bootstrap");
    if (boot.project?.id !== request.scope)
      throw new Error(
        "The workspace changed before its files could open. Open the files again.",
      );
    await restore(boot.project.root);
  }
  if (useApp.getState().project?.id !== request.scope)
    throw new Error(
      "These files belong to another workspace. Open the files again.",
    );
  const result = await call(
    { type: "openDroppedFiles", scope: request.scope, offer: request.offer },
    "fileDrop",
  );
  const errors = [...result.errors];
  for (const entry of result.entries) {
    if (useApp.getState().project?.id !== request.scope) return;
    try {
      await loadDocument(entry.id);
    } catch (error) {
      errors.push(`Could not open “${entry.name}”: ${errorText(error)}`);
    }
  }
  if (errors.length) notice(errors.join("\n"));
}

export async function installNativeFileOpen(
  restore: (root: string) => Promise<void>,
  ready: () => boolean,
) {
  let disposed = false;
  const check = coalesceRefresh(async () => {
    const messages: string[] = [];
    try {
      // Never consume an offer while project restoration owns the editor state.
      for (let count = 0; count < 32 && !disposed && ready(); count++) {
        const { request, message } = await call(
          { type: "takeFileOpenRequest" },
          "fileOpenRequest",
        );
        if (disposed) return;
        if (message) messages.push(message);
        if (!request) {
          if (message) continue;
          break;
        }
        await openNativeFileOffer(request, restore);
      }
    } finally {
      // Restoration may report its own layout status. Publish launch failures
      // after it finishes so an early, filename-specific error stays visible.
      if (!disposed && messages.length) notice(messages.join("\n"));
    }
  });
  const refresh = () => {
    if (!disposed) void perform(check);
  };
  const stop = await listenWindow("files-requested", refresh);
  window.addEventListener("focus", refresh);
  return {
    check: refresh,
    dispose: () => {
      disposed = true;
      stop();
      window.removeEventListener("focus", refresh);
    },
  };
}
