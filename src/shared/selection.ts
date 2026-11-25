// Lazily mounted editors/terminals register readers without making the shell
// import either renderer. Read only on an explicit quick-open request.
const readers = new Set<() => string | null>();
export function registerSelectionReader(read: () => string | null) {
  readers.add(read);
  return () => {
    readers.delete(read);
  };
}
export function selectedFileQuery() {
  const active = document.activeElement;
  let text = "";
  if (
    (active instanceof HTMLInputElement ||
      active instanceof HTMLTextAreaElement) &&
    !active.closest(".monaco-editor, .terminal-emulator")
  ) {
    if (active instanceof HTMLInputElement && active.type === "password")
      return "";
    text = active.value.slice(
      active.selectionStart ?? 0,
      active.selectionEnd ?? 0,
    );
  } else {
    // Monaco and xterm own selections outside the browser Selection API. Read
    // the focused view first; a stale DOM range must not hide its selection.
    let owned = false;
    for (const read of readers) {
      const value = read();
      if (value !== null) {
        text = value;
        owned = true;
        break;
      }
    }
    const selection = window.getSelection();
    if (!owned && selection && !selection.isCollapsed)
      text = selection.toString();
    if (!owned && !text && active instanceof HTMLElement) {
      // Explorer and Git select rows, not browser text. Virtual lists keep
      // focus on their container and identify the active row through ARIA.
      const row =
        document.getElementById(
          active.getAttribute("aria-activedescendant") ?? "",
        ) ??
        active.closest(
          '[role="treeitem"], [role="option"], [data-search-query]',
        );
      const item = row?.matches("[data-search-query]")
        ? row
        : row?.querySelector("[data-search-query]");
      text = item?.getAttribute("data-search-query") ?? row?.textContent ?? "";
    }
  }
  return fileQueryFromText(text);
}
export function fileQueryFromText(text: string) {
  // File-name search accepts at most 1000 UTF-8 bytes. A multiline selection
  // starts with its first line; never split a Unicode character at the bound.
  let query = "",
    bytes = 0;
  const encoder = new TextEncoder();
  for (const character of text.trim()) {
    if (character === "\n" || character === "\r") break;
    bytes += encoder.encode(character).length;
    if (bytes > 1000) break;
    query += character;
  }
  return query;
}
