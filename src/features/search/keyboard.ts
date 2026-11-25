import { activeAppModal, isVisible } from "../../shared/components/appModal";

type Actions = {
  move: (direction: number) => void;
  open: () => void;
  close?: () => void;
};

// Quick open owns these keys for its entire visible lifetime, including events
// targeted at the dialog shell or body after focus leaves a control.
export function installQuickOpenKeyboard(
  panel: HTMLElement,
  actions: () => Actions,
) {
  const doc = panel.ownerDocument;
  const win = doc.defaultView!;
  const dialog = panel.closest<HTMLElement>('.dialog-content[role="dialog"]');
  const handler = (event: KeyboardEvent) => {
    if (
      !["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(event.key) ||
      event.isComposing ||
      event.keyCode === 229 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      !panel.isConnected ||
      !dialog ||
      !isVisible(panel) ||
      activeAppModal(doc) !== dialog ||
      [...doc.querySelectorAll<HTMLElement>('[role="menu"]')].some(isVisible)
    )
      return;
    const current = actions();
    if (event.key === "Escape" && !current.close) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.key === "ArrowDown" || event.key === "ArrowUp")
      current.move(event.key === "ArrowDown" ? 1 : -1);
    else if (!event.repeat) {
      if (event.key === "Enter") current.open();
      else current.close?.();
    }
  };
  win.addEventListener("keydown", handler, true);
  return () => win.removeEventListener("keydown", handler, true);
}
