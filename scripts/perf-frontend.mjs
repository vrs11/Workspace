// Repeatable microbenchmarks. DOM work excludes native layout/paint; use the
// desktop performance suite to measure user-visible latency and process memory.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { cpus } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "vite";
import { JSDOM } from "jsdom";

const output = resolve("artifacts/performance");
mkdirSync(output, { recursive: true });
const baselineRef = process.argv[2] ?? "HEAD";
const baselineCommit = execFileSync(
  "git",
  ["rev-parse", "--verify", baselineRef],
  {
    encoding: "utf8",
  },
).trim();
const baseline = join(output, "baseline-preview-parser.ts");
writeFileSync(
  baseline,
  execFileSync(
    "git",
    ["show", `${baselineRef}:src/features/editor/previewParser.ts`],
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
function measure(fn, samples = 25) {
  for (let i = 0; i < 5; i++) fn();
  const times = [];
  for (let i = 0; i < samples; i++) {
    const start = performance.now();
    fn();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return {
    medianMs: times[Math.floor(times.length / 2)],
    p95Ms: times[Math.ceil(times.length * 0.95) - 1],
  };
}
function size(path) {
  try {
    return readdirSync(path).reduce((sum, name) => {
      const file = join(path, name);
      return (
        sum + (statSync(file).isDirectory() ? size(file) : statSync(file).size)
      );
    }, 0);
  } catch {
    return null;
  }
}
try {
  const before = await server.ssrLoadModule(baseline);
  const after = await server.ssrLoadModule(
    "/src/features/editor/previewParser.ts",
  );
  const { sanitizePreview } = await server.ssrLoadModule(
    "/src/features/editor/previewSanitizer.ts",
  );
  const { updatePreview } = await server.ssrLoadModule(
    "/src/features/editor/previewDom.ts",
  );
  const { decodeTerminalOutput } = await server.ssrLoadModule(
    "/src/shared/ipc/terminal.ts",
  );
  const cases = [
    {
      name: "CSV",
      text: 'a,"hello, 🌍","quoted ""cell"""\r\n'.repeat(4000),
      format: "csv",
    },
    {
      name: "Markdown",
      text: "# Heading\n\nSome **bold** text and [a link](file.md).\n\n".repeat(
        6000,
      ),
      format: "markdown",
    },
  ];
  const parsers = cases.map(({ name, text, format }) => {
    assert.equal(
      after.renderDocument(text, format),
      before.renderDocument(text, format),
    );
    return {
      name,
      inputBytes: Buffer.byteLength(text),
      before: measure(() => before.renderDocument(text, format)),
      after: measure(() => after.renderDocument(text, format)),
    };
  });
  // Exercise quoted fields, mixed newline conventions, Unicode and invalid data.
  let seed = 12345;
  const alphabet = ["a", ",", '"', "\r", "\n", "🌍", "\t"];
  const parse = (parser, text, delimiter) => {
    try {
      return { rows: parser.delimitedRows(text, delimiter) };
    } catch (error) {
      return { error: error.message };
    }
  };
  for (let run = 0; run < 2000; run++) {
    let text = "";
    for (let i = 0; i < run % 90; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      text += alphabet[seed % alphabet.length];
    }
    for (const delimiter of [",", "\t"])
      assert.deepEqual(
        parse(after, text, delimiter),
        parse(before, text, delimiter),
      );
  }
  const data = Uint8Array.from({ length: 32768 }, (_, i) => i % 256);
  const info = {
    id: "pty",
    scope: "project",
    shell: "/bin/sh",
    cwd: "/project 🌍",
    cols: 80,
    rows: 24,
    exited: false,
    exitCode: null,
    signal: null,
    error: null,
  };
  const legacy = JSON.stringify({
    type: "terminalData",
    chunk: { data: Array.from(data), done: false, info },
  });
  const metadata = new TextEncoder().encode(
    JSON.stringify({ done: false, info }),
  );
  const frame = new Uint8Array(4 + metadata.length + data.length);
  new DataView(frame.buffer).setUint32(0, metadata.length, true);
  frame.set(metadata, 4);
  frame.set(data, 4 + metadata.length);
  assert.deepEqual(decodeTerminalOutput(frame.buffer).data, data);
  const terminal = {
    payloadBytes: data.length,
    beforeWireBytes: Buffer.byteLength(legacy),
    afterWireBytes: frame.length,
    beforeDecode: measure(
      () => new Uint8Array(JSON.parse(legacy).chunk.data),
      200,
    ),
    afterDecode: measure(() => decodeTerminalOutput(frame.buffer), 200),
  };
  const oldHtml =
    "<table><tbody>" +
    Array.from(
      { length: 6000 },
      (_, i) => `<tr><td>Row ${i}</td><td>Value</td></tr>`,
    ).join("") +
    "</tbody></table>";
  const nextHtml = oldHtml.replace("Row 3000", "Changed row");
  const article = document.createElement("article");
  article.append(sanitizePreview(oldHtml));
  const retained = [...article.querySelectorAll("*")];
  const observer = new MutationObserver(() => {});
  observer.observe(article, {
    childList: true,
    characterData: true,
    attributes: true,
    subtree: true,
  });
  const fragment = sanitizePreview(nextHtml),
    start = performance.now();
  updatePreview(article, fragment);
  const durationMs = performance.now() - start,
    records = observer.takeRecords();
  const preview = {
    environment: "jsdom; excludes browser layout and paint",
    totalElements: retained.length,
    retainedElements: retained.filter((node) => article.contains(node)).length,
    mutations: records.length,
    durationMs,
  };
  observer.disconnect();
  const report = {
    timestamp: new Date().toISOString(),
    baselineRef,
    baselineCommit,
    host: { node: process.version, arch: process.arch, cpu: cpus()[0].model },
    bundleBytes: {
      before: size(join(output, "baseline-dist")),
      after: size(join(output, "optimized-dist")),
    },
    parsers,
    terminal,
    preview,
    csvCompatibilityCases: 4000,
  };
  writeFileSync(
    join(output, "frontend.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await server.close();
  dom.window.close();
}
