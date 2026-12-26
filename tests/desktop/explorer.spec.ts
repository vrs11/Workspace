import { startDrag, dropOn } from "./fileDragActions";
import { $, browser, expect } from "@wdio/globals";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
async function menu(label: string, item: string) {
  await browser.execute((label) => {
    const trigger = document.querySelector<HTMLButtonElement>(
      `button[aria-label="${label}"]`,
    )!;
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
  }, label);
  await $(`div=${item}`).waitForDisplayed();
  await $(`div=${item}`).click();
}
async function confirm() {
  await $('[role="dialog"] button.primary').waitForEnabled();
  await $('[role="dialog"] button.primary').click();
}
const file = (path: string) => $(`.tree-label[title="${path}"]`);
async function expectArrowCursor(path: string) {
  const cursors = await browser.execute((path) => {
    const label = Array.from(
      document.querySelectorAll<HTMLElement>(".tree-label"),
    ).find((element) => element.title === path)!;
    const row = label.closest<HTMLElement>('[role="treeitem"]')!;
    return [row, ...row.querySelectorAll("*")].map(
      (element) => getComputedStyle(element).cursor,
    );
  }, path);
  expect(cursors.length).toBeGreaterThan(1);
  expect(cursors.every((cursor) => cursor === "default")).toBe(true);
}
describe("clear explorer actions and actionable file errors", () => {
  it("keeps conflicting names editable, exposes references on demand and preserves files", async () => {
    const root = process.env.AW_DESKTOP_PROJECT!;
    const original = readFileSync(join(root, "hello.ts"), "utf8");
    await $("h1").waitForDisplayed();
    await $(".recent-projects button").click();
    await $(".trust-banner button").waitForDisplayed();
    await $(".trust-banner button").click();
    await confirm();
    await file("hello.ts").waitForDisplayed();
    await expectArrowCursor("hello.ts");
    expect((await $(".explorer-toolbar").getSize()).height).toBe(31);
    expect(await $('button[aria-label="New file or folder"]').getText()).toBe(
      "New",
    );
    expect(
      await $('button[aria-label="Selected file actions"]').getText(),
    ).toBe("Actions");
    await menu("New file or folder", "New file…");
    await $('[role="dialog"] input').setValue("hello.ts");
    await confirm();
    await $(".question-error").waitForDisplayed();
    const message = await $(".question-error").getText();
    expect(message).toContain("hello.ts");
    expect(message).toContain("already exists");
    expect(message).not.toContain("Filesystem/process");
    expect(message).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    expect(await $('[role="dialog"] input').getValue()).toBe("hello.ts");
    expect(readFileSync(join(root, "hello.ts"), "utf8")).toBe(original);
    await browser.saveScreenshot(
      "artifacts/evidence/desktop/explorer-name-error.png",
    );
    await $(".question-error").$("button=Details").click();
    await $("h2=Error details").waitForDisplayed();
    expect(await $(".error-details").getText()).toContain("alreadyExists");
    expect(await $(".error-details").getText()).toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}-/,
    );
    if (process.platform === "darwin") {
      const previous = execFileSync("/usr/bin/pbpaste");
      try {
        await $("button=Copy reference").click();
        await $("button=Copied").waitForDisplayed();
        expect(
          execFileSync("/usr/bin/pbpaste", { encoding: "utf8" }),
        ).toContain("Code: alreadyExists");
      } finally {
        execFileSync("/usr/bin/pbcopy", { input: previous });
      }
    }
    await $('button[aria-label="Close error details"]').click();
    await $("h2=New file").waitForDisplayed();
    await $('[role="dialog"] input').setValue("created.txt");
    await confirm();
    await browser.waitUntil(() => existsSync(join(root, "created.txt")));
    await $('[aria-label="Close created.txt"]').waitForDisplayed();
    await file("created.txt").waitForDisplayed();
    await browser.execute(() => {
      const row = document
        .querySelector('.tree-label[title="created.txt"]')!
        .closest('[role="treeitem"]')!;
      const rect = row.getBoundingClientRect();
      row.dispatchEvent(
        new MouseEvent("contextmenu", {
          button: 2,
          clientX: rect.left + 20,
          clientY: rect.top + 10,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await $("div=Rename…").waitForDisplayed();
    await $(".monaco-editor textarea.inputarea").waitForExist();
    await $("div=Rename…").waitForDisplayed();
    await browser.saveScreenshot(
      "artifacts/evidence/desktop/explorer-actions.png",
    );
    await $("div=Rename…").click();
    await $('[role="dialog"] input').setValue("hello.ts");
    await confirm();
    await $(".question-error").waitForDisplayed();
    expect(await $(".question-error").getText()).toContain("already exists");
    expect(readFileSync(join(root, "hello.ts"), "utf8")).toBe(original);
    expect(existsSync(join(root, "created.txt"))).toBe(true);
    await $('[role="dialog"] input').setValue("renamed.txt");
    await confirm();
    await browser.waitUntil(
      () =>
        existsSync(join(root, "renamed.txt")) &&
        !existsSync(join(root, "created.txt")),
    );
    await menu("New file or folder", "New folder…");
    await $('[role="dialog"] input').setValue("folder");
    await confirm();
    await $('button[aria-label="Expand folder"]').waitForDisplayed();
    await expectArrowCursor("folder");
    await $('button[aria-label="Expand folder"]').click();
    await $('button[aria-label="Collapse folder"]').waitForDisplayed();
    await expectArrowCursor("folder");
    await menu("New file or folder", "New file…");
    await $('[role="dialog"] input').setValue("child.txt");
    await confirm();
    await browser.waitUntil(() => existsSync(join(root, "folder/child.txt")));
    expect(existsSync(join(root, "child.txt"))).toBe(false);
    await file("folder/child.txt").click();
    await browser.execute(() => {
      const tree = document.querySelector<HTMLElement>(
        '.explorer [role="tree"]',
      )!;
      tree.focus();
      tree.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "F10",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await $("div=Move to folder…").waitForDisplayed();
    await $("div=Move to folder…").click();
    await $("button=Project root").waitForDisplayed();
    await $("button=Project root").click();
    await browser.waitUntil(
      () =>
        existsSync(join(root, "child.txt")) &&
        !existsSync(join(root, "folder/child.txt")),
    );
    await menu("Selected file actions", "Delete…");
    await confirm();
    await browser.waitUntil(() => !existsSync(join(root, "child.txt")));
    writeFileSync(join(root, "folder/hello.ts"), "destination stays");
    await $('button[aria-label="Refresh files"]').click();
    await file("hello.ts").waitForDisplayed();
    await file("folder").waitForDisplayed();
    await startDrag('.tree-label[title="hello.ts"]');
    await dropOn('.tree-label[title="folder"]');
    await $('[role="dialog"]').waitForDisplayed();
    expect(await $('[role="dialog"]').getText()).toContain("already exists");
    await $('[role="dialog"]').$("button=Cancel").click();
    expect(readFileSync(join(root, "hello.ts"), "utf8")).toBe(original);
    expect(readFileSync(join(root, "folder/hello.ts"), "utf8")).toBe(
      "destination stays",
    );
    await startDrag('.tree-label[title="hello.ts"]');
    await dropOn('.tree-label[title="folder"]');
    await $('[role="dialog"]').$("button=Keep both").waitForDisplayed();
    await $('[role="dialog"]').$("button=Keep both").click();
    await browser.waitUntil(() =>
      existsSync(join(root, "folder/hello copy.ts")),
    );
    expect(readFileSync(join(root, "folder/hello copy.ts"), "utf8")).toBe(
      original,
    );
    expect(readFileSync(join(root, "folder/hello.ts"), "utf8")).toBe(
      "destination stays",
    );
    writeFileSync(join(root, "hello.ts"), "replacement bytes");
    await $('button[aria-label="Refresh files"]').click();
    await file("hello.ts").waitForDisplayed();
    await startDrag('.tree-label[title="hello.ts"]');
    await dropOn('.tree-label[title="folder"]');
    await $('[role="dialog"]').$("button=Replace").waitForDisplayed();
    await $('[role="dialog"]').$("button=Replace").click();
    await browser.waitUntil(() => !existsSync(join(root, "hello.ts")));
    expect(readFileSync(join(root, "folder/hello.ts"), "utf8")).toBe(
      "replacement bytes",
    );
    expect(readFileSync(join(root, "folder/hello copy.ts"), "utf8")).toBe(
      original,
    );
    await browser.saveScreenshot(
      "artifacts/evidence/desktop/explorer-errors.png",
    );
    writeFileSync(
      "artifacts/evidence/desktop/explorer-errors.json",
      JSON.stringify(
        {
          timestamp: new Date().toISOString(),
          toolbarHeight: 31,
          labelledActions: true,
          mouseAndKeyboardContextMenus: true,
          duplicateCreateAndRenameRetainInput: true,
          conflictingCreateAndMovePreserveBothFiles: true,
          operationReferenceOnlyInDetails: true,
          copyReferenceVerified: process.platform === "darwin",
        },
        null,
        2,
      ) + "\n",
    );
  });

  it("keeps file rows aligned under the pointer when the explorer scrolls or changes size", async () => {
    const root = process.env.AW_DESKTOP_PROJECT!;
    mkdirSync(join(root, "scroll-probe"));
    for (let index = 0; index < 200; index++)
      writeFileSync(
        join(root, "scroll-probe", `row-${String(index).padStart(3, "0")}.txt`),
        "",
      );
    if (await $(".recent-projects button").isDisplayed()) {
      await $(".recent-projects button").click();
      await $(".trust-banner button").waitForDisplayed();
      await $(".trust-banner button").click();
      await confirm();
    }
    await $('button[aria-label="Refresh files"]').click();
    await $('button[aria-label="Expand scroll-probe"]').click();
    await file("scroll-probe/row-000.txt").waitForDisplayed();

    const tree = '.explorer [role="tree"]';
    await browser.execute((selector) => {
      const element = document.querySelector<HTMLElement>(selector)!;
      const state = { misses: [] as string[], checks: 0, stopped: false };
      (window as unknown as { explorerRows: typeof state }).explorerRows =
        state;
      const inspect = () => {
        const bounds = element.getBoundingClientRect();
        const rows = [
          ...element.querySelectorAll<HTMLElement>('[role="treeitem"]'),
        ];
        const totalHeight =
          element.firstElementChild!.getBoundingClientRect().height;
        const visibleHeight = Math.min(
          bounds.height,
          totalHeight - element.scrollTop,
        );
        for (let y = 8; y < visibleHeight; y += 15) {
          const x = bounds.left + 20,
            point = bounds.top + y;
          const row = rows.find((row) => {
            const rect = row.getBoundingClientRect();
            return point >= rect.top && point < rect.bottom;
          });
          const actual = document
            .elementFromPoint(x, point)
            ?.closest('[role="treeitem"]');
          if (!row || row !== actual)
            state.misses.push(
              `${element.scrollTop}:${y}:${row?.textContent}:${actual?.textContent}`,
            );
          state.checks++;
        }
        if (!state.stopped) requestAnimationFrame(inspect);
      };
      element.scrollTop = 3905;
      requestAnimationFrame(inspect);
    }, tree);
    await file("scroll-probe/row-140.txt").waitForExist();
    const clicked = await browser.execute((selector) => {
      const element = document.querySelector<HTMLElement>(selector)!;
      const bounds = element.getBoundingClientRect();
      const row = document
        .elementFromPoint(bounds.left + 25, bounds.top + 40)!
        .closest<HTMLElement>('[role="treeitem"]')!;
      row.click();
      return {
        id: row.id,
        path: row.querySelector(".tree-label")?.getAttribute("title"),
      };
    }, tree);
    expect(
      await $(`${tree} [aria-selected="true"] .tree-label`).getAttribute(
        "title",
      ),
    ).toBe(clicked.path);
    writeFileSync(join(root, "scroll-probe", "0-inserted.txt"), "");
    const selection = () =>
      browser.execute((selector) => {
        const tree = document.querySelector(selector)!;
        const row = tree.querySelector('[aria-selected="true"]');
        return {
          path: row?.querySelector(".tree-label")?.getAttribute("title"),
          id: row?.id,
          focused: tree.getAttribute("aria-activedescendant"),
        };
      }, tree);
    await browser.waitUntil(async () => {
      const { id } = await selection();
      return id !== undefined && id !== clicked.id;
    });
    const current = await selection();
    expect(current.path).toBe(clicked.path);
    expect(current.focused).toBe(current.id);
    await $(".explorer-modes").$("button=Search").click();
    await $(tree).waitForDisplayed({ reverse: true });
    await browser.execute(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    await $(".explorer-modes").$("button=Files").click();
    await $(tree).waitForDisplayed();
    await $('button[aria-label="Collapse all folders"]').click();
    await file("scroll-probe").waitForDisplayed();
    const result = await browser.execute(() => {
      const state = (
        window as unknown as {
          explorerRows: { stopped: boolean; checks: number; misses: string[] };
        }
      ).explorerRows;
      state.stopped = true;
      return state;
    });
    expect(result.checks).toBeGreaterThan(10);
    expect(result.misses).toEqual([]);
  });
  it("refreshes expanded folders and finds an ignored file using raw Quick Open input", async () => {
    const root = process.env.AW_DESKTOP_PROJECT!;
    mkdirSync(join(root, ".tmp"), { recursive: true });
    mkdirSync(join(root, "refresh-probe/deleted"), { recursive: true });
    mkdirSync(join(root, "refresh-probe/nested"), { recursive: true });
    appendFileSync(join(root, ".gitignore"), "\n.tmp/\n");
    writeFileSync(join(root, ".tmp/raw-input.tmp.txt"), "fixture\n");
    writeFileSync(join(root, "refresh-probe/nested/old.txt"), "fixture\n");
    if (await $(".recent-projects button").isDisplayed()) {
      await $(".recent-projects button").click();
      await $(".trust-banner button").waitForDisplayed();
      await $(".trust-banner button").click();
      await confirm();
    }
    await $('button[aria-label="Refresh files"]').click();
    await $('button[aria-label="Expand refresh-probe"]').click();
    await $('button[aria-label="Expand deleted"]').click();
    await $('button[aria-label="Expand nested"]').click();
    await file("refresh-probe/nested/old.txt").waitForDisplayed();

    await browser.execute(() => {
      const paused = new AbortController();
      window.addEventListener(
        "workspace-reconcile",
        (event) => event.stopImmediatePropagation(),
        { capture: true, signal: paused.signal },
      );
      window.addEventListener("resume-fixture-watch", () => paused.abort(), {
        once: true,
      });
    });
    rmSync(join(root, "refresh-probe/deleted"), { recursive: true });
    copyFileSync(
      join(root, "refresh-probe/nested/old.txt"),
      join(root, "refresh-probe/nested/copied.txt"),
    );
    rmSync(join(root, "refresh-probe/nested/old.txt"));
    await $('button[aria-label="Refresh files"]').click();
    await file("refresh-probe/nested/copied.txt").waitForDisplayed();
    await file("refresh-probe/nested/old.txt").waitForExist({ reverse: true });
    await file("refresh-probe/deleted").waitForExist({ reverse: true });
    await browser.execute(() =>
      window.dispatchEvent(new Event("resume-fixture-watch")),
    );
    writeFileSync(join(root, "refresh-probe/nested/watch-first.txt"), "first");
    await file("refresh-probe/nested/watch-first.txt").waitForDisplayed();
    writeFileSync(join(root, "refresh-probe/nested/watch-last.txt"), "last");
    rmSync(join(root, "refresh-probe/nested/watch-first.txt"));
    await file("refresh-probe/nested/watch-last.txt").waitForDisplayed();
    await file("refresh-probe/nested/watch-first.txt").waitForExist({
      reverse: true,
    });

    await $('button[aria-label="Expand .tmp"]').click();
    const ignoredFile = file(".tmp/raw-input.tmp.txt");
    await ignoredFile.$('[aria-label="Ignored by Git"]').waitForExist();
    expect(
      await browser.execute(() => {
        const label = document.querySelector(
          '.tree-label[title=".tmp/raw-input.tmp.txt"]',
        )!;
        return (
          getComputedStyle(label).color ===
          getComputedStyle(label.closest('[role="treeitem"]')!).color
        );
      }),
    ).toBe(true);

    await browser.execute(() =>
      window.dispatchEvent(
        new CustomEvent("workspace-command", {
          detail: "app.quickOpen",
          cancelable: true,
        }),
      ),
    );
    const input = $(".palette [role=combobox]");
    await input.waitForDisplayed();
    for (const attr of ["autocapitalize", "autocomplete", "autocorrect"])
      expect(await input.getAttribute(attr)).toBe("off");
    expect(await input.getAttribute("spellcheck")).toBe("false");
    const includeIgnored = $(
      '.palette input[type="checkbox"]:not([aria-label])',
    );
    if (!(await includeIgnored.isSelected())) await includeIgnored.click();
    await input.setValue("raw-input.tmp.txt");
    await $(".palette [role=option]").waitForDisplayed();
    expect(await $(".palette [role=option]").getText()).toContain(
      ".tmp/raw-input.tmp.txt",
    );
    expect(await input.getValue()).toBe("raw-input.tmp.txt");
    await browser.execute(() =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    await input.waitForExist({ reverse: true });
    rmSync(join(root, "refresh-probe"), { recursive: true });
    await $('button[aria-label="Refresh files"]').click();
  });
  it("shows Quick open results in Explorer with its button or modifier Enter without opening editor tabs", async () => {
    await browser.waitUntil(
      async () =>
        (await $(".recent-projects button").isDisplayed()) ||
        (await $('.explorer [role="tree"]').isDisplayed()),
    );
    if (await $(".recent-projects button").isDisplayed()) {
      await $(".recent-projects button").click();
      await $(".trust-banner button").waitForDisplayed();
      await $(".trust-banner button").click();
      await confirm();
    }
    await $('.explorer [role="tree"]').waitForDisplayed();
    await browser.execute(() => {
      document
        .querySelector('.tree-label[title="hello.ts"]')!
        .closest('[role="treeitem"]')!
        .dispatchEvent(
          new MouseEvent("dblclick", { bubbles: true, detail: 2 }),
        );
    });
    await $('[aria-label="Close hello.ts"]').waitForDisplayed();
    const root = process.env.AW_DESKTOP_PROJECT!;
    mkdirSync(join(root, "quick-reveal/deep"), { recursive: true });
    for (const prefix of ["button", "command"])
      writeFileSync(
        join(root, `quick-reveal/deep/${prefix}-reveal-target.ts`),
        `export const method = "${prefix}";\n`,
      );
    await $('button[aria-label="Refresh files"]').click();
    const tabs = () =>
      browser.execute(() =>
        [...document.querySelectorAll<HTMLElement>("[data-editor-tab]")].map(
          (tab) => ({
            id: tab.dataset.editorTab,
            selected: tab.getAttribute("aria-selected"),
          }),
        ),
      );
    const before = await tabs();
    const openPicker = async (query: string) => {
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
      const input = $(".palette [role=combobox]");
      await input.waitForDisplayed();
      const regex = $('.palette input[aria-label="Use regular expression"]');
      if (await regex.isSelected()) await regex.click();
      await input.setValue(query);
      await $(".palette [role=option]").waitForDisplayed();
    };
    for (const method of ["button", "command"]) {
      const collapse = $('button[aria-label="Collapse all folders"]');
      if (await collapse.isEnabled()) await collapse.click();
      await $('[aria-label="Explorer views"]').$("button=Search").click();
      await $('button[aria-label="Hide Explorer panel"]').click();
      await openPicker("reveal-target");
      await browser.waitUntil(
        async () => (await $(".palette").$$("[role=option]")).length === 2,
      );
      if (method === "button") {
        await browser.saveScreenshot(
          "artifacts/evidence/desktop/quick-open-show-in-explorer.png",
        );
        await $(".palette [data-quick-open-reveal]").click();
      } else {
        await browser.execute((mac) => {
          const option = document.querySelector<HTMLInputElement>(
            '.palette input[type="checkbox"]',
          )!;
          option.focus();
          option.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "ArrowDown",
              code: "ArrowDown",
              bubbles: true,
              cancelable: true,
            }),
          );
          option.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Enter",
              code: "Enter",
              metaKey: mac,
              ctrlKey: !mac,
              bubbles: true,
              cancelable: true,
            }),
          );
        }, process.platform === "darwin");
      }
      await $(".palette").waitForExist({ reverse: true });
      await file(
        `quick-reveal/deep/${method}-reveal-target.ts`,
      ).waitForDisplayed();
      await browser.waitUntil(() =>
        browser.execute((path) => {
          const label = document.querySelector(`.tree-label[title="${path}"]`)!;
          const tree = label.closest('[role="tree"]');
          return (
            label
              .closest('[role="treeitem"]')!
              .getAttribute("aria-selected") === "true" &&
            document.activeElement === tree
          );
        }, `quick-reveal/deep/${method}-reveal-target.ts`),
      );
      expect(await tabs()).toEqual(before);
      expect(
        await $(`[aria-label="Close ${method}-reveal-target.ts"]`).isExisting(),
      ).toBe(false);
    }
    await browser.saveScreenshot(
      "artifacts/evidence/desktop/quick-open-revealed-in-explorer.png",
    );
    // Plain Enter retains the ordinary open-in-editor behavior.
    await openPicker("command-reveal-target.ts");
    await browser.execute(() =>
      document.querySelector(".palette [role=combobox]")!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    await $('[aria-label="Close command-reveal-target.ts"]').waitForDisplayed();
  });
  it("discovers nested Git repositories in Changes and shows independent Explorer badges", async () => {
    const root = process.env.AW_DESKTOP_PROJECT!;
    const child = join(root, "nested-vcs");
    if (await $(".recent-projects button").isDisplayed()) {
      await $(".recent-projects button").click();
      await $(".trust-banner button").waitForDisplayed();
      await $(".trust-banner button").click();
      await confirm();
    }
    await $('.explorer [role="tree"]').waitForDisplayed();
    await $('button[aria-label="Collapse all folders"]').click();
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    const parentIndex = git(root, "diff", "--cached", "--name-only");
    mkdirSync(child);
    git(child, "init", "-b", "child-branch");
    writeFileSync(join(child, "child.txt"), "base\n");
    git(child, "add", "child.txt");
    git(
      child,
      "-c",
      "user.name=Desktop Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "nested baseline",
    );
    appendFileSync(join(root, ".gitignore"), "\n/nested-vcs/\n");
    writeFileSync(join(child, "child.txt"), "nested change\n");
    appendFileSync(join(root, "hello.ts"), "\n// root change\n");
    const parentChange = $('[data-git-kind="working"][title="hello.ts"]');
    await parentChange.waitForDisplayed();
    await $('button[aria-label="Expand nested-vcs"]').click();
    await $(
      '.tree-label[data-git-status="modified"][title$="child.txt"]',
    ).waitForDisplayed();
    await $(
      '.tree-label[data-git-status="modified"][title="hello.ts"]',
    ).waitForDisplayed();
    const picker = $("#git-changes-repository");
    await picker.waitForDisplayed();
    const parent = await picker.getValue();
    await browser.execute(() => {
      const picker = document.querySelector<HTMLSelectElement>(
        "#git-changes-repository",
      )!;
      picker.value = [...picker.options].find(
        (option) => option.text === "nested-vcs",
      )!.value;
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const childChange = $('[data-git-kind="working"][title="child.txt"]');
    await childChange.waitForDisplayed();
    await parentChange.waitForExist({ reverse: true });
    await childChange.$("button=Stage").click();
    await $('[data-git-kind="staged"][title="child.txt"]').waitForDisplayed();
    expect(git(child, "diff", "--cached", "--name-only")).toBe("child.txt");
    expect(git(root, "diff", "--cached", "--name-only")).toBe(parentIndex);
    await $(
      '.tree-label[data-git-status="modified"][title="hello.ts"]',
    ).waitForDisplayed();
    await $(".git-view-tabs").$("button=History").click();
    await $(
      '.git-history-row[data-search-query="nested baseline"]',
    ).waitForDisplayed();
    await $(".git-view-tabs").$("button=Changes").click();
    await picker.waitForDisplayed();
    await browser.execute((parent) => {
      const picker = document.querySelector<HTMLSelectElement>(
        "#git-changes-repository",
      )!;
      picker.value = parent;
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    }, parent);
    await parentChange.waitForDisplayed();
    // The workspace folder can also be a container with no repository of its own.
    rmSync(join(root, ".git"), { recursive: true });
    await $('[data-git-kind="staged"][title="child.txt"]').waitForDisplayed();
    await parentChange.waitForExist({ reverse: true });
  });
});
