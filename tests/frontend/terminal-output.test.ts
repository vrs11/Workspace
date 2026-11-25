import { expect, it, vi } from "vitest";
import { terminalOutput } from "../../src/features/terminal/output";

it("keeps raw UTF-8 and escape sequences ordered with one bounded slice in flight", async () => {
  const bytes = new TextEncoder().encode(
    "\x1b[32m🌍 terminal\x1b[0m\r\n".repeat(2000),
  );
  const slices: Uint8Array[] = [];
  const callbacks: (() => void)[] = [];
  const output = terminalOutput((data, done) => {
    slices.push(data);
    callbacks.push(done);
  });
  const pending = output.write(bytes);
  expect(slices).toHaveLength(1);
  expect(slices[0].length).toBe(8192);
  let consumed = 0;
  while (consumed < bytes.length) {
    expect(callbacks).toHaveLength(1);
    expect(slices.at(-1)!.byteLength).toBeLessThanOrEqual(8192);
    expect(slices.at(-1)!.buffer).toBe(bytes.buffer);
    consumed += slices.at(-1)!.byteLength;
    callbacks.shift()!();
    await vi.waitFor(() => {
      if (consumed < bytes.length) expect(callbacks).toHaveLength(1);
    });
  }
  await pending;
  const joined = new Uint8Array(consumed);
  let offset = 0;
  for (const slice of slices) {
    joined.set(slice, offset);
    offset += slice.length;
  }
  expect(Array.from(joined)).toEqual(Array.from(bytes));
});

it("unblocks a pending reader on disposal and ignores late parser acknowledgements", async () => {
  let complete!: () => void;
  const write = vi.fn((_data: Uint8Array, done: () => void) => {
    complete = done;
  });
  const output = terminalOutput(write);
  const pending = output.write(new Uint8Array(32768));
  output.dispose();
  output.dispose();
  await pending;
  complete();
  await output.write(new Uint8Array(32));
  expect(write).toHaveBeenCalledOnce();
});

it("supports synchronous parser acknowledgements and consecutive native reads", async () => {
  const chunks: Uint8Array[] = [];
  const output = terminalOutput((data, done) => {
    chunks.push(data);
    done();
  });
  await output.write(new Uint8Array());
  await output.write(new Uint8Array(17000).fill(1));
  await output.write(new Uint8Array(9).fill(2));
  expect(chunks.map((chunk) => chunk.length)).toEqual([8192, 8192, 616, 9]);
  expect(chunks.at(-1)).toEqual(new Uint8Array(9).fill(2));
});

it("reports parser failures instead of acknowledging or replaying the rest", async () => {
  const write = vi.fn(() => {
    throw new Error("parser closed");
  });
  const output = terminalOutput(write);
  await expect(output.write(new Uint8Array(32768))).rejects.toThrow(
    "parser closed",
  );
  expect(write).toHaveBeenCalledOnce();
  output.dispose();
});
