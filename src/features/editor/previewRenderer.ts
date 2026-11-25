import { marked } from "marked";
import { renderDocument } from "./previewParser";
import { PREVIEW_HTML_LIMIT, PREVIEW_LIMIT } from "./previewFormat";
import type { PreviewRequest, PreviewReply } from "./previewProtocol";

/** Worker-local caches; a preview never shares document text with another tab. */
export function createPreviewRenderer() {
  let version: number | null = null;
  let previous: string[] = [];
  let rendered = new Map<string, string>();
  let definitions = "";
  return (request: PreviewRequest): PreviewReply => {
    const { text, format } = request;
    if (format !== "markdown") {
      previous = [];
      rendered.clear();
      version = null;
      return { version: request.version, html: renderDocument(text, format) };
    }
    if (
      text.length > PREVIEW_LIMIT ||
      new TextEncoder().encode(text).byteLength > PREVIEW_LIMIT
    )
      throw new Error(
        "Rendered preview supports files up to 1 MiB. Use Code mode for the full file.",
      );
    // Lex the complete source so reference definitions, list boundaries, fences
    // and setext headings keep exactly Marked's document-wide interpretation.
    const tokens = marked.lexer(text, { async: false, gfm: true });
    let htmlContext = false;
    if (text.includes("<"))
      marked.walkTokens(tokens, (token) => {
        // These void elements cannot carry HTML context into the next block.
        // Other raw HTML stays on the complete-document parsing path.
        if (
          token.type === "html" &&
          !/^<(?:br|hr|img)(?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>$/i.test(
            token.raw.trim(),
          )
        )
          htmlContext = true;
      });
    if (htmlContext || tokens.some((token) => token.type === "text")) {
      // Raw HTML can span Markdown blocks; splitting it changes HTML parsing.
      previous = [];
      rendered.clear();
      version = null;
      return {
        version: request.version,
        html: marked.parser(tokens, { async: false, gfm: true }),
      };
    }
    const nextDefinitions = JSON.stringify(tokens.links);
    const cache =
      nextDefinitions === definitions ? rendered : new Map<string, string>();
    const parser = new marked.Parser({ async: false, gfm: true });
    const nextCache = new Map<string, string>();
    const blocks: string[] = [];
    let length = 0;
    for (const token of tokens) {
      const key = `${token.type}\0${token.raw}`;
      const html =
        nextCache.get(key) ?? cache.get(key) ?? parser.parse([token]);
      nextCache.set(key, html);
      if (!html) continue;
      length += html.length;
      if (length > PREVIEW_HTML_LIMIT)
        throw new Error(
          "Rendered output is too large. Use Code mode for this file.",
        );
      blocks.push(html);
    }
    const baseVersion = request.baseVersion === version ? version : null;
    const available = new Map<string, { indices: number[]; used: number }>();
    if (baseVersion !== null)
      previous.forEach((html, index) => {
        const entry = available.get(html) ?? { indices: [], used: 0 };
        entry.indices.push(index);
        available.set(html, entry);
      });
    const patch = blocks.map((html) => {
      const entry = available.get(html);
      return entry && entry.used < entry.indices.length
        ? entry.indices[entry.used++]
        : html;
    });
    previous = blocks;
    rendered = nextCache;
    definitions = nextDefinitions;
    version = request.version;
    return { version, patch: { baseVersion, blocks: patch } };
  };
}
