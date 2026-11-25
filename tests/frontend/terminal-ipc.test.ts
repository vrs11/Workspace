import { beforeEach, expect, it, vi } from "vitest";
import type { TerminalInfo } from "../../src/generated/protocol";
import {
  decodeTerminalOutput,
  readTerminal,
  terminalInfoChanged,
  writeTerminal,
} from "../../src/shared/ipc/terminal";

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => native);
beforeEach(() => vi.clearAllMocks());
const attachment = { scope: "project", id: "pty", token: "attachment" };
const info: TerminalInfo = {
  id: "pty",
  scope: "project",
  shell: "/bin/sh",
  cwd: "/project 🌍",
  cols: 80,
  rows: 24,
  exited: false,
  exitCode: null,
  signal: null,
  error: null,
};
function frame(data: Uint8Array, done = false) {
  const header = new TextEncoder().encode(JSON.stringify({ done, info }));
  const bytes = new Uint8Array(4 + header.length + data.length);
  new DataView(bytes.buffer).setUint32(0, header.length, true);
  bytes.set(header, 4);
  bytes.set(data, 4 + header.length);
  return bytes.buffer;
}

it("sends an exact binary view and keeps attachment/sequence metadata separate", async () => {
  const bytes = Uint8Array.from([0, 255, 27, 91, 109]).subarray(1, 4);
  await writeTerminal(attachment, 42, bytes);
  expect(native.invoke).toHaveBeenCalledWith("terminal_write", bytes, {
    headers: {
      "x-workspace-terminal": JSON.stringify({ ...attachment, sequence: 42 }),
    },
  });
  expect(native.invoke.mock.calls[0][1]).toBe(bytes);
});

it("decodes binary bytes without copying and retains Unicode metadata and final output", async () => {
  const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
  const buffer = frame(bytes, true);
  native.invoke.mockResolvedValue(buffer);
  const chunk = await readTerminal(attachment);
  expect(native.invoke).toHaveBeenCalledWith("terminal_read", attachment);
  expect(chunk).toEqual({ info, done: true, data: bytes });
  expect(chunk.data.buffer).toBe(buffer);
  expect(decodeTerminalOutput(frame(new Uint8Array())).data).toHaveLength(0);
});

it("rejects truncated and oversized frames before constructing byte views", () => {
  for (const buffer of [
    new ArrayBuffer(0),
    new ArrayBuffer(3),
    new ArrayBuffer(4),
  ])
    expect(() => decodeTerminalOutput(buffer)).toThrow("Invalid terminal");
  const truncated = new ArrayBuffer(5);
  new DataView(truncated).setUint32(0, 20, true);
  expect(() => decodeTerminalOutput(truncated)).toThrow("header");
  new DataView(truncated).setUint32(0, 65537, true);
  expect(() => decodeTerminalOutput(truncated)).toThrow("header");
});

it("only reports actual session metadata changes", () => {
  expect(terminalInfoChanged(info, { ...info })).toBe(false);
  for (const patch of [
    { rows: 30 },
    { cols: 100 },
    { exited: true },
    { exitCode: 0 },
    { signal: "TERM" },
    { error: "closed" },
    { cwd: "/moved" },
  ])
    expect(terminalInfoChanged(info, { ...info, ...patch })).toBe(true);
});
