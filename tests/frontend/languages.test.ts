import { expect, it } from "vitest";
import type * as Monaco from "monaco-editor";
import { languageFor } from "../../src/features/editor/languages";
import { readFileSync } from "node:fs";
const monaco = {
  languages: {
    getLanguages: () => [
      { id: "kotlin", extensions: [".kt", ".kts"] },
      { id: "yaml", extensions: [".yaml", ".yml"] },
      { id: "dockerfile", filenames: ["Dockerfile"] },
      { id: "typescript", extensions: [".ts", ".tsx"] },
      { id: "toml", extensions: [".toml"] },
    ],
  },
} as unknown as typeof Monaco;
it("uses registered filenames/extensions, technologies and shebangs without forcing unknown files into code", () => {
  for (const [name, language, content] of [
    ["build.gradle.kts", "kotlin", ""],
    [".github/ci.YML", "yaml", ""],
    ["Dockerfile.dev", "dockerfile", ""],
    ["Makefile", "makefile", ""],
    ["Component.vue", "html", ""],
    ["script", "python", "#!/usr/bin/env python3"],
    ["Cargo.toml", "toml", ""],
    ["App.tsx", "typescript", ""],
    ["unknown.format", "plaintext", ""],
  ])
    expect(languageFor(monaco, name, content)).toBe(language);
});

it("retains every pinned Monaco grammar, language provider and editor action without the optional LSP client", () => {
  const upstream = readFileSync(
    "node_modules/monaco-editor/esm/vs/index.js",
    "utf8",
  );
  const entry = readFileSync("src/features/editor/monacoEntry.ts", "utf8");
  const registrations = (source: string) =>
    [...source.matchAll(/(?:from\s+|import\s+)["']([^"']+)["']/g)]
      .map((match) => match[1])
      .filter((path) => !path.includes("external/monaco-lsp-client"))
      .map((path) =>
        path
          .replace(/^\.\//, "")
          .replace(
            /^\.\.\/\.\.\/\.\.\/node_modules\/monaco-editor\/esm\/vs\//,
            "",
          )
          .replace(/^monaco-editor\//, ""),
      )
      .sort();
  expect(registrations(entry)).toEqual(registrations(upstream));
  expect(entry).not.toContain("external/monaco-lsp-client");
});
