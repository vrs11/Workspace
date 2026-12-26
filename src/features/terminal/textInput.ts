import type { Terminal } from "@xterm/xterm";

export function installTerminalTextInput(term: Terminal) {
  const input = term.textarea!; // Available after Terminal.open().
  let composing = false;
  let settling: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    if (
      input.value &&
      !composing &&
      settling === undefined &&
      !term.options.screenReaderMode
    )
      input.value = "";
  };
  const settle = () => {
    clearTimeout(settling);
    // xterm's textarea handlers queue the composition data before this timer.
    settling = setTimeout(() => {
      settling = undefined;
      clear();
    }, 0);
  };
  const key = term.onKey(({ domEvent }) => {
    // xterm forwards capitals and spaces from keypress. Suppress the browser's
    // default edit so those already-sent characters cannot collect in the textarea.
    if (
      domEvent.type === "keypress" &&
      !domEvent.isComposing &&
      !composing &&
      settling === undefined &&
      !term.options.screenReaderMode
    )
      domEvent.preventDefault();
  });
  const keydown = (event: KeyboardEvent) => {
    if (event.keyCode === 229 && !composing) settle();
  };
  const keyup = (event: KeyboardEvent) => {
    if (!event.isComposing) clear();
  };
  const start = () => {
    composing = true;
  };
  const end = () => {
    composing = false;
    settle();
  };
  input.addEventListener("keydown", keydown);
  input.addEventListener("keyup", keyup);
  input.addEventListener("compositionstart", start);
  input.addEventListener("compositionend", end);
  return () => {
    clearTimeout(settling);
    key.dispose();
    input.removeEventListener("keydown", keydown);
    input.removeEventListener("keyup", keyup);
    input.removeEventListener("compositionstart", start);
    input.removeEventListener("compositionend", end);
  };
}
