import { invoke } from "@tauri-apps/api/core";
import type { TerminalInfo } from "../../generated/protocol";

export type TerminalAttachment = { scope: string; id: string; token: string };
export type TerminalOutput = {
  data: Uint8Array;
  done: boolean;
  info: TerminalInfo;
};
const decoder = new TextDecoder("utf-8", { fatal: true });
const HEADER_LIMIT = 64 * 1024;

/** Bytes stay binary across IPC; only the small session envelope uses JSON. */
export function writeTerminal(
  attachment: TerminalAttachment,
  sequence: number,
  data: Uint8Array,
): Promise<void> {
  return invoke("terminal_write", data, {
    headers: {
      "x-workspace-terminal": JSON.stringify({ ...attachment, sequence }),
    },
  });
}

export function decodeTerminalOutput(buffer: ArrayBuffer): TerminalOutput {
  if (buffer.byteLength < 4) throw new Error("Invalid terminal output frame");
  const length = new DataView(buffer).getUint32(0, true);
  if (!length || length > HEADER_LIMIT || length + 4 > buffer.byteLength)
    throw new Error("Invalid terminal output header");
  const header = JSON.parse(
    decoder.decode(new Uint8Array(buffer, 4, length)),
  ) as Omit<TerminalOutput, "data">;
  if (typeof header.done !== "boolean" || !header.info)
    throw new Error("Invalid terminal output metadata");
  return { ...header, data: new Uint8Array(buffer, 4 + length) };
}

export async function readTerminal(
  attachment: TerminalAttachment,
): Promise<TerminalOutput> {
  return decodeTerminalOutput(
    await invoke<ArrayBuffer>("terminal_read", attachment),
  );
}

export function terminalInfoChanged(a: TerminalInfo, b: TerminalInfo): boolean {
  return (
    a.id !== b.id ||
    a.scope !== b.scope ||
    a.shell !== b.shell ||
    a.cwd !== b.cwd ||
    a.cols !== b.cols ||
    a.rows !== b.rows ||
    a.exited !== b.exited ||
    a.exitCode !== b.exitCode ||
    a.signal !== b.signal ||
    a.error !== b.error
  );
}
