import {
  act,
  cleanup,
  fireEvent,
  render as renderView,
  screen,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SearchPanel from "../../src/features/search/SearchPanel";
import { useApp } from "../../src/shared/state/store";
import type { Settings } from "../../src/generated/protocol";
import { setQuickOpenPreference } from "../../src/features/search/preferences";
const native = vi.hoisted(() => ({
  call: vi.fn(),
  rpc: vi.fn(),
  load: vi.fn(),
}));
vi.mock("../../src/shared/ipc/client", () => ({
  call: native.call,
  rpc: native.rpc,
  errorText: (error: Error) => error.message,
}));
vi.mock("../../src/features/editor/models", () => ({
  loadDocument: native.load,
  models: new Map(),
  reconcileDocuments: vi.fn(),
}));
// Search request/selection tests; real virtualization and geometry are covered
// in the packaged native interaction suite.
vi.mock("../../src/shared/components/VirtualList", () => ({
  VirtualList: ({
    items,
    onSelect,
    activeIndex,
  }: {
    items: { entry: string; path: string }[];
    onSelect: (item: { entry: string; path: string }) => void;
    activeIndex: number;
  }) => (
    <div role="listbox" aria-label="Search results">
      {items.map((item, index) => (
        <button
          role="option"
          key={item.entry}
          aria-selected={index === activeIndex}
          onClick={() => onSelect(item)}
        >
          {item.path}
        </button>
      ))}
    </div>
  ),
}));
const matches = [
  { entry: "one", path: "one.ts", line: 1, text: "" },
  { entry: "two", path: "two.ts", line: 1, text: "" },
];
// Include the actual modal boundary and siblings outside SearchPanel. Keyboard
// ownership must not depend on the query input or even a panel descendant.
const render = (ui: ReactNode) =>
  renderView(ui, {
    wrapper: ({ children }) => (
      <div className="dialog-content" role="dialog" tabIndex={-1}>
        <h2 tabIndex={-1}>Quick open</h2>
        {children}
        <button>Close</button>
      </div>
    ),
  });
let saved: Settings;
beforeEach(() => {
  vi.useFakeTimers();
  native.call.mockReset();
  native.rpc.mockReset();
  native.load.mockReset();
  native.rpc.mockResolvedValue({ type: "ok" });
  native.load.mockResolvedValue(undefined);
  saved = {
    version: 2,
    git: null,
    theme: "dark",
    fontSize: 14,
    editorSoftWrap: false,
    editorLineNumbers: true,
    quickOpenRegex: false,
    quickOpenIgnored: false,
    recent: [],
    shell: null,
    shellArgs: [],
    terminalFontSize: 13,
    terminalScrollback: 5000,
    autoSaveIdle: true,
    autoSaveDelay: 15,
    autoSaveOnFocusLoss: true,
    keybindings: {},
  };
  native.call.mockImplementation(async (request) => {
    if (request.type === "quickOpenOptions") {
      saved = {
        ...saved,
        quickOpenRegex: request.regex ?? saved.quickOpenRegex,
        quickOpenIgnored: request.ignored ?? saved.quickOpenIgnored,
      };
      return { type: "bootstrap", settings: saved };
    }
    return {
      type: "search",
      generation: request.generation,
      matches,
      truncated: false,
    };
  });
  useApp.setState({
    project: { id: "p", name: "fixture", root: "/fixture", trusted: true },
    busy: 0,
    settings: saved,
    notice: "",
    explorerReveal: null,
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  useApp.setState({
    project: null,
    settings: null,
    busy: 0,
    explorerReveal: null,
  });
});
const tick = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(160);
  });
it("searches the selected file text automatically and opens the keyboard-selected result", async () => {
  const opened = vi.fn();
  render(<SearchPanel names initialQuery=".ts" onOpened={opened} />);
  const query = screen.getByRole("combobox");
  expect(query).toHaveValue(".ts");
  expect(native.call).not.toHaveBeenCalled();
  await tick();
  expect(native.call).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "search",
      scope: "p",
      query: ".ts",
      names: true,
      regex: false,
    }),
    "search",
  );
  fireEvent.keyDown(query, { key: "ArrowDown" });
  expect(query).toHaveFocus();
  expect(screen.getByRole("option", { name: "two.ts" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  fireEvent.keyDown(query, { key: "Enter" });
  await act(async () => {});
  expect(native.load).toHaveBeenCalledExactlyOnceWith("two");
  expect(opened).toHaveBeenCalledOnce();
});
it("sends the exact Quick Open input, including case, whitespace and punctuation", async () => {
  render(<SearchPanel names />);
  const input = screen.getByRole("combobox");
  const query = "  MiXeD.tmp[1].TXT  ";
  fireEvent.change(input, { target: { value: query } });
  expect(input).toHaveValue(query);
  await tick();
  expect(native.call).toHaveBeenCalledWith(
    expect.objectContaining({ type: "search", query, regex: false }),
    "search",
  );
});
it("reveals the selected result with Show in Explorer without opening or navigating an editor", async () => {
  const opened = vi.fn();
  const tabs = [
    {
      id: "current",
      kind: "editor" as const,
      entry: "existing",
      title: "existing.ts",
    },
  ];
  const navigate = { entry: "existing", line: 7 };
  useApp.setState({ tabs, active: "current", navigate });
  render(<SearchPanel names initialQuery=".ts" onOpened={opened} />);
  const button = screen.getByRole("button", { name: /Show in Explorer/ });
  expect(button).toBeDisabled();
  await tick();
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
  fireEvent.click(button);
  expect(useApp.getState().explorerReveal).toEqual({
    scope: "p",
    entry: "two",
  });
  expect(native.load).not.toHaveBeenCalled();
  expect(useApp.getState().tabs).toBe(tabs);
  expect(useApp.getState().active).toBe("current");
  expect(useApp.getState().navigate).toBe(navigate);
  expect(opened).toHaveBeenCalledOnce();
});

it.each([
  { platform: "MacIntel", modifier: { metaKey: true } },
  { platform: "Win32", modifier: { ctrlKey: true } },
])(
  "reveals with the platform modifier plus Enter on $platform, including outside input focus",
  async ({ platform, modifier }) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    const opened = vi.fn();
    render(<SearchPanel names initialQuery=".ts" onOpened={opened} />);
    await tick();
    act(() => {
      fireEvent.keyDown(document.body, { key: "ArrowDown" });
      fireEvent.keyDown(document.body, { key: "Enter", ...modifier });
    });
    expect(useApp.getState().explorerReveal).toEqual({
      scope: "p",
      entry: "two",
    });
    const request = useApp.getState().explorerReveal;
    fireEvent.keyDown(document.body, {
      key: "Enter",
      repeat: true,
      ...modifier,
    });
    expect(useApp.getState().explorerReveal).toBe(request);
    expect(native.load).not.toHaveBeenCalled();
    expect(opened).toHaveBeenCalledOnce();
  },
);

it("activates Show in Explorer with Enter when its button has focus", async () => {
  render(<SearchPanel names initialQuery=".ts" />);
  await tick();
  const button = screen.getByRole("button", { name: /Show in Explorer/ });
  button.focus();
  fireEvent.keyDown(button, { key: "Enter" });
  expect(useApp.getState().explorerReveal).toEqual({
    scope: "p",
    entry: "one",
  });
  expect(native.load).not.toHaveBeenCalled();
});

it("does not reveal an empty result or let modifier Enter escape a newer modal", async () => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  render(<SearchPanel names initialQuery=".ts" />);
  fireEvent.keyDown(document.body, { key: "Enter", metaKey: true });
  expect(useApp.getState().explorerReveal).toBeNull();
  await tick();
  const blocker = document.createElement("div");
  blocker.className = "dialog-content";
  blocker.setAttribute("role", "dialog");
  document.body.append(blocker);
  expect(
    fireEvent.keyDown(document.body, { key: "Enter", metaKey: true }),
  ).toBe(true);
  expect(useApp.getState().explorerReveal).toBeNull();
  expect(native.load).not.toHaveBeenCalled();
  blocker.remove();
});
it("cancels outdated typing and closing searches and ignores their late results", async () => {
  const pending: ((value: unknown) => void)[] = [];
  native.call.mockImplementation(
    () => new Promise((resolve) => pending.push(resolve)),
  );
  const view = render(<SearchPanel names initialQuery="old" />);
  await tick();
  const old = native.call.mock.calls[0][0];
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "new" } });
  expect(native.rpc).toHaveBeenCalledWith({
    type: "cancelSearch",
    scope: "p",
    generation: old.generation,
  });
  await tick();
  const latest = native.call.mock.calls[1][0];
  await act(async () => {
    pending[0]({
      type: "search",
      generation: old.generation,
      matches,
      truncated: false,
    });
  });
  expect(screen.queryAllByRole("option")).toHaveLength(0);
  view.unmount();
  expect(native.rpc).toHaveBeenCalledWith({
    type: "cancelSearch",
    scope: "p",
    generation: latest.generation,
  });
  await act(async () => {
    pending[1]({
      type: "search",
      generation: latest.generation,
      matches,
      truncated: false,
    });
  });
  expect(useApp.getState().busy).toBe(0);
});
it("keeps project content search explicit and reports filename-regex errors inline", async () => {
  const view = render(<SearchPanel />);
  fireEvent.change(screen.getByRole("textbox", { name: "Find in project" }), {
    target: { value: "text" },
  });
  await tick();
  expect(native.call).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  await act(async () => {});
  expect(native.call).toHaveBeenCalledWith(
    expect.objectContaining({ names: false }),
    "search",
  );
  view.unmount();
  const original = native.call.getMockImplementation()!;
  native.call.mockImplementation((request) =>
    request.type === "search"
      ? Promise.reject(new Error("Invalid regular expression"))
      : original(request),
  );
  render(<SearchPanel names initialQuery="[" />);
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Use regular expression" }),
  );
  await tick();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Invalid regular expression",
  );
});

it("does not dismiss a newer picker when an old selected file finishes loading after close", async () => {
  let loaded!: () => void;
  native.load.mockReturnValue(
    new Promise<void>((resolve) => {
      loaded = resolve;
    }),
  );
  const opened = vi.fn();
  const view = render(
    <SearchPanel names initialQuery=".ts" onOpened={opened} />,
  );
  await tick();
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  expect(native.load).toHaveBeenCalledOnce();
  view.unmount();
  await act(async () => {
    loaded();
  });
  expect(opened).not.toHaveBeenCalled();
});

it("persists Regex and Include ignored across closing and reopening the picker", async () => {
  const view = render(<SearchPanel names initialQuery=".ts" />);
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Use regular expression" }),
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "Include ignored" }));
  expect(
    screen.getByRole("checkbox", { name: "Use regular expression" }),
  ).toBeChecked();
  expect(
    screen.getByRole("checkbox", { name: "Include ignored" }),
  ).toBeChecked();
  await tick();
  expect(saved.quickOpenRegex).toBe(true);
  expect(saved.quickOpenIgnored).toBe(true);
  view.unmount();
  render(<SearchPanel names initialQuery=".ts" />);
  expect(
    screen.getByRole("checkbox", { name: "Use regular expression" }),
  ).toBeChecked();
  expect(
    screen.getByRole("checkbox", { name: "Include ignored" }),
  ).toBeChecked();
  await tick();
  expect(native.call).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: "search",
      regex: true,
      ignored: true,
    }),
    "search",
  );
});

it("keeps pending choices through immediate reopening and earlier native broadcasts", async () => {
  const responses: (() => void)[] = [];
  native.call.mockImplementation(
    (request) =>
      new Promise((resolve) => {
        responses.push(() => {
          saved = {
            ...saved,
            quickOpenRegex: request.regex ?? saved.quickOpenRegex,
            quickOpenIgnored: request.ignored ?? saved.quickOpenIgnored,
          };
          resolve({ type: "bootstrap", settings: saved });
        });
      }),
  );
  const view = render(<SearchPanel names />);
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Use regular expression" }),
  );
  view.unmount();
  render(<SearchPanel names />);
  expect(
    screen.getByRole("checkbox", { name: "Use regular expression" }),
  ).toBeChecked();
  fireEvent.click(screen.getByRole("checkbox", { name: "Include ignored" }));
  await act(async () => {});
  expect(responses).toHaveLength(1);
  act(() => useApp.setState({ settings: { ...saved } }));
  expect(
    screen.getByRole("checkbox", { name: "Use regular expression" }),
  ).toBeChecked();
  expect(
    screen.getByRole("checkbox", { name: "Include ignored" }),
  ).toBeChecked();
  await act(async () => responses[0]());
  expect(responses).toHaveLength(2);
  expect(
    screen.getByRole("checkbox", { name: "Include ignored" }),
  ).toBeChecked();
  await act(async () => responses[1]());
  expect(saved.quickOpenRegex).toBe(true);
  expect(saved.quickOpenIgnored).toBe(true);
});

it("reports a failed preference write, restores the saved value and permits the next change", async () => {
  const original = native.call.getMockImplementation()!;
  native.call.mockImplementation((request) =>
    request.type === "quickOpenOptions" && request.regex
      ? Promise.reject(new Error("Preferences disk is full"))
      : original(request),
  );
  render(<SearchPanel names />);
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Use regular expression" }),
  );
  await act(async () => {});
  expect(
    screen.getByRole("checkbox", { name: "Use regular expression" }),
  ).not.toBeChecked();
  expect(useApp.getState().notice).toContain("Preferences disk is full");
  fireEvent.click(screen.getByRole("checkbox", { name: "Include ignored" }));
  await act(async () => {});
  expect(saved.quickOpenIgnored).toBe(true);
});

it("keeps ordinary project search options independent of Quick open preferences", async () => {
  await act(async () => {
    await setQuickOpenPreference("regex", true);
    await setQuickOpenPreference("ignored", true);
  });
  render(<SearchPanel />);
  expect(
    screen.getByRole("checkbox", { name: "Use regular expression" }),
  ).not.toBeChecked();
  expect(
    screen.getByRole("checkbox", { name: "Include ignored" }),
  ).not.toBeChecked();
});

it.each(["Use regular expression", "Include ignored"])(
  "selects with arrows and opens with Enter after focus moves to %s",
  async (label) => {
    render(<SearchPanel names initialQuery=".ts" />);
    await tick();
    const query = screen.getByRole("combobox");
    const option = screen.getByRole("checkbox", { name: label });
    option.focus();
    fireEvent.keyDown(option, { key: "ArrowDown" });
    expect(option).toHaveFocus();
    expect(query).not.toHaveFocus();
    expect(screen.getByRole("option", { name: "two.ts" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.keyDown(query, { key: "ArrowUp" });
    expect(screen.getByRole("option", { name: "one.ts" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.keyDown(query, { key: "ArrowUp" });
    expect(screen.getByRole("option", { name: "one.ts" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.keyDown(query, { key: "ArrowDown" });
    fireEvent.keyDown(query, { key: "ArrowDown" });
    expect(screen.getByRole("option", { name: "two.ts" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    option.focus();
    fireEvent.keyDown(option, { key: "Enter" });
    await act(async () => {});
    expect(native.load).toHaveBeenCalledExactlyOnceWith("two");
  },
);

it.each([
  { isComposing: true },
  { keyCode: 229 },
  { ctrlKey: true },
  { metaKey: true },
  { altKey: true },
])("preserves composition and modified arrows (%j)", async (flags) => {
  render(<SearchPanel names initialQuery=".ts" />);
  await tick();
  fireEvent.keyDown(screen.getByRole("combobox"), {
    key: "ArrowDown",
    ...flags,
  });
  expect(screen.getByRole("option", { name: "one.ts" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(native.load).not.toHaveBeenCalled();
});

it.each(["dialog", "heading", "Close", "body"])(
  "owns arrows, Enter and Escape with focus on %s outside the search panel",
  async (where) => {
    const close = vi.fn();
    render(<SearchPanel names initialQuery=".ts" onClose={close} />);
    await tick();
    const target =
      where === "body"
        ? document.body
        : where === "Close"
          ? screen.getByRole("button", { name: "Close" })
          : screen.getByRole(where);
    (document.activeElement as HTMLElement).blur();
    target.focus();
    expect(screen.getByRole("combobox")).not.toHaveFocus();
    fireEvent.keyDown(target, { key: "ArrowDown", shiftKey: true });
    expect(screen.getByRole("option", { name: "two.ts" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.keyDown(target, { key: "Enter" });
    await act(async () => {});
    expect(native.load).toHaveBeenCalledExactlyOnceWith("two");
    expect(close).not.toHaveBeenCalled();
    fireEvent.keyDown(target, { key: "Escape" });
    expect(close).toHaveBeenCalledOnce();
    expect(screen.getByRole("combobox")).not.toHaveFocus();
  },
);

it("opens the latest selection even before React flushes an arrow update", async () => {
  render(<SearchPanel names initialQuery=".ts" />);
  await tick();
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  });
  await act(async () => {});
  expect(native.load).toHaveBeenCalledExactlyOnceWith("two");
});

it("opens visible streamed matches before the search finishes", async () => {
  let finish!: (value: unknown) => void;
  native.call.mockImplementation(
    () => new Promise((resolve) => (finish = resolve)),
  );
  render(<SearchPanel names initialQuery=".ts" />);
  await tick();
  const request = native.call.mock.calls[0][0];
  act(() => {
    window.dispatchEvent(
      new CustomEvent("search-batch", {
        detail: { scope: "p", generation: request.generation, matches },
      }),
    );
  });
  fireEvent.keyDown(document.body, { key: "ArrowDown" });
  fireEvent.keyDown(document.body, { key: "Enter" });
  await act(async () => {});
  expect(native.load).toHaveBeenCalledExactlyOnceWith("two");
  await act(async () =>
    finish({ type: "search", generation: request.generation, matches }),
  );
});

it("closes an empty picker and releases its keyboard listener on unmount", () => {
  const close = vi.fn();
  const view = render(<SearchPanel names onClose={close} />);
  fireEvent.keyDown(document.body, { key: "ArrowDown" });
  fireEvent.keyDown(document.body, { key: "Enter" });
  expect(native.load).not.toHaveBeenCalled();
  fireEvent.keyDown(document.body, { key: "Escape", repeat: true });
  expect(close).not.toHaveBeenCalled();
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(close).toHaveBeenCalledOnce();
  view.unmount();
  expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(true);
  expect(close).toHaveBeenCalledOnce();
});

it.each(["nested dialog", "menu", "hidden picker", "closing picker"])(
  "yields to %s and resumes when it no longer owns input",
  async (layer) => {
    const close = vi.fn();
    render(<SearchPanel names initialQuery=".ts" onClose={close} />);
    await tick();
    const dialog = screen.getByRole("dialog");
    const blocker = document.createElement("div");
    if (layer === "nested dialog") {
      blocker.className = "dialog-content";
      blocker.setAttribute("role", "dialog");
    } else if (layer === "menu") blocker.setAttribute("role", "menu");
    else if (layer === "hidden picker") dialog.hidden = true;
    else dialog.setAttribute("data-state", "closed");
    document.body.append(blocker);
    for (const key of ["ArrowDown", "Enter", "Escape"])
      expect(fireEvent.keyDown(document.body, { key })).toBe(true);
    expect(native.load).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    blocker.hidden = true;
    dialog.hidden = false;
    dialog.setAttribute("data-state", "open");
    fireEvent.keyDown(document.body, { key: "ArrowDown" });
    fireEvent.keyDown(document.body, { key: "Enter" });
    await act(async () => {});
    expect(native.load).toHaveBeenCalledExactlyOnceWith("two");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(close).toHaveBeenCalledOnce();
    blocker.remove();
  },
);
