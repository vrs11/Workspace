import { expect, it } from "vitest";
import { createPreviewRenderer } from "../../src/features/editor/previewRenderer";
import { createPreviewDocument } from "../../src/features/editor/previewDocument";
import { renderDocument } from "../../src/features/editor/previewParser";
import {
  sanitizePreview,
  sanitizePreviewParts,
} from "../../src/features/editor/previewSanitizer";

function fixture() {
  const render = createPreviewRenderer();
  const article = document.createElement("article");
  const preview = createPreviewDocument(article);
  let version = 0;
  return {
    article,
    preview,
    render,
    update(text: string) {
      const reply = render({
        version: ++version,
        baseVersion: preview.version,
        text,
        format: "markdown",
      });
      preview.apply(reply);
      return reply;
    },
  };
}
function canonical(article: HTMLElement) {
  const copy = article.cloneNode(true) as HTMLElement;
  for (const wrapper of copy.querySelectorAll("[data-preview-block]"))
    wrapper.replaceWith(...wrapper.childNodes);
  return copy.innerHTML;
}
function full(text: string) {
  const article = document.createElement("article");
  article.append(sanitizePreview(renderDocument(text, "markdown")));
  return article.innerHTML;
}

it("keeps Marked's complete-document interpretation through structural and reference edits", () => {
  const f = fixture();
  const documents = [
    "# Title\n\nSome **bold** and [ref][target].\n\n[target]: first.md\n",
    "# Title\n\nSome **bold** and [ref][target].\n\n[target]: second.md\n",
    "Title\n=====\n\n- [x] done\n- nested\n  - child\n\n> quote\n>\n> # Heading\n",
    "| a | b |\n| :- | -: |\n| 1 | 2 |\n\n```html\n<div>literal</div>\n```\n",
    "# Start\n\n```js\nunclosed\n\n# Remains code\n",
    "# Start\n\n```js\nclosed\n```\n\n# Becomes a heading\n",
    "<div>\n\n**inside an open HTML block**\n\n</div>\n\n# End\n",
    "Before <span>\n\nraw HTML across paragraphs\n\n</span>\n",
    "# Title\n\nBack to ordinary Markdown.\n",
    '# Image\n\n<img src="photo.png" alt="a > b">\n\nA<br>break\n\n<hr>\n',
    "",
    "\r\n# Unicode 🌍\r\n\r\n[autolink](https://example.invalid)\r\n",
  ];
  for (const text of documents) {
    f.update(text);
    expect(canonical(f.article)).toBe(full(text));
  }
});

it("reuses unchanged DOM and sanitizes changed markup while preserving resolved images", () => {
  const f = fixture();
  f.update("# Heading\n\nBefore ![local](photo.png)\n\nUnchanged **tail**.\n");
  const heading = f.article.querySelector("h1");
  const tail = f.article.querySelector("strong");
  const image = f.article.querySelector("img")!;
  image.src = "workspace-media://localhost/project/token";
  const reply = f.update(
    "# Heading\n\nAfter ![local](photo.png)\n\nUnchanged **tail**.\n",
  );
  expect(
    reply.patch?.blocks.filter((part) => typeof part === "string"),
  ).toHaveLength(1);
  expect(f.article.querySelector("h1")).toBe(heading);
  expect(f.article.querySelector("strong")).toBe(tail);
  expect(f.article.querySelector("img")).toBe(image);
  expect(image.getAttribute("src")).toContain("/project/token");
  f.update(
    "# Heading\n\n[Bad](javascript:alert(1)) ![remote](https://example.invalid/p.png)\n\nUnchanged **tail**.\n",
  );
  expect(f.article.querySelector("a")!.hasAttribute("href")).toBe(false);
  expect(f.article.querySelector("img")!.hasAttribute("src")).toBe(false);
});

it("keeps duplicate heading anchors equivalent to a full render after insertions and moves", () => {
  const f = fixture();
  for (const text of [
    "# Same\n\n# Same\n\n# Same-1\n",
    "# Same\n\n# Same-1\n\n# Same\n\n# Same\n",
    "# Other\n\n# Same\n",
    "# Same\n\n# Changed\n",
  ]) {
    f.update(text);
    expect(canonical(f.article)).toBe(full(text));
  }
  const html =
    '<h1>Name</h1><h2 id="name">Explicit</h2><h1>Name</h1><h2>Name-1</h2>';
  expect(
    [...sanitizePreview(html).querySelectorAll("[id]")].map((node) => node.id),
  ).toEqual([
    "user-content-name-1",
    "user-content-name",
    "user-content-name-2",
    "user-content-name-1-1",
  ]);
});

it("resynchronizes after an obsolete worker result was skipped and rejects a stale patch", () => {
  const f = fixture();
  f.update("# One\n\nBody\n");
  const obsolete = f.render({
    version: 2,
    baseVersion: 1,
    text: "# Two\n\nBody\n",
    format: "markdown",
  });
  const current = f.render({
    version: 3,
    baseVersion: 1,
    text: "# Three\n\nBody\n",
    format: "markdown",
  });
  expect(current.patch?.baseVersion).toBeNull();
  f.preview.apply(current);
  expect(canonical(f.article)).toBe(full("# Three\n\nBody\n"));
  expect(() => f.preview.apply(obsolete)).toThrow("changed");
  expect(f.preview.version).toBe(3);
});

it("rebuilds invalidated image placeholders without recreating unrelated blocks", () => {
  const f = fixture();
  f.update("![photo](photo.png)\n\nUnchanged.\n");
  const image = f.article.querySelector("img")!;
  const tail = f.article.lastChild;
  f.preview.invalidate(image);
  image.replaceWith(document.createTextNode("Image failed"));
  f.preview.refresh();
  expect(f.article.querySelector("img")?.dataset.previewImage).toBe(
    "photo.png",
  );
  expect(f.article.lastChild).toBe(tail);
  expect(f.preview.version).toBe(1);
});

it("applies the element and output limits across cached and changed blocks atomically", () => {
  const article = document.createElement("article");
  const preview = createPreviewDocument(article);
  preview.apply({
    version: 1,
    patch: { baseVersion: null, blocks: ["<br>".repeat(25000)] },
  });
  const before = article.firstChild;
  expect(() =>
    preview.apply({
      version: 2,
      patch: { baseVersion: 1, blocks: [0, "<p>extra</p>"] },
    }),
  ).toThrow("too many");
  expect(article.firstChild).toBe(before);
  expect(preview.version).toBe(1);
  expect(() => sanitizePreviewParts(["x".repeat(4 * 1024 * 1024 + 1)])).toThrow(
    "too large",
  );
  expect(() =>
    preview.apply({ version: 2, patch: { baseVersion: 1, blocks: [0, 0] } }),
  ).toThrow("reference");
});

it("matches full sanitization across a deterministic sequence of Markdown edits", () => {
  const f = fixture();
  const chunks = [
    "# Heading\n\n",
    "text **bold** [ref][x]\n\n",
    "[x]: file.md\n\n",
    "- item\n- [x] task\n\n",
    "> quote\n\n",
    "```md\n# code\n```\n\n",
    "---\n\n",
    "<span>raw</span>\n\n",
  ];
  let seed = 1234;
  const parts = chunks.slice(0, 3);
  for (let index = 0; index < 240; index++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const position = seed % (parts.length + 1);
    parts.splice(
      position,
      seed % 3 === 0 ? 1 : 0,
      chunks[(seed >>> 8) % (index < 120 ? chunks.length - 1 : chunks.length)],
    );
    if (parts.length > 15) parts.shift();
    const text = parts.join("");
    f.update(text);
    expect(canonical(f.article)).toBe(full(text));
  }
}, 15_000);
