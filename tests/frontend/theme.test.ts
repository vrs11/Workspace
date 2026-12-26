import { afterEach, expect, it, vi } from "vitest";
import {
  applyWorkspaceTheme,
  editorThemeName,
  terminalTheme,
  workspaceThemes,
} from "../../src/shared/theme";
import { registerEditorThemes } from "../../src/features/editor/themes";
import type { MonacoApi } from "../../src/features/editor/monaco";
function luminance(hex: string) {
  const rgb = hex
    .slice(1)
    .match(/../g)!
    .map((x) => parseInt(x, 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
}
function contrast(a: string, b: string) {
  const x = luminance(a),
    y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
afterEach(() => {
  document.documentElement.removeAttribute("style");
  document.documentElement.removeAttribute("data-theme");
});
it.each(["dark", "light"] as const)(
  "keeps %s body, secondary, status and syntax text readable, with visible controls",
  (name) => {
    const p = workspaceThemes[name];
    for (const background of [
      p.bg,
      p.surface,
      p.raised,
      p.selected,
      p["status-bg"],
      p.editor,
    ]) {
      for (const text of [p.text, p.muted])
        expect(
          contrast(text, background),
          `${name} ${text} on ${background}`,
        ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast(p.accent, background),
        `${name} focus ring on ${background}`,
      ).toBeGreaterThanOrEqual(3);
    }
    expect(contrast(p["accent-text"], p.accent)).toBeGreaterThanOrEqual(4.5);
    for (const text of [
      p.comment,
      p.keyword,
      p.string,
      p.number,
      p.type,
      p.function,
      p.tag,
      p.delimiter,
    ])
      for (const background of [
        p.editor,
        p.selected,
        p["line-highlight"],
        p["diff-added"],
        p["diff-deleted"],
      ])
        expect(
          contrast(text, background),
          `${name} syntax ${text} on ${background}`,
        ).toBeGreaterThanOrEqual(4.5);
    expect(contrast(p["line-number"], p.editor)).toBeGreaterThanOrEqual(4.5);
    for (const key of [
      "git-modified",
      "git-added",
      "git-untracked",
      "git-staged",
      "git-renamed",
      "git-deleted",
      "git-conflict",
      "warning",
      "danger",
    ] as const)
      expect(
        contrast(p[key], p.surface),
        `${name} status ${key}`,
      ).toBeGreaterThanOrEqual(4.5);
    expect(contrast(p["control-border"], p.bg)).toBeGreaterThanOrEqual(3);
    for (const [key, text] of Object.entries(terminalTheme(name)))
      if (
        ![
          "background",
          "cursorAccent",
          "selectionBackground",
          "cursor",
        ].includes(key)
      )
        expect(
          contrast(text, p.editor),
          `${name} terminal ${key}`,
        ).toBeGreaterThanOrEqual(4.5);
  },
);
it("switches every chrome color and registers matching editor and terminal surfaces", () => {
  const defineTheme = vi.fn();
  registerEditorThemes({ editor: { defineTheme } } as unknown as MonacoApi);
  for (const name of ["dark", "light"] as const) {
    applyWorkspaceTheme(name);
    const p = workspaceThemes[name];
    expect(document.documentElement.dataset.theme).toBe(name);
    expect(document.documentElement.style.colorScheme).toBe(name);
    for (const [key, value] of Object.entries(p))
      expect(document.documentElement.style.getPropertyValue(`--${key}`)).toBe(
        value,
      );
    const theme = defineTheme.mock.calls.find(
      ([id]) => id === editorThemeName(name),
    )![1];
    expect(theme.colors["editor.background"]).toBe(p.editor);
    expect(theme.colors["editor.selectionBackground"]).toBe(p.selected);
    expect(terminalTheme(name).background).toBe(p.editor);
    expect(terminalTheme(name).selectionBackground).toBe(p.selected);
  }
});
