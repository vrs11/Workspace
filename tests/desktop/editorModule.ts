import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// A shared implementation chunk can also be named monaco-*. Only the public
// dynamic entry exports `monaco`; hash order must not select the test module.
export function editorModulePath() {
  const directory = "dist-desktop-test/assets";
  const entry = readdirSync(directory).find(
    (name) =>
      /^monaco-[\w-]+\.js$/.test(name) &&
      /\bas monaco\b/.test(readFileSync(join(directory, name), "utf8")),
  );
  if (!entry)
    throw new Error("Public editor module missing; rebuild desktop assets");
  return `/assets/${entry}`;
}
