import { afterEach, expect, it, vi } from "vitest";
import type { MonacoApi } from "../../src/features/editor/monaco";
import {
  installWorkerLifetime,
  WORKER_IDLE_MS,
} from "../../src/features/editor/workerLifetime";

function fixture() {
  vi.useFakeTimers();
  type Model = { getLanguageId(): string };
  const models = new Set<Model>();
  const listeners = {
    created: new Set<() => void>(),
    disposing: new Set<(model: Model) => void>(),
    language: new Set<() => void>(),
  };
  const event =
    <T>(set: Set<T>) =>
    (listener: T) => {
      set.add(listener);
      return { dispose: () => set.delete(listener) };
    };
  const defaults = (languageId: string) => ({
    languageId,
    options: { validate: true },
    diagnosticsOptions: { validate: true },
    getCompilerOptions: () => compilerOptions,
    setCompilerOptions: vi.fn(),
    setDiagnosticsOptions: vi.fn(),
    setOptions: vi.fn(),
  });
  const compilerOptions = { allowJs: true, target: 99 };
  const ts = defaults("typescript"),
    js = defaults("javascript"),
    json = defaults("json"),
    css = defaults("css"),
    scss = defaults("scss"),
    less = defaults("less"),
    html = defaults("html"),
    handlebars = defaults("handlebars"),
    razor = defaults("razor");
  const monaco = {
    editor: {
      getModels: () => [...models],
      onDidCreateModel: event(listeners.created),
      onWillDisposeModel: event(listeners.disposing),
      onDidChangeModelLanguage: event(listeners.language),
    },
    typescript: { typescriptDefaults: ts, javascriptDefaults: js },
    json: { jsonDefaults: json },
    css: { cssDefaults: css, scssDefaults: scss, lessDefaults: less },
    html: {
      htmlDefaults: html,
      handlebarDefaults: handlebars,
      razorDefaults: razor,
    },
  } as unknown as MonacoApi;
  const dispose = installWorkerLifetime(monaco);
  const open = (language: string) => {
    let current = language;
    const model = { getLanguageId: () => current };
    models.add(model);
    listeners.created.forEach((listener) => listener());
    return {
      close() {
        // Monaco announces disposal while the model is still registered.
        listeners.disposing.forEach((listener) => listener(model));
        models.delete(model);
      },
      language(value: string) {
        current = value;
        listeners.language.forEach((listener) => listener());
      },
    };
  };
  return { dispose, open, ts, js, json, css, html, compilerOptions };
}
afterEach(() => vi.useRealTimers());

it("releases only the unused language service and preserves its options", () => {
  const f = fixture();
  const ts = f.open("typescript"),
    js = f.open("javascript");
  js.close();
  vi.advanceTimersByTime(WORKER_IDLE_MS);
  expect(f.js.setCompilerOptions).toHaveBeenCalledExactlyOnceWith(
    f.compilerOptions,
  );
  expect(f.ts.setCompilerOptions).not.toHaveBeenCalled();
  ts.close();
  vi.advanceTimersByTime(WORKER_IDLE_MS);
  expect(f.ts.setCompilerOptions).toHaveBeenCalledExactlyOnceWith(
    f.compilerOptions,
  );
  f.dispose();
});

it("keeps a worker while another model needs it, including split or diff models", () => {
  const f = fixture();
  const first = f.open("typescript"),
    second = f.open("typescript");
  first.close();
  vi.advanceTimersByTime(WORKER_IDLE_MS * 2);
  expect(f.ts.setCompilerOptions).not.toHaveBeenCalled();
  second.close();
  vi.advanceTimersByTime(WORKER_IDLE_MS);
  expect(f.ts.setCompilerOptions).toHaveBeenCalledOnce();
  f.dispose();
});

it("reuses workers during quick switches and can release them again after reopening", () => {
  const f = fixture();
  f.open("typescript").close();
  vi.advanceTimersByTime(WORKER_IDLE_MS / 2);
  const second = f.open("typescript");
  vi.advanceTimersByTime(WORKER_IDLE_MS * 1.5);
  expect(f.ts.setCompilerOptions).not.toHaveBeenCalled();
  second.close();
  vi.advanceTimersByTime(WORKER_IDLE_MS);
  expect(f.ts.setCompilerOptions).toHaveBeenCalledTimes(1);
  f.open("typescript").close();
  vi.advanceTimersByTime(WORKER_IDLE_MS);
  expect(f.ts.setCompilerOptions).toHaveBeenCalledTimes(2);
  f.dispose();
});

it("handles language changes and cleans up JSON, CSS and HTML services independently", () => {
  const f = fixture();
  const model = f.open("typescript");
  model.language("json");
  vi.advanceTimersByTime(WORKER_IDLE_MS);
  expect(f.ts.setCompilerOptions).toHaveBeenCalledOnce();
  expect(f.json.setDiagnosticsOptions).not.toHaveBeenCalled();
  model.language("css");
  vi.advanceTimersByTime(WORKER_IDLE_MS);
  expect(f.json.setDiagnosticsOptions).toHaveBeenCalledExactlyOnceWith(
    f.json.diagnosticsOptions,
  );
  model.language("html");
  vi.advanceTimersByTime(WORKER_IDLE_MS);
  expect(f.css.setOptions).toHaveBeenCalledExactlyOnceWith(f.css.options);
  model.close();
  vi.advanceTimersByTime(WORKER_IDLE_MS);
  expect(f.html.setOptions).toHaveBeenCalledExactlyOnceWith(f.html.options);
  f.dispose();
});

it("cancels pending releases and model listeners when the installation is disposed", () => {
  const f = fixture();
  f.open("typescript").close();
  f.dispose();
  vi.advanceTimersByTime(WORKER_IDLE_MS * 2);
  expect(f.ts.setCompilerOptions).not.toHaveBeenCalled();
  f.open("javascript").close();
  vi.advanceTimersByTime(WORKER_IDLE_MS * 2);
  expect(f.js.setCompilerOptions).not.toHaveBeenCalled();
});
