// Retained editor widgets may also have role=dialog. Only application modal
// contents own workspace keyboard input, and hidden/closing layers do not.
export function isVisible(element: HTMLElement) {
  if (element.getAttribute("data-state") === "closed") return false;
  for (
    let node: HTMLElement | null = element;
    node;
    node = node.parentElement
  ) {
    if (
      node.hidden ||
      node.inert ||
      node.getAttribute("aria-hidden") === "true"
    )
      return false;
    const style = node.ownerDocument.defaultView!.getComputedStyle(node);
    if (
      style.display === "none" ||
      ["hidden", "collapse"].includes(style.visibility)
    )
      return false;
  }
  return true;
}

export function activeAppModal(doc: Document = document) {
  return (
    [
      ...doc.querySelectorAll<HTMLElement>(
        '.dialog-content[role="dialog"], .dialog-content[role="alertdialog"]',
      ),
    ]
      .reverse()
      .find(isVisible) ?? null
  );
}
