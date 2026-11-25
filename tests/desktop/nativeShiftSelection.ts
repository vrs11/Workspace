import { browser } from "@wdio/globals";
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

type Point = { x: number; y: number };
export function ownedFixturePid() {
  const binary = realpathSync(
    process.env.AW_DESKTOP_BINARY ??
      resolve("artifacts/desktop-test/agent-workspace"),
  );
  const found = execFileSync("/bin/ps", ["-axo", "pid=,comm="], {
    encoding: "utf8",
  })
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(.*)$/))
    .find(
      (match) =>
        match?.[2] && existsSync(match[2]) && realpathSync(match[2]) === binary,
    );
  if (!found) throw Error("Owned desktop fixture not found");
  return found[1];
}
function helper(name: string) {
  const source = resolve(`tests/native/${name}-macos.swift`);
  const binary = resolve(`artifacts/desktop-test/${name}-macos`);
  if (
    !existsSync(binary) ||
    statSync(binary).mtimeMs < statSync(source).mtimeMs
  )
    execFileSync("/usr/bin/swiftc", [source, "-o", binary]);
  return binary;
}
export async function shiftSelect(start: Point, end: Point) {
  if (process.platform !== "darwin") {
    await browser.execute(
      (start, end) => {
        const target = document.elementFromPoint(start.x, start.y)!;
        const init = {
          bubbles: true,
          cancelable: true,
          shiftKey: true,
          button: 0,
          buttons: 1,
          detail: 1,
        };
        target.dispatchEvent(
          new PointerEvent("pointerdown", {
            ...init,
            clientX: start.x,
            clientY: start.y,
            pointerId: 1,
            pointerType: "mouse",
            isPrimary: true,
          }),
        );
        target.dispatchEvent(
          new MouseEvent("mousedown", {
            ...init,
            clientX: start.x,
            clientY: start.y,
          }),
        );
        document.dispatchEvent(
          new MouseEvent("mousemove", {
            ...init,
            clientX: end.x,
            clientY: end.y,
          }),
        );
        document.dispatchEvent(
          new MouseEvent("mouseup", {
            ...init,
            buttons: 0,
            clientX: end.x,
            clientY: end.y,
          }),
        );
      },
      start,
      end,
    );
    return;
  }
  const pid = ownedFixturePid();
  const local = await browser.execute(async () => {
    const api = (
      window as unknown as {
        __TAURI__: {
          window: {
            getCurrentWindow(): {
              show(): Promise<void>;
              setFocus(): Promise<void>;
              innerSize(): Promise<{ width: number; height: number }>;
              outerSize(): Promise<{ width: number; height: number }>;
            };
          };
          webview: { getCurrentWebview(): { setFocus(): Promise<void> } };
        };
      }
    ).__TAURI__;
    const win = api.window.getCurrentWindow();
    await win.show();
    await win.setFocus();
    await api.webview.getCurrentWebview().setFocus();
    const [inner, outer] = await Promise.all([
      win.innerSize(),
      win.outerSize(),
    ]);
    return {
      inner,
      outer,
      width: window.innerWidth,
      height: window.innerHeight,
      outerWidth: window.outerWidth,
      outerHeight: window.outerHeight,
      pixelRatio: window.devicePixelRatio,
    };
  });
  const native = JSON.parse(
    execFileSync(helper("webview-geometry"), [pid], { encoding: "utf8" }),
  ) as {
    kind: string;
    x: number;
    y: number;
    width: number;
    height: number;
  };
  let frame = native;
  if (native.kind === "window") {
    const width = local.outerWidth || local.outer.width / local.pixelRatio;
    const height = local.outerHeight || local.outer.height / local.pixelRatio;
    const scale = native.width / width;
    const border = Math.max(0, ((width - local.width) * scale) / 2);
    frame = {
      ...native,
      x: native.x + border,
      y: native.y + (height - local.height) * scale - border,
      width: local.width * scale,
      height: local.height * scale,
    };
  }
  const global = (point: Point) => ({
    x: frame.x + (point.x * frame.width) / local.width,
    y: frame.y + (point.y * frame.height) / local.height,
  });
  const from = global(start),
    to = global(end);
  writeFileSync(
    "artifacts/evidence/desktop/native-shift-selection.json",
    JSON.stringify({ pid, local, native, frame, from, to }, null, 2),
  );
  execFileSync(helper("shift-selection"), [
    pid,
    String(from.x),
    String(from.y),
    String(to.x),
    String(to.y),
  ]);
}
