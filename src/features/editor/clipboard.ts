import type { Uri, editor } from "monaco-editor";
import { generateDataToCopyAndStoreInMemory } from "monaco-editor/editor/browser/controller/editContext/clipboardUtils.js";
import { call, rpc } from "../../shared/ipc/client";
import { perform } from "../../shared/state/store";
// A desktop clipboard service avoids browser permission popovers, including
// WebKit's asynchronous write-on-every-keydown workaround. Resources/find text
// are transient editor metadata; neither is persisted or treated as file input.
let findText = "";
let resources: Uri[] = [];
let resourceText = "";
const typedText = new Map<string, string>();
export const clipboardService = {
  triggerPaste: () => undefined,
  readText: async (type?: string) =>
    type
      ? (typedText.get(type) ?? "")
      : (await call({ type: "clipboardRead" }, "text")).text,
  writeText: async (text: string, type?: string) => {
    resources = [];
    if (type) typedText.set(type, text);
    else await rpc({ type: "clipboardWrite", text });
  },
  readFindText: async () => findText,
  writeFindText: async (text: string) => {
    findText = text;
  },
  readResources: async () => {
    if (!resources.length) return [];
    const text = (await call({ type: "clipboardRead" }, "text")).text;
    return text === resourceText ? resources : [];
  },
  writeResources: async (value: Uri[]) => {
    resources = [...value];
    resourceText = (await call({ type: "clipboardRead" }, "text")).text;
  },
  hasResources: async () => resources.length > 0,
  clearInternalState: () => {
    resources = [];
    typedText.clear();
    findText = "";
    resourceText = "";
  },
};

export function copyEditor(view: editor.ICodeEditor) {
  const viewModel = (
    view as editor.ICodeEditor & {
      _getViewModel(): object | null;
    }
  )._getViewModel();
  if (!viewModel) return;
  const { dataToCopy } = generateDataToCopyAndStoreInMemory(
    viewModel,
    undefined,
    /Firefox/.test(navigator.userAgent),
  );
  if (dataToCopy.text)
    void perform(() => clipboardService.writeText(dataToCopy.text));
}
