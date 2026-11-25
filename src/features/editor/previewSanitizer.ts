import DOMPurify from "dompurify";
import { PREVIEW_ELEMENT_LIMIT, PREVIEW_HTML_LIMIT } from "./previewFormat";
function purifyPreview(html: string, containers = 0) {
  if (html.length > PREVIEW_HTML_LIMIT + containers * 11)
    throw new Error(
      "Rendered output is too large. Use Code mode for this file.",
    );
  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    SANITIZE_NAMED_PROPS: true,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    ALLOWED_TAGS: [
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "p",
      "br",
      "hr",
      "blockquote",
      "ul",
      "ol",
      "li",
      "pre",
      "code",
      "em",
      "strong",
      "b",
      "i",
      "u",
      "s",
      "del",
      "a",
      "img",
      "table",
      "thead",
      "tbody",
      "tfoot",
      "tr",
      "th",
      "td",
      "caption",
      "div",
      "span",
      "section",
      "article",
      "header",
      "footer",
      "main",
      "nav",
      "details",
      "summary",
      "dl",
      "dt",
      "dd",
      "kbd",
      "samp",
      "sub",
      "sup",
      "input",
    ],
    ALLOWED_ATTR: [
      "href",
      "src",
      "alt",
      "title",
      "id",
      "class",
      "colspan",
      "rowspan",
      "start",
      "type",
      "checked",
      "disabled",
    ],
  });
  if (
    fragment.querySelectorAll("*").length >
    PREVIEW_ELEMENT_LIMIT + containers
  )
    throw new Error(
      "This preview contains too many elements. Use Code mode for the full document.",
    );
  for (const input of fragment.querySelectorAll("input")) {
    if (input.getAttribute("type") !== "checkbox") input.remove();
    else {
      input.disabled = true;
      input.tabIndex = -1;
    }
  }
  for (const image of fragment.querySelectorAll("img")) {
    const source = image.getAttribute("src");
    image.removeAttribute("src");
    if (source) image.dataset.previewImage = source;
    image.loading = "lazy";
    image.decoding = "async";
  }
  for (const link of fragment.querySelectorAll("a")) {
    const href = link.getAttribute("href");
    link.removeAttribute("href");
    if (href) {
      link.dataset.previewHref = href;
      link.href = "#";
    }
  }
  return fragment;
}

export function assignHeadingIds(
  root: ParentNode,
  generated = new WeakSet<Element>(),
) {
  const ids = new Set(
    [...root.querySelectorAll("[id]")]
      .filter((node) => !generated.has(node))
      .map((node) => node.id),
  );
  const suffixes = new Map<string, number>();
  for (const heading of root.querySelectorAll("h1,h2,h3,h4,h5,h6")) {
    if (heading.id && !generated.has(heading)) continue;
    const slug =
      (heading.textContent ?? "")
        .toLowerCase()
        .trim()
        .replace(/[^\p{L}\p{N}\s_-]/gu, "")
        .replace(/\s+/g, "-")
        .slice(0, 200) || "heading";
    const base = `user-content-${slug}`;
    let suffix = suffixes.get(base) ?? 0;
    let id = suffix ? `${base}-${suffix}` : base;
    while (ids.has(id)) id = `${base}-${++suffix}`;
    suffixes.set(base, suffix + 1);
    if (heading.id !== id) heading.id = id;
    generated.add(heading);
    ids.add(id);
  }
}

export function sanitizePreview(html: string) {
  const fragment = purifyPreview(html);
  assignHeadingIds(fragment);
  return fragment;
}

/** Sanitize a batch once, then remove the temporary parsing containers. */
export function sanitizePreviewParts(html: string[]) {
  if (html.reduce((size, part) => size + part.length, 0) > PREVIEW_HTML_LIMIT)
    throw new Error(
      "Rendered output is too large. Use Code mode for this file.",
    );
  if (html.length > PREVIEW_ELEMENT_LIMIT)
    throw new Error(
      "This preview contains too many elements. Use Code mode for the full document.",
    );
  if (!html.length) return [];
  const joined = purifyPreview(html.join(""));
  if (html.length === 1) return [joined];
  // Marked's independent blocks have one root element each. Sanitize their
  // normal combined HTML, then split at the known whitespace boundaries. This
  // avoids making thousands of temporary containers on the initial render.
  if (joined.children.length === html.length) {
    let cursor: ChildNode | null = joined.firstChild;
    const parts: DocumentFragment[] = [];
    const takeWhitespace = (text: string, part: DocumentFragment) => {
      if (!text) return true;
      if (cursor?.nodeType !== 3 || !cursor.nodeValue?.startsWith(text))
        return false;
      const node = cursor as Text;
      cursor =
        node.length > text.length
          ? node.splitText(text.length)
          : node.nextSibling;
      part.appendChild(node);
      return true;
    };
    let valid = true;
    for (const source of html) {
      const part = document.createDocumentFragment();
      const leading = /^\s*/.exec(source)![0].replace(/\r\n?/g, "\n");
      const trailing = /\s*$/.exec(source)![0].replace(/\r\n?/g, "\n");
      if (!takeWhitespace(leading, part) || cursor?.nodeType !== 1) {
        valid = false;
        break;
      }
      const node = cursor;
      cursor = cursor.nextSibling;
      part.appendChild(node);
      if (!takeWhitespace(trailing, part)) {
        valid = false;
        break;
      }
      parts.push(part);
    }
    if (valid && !cursor) return parts;
  }
  const fragment = purifyPreview(
    html.map((part) => `<div>${part}</div>`).join(""),
    html.length,
  );
  const containers = [...fragment.childNodes];
  if (
    containers.length !== html.length ||
    containers.some(
      (node) =>
        node.nodeType !== 1 ||
        (node as Element).tagName !== "DIV" ||
        (node as Element).namespaceURI !== "http://www.w3.org/1999/xhtml",
    )
  )
    throw new Error(
      "Could not split this preview safely. Use Code mode for this file.",
    );
  return containers.map((container) => {
    const part = document.createDocumentFragment();
    while (container.firstChild) part.appendChild(container.firstChild);
    return part;
  });
}
