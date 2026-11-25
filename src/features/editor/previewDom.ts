/** Reconcile only sanitized nodes, keeping unchanged rows, images and UI state. */
export function updatePreview(parent: Element, fragment: DocumentFragment) {
  const pending: [Node, Node][] = [[parent, fragment]];
  while (pending.length) {
    const [current, incoming] = pending.pop()!;
    let old = current.firstChild;
    let next = incoming.firstChild;
    while (next) {
      const following = next.nextSibling;
      if (!old) {
        current.appendChild(next);
      } else {
        const afterOld = old.nextSibling;
        if (!old.isEqualNode(next)) {
          if (
            old instanceof Element &&
            next instanceof Element &&
            old.tagName === next.tagName &&
            old.namespaceURI === next.namespaceURI
          ) {
            const keepImage =
              old.tagName === "IMG" &&
              old.getAttribute("data-preview-image") ===
                next.getAttribute("data-preview-image");
            for (const attribute of [...old.attributes]) {
              if (
                !next.hasAttribute(attribute.name) &&
                !(keepImage && attribute.name === "src") &&
                !(old.tagName === "DETAILS" && attribute.name === "open")
              )
                old.removeAttribute(attribute.name);
            }
            for (const attribute of next.attributes)
              if (old.getAttribute(attribute.name) !== attribute.value)
                old.setAttribute(attribute.name, attribute.value);
            pending.push([old, next]);
          } else if (
            old.nodeType === Node.TEXT_NODE &&
            next.nodeType === Node.TEXT_NODE
          ) {
            old.nodeValue = next.nodeValue;
          } else {
            current.replaceChild(next, old);
          }
        }
        old = afterOld;
      }
      next = following;
    }
    while (old) {
      const following = old.nextSibling;
      current.removeChild(old);
      old = following;
    }
  }
}
