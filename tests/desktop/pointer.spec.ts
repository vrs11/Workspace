import { editorModulePath } from "./editorModule";
import { $, browser, expect } from "@wdio/globals";
import { installCaptureBridge } from "./pointerCapture";
import { terminalAction } from "./terminalActions";
import { writeFileSync } from "node:fs";
import type * as Monaco from "monaco-editor";
type ProbeWindow = Window & { pointerMonaco: typeof Monaco };
const modulePath = () => editorModulePath();
async function move(selector: string) {
  return browser.execute((selector) => {
    const node = document.querySelector<HTMLElement>(selector)!;
    const box = node.getBoundingClientRect();
    const x = box.left + Math.min(box.width / 2, 80),
      y = box.top + Math.min(box.height / 2, 12);
    const hit = document.elementFromPoint(x, y)!;
    const event = new PointerEvent("pointermove", {
      bubbles: true,
      cancelable: true,
      composed: true,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      buttons: 0,
      button: -1,
      clientX: x,
      clientY: y,
    });
    hit.dispatchEvent(event);
    return {
      cursor: getComputedStyle(hit).cursor,
      globalCursorRules: Array.from(document.adoptedStyleSheets)
        .flatMap((sheet) =>
          Array.from(sheet.cssRules).map((rule) => rule.cssText),
        )
        .filter((rule) => /^\*,/.test(rule) && rule.includes("cursor:")),
      prevented: event.defaultPrevented,
      hit: hit.tagName,
      classes: hit.getAttribute("class"),
      x,
      y,
    };
  }, selector);
}
describe("native pointer hit testing, cursor restoration and focus isolation", () => {
  it("restores the text cursor after divider hover and isolates editor focus from the rest of the app", async () => {
    await $("h1").waitForDisplayed();
    await $(".recent-projects button").click();
    await $(".trust-banner button").waitForDisplayed();
    await $(".trust-banner button").click();
    await $('[role="dialog"] button.primary').waitForDisplayed();
    await $('[role="dialog"] button.primary').click();
    await $('.tree-label[title="hello.ts"]').waitForDisplayed();
    await browser.execute(() =>
      document
        .querySelector('.tree-label[title="hello.ts"]')!
        .dispatchEvent(
          new MouseEvent("dblclick", { bubbles: true, detail: 2 }),
        ),
    );
    await $(".monaco-editor textarea.inputarea").waitForExist();
    await browser.execute(async (path) => {
      (window as unknown as ProbeWindow).pointerMonaco = (
        await import(path)
      ).monaco;
    }, modulePath());
    await $('[aria-label="Split editor"]').click();
    await browser.waitUntil(() =>
      browser.execute(
        () =>
          (window as unknown as ProbeWindow).pointerMonaco.editor.getEditors()
            .length === 2,
      ),
    );
    // The embedded WebView is hidden and does not guarantee animation frames.
    // Render through the public API before sampling native text hit targets.
    await browser.execute(() => {
      for (const editor of (
        window as unknown as ProbeWindow
      ).pointerMonaco.editor.getEditors())
        editor.render(true);
    });
    await browser.waitUntil(() =>
      browser.execute(() =>
        Array.from(
          document.querySelectorAll(".monaco-editor .view-lines"),
        ).every((view) =>
          view.querySelector(".view-line")?.textContent?.includes("export"),
        ),
      ),
    );
    await browser.execute(() =>
      (
        document.querySelector('button[aria-label="Fetch"]') as HTMLElement
      ).focus(),
    );
    const focus = await browser.execute(() =>
      (window as unknown as ProbeWindow).pointerMonaco.editor
        .getEditors()
        .map((editor) => ({
          text: editor.hasTextFocus(),
          widget: editor.hasWidgetFocus(),
          bodyOwnsWidgets:
            (
              editor as unknown as { getOverflowWidgetsDomNode(): HTMLElement }
            ).getOverflowWidgetsDomNode() === document.body,
        })),
    );
    const divider = await move('.separator[aria-orientation="vertical"]');
    const text = await move(".monaco-editor .view-lines");
    writeFileSync(
      "artifacts/evidence/desktop/pointer-hover.json",
      JSON.stringify(
        {
          timestamp: new Date().toISOString(),
          profile:
            "Native WebView hit testing and cancelable pointermove events; public Monaco focus API; not physical-device certification",
          focus,
          divider,
          text,
        },
        null,
        2,
      ) + "\n",
    );
    expect(text.cursor).toBe("text");
    expect(divider.globalCursorRules).toEqual([]);
    expect(focus.every((editor) => !editor.bodyOwnsWidgets)).toBe(true);
    expect(focus.every((editor) => !editor.text && !editor.widget)).toBe(true);
    expect(["col-resize", "ew-resize"]).toContain(divider.cursor);
  });
  it("resizes from visible dividers and clears capture/cursor state on release, cancellation, blur and Escape", async () => {
    await installCaptureBridge();
    const selector = '.separator[aria-orientation="vertical"]';
    const selections = await browser.execute(() =>
      (window as unknown as ProbeWindow).pointerMonaco.editor
        .getEditors()
        .map((editor) => editor.getSelections()),
    );
    const point = async () =>
      browser.execute((selector) => {
        const r = document.querySelector(selector)!.getBoundingClientRect();
        return {
          x: Math.round(r.left + r.width / 2),
          y: Math.round(r.top + 30),
        };
      }, selector);
    const width = () =>
      browser.execute(
        () =>
          document
            .querySelector('[data-dock-panel="explorer"]')!
            .getBoundingClientRect().width,
      );
    const before = await width();
    const start = await point();
    await browser
      .action("pointer")
      .move(start)
      .down({ button: 0 })
      .move({ x: start.x + 40, y: start.y, duration: 80 })
      .up({ button: 0 })
      .perform();
    expect(await width()).toBeGreaterThan(before + 20);
    const endings = ["escape", "blur", "cancel", "lost", "released-outside"];
    for (const ending of endings) {
      const original = await width();
      const p = await point();
      await browser
        .action("pointer")
        .move(p)
        .down({ button: 0 })
        .move({ x: p.x + 25, y: p.y, duration: 40 })
        .perform(true);
      expect(
        await browser.execute(
          () => document.documentElement.dataset.workspaceResize,
        ),
      ).toBe("vertical");
      await browser.execute((ending) => {
        if (ending === "escape")
          document.activeElement!.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Escape",
              bubbles: true,
              cancelable: true,
            }),
          );
        else if (ending === "blur") window.dispatchEvent(new Event("blur"));
        else if (ending === "lost")
          document
            .querySelector<HTMLElement>('[data-resize-active="true"]')!
            .releasePointerCapture(1);
        else
          document.dispatchEvent(
            new PointerEvent(
              ending === "cancel" ? "pointercancel" : "pointermove",
              {
                bubbles: true,
                pointerId: 1,
                pointerType: "mouse",
                isPrimary: true,
                buttons: 0,
              },
            ),
          );
      }, ending);
      await browser.releaseActions();
      expect(
        await browser.execute(() =>
          document.documentElement.hasAttribute("data-workspace-resize"),
        ),
      ).toBe(false);
      const settled = await width();
      expect(Math.abs(settled - original)).toBeLessThan(40);
      expect((await move(".monaco-editor .view-lines")).cursor).toBe("text");
      expect(Math.abs((await width()) - settled)).toBeLessThan(2);
      expect((await move(".monaco-editor .view-lines")).cursor).toBe("text");
    }
    expect(
      await browser.execute(() =>
        (window as unknown as ProbeWindow).pointerMonaco.editor
          .getEditors()
          .map((editor) => editor.getSelections()),
      ),
    ).toEqual(selections);
    expect(await browser.execute(() => window.getSelection()?.toString())).toBe(
      "",
    );
    // A normal text drag must select only its intended range, then stop at UP.
    const text = await browser.execute(() => {
      const editor = (
        window as unknown as ProbeWindow
      ).pointerMonaco.editor.getEditors()[0];
      const r = editor.getDomNode()!.getBoundingClientRect();
      const a = editor.getScrolledVisiblePosition({
          lineNumber: 1,
          column: 1,
        })!,
        b = editor.getScrolledVisiblePosition({ lineNumber: 1, column: 7 })!;
      return {
        a: {
          x: Math.round(r.left + a.left + 1),
          y: Math.round(r.top + a.top + a.height / 2),
        },
        b: {
          x: Math.round(r.left + b.left),
          y: Math.round(r.top + b.top + b.height / 2),
        },
      };
    });
    await browser
      .action("pointer")
      .move(text.a)
      .down({ button: 0 })
      .move({ ...text.b, duration: 80 })
      .up({ button: 0 })
      .perform();
    const selected = await browser.execute(() => {
      const e = (
        window as unknown as ProbeWindow
      ).pointerMonaco.editor.getEditors()[0];
      return e.getModel()!.getValueInRange(e.getSelection()!);
    });
    expect(selected).toBe("export");
    await move(".monaco-editor .view-lines");
    expect(
      await browser.execute(() => {
        const e = (
          window as unknown as ProbeWindow
        ).pointerMonaco.editor.getEditors()[0];
        return e.getModel()!.getValueInRange(e.getSelection()!);
      }),
    ).toBe("export");
    writeFileSync(
      "artifacts/evidence/desktop/pointer-drag.json",
      JSON.stringify(
        {
          timestamp: new Date().toISOString(),
          profile:
            "Embedded-driver coordinate actions with test-only capture-contract bridge; actual WebView hit tests/panel/editor handlers, not physical mouse certification",
          endings,
          normalTextSelection: selected,
          noEditorSelectionDuringResize: true,
        },
        null,
        2,
      ) + "\n",
    );
  });
  it("stops editor selection and auto-scroll after cross-pane releases and cancellation", async () => {
    const endings = [
      "blur",
      "pointercancel",
      "lostpointercapture",
      "hidden",
      "outside-up",
      "buttons=0",
    ];
    const original = await browser.execute(() => {
      const editor = (
        window as unknown as ProbeWindow
      ).pointerMonaco.editor.getEditors()[0];
      const value = editor.getValue();
      editor.setValue("export const greeting = 'hello';\n".repeat(200));
      return value;
    });
    try {
      for (const ending of endings) {
        const start = await browser.execute(() => {
          const editor = (
            window as unknown as ProbeWindow
          ).pointerMonaco.editor.getEditors()[0];
          editor.setScrollTop(0);
          editor.setSelection({
            startLineNumber: 1,
            startColumn: 1,
            endLineNumber: 1,
            endColumn: 1,
          });
          editor.render(true);
          const r = editor.getDomNode()!.getBoundingClientRect();
          const a = editor.getScrolledVisiblePosition({
            lineNumber: 1,
            column: 1,
          })!;
          return {
            x: Math.round(r.left + a.left + 1),
            y: Math.round(r.top + a.top + a.height / 2),
            bottom: Math.round(r.bottom + 80),
          };
        });
        await browser
          .action("pointer")
          .move({ x: start.x, y: start.y })
          .down({ button: 0 })
          .move({ x: start.x + 80, y: start.bottom, duration: 60 })
          .perform(true);
        await browser.pause(150);
        await browser.execute((ending) => {
          const other = document.querySelector('[data-dock-panel="explorer"]')!;
          const init = {
            bubbles: true,
            pointerId: 1,
            pointerType: "mouse",
            isPrimary: true,
            buttons: 0,
          };
          if (ending === "blur") window.dispatchEvent(new Event("blur"));
          else if (ending === "hidden") {
            Object.defineProperty(document, "hidden", {
              configurable: true,
              value: true,
            });
            try {
              document.dispatchEvent(new Event("visibilitychange"));
            } finally {
              Reflect.deleteProperty(document, "hidden");
            }
          } else if (ending === "outside-up") {
            const stop = (event: Event) => event.stopPropagation();
            other.addEventListener("pointerup", stop, { once: true });
            other.dispatchEvent(new PointerEvent("pointerup", init));
          } else
            (ending === "lostpointercapture"
              ? document.querySelector(".monaco-editor .view-lines")!
              : other
            ).dispatchEvent(
              new PointerEvent(
                ending === "buttons=0" ? "pointermove" : ending,
                init,
              ),
            );
        }, ending);
        const settled = await browser.execute(() => {
          const editor = (
            window as unknown as ProbeWindow
          ).pointerMonaco.editor.getEditors()[0];
          return {
            selection: editor.getSelections(),
            scroll: editor.getScrollTop(),
          };
        });
        await browser.execute(() => {
          const lines = document.querySelector(".monaco-editor .view-lines")!;
          lines.dispatchEvent(
            new PointerEvent("pointermove", {
              bubbles: true,
              pointerId: 1,
              pointerType: "mouse",
              isPrimary: true,
              buttons: 1,
              clientX: 5,
              clientY: 5,
            }),
          );
        });
        await browser.pause(200);
        expect(
          await browser.execute(() => {
            const editor = (
              window as unknown as ProbeWindow
            ).pointerMonaco.editor.getEditors()[0];
            return {
              selection: editor.getSelections(),
              scroll: editor.getScrollTop(),
            };
          }),
        ).toEqual(settled);
        await browser.releaseActions();
      }
      // Cancelling a drag of selected code must not move that code in the model.
      const drag = await browser.execute(() => {
        const editor = (
          window as unknown as ProbeWindow
        ).pointerMonaco.editor.getEditors()[0];
        editor.setScrollTop(0);
        editor.setSelection({
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: 1,
          endColumn: 7,
        });
        editor.render(true);
        const r = editor.getDomNode()!.getBoundingClientRect();
        const p = editor.getScrolledVisiblePosition({
          lineNumber: 1,
          column: 3,
        })!;
        return {
          value: editor.getValue(),
          x: Math.round(r.left + p.left + 1),
          y: Math.round(r.top + p.top + p.height / 2),
        };
      });
      await browser
        .action("pointer")
        .move({ x: drag.x, y: drag.y })
        .down({ button: 0 })
        .move({ x: drag.x + 120, y: drag.y, duration: 60 })
        .perform(true);
      await browser.execute(() => window.dispatchEvent(new Event("blur")));
      await browser.releaseActions();
      expect(
        await browser.execute(() =>
          (window as unknown as ProbeWindow).pointerMonaco.editor
            .getEditors()[0]
            .getValue(),
        ),
      ).toBe(drag.value);
    } finally {
      await browser.releaseActions();
      await browser.execute((value) => {
        const editor = (
          window as unknown as ProbeWindow
        ).pointerMonaco.editor.getEditors()[0];
        editor.setValue(value);
        editor.setScrollTop(0);
      }, original);
    }
  });
  it("keeps terminal split resizing local and responsive without leaving resize cursors behind", async () => {
    await $('button[aria-label="New terminal"]').click();
    await $(".terminal-view .xterm-helper-textarea").waitForExist();
    await terminalAction("Split right");
    await $(
      '.terminal-panel .separator[aria-orientation="vertical"]',
    ).waitForDisplayed();
    const point = await browser.execute(() => {
      const r = document
        .querySelector(
          '.terminal-panel .separator[aria-orientation="vertical"]',
        )!
        .getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 50) };
    });
    const before = (await $(".terminal-view").getSize()).width;
    await browser
      .action("pointer")
      .move(point)
      .down({ button: 0 })
      .move({ x: point.x + 35, y: point.y, duration: 60 })
      .up({ button: 0 })
      .perform();
    expect((await $(".terminal-view").getSize()).width).toBeGreaterThan(
      before + 15,
    );
    expect(
      await browser.execute(() =>
        document.documentElement.hasAttribute("data-workspace-resize"),
      ),
    ).toBe(false);
    expect((await move(".monaco-editor .view-lines")).cursor).toBe("text");
    await browser.execute(() =>
      (
        window as unknown as { disposePointerCaptureBridge: () => void }
      ).disposePointerCaptureBridge(),
    );
  });
  it("stops terminal selection and scrolling after release outside the pane or app", async () => {
    const quote = (value: string) =>
      process.platform === "win32"
        ? `"${value.replaceAll('"', '""')}"`
        : "'" + value.replaceAll("'", "'\\''") + "'";
    const command = `${quote(process.env.AW_DESKTOP_NODE!)} -e ${quote('process.stdout.write(Array.from({length:160},(_,i)=>"POINTER_ROW_"+i+" abcdefghijklmnopqrstuvwxyz\\r\\n").join(""))')}\n`;
    await browser.execute((text) => {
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
    }, command);
    await browser.waitUntil(() =>
      browser.execute(() => {
        const screen = document.querySelector(
          ".terminal-view.active-pane .xterm-screen",
        )!;
        const slider = document.querySelector(
          ".terminal-view.active-pane .scrollbar.vertical .slider",
        )!;
        return (
          slider.getBoundingClientRect().height <
          screen.getBoundingClientRect().height / 2
        );
      }),
    );
    const query = async () => {
      await browser.execute(() => {
        const input = document.querySelector<HTMLTextAreaElement>(
          ".terminal-view.active-pane .xterm-helper-textarea",
        )!;
        input.focus();
        for (let i = 0; i < 2; i++)
          for (const type of ["keydown", "keyup"])
            input.dispatchEvent(
              new KeyboardEvent(type, {
                key: "Shift",
                code: "ShiftLeft",
                bubbles: true,
                cancelable: true,
              }),
            );
      });
      await $(".palette [role=combobox]").waitForDisplayed();
      const value = await $(".palette [role=combobox]").getValue();
      await browser.execute(() =>
        document.activeElement!.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      await browser.waitUntil(async () => !(await $(".palette").isExisting()));
      return value;
    };
    for (const ending of [
      "blur",
      "pointercancel",
      "lostpointercapture",
      "outside-up",
      "buttons=0",
    ]) {
      const point = await browser.execute(() => {
        const screen = document.querySelector(
          ".terminal-view.active-pane .xterm-screen",
        )!;
        const r = screen.getBoundingClientRect();
        const init = {
          bubbles: true,
          cancelable: true,
          clientX: r.left + 2,
          clientY: r.top + 7,
          button: 0,
          buttons: 1,
        };
        screen.dispatchEvent(
          new PointerEvent("pointerdown", {
            ...init,
            pointerId: 7,
            pointerType: "mouse",
            isPrimary: true,
          }),
        );
        screen.dispatchEvent(
          new MouseEvent("mousedown", { ...init, detail: 1 }),
        );
        screen.dispatchEvent(
          new MouseEvent("mousemove", { ...init, clientX: r.left + 65 }),
        );
        return { x: r.left + 160, y: r.top - 80 };
      });
      await browser.execute((ending) => {
        const other = document.querySelector('[data-dock-panel="editor"]')!;
        const init = {
          bubbles: true,
          pointerId: 7,
          pointerType: "mouse",
          isPrimary: true,
          buttons: 0,
        };
        if (ending === "blur") window.dispatchEvent(new Event("blur"));
        else if (ending === "outside-up") {
          other.addEventListener(
            "mouseup",
            (event) => event.stopPropagation(),
            { once: true },
          );
          other.dispatchEvent(new PointerEvent("pointerup", init));
          other.dispatchEvent(
            new MouseEvent("mouseup", { bubbles: true, buttons: 0 }),
          );
        } else
          (ending === "lostpointercapture"
            ? document.querySelector(
                ".terminal-view.active-pane .xterm-screen",
              )!
            : other
          ).dispatchEvent(
            new PointerEvent(
              ending === "buttons=0" ? "pointermove" : ending,
              init,
            ),
          );
      }, ending);
      const selected = await query();
      expect(selected.length).toBeGreaterThan(0);
      expect(selected.length).toBeLessThan(15);
      const slider = await $(
        ".terminal-view.active-pane .scrollbar.vertical .slider",
      ).getAttribute("style");
      await browser.execute((point) => {
        document.querySelector('[data-dock-panel="editor"]')!.dispatchEvent(
          new MouseEvent("mousemove", {
            bubbles: true,
            buttons: 0,
            clientX: point.x,
            clientY: point.y,
          }),
        );
      }, point);
      await browser.pause(200);
      expect(await query()).toBe(selected);
      expect(
        await $(
          ".terminal-view.active-pane .scrollbar.vertical .slider",
        ).getAttribute("style"),
      ).toBe(slider);
    }
    // xterm's scrollbar can suppress mousedown; its pointer-only session must
    // still end on focus loss, before subsequent moves can scroll it.
    const grip = await browser.execute(() => {
      const r = document
        .querySelector(
          ".terminal-view.active-pane .scrollbar.vertical .slider",
        )!
        .getBoundingClientRect();
      return {
        x: Math.round(r.left + r.width / 2),
        y: Math.round(r.top + r.height / 2),
      };
    });
    await browser
      .action("pointer")
      .move(grip)
      .down({ button: 0 })
      .move({ x: grip.x, y: grip.y - 20, duration: 50 })
      .perform(true);
    await browser.execute(() => window.dispatchEvent(new Event("blur")));
    const settled = await $(
      ".terminal-view.active-pane .scrollbar.vertical .slider",
    ).getAttribute("style");
    await browser.execute(
      (grip) =>
        document.dispatchEvent(
          new PointerEvent("pointermove", {
            bubbles: true,
            pointerId: 1,
            pointerType: "mouse",
            isPrimary: true,
            buttons: 1,
            clientX: grip.x,
            clientY: grip.y - 60,
          }),
        ),
      grip,
    );
    await browser.pause(150);
    expect(
      await $(
        ".terminal-view.active-pane .scrollbar.vertical .slider",
      ).getAttribute("style"),
    ).toBe(settled);
    await browser.releaseActions();
    expect(
      await browser.execute(() =>
        getComputedStyle(
          document.querySelector(".dock-header")!,
        ).getPropertyValue("-webkit-user-select"),
      ),
    ).toBe("none");
    expect(
      await browser.execute(() =>
        getComputedStyle(
          document.querySelector(".xterm-helper-textarea")!,
        ).getPropertyValue("-webkit-user-select"),
      ),
    ).toBe("text");
  });
});
