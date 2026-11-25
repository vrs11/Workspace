type Write = (data: Uint8Array, done: () => void) => void;

// xterm checks its parsing time budget between writes, not within a write.
// Keep large PTY bursts from occupying one UI task for an entire 32 KiB read.
const SLICE_BYTES = 8 * 1024;

/** One producer, awaiting each write; at most one parser slice is pending. */
export function terminalOutput(write: Write) {
  let stopped = false;
  let resume: (() => void) | undefined;
  return {
    async write(data: Uint8Array) {
      for (
        let offset = 0;
        offset < data.length && !stopped;
        offset += SLICE_BYTES
      ) {
        await new Promise<void>((resolve) => {
          resume = resolve;
          write(data.subarray(offset, offset + SLICE_BYTES), resolve);
        }).finally(() => {
          resume = undefined;
        });
      }
    },
    dispose() {
      stopped = true;
      // xterm disposal can discard a queued write callback. Unblock the reader
      // immediately, without sending any remaining slices to a disposed view.
      resume?.();
      resume = undefined;
    },
  };
}
