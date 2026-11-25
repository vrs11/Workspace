import { PREVIEW_ELEMENT_LIMIT, PREVIEW_HTML_LIMIT } from "./previewFormat";
import type { PreviewReply } from "./previewProtocol";
import {
  assignHeadingIds,
  sanitizePreview,
  sanitizePreviewParts,
} from "./previewSanitizer";
import { updatePreview } from "./previewDom";

type Block = {
  node: HTMLDivElement;
  html: string;
  elements: number;
  headings: boolean;
};
export function createPreviewDocument(article: HTMLElement) {
  let blocks: Block[] = [];
  let version: number | null = null;
  let generated = new WeakSet<Element>();
  let fullHtml: string | undefined;
  let dirtyFull = false;
  const apply = (reply: PreviewReply) => {
    if (reply.error) throw new Error(reply.error);
    if (typeof reply.html === "string") {
      if (reply.html === fullHtml && !dirtyFull) {
        version = reply.version;
        return;
      }
      const fragment = sanitizePreview(reply.html);
      updatePreview(article, fragment);
      blocks = [];
      generated = new WeakSet();
      fullHtml = reply.html;
      dirtyFull = false;
      version = reply.version;
      return;
    }
    const patch = reply.patch;
    if (!patch || (patch.baseVersion !== null && patch.baseVersion !== version))
      throw new Error(
        "Preview changed before its update could be applied. Retry the preview.",
      );
    const old = patch.baseVersion === null ? [] : blocks;
    const kept = new Set<number>();
    for (const part of patch.blocks)
      if (typeof part === "number") {
        if (
          !Number.isInteger(part) ||
          part < 0 ||
          part >= old.length ||
          kept.has(part)
        )
          throw new Error("Invalid preview block reference.");
        kept.add(part);
      }
    const consumed = new Set<number>();
    const changed: { index: number; html: string; previous?: Block }[] = [];
    const next = patch.blocks.map((part, index) => {
      if (typeof part === "number") {
        const previous = old[part];
        if (!previous.node.hasAttribute("data-preview-invalidated"))
          return previous;
        changed.push({ index, html: previous.html, previous });
        return undefined;
      }
      const previous =
        !kept.has(index) && !consumed.has(index) ? old[index] : undefined;
      if (previous) consumed.add(index);
      changed.push({
        index,
        html: part,
        previous,
      });
      return undefined;
    });
    const length = patch.blocks.reduce(
      (sum: number, part) =>
        sum + (typeof part === "string" ? part.length : old[part].html.length),
      0,
    );
    if (length > PREVIEW_HTML_LIMIT)
      throw new Error(
        "Rendered output is too large. Use Code mode for this file.",
      );
    const fragments = sanitizePreviewParts(changed.map((part) => part.html));
    let elements = next.reduce((sum, block) => sum + (block?.elements ?? 0), 0);
    const prepared = changed.map((part, i) => {
      const fragment = fragments[i];
      const count = fragment.querySelectorAll("*").length;
      elements += count;
      return {
        ...part,
        fragment,
        count,
        headings: !!fragment.querySelector("h1,h2,h3,h4,h5,h6,[id]"),
      };
    });
    if (elements > PREVIEW_ELEMENT_LIMIT)
      throw new Error(
        "This preview contains too many elements. Use Code mode for the full document.",
      );
    const oldHeadings = blocks
      .filter((block) => block.headings)
      .map((block) => block.node);
    // All new HTML is sanitized and the entire output budget is checked before
    // touching live DOM. Failed/stale updates leave the last good preview intact.
    for (const part of prepared) {
      const node = part.previous?.node ?? document.createElement("div");
      node.setAttribute("data-preview-block", "");
      node.removeAttribute("data-preview-invalidated");
      updatePreview(node, part.fragment);
      next[part.index] = {
        node,
        html: part.html,
        elements: part.count,
        headings: part.headings,
      };
    }
    const complete = next as Block[];
    let cursor = article.firstChild;
    for (const block of complete) {
      if (block.node === cursor) cursor = cursor.nextSibling;
      else article.insertBefore(block.node, cursor);
    }
    while (cursor) {
      const following = cursor.nextSibling;
      article.removeChild(cursor);
      cursor = following;
    }
    const headings = complete
      .filter((block) => block.headings)
      .map((block) => block.node);
    if (
      prepared.some((part) => part.headings || part.previous?.headings) ||
      headings.length !== oldHeadings.length ||
      headings.some((node, index) => node !== oldHeadings[index])
    )
      assignHeadingIds(article, generated);
    blocks = complete;
    fullHtml = undefined;
    dirtyFull = false;
    version = reply.version;
  };
  return {
    get version() {
      return version;
    },
    apply,
    invalidate(node: Element) {
      const block = node.closest("[data-preview-block]");
      if (block && block.parentNode === article)
        block.setAttribute("data-preview-invalidated", "");
      else dirtyFull = true;
    },
    refresh() {
      if (dirtyFull && fullHtml !== undefined && version !== null)
        apply({ version, html: fullHtml });
      else if (
        blocks.some((block) =>
          block.node.hasAttribute("data-preview-invalidated"),
        ) &&
        version !== null
      )
        apply({
          version,
          patch: {
            baseVersion: version,
            blocks: blocks.map((_, index) => index),
          },
        });
    },
    clear() {
      article.replaceChildren();
      blocks = [];
      fullHtml = undefined;
      version = null;
      dirtyFull = false;
      generated = new WeakSet();
    },
  };
}
