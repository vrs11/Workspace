import { $, $$, browser, expect } from "@wdio/globals";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const shellQuote = (value: string) =>
  "'" + value.replaceAll("'", "'\\''") + "'";
async function point(selector: string, padding = false) {
  const local = await browser.execute(
    async (selector, padding) => {
      const element = document.querySelector<HTMLElement>(selector)!;
      const api = (
        window as unknown as {
          __TAURI__: {
            window: {
              getCurrentWindow(): {
                innerSize(): Promise<{ width: number; height: number }>;
                outerSize(): Promise<{ width: number; height: number }>;
              };
            };
          };
        }
      ).__TAURI__;
      const win = api.window.getCurrentWindow();
      const [inner, outer] = await Promise.all([
        win.innerSize(),
        win.outerSize(),
      ]);
      const rect = element.getBoundingClientRect();
      const x = rect.left + (padding ? 1 : Math.min(rect.width / 2, 70));
      const y = rect.top + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      if (!hit || !element.contains(hit))
        throw Error("Prepared drag point is covered: " + selector);
      if (padding && hit !== element)
        throw Error("Padding case must hit the terminal surface itself");
      return {
        x,
        y,
        width: window.innerWidth,
        height: window.innerHeight,
        inner,
        outer,
      };
    },
    selector,
    padding,
  );
  const binary = process.env.AW_DESKTOP_BINARY!;
  const processes = execFileSync("/bin/ps", ["-axo", "pid=,comm="], {
    encoding: "utf8",
  });
  const ownedProcess = processes
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(.*)$/))
    .find((match) => match?.[2] === binary);
  if (!ownedProcess) throw Error("Owned native test process not found");
  const native = JSON.parse(
    execFileSync(
      resolve("artifacts/desktop-test/webview-geometry-macos"),
      [ownedProcess[1]],
      { encoding: "utf8" },
    ),
  ) as { kind: string; x: number; y: number; width: number; height: number };
  let frame = native;
  if (native.kind === "window") {
    const scale = native.width / local.outer.width;
    const border = Math.max(
      0,
      ((local.outer.width - local.inner.width) * scale) / 2,
    );
    frame = {
      ...native,
      x: native.x + border,
      y: native.y + (local.outer.height - local.inner.height) * scale - border,
      width: local.inner.width * scale,
      height: local.inner.height * scale,
    };
  }
  const position = {
    x: frame.x + (local.x * frame.width) / local.width,
    y: frame.y + (local.y * frame.height) / local.height,
  };
  const log = join(
    process.env.AW_TERMINAL_DROP_EVIDENCE!,
    "native-points.jsonl",
  );
  writeFileSync(
    log,
    (existsSync(log) ? readFileSync(log, "utf8") : "") +
      JSON.stringify({ selector, padding, local, native, frame, position }) +
      "\n",
  );
  return position;
}
async function startReader(pane: string, output: string) {
  const command = `exec ${shellQuote(process.execPath)} ${shellQuote(resolve("tests/fixtures/terminal-drop-reader.mjs"))} ${shellQuote(output)}\r`;
  await browser.execute(
    (pane, command) => {
      const input = document.querySelector<HTMLTextAreaElement>(
        `[data-pane="${pane}"] .xterm-helper-textarea`,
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
    },
    pane,
    command,
  );
  await browser.waitUntil(() => existsSync(output + ".ready"), {
    timeout: 10000,
    timeoutMsg: "Raw terminal reader did not start",
  });
}
it("pastes native Explorer file drops into the correct live PTY, including multiple files and terminal padding", async function () {
  if (process.platform !== "darwin") this.skip();
  const root = process.env.AW_DESKTOP_PROJECT!,
    evidence = process.env.AW_TERMINAL_DROP_EVIDENCE!;
  const outputA = join(evidence, "terminal-a.bin"),
    outputB = join(evidence, "terminal-b.bin");
  const names = ["drop-a.txt", "drop-b.txt"];
  for (const name of names)
    writeFileSync(join(root, name), name + " original\n");
  await $(".recent-projects button").waitForDisplayed();
  await $(".recent-projects button").click();
  await $(".trust-banner button").waitForDisplayed();
  await $(".trust-banner button").click();
  await $(".dialog-content button.primary").waitForDisplayed();
  await $(".dialog-content button.primary").click();
  await $('.tree-label[title="drop-a.txt"]').waitForDisplayed();
  await browser.execute(async () => {
    const api = (
      window as unknown as {
        __TAURI__: {
          dpi: {
            LogicalPosition: new (x: number, y: number) => unknown;
            LogicalSize: new (w: number, h: number) => unknown;
          };
          window: {
            getCurrentWindow(): {
              setPosition(value: unknown): Promise<void>;
              setSize(value: unknown): Promise<void>;
              setFocus(): Promise<void>;
            };
          };
          event: {
            listen(
              name: string,
              callback: (event: { payload: unknown }) => void,
              options?: { target: string },
            ): Promise<unknown>;
          };
        };
      }
    ).__TAURI__;
    const win = api.window.getCurrentWindow();
    await win.setPosition(new api.dpi.LogicalPosition(20, 30));
    await win.setSize(new api.dpi.LogicalSize(1000, 760));
    await win.setFocus();
    const records: unknown[] = [];
    (
      window as unknown as { terminalDropEvents: unknown[] }
    ).terminalDropEvents = records;
    for (const name of ["workspace-native-file", "workspace-native-file-end"])
      await api.event.listen(
        name,
        ({ payload }) => records.push({ name, payload }),
        { target: "main" },
      );
    window.addEventListener("workspace-file-drop", (event) => {
      const { target, drag, offer } = (event as CustomEvent).detail;
      records.push({
        name: "routed-drop",
        target: target?.className,
        pane: target?.closest("[data-pane]")?.getAttribute("data-pane"),
        hasDrag: !!drag,
        hasOffer: !!offer,
      });
    });
    document.addEventListener(
      "pointerdown",
      (event) =>
        records.push({
          name: "pointerdown",
          x: event.clientX,
          y: event.clientY,
          file: (event.target as Element)
            .closest("[data-file-entry]")
            ?.getAttribute("title"),
        }),
      true,
    );
  });
  try {
    if (!(await $(".terminal-panel").isDisplayed()))
      await $('button[aria-label="Terminal"]').click();
    await $('button[aria-label="New terminal"]').waitForDisplayed();
    await $('button[aria-label="New terminal"]').click();
    await $(".terminal-view.active-pane .xterm-helper-textarea").waitForExist();
    const first = (await $(".terminal-view.active-pane").getAttribute(
      "data-pane",
    ))!;
    await startReader(first, outputA);
    const source = await point('.tree-label[title="drop-a.txt"]');
    const destination = await point(`[data-pane="${first}"] .terminal-surface`);
    const helper = resolve("artifacts/desktop-test/file-transfer-macos");
    execFileSync(
      helper,
      [
        "drag",
        String(source.x),
        String(source.y),
        String(destination.x),
        String(destination.y),
      ],
      { timeout: 10000 },
    );
    const firstPaste = "\x1b[200~" + join(root, names[0]) + "\x1b[201~";
    await browser.waitUntil(
      () => readFileSync(outputA, "utf8") === firstPaste,
      {
        timeout: 10000,
        timeoutMsg: "Single-file native drop did not reach the PTY",
      },
    );
    await browser.execute(() =>
      window.dispatchEvent(
        new CustomEvent("workspace-command", {
          detail: "terminal.splitRight",
          cancelable: true,
        }),
      ),
    );
    await browser.waitUntil(
      async () => (await $$(".terminal-view").length) === 2,
    );
    const second = (await $(".terminal-view.active-pane").getAttribute(
      "data-pane",
    ))!;
    expect(second).not.toBe(first);
    await $(`[data-pane="${second}"] .xterm-helper-textarea`).waitForExist();
    await startReader(second, outputB);
    await browser.execute(() => {
      for (const [index, name] of ["drop-a.txt", "drop-b.txt"].entries())
        document
          .querySelector(`.tree-label[title="${name}"]`)!
          .dispatchEvent(
            new MouseEvent("click", { bubbles: true, metaKey: index > 0 }),
          );
    });
    const multiSource = await point('.tree-label[title="drop-a.txt"]');
    const paddedDestination = await point(
      `[data-pane="${first}"] .terminal-surface`,
      true,
    );
    execFileSync(
      helper,
      [
        "drag",
        String(multiSource.x),
        String(multiSource.y),
        String(paddedDestination.x),
        String(paddedDestination.y),
      ],
      { timeout: 10000 },
    );
    const secondPaste =
      "\x1b[200~" +
      names.map((name) => join(root, name)).join(", ") +
      "\x1b[201~";
    await browser.waitUntil(
      () => readFileSync(outputA, "utf8") === firstPaste + secondPaste,
      {
        timeout: 10000,
        timeoutMsg:
          "Multi-file drop on inactive split padding did not reach its PTY",
      },
    );
    expect(readFileSync(outputB).length).toBe(0);
    expect(readFileSync(outputA, "utf8")).not.toMatch(/[\r\n]/);
    for (const name of names)
      expect(readFileSync(join(root, name), "utf8")).toBe(name + " original\n");
    expect(await $$(".tab-bar [role=tab]").length).toBe(0);
    await browser.saveScreenshot(join(evidence, "native-drops.png"));
  } finally {
    writeFileSync(
      join(evidence, "inputs-before-close.json"),
      JSON.stringify(
        {
          a: existsSync(outputA)
            ? readFileSync(outputA).toString("base64")
            : null,
          b: existsSync(outputB)
            ? readFileSync(outputB).toString("base64")
            : null,
        },
        null,
        2,
      ),
    );
    const events = await browser.execute(
      () =>
        (window as unknown as { terminalDropEvents: unknown[] })
          .terminalDropEvents,
    );
    writeFileSync(
      join(evidence, "native-events.json"),
      JSON.stringify(events, null, 2) + "\n",
    );
    await browser.execute(async () => {
      const api = (
        window as unknown as {
          __TAURI__: {
            core: { invoke(command: string, args: unknown): Promise<unknown> };
          };
        }
      ).__TAURI__.core;
      const boot = (await api.invoke("dispatch", {
        request: { type: "bootstrap" },
      })) as { project: { id: string } };
      const scope = boot.project.id;
      const list = (await api.invoke("dispatch", {
        request: { type: "terminalList", scope },
      })) as { terminals: { id: string }[] };
      for (const terminal of list.terminals)
        await api.invoke("dispatch", {
          request: { type: "terminalClose", scope, id: terminal.id },
        });
    });
  }
});
