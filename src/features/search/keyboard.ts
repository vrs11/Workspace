import { activeAppModal, isVisible } from "../../shared/components/appModal";
import { mac } from "../../shared/keymap";

type Actions = {
  move: (direction: number) => void;
  open: () => void;
  reveal?: () => void;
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
    const revealShortcut =
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.altKey &&
      (mac()
        ? event.metaKey && !event.ctrlKey
        : event.ctrlKey && !event.metaKey);
    if (
      !["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(event.key) ||
      event.isComposing ||
      event.keyCode === 229 ||
      ((event.ctrlKey || event.metaKey) && !revealShortcut) ||
      event.altKey ||
      !panel.isConnected ||
      !dialog ||
      !isVisible(panel) ||
      activeAppModal(doc) !== dialog ||
      [...doc.querySelectorAll<HTMLElement>('[role="menu"]')].some(isVisible)
    )
      return;
    const current = actions();
    const reveal =
      revealShortcut ||
      (event.key === "Enter" &&
        event.target instanceof Element &&
        !!event.target.closest("[data-quick-open-reveal]"));
    if (reveal && !current.reveal) return;
    if (event.key === "Escape" && !current.close) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.key === "ArrowDown" || event.key === "ArrowUp")
      current.move(event.key === "ArrowDown" ? 1 : -1);
    else if (!event.repeat) {
      if (event.key === "Enter") {
        if (reveal) current.reveal?.();
        else current.open();
      } else current.close?.();
    }
  };
  win.addEventListener("keydown", handler, true);
  return () => win.removeEventListener("keydown", handler, true);
}
