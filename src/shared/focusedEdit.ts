import { rpc } from "./ipc/client";
import { activeAppModal } from "./components/appModal";
import { perform } from "./state/store";

export type EditAction = "copy" | "selectAll";
type Handler = (action: EditAction, focus: Element | null) => boolean;
const handlers = new Set<Handler>();

export function registerFocusedEdit(handler: Handler) {
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
}

export function runFocusedEdit(action: EditAction) {
  const focus = document.activeElement;
  const modal = activeAppModal();
  if (modal && !modal.contains(focus)) return;
  for (const handle of handlers) if (handle(action, focus)) return;

  if (
    (focus instanceof HTMLInputElement && focus.selectionStart !== null) ||
    focus instanceof HTMLTextAreaElement
  ) {
    if (action === "selectAll") focus.select();
    else {
      const text = focus.value.slice(
        focus.selectionStart!,
        focus.selectionEnd!,
      );
      if (text) void perform(() => rpc({ type: "clipboardWrite", text }));
    }
    return;
  }

  const selection = document.getSelection();
  const from = selection?.anchorNode;
  const fromElement = from instanceof Element ? from : from?.parentElement;
  const selector =
    ".document-preview-content, .output-panel p, .git-output p, [contenteditable=true]";
  const surface = focus?.closest(selector) ?? fromElement?.closest(selector);
  if (!selection || !surface || (modal && !modal.contains(surface))) return;
  if (action === "selectAll") selection.selectAllChildren(surface);
  else if (
    surface.contains(selection.anchorNode) &&
    surface.contains(selection.focusNode)
  ) {
    const text = selection.toString();
    if (text) void perform(() => rpc({ type: "clipboardWrite", text }));
  }
}
