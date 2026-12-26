// One palette drives the application chrome, Monaco and xterm. Neutral surfaces
// keep syntax/status colors distinct; blue identifies selection and interaction.
const dark = {
  bg: "#111318",
  surface: "#1b1e24",
  raised: "#252a33",
  border: "#373e4b",
  "control-border": "#6d788c",
  text: "#e2e6ee",
  muted: "#a1abbc",
  accent: "#91baff",
  "accent-text": "#111318",
  selected: "#2a3c59",
  warning: "#f0c775",
  danger: "#ff9d9d",
  editor: "#16181d",
  "status-bg": "#202630",
  "git-modified": "#9fc4ff",
  "git-added": "#9cce9a",
  "git-untracked": "#e3bf83",
  "git-staged": "#8ad0c5",
  "git-renamed": "#c3b0f2",
  "git-deleted": "#f3a2aa",
  "git-conflict": "#ffb27b",
  comment: "#9aa7bd",
  keyword: "#b7adff",
  string: "#a9cf9f",
  number: "#e4b08b",
  type: "#e5cd8a",
  function: "#91c5f8",
  tag: "#edb0c2",
  delimiter: "#b9c3d6",
  "line-highlight": "#1d222b",
  "line-number": "#8b98af",
  "selection-inactive": "#303745",
  "diff-added": "#233b2c",
  "diff-deleted": "#432a34",
};
const light: typeof dark = {
  bg: "#edf0f5",
  surface: "#f6f7fa",
  raised: "#e4e9f1",
  border: "#cbd2de",
  "control-border": "#7c889b",
  text: "#222b3c",
  muted: "#59677e",
  accent: "#245dc1",
  "accent-text": "#ffffff",
  selected: "#dbe6f8",
  warning: "#855a0a",
  danger: "#b4233b",
  editor: "#fcfcfd",
  "status-bg": "#e4eaf3",
  "git-modified": "#245dc1",
  "git-added": "#2c6e3f",
  "git-untracked": "#845d1d",
  "git-staged": "#187267",
  "git-renamed": "#7746a6",
  "git-deleted": "#b4233b",
  "git-conflict": "#9a480b",
  comment: "#59677e",
  keyword: "#6d3fc0",
  string: "#346a3a",
  number: "#9a4d16",
  type: "#845e11",
  function: "#24599f",
  tag: "#a83b68",
  delimiter: "#52617a",
  "line-highlight": "#f0f3f8",
  "line-number": "#68758a",
  "selection-inactive": "#e3e7ef",
  "diff-added": "#dceede",
  "diff-deleted": "#f7dfe4",
};
export const workspaceThemes = { dark, light };
export type ThemeName = keyof typeof workspaceThemes;
export const themeName = (value: string | undefined): ThemeName =>
  value === "light" ? "light" : "dark";
export const editorThemeName = (value: string | undefined) =>
  `workspace-${themeName(value)}`;
export function applyWorkspaceTheme(value: string | undefined) {
  const name = themeName(value);
  const root = document.documentElement;
  root.dataset.theme = name;
  root.style.colorScheme = name;
  for (const [key, color] of Object.entries(workspaceThemes[name]))
    root.style.setProperty(`--${key}`, color);
}
export function terminalTheme(value: string | undefined) {
  const name = themeName(value),
    p = workspaceThemes[name];
  return {
    background: p.editor,
    foreground: p.text,
    cursor: p.accent,
    cursorAccent: p.editor,
    selectionBackground: p.selected,
    selectionForeground: p.text,
    black: name === "light" ? "#2b3445" : "#8b98af",
    red: p["git-deleted"],
    green: p["git-added"],
    yellow: p.type,
    blue: p["git-modified"],
    magenta: p["git-renamed"],
    cyan: p["git-staged"],
    white: p.muted,
    brightBlack: p.comment,
    brightRed: p.danger,
    brightGreen: p.string,
    brightYellow: p.warning,
    brightBlue: p.accent,
    brightMagenta: p.keyword,
    brightCyan: name === "light" ? "#136e80" : "#85c9d5",
    brightWhite: p.text,
  };
}
