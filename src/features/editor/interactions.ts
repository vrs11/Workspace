import type { MonacoApi } from "./monaco";
import { bindingsFor } from "../../shared/keymap";
import { actionBindings } from "./keymap";
import type * as Monaco from "monaco-editor";
import { useApp } from "../../shared/state/store";
import { registerSelectionReader } from "../../shared/selection";
import { registerFocusedEdit } from "../../shared/focusedEdit";
import { copyEditor } from "./clipboard";

// All editors share the application viewport for transient widgets. Dock panes
// deliberately clip their own contents; a tooltip must not inherit that clip.
export function editorLayoutService(focus: () => void) {
  const noEvent = () => ({ dispose() {} });
  return {
    get mainContainer() {
      return document.body;
    },
    get activeContainer() {
      return document.body;
    },
    get containers() {
      return [document.body];
    },
    get mainContainerDimension() {
      return { width: window.innerWidth, height: window.innerHeight };
    },
    get activeContainerDimension() {
      return { width: window.innerWidth, height: window.innerHeight };
    },
    mainContainerOffset: { top: 0, quickPickTop: 0 },
    activeContainerOffset: { top: 0, quickPickTop: 0 },
    onDidLayoutMainContainer: noEvent,
    onDidLayoutActiveContainer: noEvent,
    onDidLayoutContainer: noEvent,
    onDidChangeActiveContainer: noEvent,
    onDidAddContainer: noEvent,
    getContainer: () => document.body,
    whenContainerStylesLoaded() {},
    focus,
  };
}

export function installEditorInteractions(
  editor: Monaco.editor.IStandaloneCodeEditor,
  monaco: MonacoApi,
) {
  const container = editor.getContainerDomNode();
  const disposables: Monaco.IDisposable[] = [];
  let button: HTMLButtonElement | undefined;
  const selectMatchesTitle = () => {
    const keys = bindingsFor("monaco:workspace.selectAllOccurrences");
    return `Select all occurrences as cursors${keys.length ? ` (${keys.join("; ")})` : ""}`;
  };
  const stopEdit = registerFocusedEdit((action) => {
    if (!editor.hasTextFocus() || !editor.getModel()) return false;
    if (action === "copy") copyEditor(editor);
    else {
      document.getSelection()?.removeAllRanges();
      editor.trigger("workspace", "editor.action.selectAll", null);
    }
    return true;
  });
  const stopSelection = registerSelectionReader(() => {
    if (!editor.hasTextFocus()) return null;
    const selection = editor.getSelection();
    return selection
      ? (editor.getModel()?.getValueInRange(selection) ?? "")
      : "";
  });
  const selectMatches = () => {
    editor.trigger("workspace", "editor.action.selectAllMatches", null);
    editor.trigger("workspace", "closeFindWidget", null);
    editor.focus();
  };
  const all = () => {
    if (container.querySelector(".find-widget.visible")) selectMatches();
    else editor.trigger("workspace", "editor.action.selectHighlights", null);
  };
  let actions: Monaco.IDisposable[] = [];
  const bindActions = () => {
    if (button) button.title = selectMatchesTitle();
    actions.forEach((action) => action.dispose());
    actions = [];
    actions.push(
      editor.addAction({
        id: "workspace.selectAllOccurrences",
        label: "Select All Occurrences",
        keybindings: actionBindings(
          monaco,
          "monaco:workspace.selectAllOccurrences",
        ),
        keybindingContext: "editorFocus",
        contextMenuGroupId: "1_modification",
        contextMenuOrder: 5,
        run: all,
      }),
    );
    actions.push(
      editor.addAction({
        id: "workspace.selectNextOccurrence",
        label: "Add Selection for Next Occurrence",
        keybindings: actionBindings(
          monaco,
          "monaco:workspace.selectNextOccurrence",
        ),
        keybindingContext: "editorTextFocus",
        contextMenuGroupId: "1_modification",
        contextMenuOrder: 4,
        run: () =>
          editor.trigger(
            "workspace",
            "editor.action.addSelectionToNextFindMatch",
            null,
          ),
      }),
    );
    actions.push(
      editor.addAction({
        id: "workspace.deselectLastOccurrence",
        label: "Deselect Last Occurrence",
        keybindings: actionBindings(
          monaco,
          "monaco:workspace.deselectLastOccurrence",
        ),
        keybindingContext: "editorTextFocus",
        run: () => {
          const selections = editor.getSelections();
          if (selections && selections.length > 1)
            editor.setSelections(selections.slice(0, -1));
        },
      }),
    );
  };
  bindActions();
  const unsubscribeKeys = useApp.subscribe((next, before) => {
    if (next.settings?.keybindings !== before.settings?.keybindings)
      bindActions();
  });
  disposables.push({
    dispose: () => {
      unsubscribeKeys();
      actions.forEach((action) => action.dispose());
    },
  });
  const caretClick = (event: MouseEvent) => {
    if (!event.altKey || !event.shiftKey || event.button !== 0) return;
    const target = editor.getTargetAtClientPoint(event.clientX, event.clientY);
    if (
      !target?.position ||
      ![
        monaco.editor.MouseTargetType.CONTENT_TEXT,
        monaco.editor.MouseTargetType.CONTENT_EMPTY,
      ].includes(target.type)
    )
      return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const selections = editor.getSelections() ?? [];
    const position = target.position;
    const remaining = selections.filter(
      (selection) => !selection.getPosition().equals(position),
    );
    editor.setSelections(
      remaining.length !== selections.length && remaining.length
        ? remaining
        : [
            ...selections,
            new monaco.Selection(
              position.lineNumber,
              position.column,
              position.lineNumber,
              position.column,
            ),
          ],
    );
    editor.focus();
  };
  container.addEventListener("pointerdown", caretClick, true);
  container.addEventListener("mousedown", caretClick, true);
  let visibility: MutationObserver | undefined;
  const bind = () => {
    const actions = container.querySelector(".find-widget .find-actions");
    if (!actions) return;
    if (button?.parentElement === actions) {
      observer.disconnect();
      return;
    }
    visibility?.disconnect();
    button?.remove();
    button = document.createElement("button");
    button.type = "button";
    button.className = "button workspace-select-matches";
    button.title = selectMatchesTitle();
    button.setAttribute("aria-label", "Select all occurrences");
    const icon = document.createElement("span");
    icon.className = "codicon codicon-selection";
    icon.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "workspace-select-matches-label";
    label.textContent = "Select all";
    button.append(icon, label);
    button.addEventListener("click", selectMatches);
    actions.append(button);
    const widget = actions.closest(".find-widget")!;
    const updateVisibility = () => {
      const visible = widget.getAttribute("aria-hidden") === "false";
      button!.disabled = !visible;
      button!.tabIndex = visible ? 0 : -1;
    };
    visibility = new MutationObserver(updateVisibility);
    visibility.observe(widget, {
      attributes: true,
      attributeFilter: ["aria-hidden"],
    });
    updateVisibility();
    observer.disconnect();
  };
  const observer = new MutationObserver(bind);
  observer.observe(container, { childList: true, subtree: true });
  bind();
  disposables.push(
    editor.onDidChangeModel(() => {
      // Reinstall if a reused editor's Find controls were recreated. Stop
      // observing once attached so typing never scans the editor's DOM.
      observer.observe(container, { childList: true, subtree: true });
      bind();
    }),
    editor.onDidChangeCursorSelection(() => {
      const selections = editor.getSelections() ?? [];
      const position = editor.getPosition();
      if (position)
        useApp.getState().set({
          cursor:
            selections.length > 1
              ? `${selections.length} carets`
              : `Ln ${position.lineNumber}, Col ${position.column}`,
        });
    }),
  );
  return () => {
    stopEdit();
    stopSelection();
    observer.disconnect();
    visibility?.disconnect();
    button?.remove();
    container.removeEventListener("pointerdown", caretClick, true);
    container.removeEventListener("mousedown", caretClick, true);
    disposables.forEach((item) => item.dispose());
  };
}
