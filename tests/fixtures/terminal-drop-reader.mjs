// Disposable raw-input sink for native drag tests. No application test hooks.
import { appendFileSync, writeFileSync } from "node:fs";
import process from "node:process";
const destination = process.argv[2];
writeFileSync(destination, "");
process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.on("data", (bytes) => appendFileSync(destination, bytes));
process.stdout.write("\x1b[?2004hDROP_READER_READY\r\n");
writeFileSync(destination + ".ready", "ready");
