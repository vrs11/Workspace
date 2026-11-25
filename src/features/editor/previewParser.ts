import { marked } from "marked";
import { PREVIEW_LIMIT, type PreviewFormat } from "./previewFormat";
const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ]!,
  );
export function delimitedRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [],
    cell = "",
    start = 0,
    quoted = false,
    afterQuote = false;
  const field = () => {
    row.push(cell);
    cell = "";
    afterQuote = false;
    if (row.length > 256)
      throw new Error("Table preview supports up to 256 columns.");
  };
  const record = () => {
    field();
    rows.push(row);
    row = [];
    if (rows.length > 10_000)
      throw new Error(
        "Table preview supports up to 10,000 rows. Use Code mode for the full file.",
      );
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          cell += text.slice(start, i) + '"';
          i++;
          start = i + 1;
        } else {
          cell += text.slice(start, i);
          start = i + 1;
          quoted = false;
          afterQuote = true;
        }
      }
    } else if (char === delimiter) {
      cell += text.slice(start, i);
      field();
      start = i + 1;
    } else if (char === "\r" || char === "\n") {
      cell += text.slice(start, i);
      if (char === "\r" && text[i + 1] === "\n") i++;
      record();
      start = i + 1;
    } else if (char === '"' && i === start && !cell && !afterQuote) {
      quoted = true;
      start = i + 1;
    } else {
      if (afterQuote)
        throw new Error(
          "Invalid table: unexpected content after a quoted field.",
        );
    }
  }
  if (quoted)
    throw new Error(
      "Unclosed quoted field. Finish the value or use Code mode.",
    );
  cell += text.slice(start);
  if (cell || row.length || afterQuote) record();
  return rows;
}
export function renderDocument(text: string, format: PreviewFormat): string {
  if (
    text.length > PREVIEW_LIMIT ||
    new TextEncoder().encode(text).byteLength > PREVIEW_LIMIT
  )
    throw new Error(
      "Rendered preview supports files up to 1 MiB. Use Code mode for the full file.",
    );
  if (format === "markdown")
    return marked.parse(text, { async: false, gfm: true });
  if (format === "html") return text;
  const rows = delimitedRows(
    text.replace(/^\uFEFF/, ""),
    format === "csv" ? "," : "\t",
  );
  return `<table><tbody>${rows.map((row) => `<tr>${row.map((value) => `<td>${escape(value)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}
