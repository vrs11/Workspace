// CPU/DOM microbenchmark, not native paint or physical-input certification.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { createServer } from "vite";
import { JSDOM } from "jsdom";

mkdirSync("artifacts/performance", { recursive: true });
const baselineRef = process.argv[2] ?? "HEAD";
const source = execFileSync("git", ["rev-parse", "--verify", baselineRef], {
  encoding: "utf8",
}).trim();
const baseline = "artifacts/performance/preview-before-sanitizer.ts";
writeFileSync(
  baseline,
  execFileSync(
    "git",
    ["show", `${baselineRef}:src/features/editor/previewSanitizer.ts`],
    { encoding: "utf8" },
  ).replace('"./previewFormat"', '"/src/features/editor/previewFormat.ts"'),
);
const dom = new JSDOM("<!doctype html><body></body>");
for (const key of ["window", "document", "Element", "Node", "MutationObserver"])
  globalThis[key] = dom.window[key];
const server = await createServer({
  configFile: false,
  server: { middlewareMode: true },
  appType: "custom",
  optimizeDeps: { noDiscovery: true },
});
const time = (fn) => {
  const start = performance.now();
  const value = fn();
  return { value, ms: performance.now() - start };
};
const stats = (times) => {
  const a = [...times].sort((a, b) => a - b);
  return {
    medianMs: a[Math.floor(a.length / 2)],
    p95Ms: a[Math.ceil(a.length * 0.95) - 1],
  };
};
function unwrap(article) {
  const copy = article.cloneNode(true);
  for (const node of copy.querySelectorAll("[data-preview-block]"))
    node.replaceWith(...node.childNodes);
  return copy.innerHTML;
}
try {
  const { renderDocument } = await server.ssrLoadModule(
    "/src/features/editor/previewParser.ts",
  );
  const { sanitizePreview } = await server.ssrLoadModule(`/${baseline}`);
  const { updatePreview } = await server.ssrLoadModule(
    "/src/features/editor/previewDom.ts",
  );
  const { createPreviewRenderer } = await server.ssrLoadModule(
    "/src/features/editor/previewRenderer.ts",
  );
  const { createPreviewDocument } = await server.ssrLoadModule(
    "/src/features/editor/previewDocument.ts",
  );
  const results = [];
  for (const repeated of [false, true]) {
    const sections = repeated ? 4000 : 2000;
    const original = Array.from(
      { length: sections },
      (_, i) =>
        `# ${repeated ? "Repeated heading" : `Section ${i}`}\n\nParagraph ${i} **bold** and [a link](file.md).\n\n`,
    ).join("");
    const before = document.createElement("article"),
      after = document.createElement("article");
    const worker = createPreviewRenderer(),
      preview = createPreviewDocument(after);
    let version = 0;
    const oldRun = (text) => {
      const parse = time(() => renderDocument(text, "markdown"));
      const ui = time(() =>
        updatePreview(before, sanitizePreview(parse.value)),
      );
      return { workerMs: parse.ms, mainMs: ui.ms };
    };
    const newRun = (text) => {
      const parse = time(() =>
        worker({
          version: ++version,
          baseVersion: preview.version,
          text,
          format: "markdown",
        }),
      );
      const ui = time(() => preview.apply(parse.value));
      return {
        workerMs: parse.ms,
        mainMs: ui.ms,
        reusedBlocks:
          parse.value.patch?.blocks.filter((x) => typeof x === "number")
            .length ?? 0,
        changedBlocks:
          parse.value.patch?.blocks.filter((x) => typeof x === "string")
            .length ?? 1,
      };
    };
    const initial = { before: oldRun(original), after: newRun(original) };
    assert.equal(unwrap(after), before.innerHTML);
    await new Promise((resolve) => setImmediate(resolve));
    const oldTimes = [],
      newTimes = [];
    for (let edit = 0; edit < 10; edit++) {
      const text = original.replace(
        `Paragraph ${sections / 2} **bold**`,
        `Edited ${edit} **bold**`,
      );
      const a = oldRun(text),
        b = newRun(text);
      if (edit >= 2) {
        oldTimes.push(a);
        newTimes.push(b);
      }
      assert.equal(unwrap(after), before.innerHTML);
      await new Promise((resolve) => setImmediate(resolve));
    }
    results.push({
      name: repeated ? "Repeated heading IDs" : "Large Markdown",
      sections,
      inputBytes: Buffer.byteLength(original),
      initial,
      edits: 8,
      before: {
        worker: stats(oldTimes.map((x) => x.workerMs)),
        main: stats(oldTimes.map((x) => x.mainMs)),
      },
      after: {
        worker: stats(newTimes.map((x) => x.workerMs)),
        main: stats(newTimes.map((x) => x.mainMs)),
        reusedBlocks: newTimes.at(-1).reusedBlocks,
        changedBlocks: newTimes.at(-1).changedBlocks,
      },
    });
  }
  const report = {
    timestamp: new Date().toISOString(),
    baselineCommit: source,
    baselineRef,
    host: {
      node: process.version,
      architecture: process.arch,
      cpu: cpus()[0].model,
    },
    method:
      "Node/jsdom full-Markdown versus cached blocks. Worker CPU and main-thread sanitize/DOM CPU measured separately; two warm-ups then eight single-paragraph edits per case. Complete sanitized markup checked after every update. No native WebView layout, paint, hardware input or IPC timing claimed.",
    baselineSanitizer:
      "HEAD; unchanged between that revision and the start of this fix",
    dependencies: JSON.parse(readFileSync("package.json", "utf8")).dependencies,
    results,
  };
  writeFileSync(
    "artifacts/performance/preview.json",
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(results, null, 2));
} finally {
  await server.close();
  dom.window.close();
}
