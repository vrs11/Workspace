import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices.js";
import { installEditorKeymap } from "./keymap";
import { registerEditorThemes } from "./themes";
import { registerLanguages } from "./languages";
import { clipboardService, copyEditor } from "./clipboard";
import { CopyAction } from "monaco-editor/editor/contrib/clipboard/browser/clipboard.js";
import { editorLayoutService } from "./interactions";
import { installWorkerLifetime } from "./workerLifetime";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import JsonWorker from "monaco-editor/language/json/json.worker.js?worker";
import CssWorker from "monaco-editor/language/css/css.worker.js?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker.js?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker.js?worker";
self.MonacoEnvironment = {
  getWorker: (_id, label) =>
    label === "json"
      ? new JsonWorker()
      : ["css", "scss", "less"].includes(label)
        ? new CssWorker()
        : ["html", "handlebars", "razor"].includes(label)
          ? new HtmlWorker()
          : ["typescript", "javascript"].includes(label)
            ? new TsWorker()
            : new EditorWorker(),
};
export type MonacoApi = typeof import("./monacoEntry");
const monaco = await import("./monacoEntry");
// Load every standalone contribution before freezing the service collection,
// then override clipboard access before creating any model/editor. Initializing
// earlier omits the diff-provider service registered by editor.main.
StandaloneServices.initialize({
  clipboardService,
  layoutService: editorLayoutService(() => {
    monaco.editor
      .getEditors()
      .find((editor) => editor.hasWidgetFocus())
      ?.focus();
  }),
});
registerEditorThemes(monaco);
registerLanguages(monaco);
const copy = CopyAction?.addImplementation(20000, "workspace-clipboard", () => {
  const focused = monaco.editor
    .getEditors()
    .find((editor) => editor.hasTextFocus());
  if (!focused) return false;
  copyEditor(focused);
  return true;
});
const disposeKeymap = installEditorKeymap(monaco);
const disposeWorkerLifetime = installWorkerLifetime(monaco);
if (import.meta.hot)
  import.meta.hot.dispose(() => {
    copy?.dispose();
    disposeWorkerLifetime();
    disposeKeymap();
  });
export { monaco };
