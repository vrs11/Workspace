import { browser, $, expect } from "@wdio/globals";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type * as Monaco from "monaco-editor";
import { editorModulePath } from "./editorModule";

type WorkerProbe = {
  workers: { label: string; terminated: boolean }[];
};
type Cohort = {
  residentBytes: number;
  footprintBytes: number;
  hasApp: boolean;
  hasWebview: boolean;
  queryFailures: number;
};

describe("native memory retention", () => {
  it("profiles editor workers and bounds their lifetime across file closure", async () => {
    if (process.platform !== "darwin")
      throw new Error("The memory profile requires macOS coalition accounting");
    mkdirSync("artifacts/performance", { recursive: true });
    const helper = resolve("artifacts/performance/macos-resources");
    execFileSync("/usr/bin/cc", [
      "-O2",
      "-Wall",
      "-Wextra",
      "tests/performance/macos-resources.c",
      "-lproc",
      "-o",
      helper,
    ]);
    const report: Record<string, unknown> = {
      timestamp: new Date().toISOString(),
      diagnosticKeepWorkers: process.env.AW_MEMORY_BASELINE === "1",
      binarySha256: createHash("sha256")
        .update(readFileSync("artifacts/desktop-perf/agent-workspace"))
        .digest("hex"),
      method:
        "Optimized isolated native app with desktop driver. Three one-second coalition samples per stage after unused worker shutdown (or an equal 11-second wait with retirement disabled for the diagnostic baseline), natural GC, no forced collection. Aggregate RSS includes shared pages; footprint reported separately. Worker creation/termination observed through MonacoEnvironment; no source values exported.",
    };
    const stages: unknown[] = [];
    report.stages = stages;
    const save = () =>
      writeFileSync(
        process.env.AW_MEMORY_REPORT ??
          "artifacts/evidence/desktop/memory.json",
        JSON.stringify(report, null, 2) + "\n",
      );
    try {
      await $("h1").waitForDisplayed();
      await $(".recent-projects button").click();
      await $(".trust-banner button").waitForDisplayed();
      await $(".trust-banner button").click();
      await $('[role="dialog"] button.primary').click();
      await $('.tree-label[title="hello.ts"]').waitForDisplayed();
      const pid = Number(
        /AW_METRIC process_started pid=(\d+)/.exec(
          readFileSync(
            join(process.env.AW_DESKTOP_DATA!, "packaged-test.stderr"),
            "utf8",
          ),
        )?.[1],
      );
      expect(pid).toBeGreaterThan(1);
      const module = editorModulePath();
      await browser.execute(
        async (path, keepWorkers) => {
          const { monaco } = (await import(path)) as { monaco: typeof Monaco };
          if (keepWorkers) {
            monaco.typescript.typescriptDefaults.setCompilerOptions = () => {};
            monaco.typescript.javascriptDefaults.setCompilerOptions = () => {};
          }
          const win = window as unknown as {
            MonacoEnvironment: {
              getWorker(id: string, label: string): Worker;
            };
            __memoryProbe: WorkerProbe;
          };
          const create = win.MonacoEnvironment.getWorker;
          win.__memoryProbe = { workers: [] };
          win.MonacoEnvironment.getWorker = (id, label) => {
            const worker = create(id, label);
            const record = { label, terminated: false };
            win.__memoryProbe.workers.push(record);
            const terminate = worker.terminate.bind(worker);
            worker.terminate = () => {
              record.terminated = true;
              terminate();
            };
            return worker;
          };
        },
        module,
        process.env.AW_MEMORY_BASELINE === "1",
      );
      const settleWorkers = async (label?: string) => {
        if (process.env.AW_MEMORY_BASELINE === "1") {
          await new Promise((resolve) => setTimeout(resolve, 11000));
          return;
        }
        await browser.waitUntil(
          () =>
            browser.execute((label) => {
              const { workers } = (
                window as unknown as { __memoryProbe: WorkerProbe }
              ).__memoryProbe;
              return !workers.some(
                (worker) =>
                  !worker.terminated && (!label || worker.label === label),
              );
            }, label),
          { timeout: 20000, interval: 500 },
        );
      };
      const stage = async (name: string) => {
        const samples: Cohort[] = [];
        for (let index = 0; index < 3; index++) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          samples.push(
            JSON.parse(
              execFileSync(helper, [String(pid)], { encoding: "utf8" }),
            ) as Cohort,
          );
        }
        const editor = await browser.execute(async (path) => {
          const { monaco } = (await import(path)) as { monaco: typeof Monaco };
          return {
            models: monaco.editor.getModels().length,
            views: monaco.editor.getEditors().length,
            workers: (window as unknown as { __memoryProbe: WorkerProbe })
              .__memoryProbe.workers,
            renderer:
              document.querySelector<HTMLElement>(".terminal-emulator")?.dataset
                .terminalRenderer,
          };
        }, module);
        const result = {
          name,
          samples,
          peakResidentBytes: Math.max(...samples.map((s) => s.residentBytes)),
          peakFootprintBytes: Math.max(...samples.map((s) => s.footprintBytes)),
          editor,
        };
        stages.push(result);
        save();
        console.info(
          `${name}: ${(result.peakResidentBytes / 2 ** 20).toFixed(1)} MiB RSS, ${(result.peakFootprintBytes / 2 ** 20).toFixed(1)} MiB footprint; ${JSON.stringify(editor)}`,
        );
        expect(
          samples.every((s) => s.hasApp && s.hasWebview && !s.queryFailures),
        ).toBe(true);
        return result;
      };
      const open = async (name: string) => {
        await browser.execute((name) => {
          document
            .querySelector(`.tree-label[title="${name}"]`)
            ?.closest('[role="treeitem"]')!
            .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
        }, name);
        await $(`[aria-label="Close ${name}"]`).waitForExist();
        await $(".main-editor .monaco-editor").waitForExist();
      };
      const close = async (name: string) => {
        await $(`[aria-label="Close ${name}"]`).click();
        await browser.waitUntil(
          async () => !(await $(`[aria-label="Close ${name}"]`).isExisting()),
        );
      };
      await stage("editor loaded, no files");
      await open("hello.ts");
      // Request actual semantic diagnostics from both TypeScript services so
      // the measurement includes their normal compiler/library allocations.
      const diagnostics = async (language: "typescript" | "javascript") =>
        browser.execute(
          async (path, language) => {
            const { monaco } = (await import(path)) as {
              monaco: typeof Monaco;
            };
            const model = monaco.editor
              .getModels()
              .find((model) => model.getLanguageId() === language)!;
            const factory = await (language === "typescript"
              ? monaco.typescript.getTypeScriptWorker()
              : monaco.typescript.getJavaScriptWorker());
            const worker = await factory(model.uri);
            await worker.getSemanticDiagnostics(model.uri.toString());
          },
          module,
          language,
        );
      await diagnostics("typescript");
      await stage("TypeScript open");
      await open("hello.js");
      await diagnostics("javascript");
      await stage("TypeScript and JavaScript open");
      await close("hello.js");
      await settleWorkers("javascript");
      const jsClosed = await stage("JavaScript closed, TypeScript open");
      if (process.env.AW_MEMORY_BASELINE !== "1") {
        expect(
          jsClosed.editor.workers.some(
            (worker) => worker.label === "javascript" && !worker.terminated,
          ),
        ).toBe(false);
        expect(
          jsClosed.editor.workers.some(
            (worker) => worker.label === "typescript" && !worker.terminated,
          ),
        ).toBe(true);
      }
      await $('button[aria-label="New terminal"]').click();
      await $(".terminal-emulator textarea").waitForExist();
      await stage("TypeScript and idle terminal");
      await close("hello.ts");
      await settleWorkers();
      const closed = await stage("all files closed");
      expect(closed.editor.models).toBe(0);
      for (let cycle = 0; cycle < 10; cycle++) {
        await open("hello.ts");
        await close("hello.ts");
      }
      await settleWorkers();
      const cycled = await stage("ten editor cycles, all files closed");
      expect(cycled.editor.models).toBe(0);
      expect(cycled.editor.views).toBeLessThanOrEqual(1);
      if (process.env.AW_MEMORY_BASELINE !== "1")
        expect(cycled.editor.workers.filter((w) => !w.terminated)).toHaveLength(
          0,
        );
      // A fresh request must obtain a live client after cleanup, retaining all
      // normal diagnostics rather than reusing a dead proxy.
      await open("hello.ts");
      await diagnostics("typescript");
      await open("hello.js");
      await diagnostics("javascript");
      const reopened = await stage("language services reopened");
      expect(
        reopened.editor.workers.filter(
          (w) =>
            !w.terminated && ["typescript", "javascript"].includes(w.label),
        ),
      ).toHaveLength(2);
      await close("hello.js");
      await close("hello.ts");
      await settleWorkers();
      const restartBaseline = await stage("reopened services released");
      for (let cycle = 0; cycle < 3; cycle++) {
        await open("hello.ts");
        await diagnostics("typescript");
        await close("hello.ts");
        await settleWorkers();
        const released = await stage(`compiler restart ${cycle + 1} released`);
        // Keep the original 10% retained-RSS tolerance after the first restart
        // has populated the browser's caches. Absolute stages remain recorded.
        expect(
          released.peakResidentBytes / restartBaseline.peakResidentBytes - 1,
        ).toBeLessThanOrEqual(0.1);
        if (process.env.AW_MEMORY_BASELINE !== "1")
          expect(
            released.editor.workers.filter((w) => !w.terminated),
          ).toHaveLength(0);
      }
    } catch (error) {
      report.failure = String(error);
      throw error;
    } finally {
      save();
    }
  });
});
