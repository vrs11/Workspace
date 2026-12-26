import { editorModulePath } from "./editorModule";
import { $, browser, expect } from "@wdio/globals";
import { ownedFixturePid, shiftSelect } from "./nativeShiftSelection";
import {
  writeFileSync,
  readFileSync,
  existsSync,
  realpathSync,
  statSync,
} from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { resolve, join } from "node:path";
import type * as Monaco from "monaco-editor";
import { explorerAction } from "./terminalActions";
type Probe = Window & { interactionMonaco: typeof Monaco };
async function key(key: string, code = key, init: KeyboardEventInit = {}) {
  await browser.execute(
    (key, code, init) => {
      const target = document.activeElement!;
      for (const type of ["keydown", "keyup"])
        target.dispatchEvent(
          new KeyboardEvent(type, {
            key,
            code,
            bubbles: true,
            cancelable: true,
            ...init,
          }),
        );
    },
    key,
    code,
    init,
  );
}
async function doubleShift() {
  if (process.platform !== "darwin") {
    await key("Shift", "ShiftLeft", { shiftKey: true });
    await key("Shift", "ShiftLeft", { shiftKey: true });
    return;
  }
  const binary = realpathSync(
    process.env.AW_DESKTOP_BINARY ??
      resolve("artifacts/desktop-test/agent-workspace"),
  );
  const processLine = execFileSync("/bin/ps", ["-axo", "pid=,comm="], {
    encoding: "utf8",
  })
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(.*)$/))
    .find(
      (match) =>
        match?.[2] && existsSync(match[2]) && realpathSync(match[2]) === binary,
    );
  if (!processLine) throw Error("Owned desktop fixture not found");
  const helper = resolve("artifacts/desktop-test/shift-taps-macos");
  if (!existsSync(helper))
    execFileSync("/usr/bin/swiftc", [
      "tests/native/shift-taps-macos.swift",
      "-o",
      helper,
    ]);
  execFileSync(helper, [processLine[1]]);
}
function nativeHelper(name: string) {
  const helper = resolve(`artifacts/desktop-test/${name}-macos`);
  const source = resolve(`tests/native/${name}-macos.swift`);
  if (
    !existsSync(helper) ||
    statSync(helper).mtimeMs < statSync(source).mtimeMs
  )
    execFileSync("/usr/bin/swiftc", [source, "-o", helper]);
  return helper;
}
async function pickerKey(
  name: "ArrowDown" | "ArrowUp" | "Enter" | "Escape" | "Cmd+A" | "Cmd+C",
) {
  if (process.platform !== "darwin") return key(name);
  execFileSync(nativeHelper("picker-keys"), [ownedFixturePid(), name]);
}
describe("quick file navigation and keyboard dialog choices", () => {
  it("opens selected editor text with Double Shift, picks files with arrows/Enter and navigates modal choices", async () => {
    await $("h1").waitForDisplayed();
    await $(".recent-projects button").click();
    await $(".trust-banner button").waitForDisplayed();
    await $(".trust-banner button").click();
    await $('[role="dialog"] button.primary').waitForDisplayed();
    expect(
      await browser.execute(() => document.activeElement?.textContent),
    ).toBe("Trust folder");
    await key("ArrowLeft");
    expect(
      await browser.execute(() => document.activeElement?.textContent),
    ).toBe("Cancel");
    await key("Enter");
    await $(".trust-banner button").waitForDisplayed();
    await $(".trust-banner button").click();
    await $('[role="dialog"] button.primary').waitForDisplayed();
    await key("Enter");
    await $('.tree-label[title="hello.ts"]').waitForDisplayed();
    await $('.tree-label[title="hello.ts"]').click();
    await key("Enter");
    await $(".editor-surface textarea.inputarea").waitForExist();
    const path = editorModulePath();
    await browser.execute(async (path) => {
      (window as unknown as Probe).interactionMonaco = (
        await import(path)
      ).monaco;
    }, path);
    await browser.execute(() => {
      const api = (
        window as unknown as {
          __TAURI__: {
            window: { getCurrentWindow(): { setFocus(): Promise<void> } };
            webview: { getCurrentWebview(): { setFocus(): Promise<void> } };
          };
        }
      ).__TAURI__;
      void (async () => {
        try {
          await api.window.getCurrentWindow().setFocus();
          await api.webview.getCurrentWebview().setFocus();
          document.documentElement.dataset.interactionFocus = "ready";
        } catch (error) {
          document.documentElement.dataset.interactionFocus = String(error);
        }
      })();
    });
    await browser.waitUntil(() =>
      browser.execute(() => {
        const state = document.documentElement.dataset.interactionFocus;
        if (state && state !== "ready") throw Error(state);
        return state === "ready";
      }),
    );
    await browser.execute(() => {
      const monaco = (window as unknown as Probe).interactionMonaco;
      const editor = monaco.editor
        .getEditors()
        .find((editor) => editor.getModel()?.getValue().includes("greeting"))!;
      editor.focus();
      editor.setSelection(
        editor
          .getModel()!
          .findMatches("hello", false, false, true, null, false)[0].range,
      );
    });
    await browser.waitUntil(() =>
      browser.execute(() => {
        const editor = (window as unknown as Probe).interactionMonaco.editor
          .getEditors()
          .find((editor) =>
            editor.getModel()?.getValue().includes("greeting"),
          )!;
        return (
          document.hasFocus() &&
          editor.hasTextFocus() &&
          editor.getModel()!.getValueInRange(editor.getSelection()!) === "hello"
        );
      }),
    );
    await doubleShift();
    await $(".palette [role=combobox]").waitForDisplayed();
    expect(await $(".palette [role=combobox]").getValue()).toBe("hello");
    await browser.waitUntil(
      async () => (await $(".palette").$$("[role=option]")).length === 2,
    );
    await key("ArrowDown");
    expect((await $(".palette").getSize()).height).toBeLessThanOrEqual(300);
    expect(
      (await $('.palette [role="listbox"]').getSize()).height,
    ).toBeLessThanOrEqual(90);
    const selected = await $(
      '.palette [role="option"][aria-selected="true"]',
    ).getText();
    await browser.saveScreenshot(
      "artifacts/evidence/desktop/quick-file-picker.png",
    );
    await key("Enter");
    await browser.waitUntil(async () => !(await $(".palette").isExisting()));
    expect(await $(".tab [role=tab][aria-selected=true]").getText()).toContain(
      selected.split(":")[0],
    );
    // A shifted selection/navigation key between taps must not open anything.
    await key("Shift", "ShiftLeft");
    await key("ArrowLeft", "ArrowLeft", { shiftKey: true });
    await key("Shift", "ShiftLeft");
    expect(await $(".palette").isExisting()).toBe(false);
    await explorerAction("New file…", true);
    await $('[role="dialog"] input').waitForDisplayed();
    await $('[role="dialog"] input').setValue("keyboard-cancel.txt");
    await key("ArrowLeft");
    expect(await browser.execute(() => document.activeElement?.tagName)).toBe(
      "INPUT",
    );
    await key("Escape");
    expect(await $('[role="dialog"]').isExisting()).toBe(false);
    await $('.tree-label[title="hello.ts"]').click();
    await doubleShift();
    await $(".palette [role=combobox]").waitForDisplayed();
    expect(await $(".palette [role=combobox]").getValue()).toBe("hello.ts");
    await key("Escape");
    await $('button[aria-label="New terminal"]').click();
    await $(".terminal-view.active-pane .xterm-helper-textarea").waitForExist();
    await browser.execute(() => {
      const input = document.querySelector<HTMLTextAreaElement>(
        ".terminal-view.active-pane .xterm-helper-textarea",
      )!;
      input.focus();
      const clipboard = new DataTransfer();
      clipboard.setData("text/plain", "printf '\\nhello.ts\\n'\n");
      input.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: clipboard,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await $('button[aria-label="Find in terminal"]').click();
    await $('input[aria-label="Find in terminal"]').setValue("hello.ts");
    await browser.waitUntil(async () => {
      await $('button[aria-label="Next match"]').click();
      return (await $(".terminal-find").getText()).includes("Match");
    });
    await key("Escape");
    await doubleShift();
    await $(".palette [role=combobox]").waitForDisplayed();
    expect(await $(".palette [role=combobox]").getValue()).toBe("hello.ts");
    await key("Escape");
    writeFileSync(
      join(process.env.AW_DESKTOP_PROJECT!, "hello.ts"),
      'export const greeting = "changed";\n',
    );
    await $('button[aria-label="Refresh Git"]').click();
    await $('.git-change-row[title="hello.ts"]').waitForDisplayed();
    await browser.execute(() => {
      const row = document
        .querySelector<HTMLElement>('.git-change-row[title="hello.ts"]')!
        .closest<HTMLElement>('[role="treeitem"]')!;
      const tree = row.closest<HTMLElement>('[role="tree"]')!;
      tree.setAttribute("aria-activedescendant", row.id);
      tree.focus();
    });
    await doubleShift();
    await $(".palette [role=combobox]").waitForDisplayed();
    expect(await $(".palette [role=combobox]").getValue()).toBe("hello.ts");
    await key("Escape");
    writeFileSync(
      "artifacts/evidence/desktop/keyboard-interactions.json",
      JSON.stringify(
        {
          timestamp: new Date().toISOString(),
          selectedQuery: "hello",
          matchingFiles: 2,
          defaultChoiceFocused: true,
          arrowEnterCancel: true,
          arrowEnterConfirm: true,
          inputCaretPreserved: true,
          escapeCancel: true,
          shiftSelectionPreserved: true,
          explorerSelection: true,
          gitSelection: true,
          terminalSelection: true,
          profile:
            "native WebKit; native macOS Shift modifier events, public Monaco selection, terminal search selection and real virtualized file results; not physical-device certification",
        },
        null,
        2,
      ) + "\n",
    );
  });
  it("opens Quick open on release of a Shift selection in Codex", async function () {
    const codex = process.env.AW_DESKTOP_CODEX;
    if (!codex) this.skip();
    const quote = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'";
    await $('button[aria-label="New terminal"]').click();
    await $(".terminal-view.active-pane .xterm-helper-textarea").waitForExist();
    const paste = async (text: string) =>
      browser.execute((text) => {
        const input = document.querySelector<HTMLTextAreaElement>(
          ".terminal-view.active-pane .xterm-helper-textarea",
        )!;
        input.focus();
        const data = new DataTransfer();
        data.setData("text/plain", text);
        input.dispatchEvent(
          new ClipboardEvent("paste", {
            clipboardData: data,
            bubbles: true,
            cancelable: true,
          }),
        );
      }, text);
    const copy = async () =>
      browser.execute(() => {
        const data = new DataTransfer();
        document
          .querySelector(".terminal-view.active-pane .xterm-helper-textarea")!
          .dispatchEvent(
            new ClipboardEvent("copy", {
              clipboardData: data,
              bubbles: true,
              cancelable: true,
            }),
          );
        return data.getData("text/plain");
      });
    await paste(
      `${quote(codex!)} --no-daemon -c check_for_update_on_startup=false\r`,
    );
    let trusted = false;
    await browser.waitUntil(
      async () => {
        await browser.execute(() =>
          window.dispatchEvent(
            new CustomEvent("workspace-command", {
              detail: "terminal.selectAll",
              cancelable: true,
            }),
          ),
        );
        const text = await copy();
        if (!trusted && text.includes("Trust this folder?")) {
          trusted = true;
          await key("Enter", "Enter", { keyCode: 13, which: 13 });
          return false;
        }
        return (
          trusted &&
          !text.includes("Trust this folder?") &&
          (text.includes("? for shortcuts") ||
            text.includes("context left") ||
            text.includes("›"))
        );
      },
      { timeout: 30000, timeoutMsg: "Installed Codex did not show its TUI" },
    );
    await paste("hello.ts");
    await browser.waitUntil(
      async () => {
        await browser.execute(() =>
          window.dispatchEvent(
            new CustomEvent("workspace-command", {
              detail: "terminal.selectAll",
              cancelable: true,
            }),
          ),
        );
        const text = await copy();
        return (
          text.includes("hello.ts") && text.includes("tab to queue message")
        );
      },
      {
        timeout: 30000,
        timeoutMsg:
          "Codex did not finish initializing the draft and session footer",
      },
    );
    await $(
      '.terminal-view.active-pane .terminal-emulator[data-terminal-graphics-ready="true"]',
    ).waitForExist();
    const locate = async () => {
      await browser.execute(() =>
        window.dispatchEvent(
          new CustomEvent("workspace-command", {
            detail: "terminal.selectAll",
            cancelable: true,
          }),
        ),
      );
      const lines = (await copy()).split(/\r?\n/);
      const row = lines.findLastIndex((line) => line.includes("hello.ts"));
      if (row < 0) throw Error("Codex draft missing from its visible buffer");
      const column = [...lines[row].slice(0, lines[row].indexOf("hello.ts"))]
        .length;
      return browser.execute(
        (row, column, total) => {
          const input = document.querySelector<HTMLTextAreaElement>(
            ".terminal-view.active-pane .xterm-helper-textarea",
          )!;
          const screen = document.querySelector<HTMLElement>(
            ".terminal-view.active-pane .xterm-screen",
          )!;
          const cell = input.getBoundingClientRect(),
            box = screen.getBoundingClientRect();
          const rows = Math.round(box.height / cell.height);
          const visibleRow = row - Math.max(0, total - rows);
          if (visibleRow < 0 || visibleRow >= rows)
            throw Error("Codex draft is outside the viewport");
          return {
            x: box.left + (column + 8) * cell.width,
            y: box.top + (visibleRow + 0.5) * cell.height,
            width: cell.width,
            mouse: !!input.closest(".enable-mouse-events"),
          };
        },
        row,
        column,
        lines.length,
      );
    };
    const point = await locate();
    expect(point.mouse).toBe(true);
    await browser.execute(() => {
      const trace: object[] = [];
      (
        window as unknown as { shiftSelectionTrace: object[] }
      ).shiftSelectionTrace = trace;
      for (const type of [
        "pointerdown",
        "mousedown",
        "pointerup",
        "mouseup",
        "keydown",
        "keyup",
        "blur",
      ])
        window.addEventListener(
          type,
          (event) => {
            const input = event as MouseEvent & KeyboardEvent;
            trace.push({
              type,
              key: input.key,
              shift: input.shiftKey,
              trusted: event.isTrusted,
              selecting: document
                .querySelector(".terminal-view.active-pane .terminal-emulator")
                ?.getAttribute("data-terminal-selecting"),
            });
          },
          true,
        );
    });
    await shiftSelect(
      {
        x: Math.round(point.x - point.width * 8),
        y: Math.round(point.y),
      },
      { x: Math.round(point.x), y: Math.round(point.y) },
    );
    const selected = await copy();
    writeFileSync(
      "artifacts/evidence/desktop/shift-selection-trace.json",
      JSON.stringify(
        await browser.execute(
          () =>
            (window as unknown as { shiftSelectionTrace: object[] })
              .shiftSelectionTrace,
        ),
        null,
        2,
      ),
    );
    expect(selected).toBe("hello.ts");
    writeFileSync(
      "artifacts/evidence/desktop/codex-selection.json",
      JSON.stringify({ point, selected }, null, 2),
    );
    await $(".palette [role=combobox]").waitForDisplayed();
    expect(await $(".palette [role=combobox]").getValue()).toBe("hello.ts");
    await browser.waitUntil(
      async () => (await $(".palette").$$("[role=option]")).length > 0,
    );
    expect(await $(".palette").$("[role=option]").getText()).toContain(
      "hello.ts",
    );
    await key("Escape");
    await browser.waitUntil(async () => !(await $(".palette").isExisting()));
    const wordPoint = await locate();
    await browser.execute((point) => {
      const screen = document.querySelector(
        ".terminal-view.active-pane .xterm-screen",
      )!;
      // A real double-click includes its first click, which also replaces
      // locate()'s Select All through xterm's normal selection lifecycle.
      for (const detail of [1, 2]) {
        const init = {
          bubbles: true,
          cancelable: true,
          button: 0,
          detail,
          shiftKey: true,
          clientX: point.x - point.width * 4,
          clientY: point.y,
        };
        screen.dispatchEvent(
          new MouseEvent("mousedown", { ...init, buttons: 1 }),
        );
        document.dispatchEvent(
          new MouseEvent("mouseup", { ...init, buttons: 0 }),
        );
      }
    }, wordPoint);
    const wordSelection = await copy();
    expect(wordSelection).toBe("hello.ts");
    await $(".palette [role=combobox]").waitForDisplayed();
    expect(await $(".palette [role=combobox]").getValue()).toBe("hello.ts");
    await key("Escape");
    writeFileSync(
      "artifacts/evidence/desktop/codex-selection.json",
      JSON.stringify(
        {
          point,
          selected,
          wordSelection,
          selectionSource: "xterm native selection, identical to Copy",
          query: "hello.ts",
          mouseSelection: true,
          doubleClickSelection: true,
          opensOnMouseRelease: true,
          promptSubmitted: false,
        },
        null,
        2,
      ),
    );
  });
  it("preserves program mouse input and opens only for completed Shift selections", async () => {
    const project = process.env.AW_DESKTOP_PROJECT!;
    const script = join(project, ".workspace-mouse-probe.py");
    const events = join(project, ".workspace-mouse-events.bin");
    writeFileSync(script, readFileSync("tests/native/mouse-selection.py"));
    const quote = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'";
    await $('button[aria-label="New terminal"]').click();
    await $(".terminal-view.active-pane .xterm-helper-textarea").waitForExist();
    await browser.execute(
      (command) => {
        const input = document.querySelector<HTMLTextAreaElement>(
          ".terminal-view.active-pane .xterm-helper-textarea",
        )!;
        input.focus();
        const data = new DataTransfer();
        data.setData("text/plain", command);
        input.dispatchEvent(
          new ClipboardEvent("paste", {
            clipboardData: data,
            bubbles: true,
            cancelable: true,
          }),
        );
      },
      `python3 ${quote(script)} ${quote(events)}\r`,
    );
    const copy = () =>
      browser.execute(() => {
        const data = new DataTransfer();
        document
          .querySelector(".terminal-view.active-pane .xterm-helper-textarea")!
          .dispatchEvent(
            new ClipboardEvent("copy", {
              clipboardData: data,
              bubbles: true,
              cancelable: true,
            }),
          );
        return data.getData("text/plain");
      });
    await browser.waitUntil(async () => {
      await browser.execute(() =>
        window.dispatchEvent(
          new CustomEvent("workspace-command", {
            detail: "terminal.selectAll",
            cancelable: true,
          }),
        ),
      );
      return (await copy()).includes("MOUSE PROBE READY");
    });
    const wordClick = (double = true, shift = false) =>
      browser.execute(
        (double, shift) => {
          const input = document.querySelector<HTMLTextAreaElement>(
            ".terminal-view.active-pane .xterm-helper-textarea",
          )!;
          const screen = document.querySelector<HTMLElement>(
            ".terminal-view.active-pane .xterm-screen",
          )!;
          input.focus();
          const cell = input.getBoundingClientRect(),
            box = screen.getBoundingClientRect();
          const init = {
            bubbles: true,
            cancelable: true,
            button: 0,
            shiftKey: shift,
            clientX: box.left + cell.width * 7.5,
            clientY: box.top + cell.height * 0.5,
          };
          for (const detail of double ? [1, 2] : [1]) {
            screen.dispatchEvent(
              new MouseEvent("mousedown", { ...init, detail, buttons: 1 }),
            );
            document.dispatchEvent(
              new MouseEvent("mouseup", { ...init, detail, buttons: 0 }),
            );
          }
        },
        double,
        shift,
      );
    // Clear the readiness Select All without opening anything.
    await wordClick(false, true);
    expect(await copy()).toBe("");
    expect(await $(".palette").isExisting()).toBe(false);
    await wordClick();
    expect(await copy()).toBe("");
    await browser.waitUntil(() => readFileSync(events, "utf8").includes(";1m"));
    expect(await $(".palette").isExisting()).toBe(false);
    expect(await copy()).toBe("");
    const programReports = readFileSync(events, "utf8");
    expect(programReports.replaceAll("\x1b", "ESC")).toMatch(
      /ESC\[<0;\d+;\d+M/,
    );
    expect(programReports.replaceAll("\x1b", "ESC")).toMatch(
      /ESC\[<0;\d+;\d+m/,
    );
    await wordClick(true, true);
    const nativeSelection = await copy();
    expect(nativeSelection).toBe("probe/日本語-file.ts");
    await $(".palette [role=combobox]").waitForDisplayed();
    expect(await $(".palette [role=combobox]").getValue()).toBe(
      nativeSelection,
    );
    await key("Escape");
    expect(readFileSync(events, "utf8")).toBe(programReports);
    await browser.execute(() =>
      document
        .querySelector<HTMLTextAreaElement>(
          ".terminal-view.active-pane .xterm-helper-textarea",
        )!
        .focus(),
    );
    await doubleShift();
    await $(".palette [role=combobox]").waitForDisplayed();
    expect(await $(".palette [role=combobox]").getValue()).toBe(
      nativeSelection,
    );
    await key("Escape");
    await wordClick(false, true);
    expect(await copy()).toBe("");
    expect(await $(".palette").isExisting()).toBe(false);
    await doubleShift();
    await $(".palette [role=combobox]").waitForDisplayed();
    expect(await $(".palette [role=combobox]").getValue()).toBe("");
    await key("Escape");
    for (const cancel of ["Escape", "shift-up", "blur"]) {
      await browser.execute((cancel) => {
        const input = document.querySelector<HTMLTextAreaElement>(
          ".terminal-view.active-pane .xterm-helper-textarea",
        )!;
        const screen = document.querySelector<HTMLElement>(
          ".terminal-view.active-pane .xterm-screen",
        )!;
        input.focus();
        const cell = input.getBoundingClientRect(),
          box = screen.getBoundingClientRect();
        const init = {
          bubbles: true,
          cancelable: true,
          shiftKey: true,
          button: 0,
          detail: 1,
          clientX: box.left + 1,
          clientY: box.top + cell.height * 0.5,
        };
        screen.dispatchEvent(
          new MouseEvent("mousedown", { ...init, buttons: 1 }),
        );
        document.dispatchEvent(
          new MouseEvent("mousemove", {
            ...init,
            buttons: 1,
            clientX: box.left + cell.width * 20,
          }),
        );
        if (cancel === "blur") window.dispatchEvent(new Event("blur"));
        else
          input.dispatchEvent(
            new KeyboardEvent(cancel === "Escape" ? "keydown" : "keyup", {
              key: cancel === "Escape" ? "Escape" : "Shift",
              bubbles: true,
            }),
          );
        document.dispatchEvent(
          new MouseEvent("mouseup", { ...init, buttons: 0 }),
        );
      }, cancel);
      expect(await $(".palette").isExisting()).toBe(false);
      expect(await copy()).toBe("");
    }
    const beforeScroll = readFileSync(events).length;
    await browser.execute(() => {
      const screen = document.querySelector(
        ".terminal-view.active-pane .xterm-screen",
      )!;
      const box = screen.getBoundingClientRect();
      screen.dispatchEvent(
        new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          deltaY: 80,
          clientX: box.left + 20,
          clientY: box.top + 10,
        }),
      );
    });
    await browser.waitUntil(() => readFileSync(events).length > beforeScroll);
    writeFileSync(
      "artifacts/evidence/desktop/terminal-native-selection.json",
      JSON.stringify(
        {
          nativeSelection,
          queryMatchesCopy: true,
          clearedSelectionHasEmptyQuery: true,
          programReports,
          onlyShiftSelectionSuppressesReports: true,
          scrollingPreserved: true,
          unicodeWordSelection: true,
          cancellationsDoNotOpen: true,
        },
        null,
        2,
      ),
    );
    await key("c", "KeyC", { ctrlKey: true, keyCode: 67, which: 67 });
  });
  it("starts a fresh Shift selection in a plain shell and opens on mouse release", async () => {
    await $('button[aria-label="New terminal"]').click();
    await $(".terminal-view.active-pane .xterm-helper-textarea").waitForExist();
    await browser.execute(() => {
      const input = document.querySelector<HTMLTextAreaElement>(
        ".terminal-view.active-pane .xterm-helper-textarea",
      )!;
      input.focus();
      const data = new DataTransfer();
      data.setData(
        "text/plain",
        "printf '\\033[2J\\033[H%s\\n' 'shell-native-file.ts'\r",
      );
      input.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await browser.waitUntil(() =>
      browser.execute(() => {
        window.dispatchEvent(
          new CustomEvent("workspace-command", {
            detail: "terminal.selectAll",
            cancelable: true,
          }),
        );
        const data = new DataTransfer();
        document
          .querySelector(".terminal-view.active-pane .xterm-helper-textarea")!
          .dispatchEvent(
            new ClipboardEvent("copy", {
              clipboardData: data,
              bubbles: true,
              cancelable: true,
            }),
          );
        return data
          .getData("text/plain")
          .split(/\r?\n/)
          .includes("shell-native-file.ts");
      }),
    );
    const point = await browser.execute(() => {
      const input = document.querySelector<HTMLTextAreaElement>(
        ".terminal-view.active-pane .xterm-helper-textarea",
      )!;
      const screen = document.querySelector<HTMLElement>(
        ".terminal-view.active-pane .xterm-screen",
      )!;
      const box = screen.getBoundingClientRect(),
        cell = input.getBoundingClientRect();
      return {
        x: box.left + 1,
        y: box.top + cell.height * 0.5,
        end: box.left + cell.width * 20,
        mouse: !!input.closest(".enable-mouse-events"),
      };
    });
    expect(point.mouse).toBe(false);
    await shiftSelect(point, { x: point.end, y: point.y });
    await $(".palette [role=combobox]").waitForDisplayed();
    expect(await $(".palette [role=combobox]").getValue()).toBe(
      "shell-native-file.ts",
    );
    await key("Escape");
  });
  it("remembers Quick open preferences and owns native arrows, Enter and Escape throughout the modal", async () => {
    const project = process.env.AW_DESKTOP_PROJECT!;
    const preferences = join(process.env.AW_DESKTOP_DATA!, "settings.json");
    writeFileSync(join(project, ".gitignore"), "ignored-picker.ts\n");
    writeFileSync(
      join(project, "ignored-picker.ts"),
      "export const ignored = true;\n",
    );
    const openPicker = async () => {
      await browser.execute(() =>
        window.dispatchEvent(
          Object.assign(
            new CustomEvent("workspace-command", {
              detail: "app.quickOpen",
              cancelable: true,
            }),
            { selectionQuery: "" },
          ),
        ),
      );
      await $(".palette [role=combobox]").waitForDisplayed();
      await $(".palette [role=combobox]").setValue("\\.ts$");
    };
    await openPicker();
    await $('.palette input[aria-label="Use regular expression"]').click();
    const ignored = $('.palette input[type="checkbox"]:not([aria-label])');
    await ignored.click();
    await browser.waitUntil(() => {
      const saved = JSON.parse(readFileSync(preferences, "utf8"));
      return saved.quickOpenRegex === true && saved.quickOpenIgnored === true;
    });
    await browser.waitUntil(
      async () => (await $(".palette").$$("[role=option]")).length === 3,
    );
    await pickerKey("Escape");
    await $(".palette").waitForExist({ reverse: true });
    await openPicker();
    expect(
      await $(
        '.palette input[aria-label="Use regular expression"]',
      ).isSelected(),
    ).toBe(true);
    expect(
      await $('.palette input[type="checkbox"]:not([aria-label])').isSelected(),
    ).toBe(true);
    await browser.waitUntil(
      async () => (await $(".palette").$$("[role=option]")).length === 3,
    );
    const all = await $(".palette").$$("[role=option]");
    const first = await all[0].getText();
    const second = await all[1].getText();
    // Title and shell are outside SearchPanel; body focus is outside the modal.
    // None of these keys may require moving focus back to the query input.
    for (const focus of ["checkbox", "title", "shell", "body"]) {
      await browser.execute((focus) => {
        if (focus === "body") {
          (document.activeElement as HTMLElement).blur();
          return;
        }
        const target = document.querySelector<HTMLElement>(
          focus === "checkbox"
            ? '.palette input[aria-label="Use regular expression"]'
            : focus === "title"
              ? ".palette h2"
              : focus === "shell"
                ? ".palette"
                : "body",
        )!;
        target.tabIndex = -1;
        target.focus();
      }, focus);
      if (focus === "body")
        expect(
          await browser.execute(() => document.activeElement === document.body),
        ).toBe(true);
      expect(
        await browser.execute(
          () => document.activeElement?.getAttribute("role") === "combobox",
        ),
      ).toBe(false);
      await pickerKey("ArrowDown");
      await browser.waitUntil(
        async () =>
          (await $(
            '.palette [role="option"][aria-selected="true"]',
          ).getText()) === second,
      );
      expect(
        await browser.execute(
          () => document.activeElement?.getAttribute("role") === "combobox",
        ),
      ).toBe(false);
      await pickerKey("ArrowUp");
      await browser.waitUntil(
        async () =>
          (await $(
            '.palette [role="option"][aria-selected="true"]',
          ).getText()) === first,
      );
    }
    await pickerKey("Escape");
    await $(".palette").waitForExist({ reverse: true });
    await openPicker();
    await browser.waitUntil(
      async () => (await $(".palette").$$("[role=option]")).length === 3,
    );
    await browser.execute(() => {
      const modal = document.querySelector<HTMLElement>(".palette")!;
      modal.focus();
    });
    await pickerKey("ArrowDown");
    await browser.waitUntil(
      async () =>
        (await $(
          '.palette [role="option"][aria-selected="true"]',
        ).getText()) === second,
    );
    await pickerKey("ArrowUp");
    await browser.waitUntil(
      async () =>
        (await $(
          '.palette [role="option"][aria-selected="true"]',
        ).getText()) === first,
    );
    await pickerKey("ArrowDown");
    const selected = await $(
      '.palette [role="option"][aria-selected="true"]',
    ).getText();
    await pickerKey("Enter");
    await $(".palette").waitForExist({ reverse: true });
    expect(
      await $('.tab [role="tab"][aria-selected="true"]').getText(),
    ).toContain(selected);
    writeFileSync(
      "artifacts/evidence/desktop/quick-open-preferences.json",
      JSON.stringify(
        {
          persistedRegex: true,
          persistedIgnored: true,
          ignoredFileIncluded: true,
          arrowDown: true,
          arrowUp: true,
          enterOpensSelection: true,
          nonInputFocus: ["checkbox", "title", "shell", "body"],
          escapeClosesWithoutInputFocus: true,
          keyboard:
            process.platform === "darwin"
              ? "native CGEvents"
              : "desktop driver",
        },
        null,
        2,
      ),
    );
  });
});

describe("terminal text input", () => {
  it("sends terminal text and composition edits to the PTY without replaying previous keys", async function () {
    if (process.platform === "win32") this.skip();
    if (await $(".recent-projects button").isDisplayed()) {
      await $(".recent-projects button").click();
      await $(".trust-banner button").waitForDisplayed();
      await $(".trust-banner button").click();
      await $('[role="dialog"] button.primary').click();
    }
    const newTerminal = $('button[aria-label="New terminal"]');
    if (!(await newTerminal.isDisplayed()))
      await $('[aria-label="Terminal"]').click();
    await newTerminal.click();
    await $(".terminal-view.active-pane .xterm-helper-textarea").waitForExist();

    const output = join(process.env.AW_DESKTOP_DATA!, "terminal-key-input.bin");
    const fixture = resolve("tests/fixtures/terminal-drop-reader.mjs");
    const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
    const command = `exec ${quote(process.execPath)} ${quote(fixture)} ${quote(output)}\r`;
    await browser.execute((command) => {
      const input = document.querySelector<HTMLTextAreaElement>(
        ".terminal-view.active-pane .xterm-helper-textarea",
      )!;
      input.focus();
      const clipboard = new DataTransfer();
      clipboard.setData("text/plain", command);
      input.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: clipboard,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, command);
    await browser.waitUntil(() => existsSync(output + ".ready"));

    await browser.execute(() => {
      const input = document.querySelector<HTMLTextAreaElement>(
        ".terminal-view.active-pane .xterm-helper-textarea",
      )!;
      const key = (
        type: string,
        key: string,
        keyCode: number,
        charCode = 0,
      ) => {
        const event = new KeyboardEvent(type, {
          key,
          bubbles: true,
          cancelable: true,
        });
        Object.defineProperties(event, {
          keyCode: { value: keyCode },
          charCode: { value: charCode },
          which: { value: charCode || keyCode },
        });
        return input.dispatchEvent(event);
      };
      for (const char of "HELLO WORLD") {
        const code = char.charCodeAt(0);
        if (key("keydown", char, code) && key("keypress", char, code, code))
          input.value += char; // Synthetic keypresses need the browser's default edit simulated.
        key("keyup", char, code);
      }
      // The platform may stage a new base letter before replacing it with an accent.
      input.value += "e";
      key("keydown", "Process", 229);
      input.value = input.value.slice(0, -1) + "é";
      key("keyup", "Process", 229);
    });
    await browser.waitUntil(() => readFileSync(output, "utf8").includes("é"));
    expect(readFileSync(output, "utf8")).toBe("HELLO WORLDé");
    await browser.execute(async () => {
      const input = document.querySelector<HTMLTextAreaElement>(
        ".terminal-view.active-pane .xterm-helper-textarea",
      )!;
      const compose = (type: string, data: string) =>
        input.dispatchEvent(
          new CompositionEvent(type, { data, bubbles: true }),
        );
      compose("compositionstart", "");
      compose("compositionupdate", "日本");
      input.value = "日本";
      const inputBeforeCommit = input.value;
      input.dispatchEvent(
        new KeyboardEvent("keyup", { key: "Process", isComposing: true }),
      );
      if (input.value !== inputBeforeCommit)
        throw new Error("The uncommitted composition was cleared");
      compose("compositionend", "日本");
      await new Promise((done) => setTimeout(done, 20));
      if (input.value !== "")
        throw new Error("The committed composition remained in the textarea");
    });
    await browser.waitUntil(() =>
      readFileSync(output, "utf8").endsWith("日本"),
    );
    expect(readFileSync(output, "utf8")).toBe("HELLO WORLDé日本");
  });
});

describe("focused editing actions", () => {
  it("scopes editing shortcuts and context menus to the focused text", async function () {
    if (process.platform !== "darwin") this.skip();
    const native =
      execFileSync(nativeHelper("picker-keys"), ["--available"], {
        encoding: "utf8",
      }).trim() === "true";
    const command = async (letter: "a" | "c") => {
      if (native) await pickerKey(letter === "a" ? "Cmd+A" : "Cmd+C");
      else
        await key(letter, letter === "a" ? "KeyA" : "KeyC", { metaKey: true });
    };
    const clipboard = spawn(
      nativeHelper("file-clipboard"),
      ["serve", process.env.AW_DESKTOP_PROJECT!],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    let replies = "";
    clipboard.stdout.on("data", (value) => {
      replies += value;
    });
    const clip = async (action: object) => {
      const before = replies.split("\n").length;
      clipboard.stdin.write(JSON.stringify(action) + "\n");
      await browser.waitUntil(() => replies.split("\n").length > before, {
        timeout: 5000,
      });
      return JSON.parse(replies.trim().split("\n").at(-1)!);
    };
    try {
      await browser.waitUntil(() => replies.includes('"ready":true'), {
        timeout: 5000,
      });
      if (await $(".recent-projects button").isDisplayed()) {
        await $(".recent-projects button").click();
        await $(".trust-banner button").waitForDisplayed();
        await $(".trust-banner button").click();
        await $('[role="dialog"] button.primary').click();
      }
      await $('.tree-label[title="hello.ts"]').waitForExist();
      await browser.execute(() => {
        document
          .querySelector('.tree-label[title="hello.ts"]')!
          .closest('[role="treeitem"]')!
          .dispatchEvent(
            new MouseEvent("dblclick", { bubbles: true, detail: 2 }),
          );
      });
      await $(".main-editor textarea.inputarea").waitForExist();
      const expected = await browser.execute(async (path) => {
        const { monaco } = await import(path);
        (window as unknown as Probe).interactionMonaco = monaco;
        const editor = monaco.editor
          .getEditors()
          .find((editor: Monaco.editor.ICodeEditor) => editor.getModel())!;
        editor.setPosition({ lineNumber: 1, column: 1 });
        editor.focus();
        return editor.getModel().getValue();
      }, editorModulePath());
      const selectedText = () =>
        browser.execute(() => {
          const editor = (window as unknown as Probe).interactionMonaco.editor
            .getEditors()
            .find((editor) => editor.getModel())!;
          return editor.getModel()!.getValueInRange(editor.getSelection()!);
        });
      await command("a");
      await browser.waitUntil(async () => (await selectedText()) === expected);
      expect(["", expected]).toContain(
        await browser.execute(() => String(window.getSelection())),
      );
      await command("c");
      await browser.waitUntil(
        async () =>
          (await clip({ action: "verify-text", text: expected })).matches,
      );
      const word = await browser.execute(() => {
        const editor = (window as unknown as Probe).interactionMonaco.editor
          .getEditors()
          .find((editor) => editor.getModel())!;
        const selection = {
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: 1,
          endColumn: 7,
        };
        editor.setSelection(selection);
        return editor.getModel()!.getValueInRange(selection);
      });
      const context = (selector: string) =>
        browser.execute((selector) => {
          const node = document.querySelector<HTMLElement>(selector)!;
          const rect = node.getBoundingClientRect();
          const x = rect.left + 12,
            y = rect.top + 8;
          document.elementFromPoint(x, y)!.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              button: 2,
              clientX: x,
              clientY: y,
            }),
          );
        }, selector);
      await context(".main-editor .view-line");
      const editorMenu = $(".context-view.monaco-menu-container");
      await editorMenu.waitForDisplayed();
      expect(await selectedText()).toBe(word);
      await browser.execute(async () => {
        // Monaco waits 100 ms before attaching the menu's mouseup handler.
        await new Promise((resolve) => setTimeout(resolve, 125));
        const copy = [
          ...document.querySelectorAll(
            ".context-view.monaco-menu-container .action-label",
          ),
        ].find((item) => item.textContent === "Copy")!;
        copy.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      });
      await editorMenu.waitForDisplayed({ reverse: true });
      await browser.waitUntil(
        async () => (await clip({ action: "verify-text", text: word })).matches,
        { timeoutMsg: "The editor menu did not copy the selected word" },
      );

      const newTerminal = $('button[aria-label="New terminal"]');
      if (!(await newTerminal.isDisplayed()))
        await $('[aria-label="Terminal"]').click();
      await newTerminal.click();
      await $(
        ".terminal-view.active-pane .xterm-helper-textarea",
      ).waitForExist();
      await browser.execute(() => {
        const input = document.querySelector<HTMLTextAreaElement>(
          ".terminal-view.active-pane .xterm-helper-textarea",
        )!;
        input.focus();
        const data = new DataTransfer();
        data.setData(
          "text/plain",
          "printf '\\nWORKSPACE_EDIT_TERMINAL_FIXTURE\\n'\n",
        );
        input.dispatchEvent(
          new ClipboardEvent("paste", {
            clipboardData: data,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      await command("a");
      expect(await browser.execute(() => String(window.getSelection()))).toBe(
        "",
      );
      await context(".terminal-view.active-pane .xterm-screen");
      const terminalMenu = $(
        '[role="menu"][aria-label="Terminal text actions"]',
      );
      await terminalMenu.waitForDisplayed();
      const copy = terminalMenu.$("div=Copy");
      expect(await copy.getAttribute("data-disabled")).toBeNull();
      await copy.click();
      await browser.waitUntil(
        async () =>
          (
            await clip({
              action: "verify-text",
              text: "WORKSPACE_EDIT_TERMINAL_FIXTURE",
              contains: true,
            })
          ).matches,
      );
      await terminalMenu.waitForDisplayed({ reverse: true });
      await browser.execute(async () => {
        const api = (
          window as unknown as {
            __TAURI__: {
              event: { emit(name: string, value: string): Promise<void> };
            };
          }
        ).__TAURI__;
        const editor = (window as unknown as Probe).interactionMonaco.editor
          .getEditors()
          .find((editor) => editor.getModel())!;
        editor.focus();
        await api.event.emit("workspace-edit-command", "copy");
      });
      await browser.waitUntil(
        async () => (await clip({ action: "verify-text", text: word })).matches,
      );
      await browser.execute(() =>
        document
          .querySelector<HTMLElement>(
            ".terminal-view.active-pane .xterm-helper-textarea",
          )!
          .focus(),
      );
      await command("c");
      await browser.waitUntil(
        async () =>
          (
            await clip({
              action: "verify-text",
              text: "WORKSPACE_EDIT_TERMINAL_FIXTURE",
              contains: true,
            })
          ).matches,
      );
      writeFileSync(
        "artifacts/evidence/desktop/native-edit-shortcuts.json",
        JSON.stringify(
          {
            nativeKeys: native,
            clipboard: "system pasteboard",
            menus: ["editor", "terminal"],
          },
          null,
          2,
        ),
      );
    } finally {
      if (clipboard.exitCode === null && replies.includes('"ready":true'))
        await clip({ action: "restore" });
      clipboard.stdin.end();
    }
  });
});
