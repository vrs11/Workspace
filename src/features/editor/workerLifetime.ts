import type { MonacoApi } from "./monaco";

export const WORKER_IDLE_MS = 10_000;

// Monaco's TypeScript managers have no idle shutdown; the other language
// managers wait minutes. Reset an unused service through its public defaults
// API, which disposes both its worker and its cached proxy. Terminating a raw
// Worker would leave Monaco holding a dead client when the next file opens.
export function installWorkerLifetime(monaco: MonacoApi) {
  const releases = new Map<string, () => void>([
    [
      "typescript",
      () => {
        const defaults = monaco.typescript.typescriptDefaults;
        defaults.setCompilerOptions(defaults.getCompilerOptions());
      },
    ],
    [
      "javascript",
      () => {
        const defaults = monaco.typescript.javascriptDefaults;
        defaults.setCompilerOptions(defaults.getCompilerOptions());
      },
    ],
    [
      "json",
      () => {
        const defaults = monaco.json.jsonDefaults;
        defaults.setDiagnosticsOptions(defaults.diagnosticsOptions);
      },
    ],
    ...[
      monaco.css.cssDefaults,
      monaco.css.scssDefaults,
      monaco.css.lessDefaults,
    ].map((defaults): [string, () => void] => [
      defaults.languageId,
      () => defaults.setOptions(defaults.options),
    ]),
    ...[
      monaco.html.htmlDefaults,
      monaco.html.handlebarDefaults,
      monaco.html.razorDefaults,
    ].map((defaults): [string, () => void] => [
      defaults.languageId,
      () => defaults.setOptions(defaults.options),
    ]),
  ]);
  const used = new Set<string>();
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  const refresh = (disposing?: { getLanguageId(): string }) => {
    const active = new Set(
      monaco.editor
        .getModels()
        .filter((model) => model !== disposing)
        .map((model) => model.getLanguageId()),
    );
    for (const [language, release] of releases) {
      if (active.has(language)) {
        used.add(language);
        const timer = pending.get(language);
        if (timer !== undefined) clearTimeout(timer);
        pending.delete(language);
      } else if (used.has(language) && !pending.has(language)) {
        pending.set(
          language,
          setTimeout(() => {
            pending.delete(language);
            // A new model can arrive before its event reaches this listener.
            if (
              monaco.editor
                .getModels()
                .some((model) => model.getLanguageId() === language)
            )
              return;
            used.delete(language);
            release();
          }, WORKER_IDLE_MS),
        );
      }
    }
  };
  const subscriptions = [
    monaco.editor.onDidCreateModel(() => refresh()),
    monaco.editor.onWillDisposeModel((model) => refresh(model)),
    monaco.editor.onDidChangeModelLanguage(() => refresh()),
  ];
  refresh();
  return () => {
    subscriptions.forEach((subscription) => subscription.dispose());
    pending.forEach(clearTimeout);
    pending.clear();
  };
}
