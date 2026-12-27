// Real LaunchServices regression: no OS-open event or editor operation is mocked.
import { execFileSync, spawn } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  openSync,
  closeSync,
  unlinkSync,
  existsSync,
  chmodSync,
  realpathSync,
} from "node:fs";
import { join, resolve } from "node:path";
import net from "node:net";
if (process.platform !== "darwin")
  throw Error("LaunchServices regression requires macOS");
let directory = resolve(
  "artifacts/evidence/native-open-" +
    new Date().toISOString().replace(/[:.]/g, "-"),
);
mkdirSync(directory, { recursive: true });
directory = realpathSync(directory);
const lockPath = resolve("artifacts/desktop-test/session.lock"),
  lock = openSync(lockPath, "wx", 0o600);
writeFileSync(lock, String(process.pid));
const bundle = join(directory, "Workspace Test.app"),
  binary = join(bundle, "Contents/MacOS/agent-workspace");
mkdirSync(join(bundle, "Contents/MacOS"), { recursive: true });
copyFileSync(resolve("artifacts/desktop-test/agent-workspace"), binary);
chmodSync(binary, 0o755);
const plist = join(bundle, "Contents/Info.plist");
writeFileSync(
  plist,
  JSON.stringify({
    CFBundleIdentifier: "org.agentworkspace.desktop-test",
    CFBundleName: "Workspace Test",
    CFBundleDisplayName: "Workspace Test",
    CFBundleExecutable: "agent-workspace",
    CFBundlePackageType: "APPL",
    CFBundleVersion: "0.1.0",
    CFBundleShortVersionString: "0.1.0",
    NSHighResolutionCapable: true,
    NSPrincipalClass: "NSApplication",
  }),
);
execFileSync("/usr/bin/plutil", ["-convert", "xml1", plist]);
execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", bundle], {
  stdio: "pipe",
});
const rootA = join(directory, "Project A 🌍"),
  rootB = join(directory, "Project B"),
  rootC = join(directory, "Folder C");
for (const root of [rootA, rootB, rootC]) mkdirSync(root);
const files = ["One video 🌍.mp4", "Two video.mp4", "REPORT.md"];
for (const name of files.slice(0, 2))
  copyFileSync(resolve("tests/fixtures/preview.mp4"), join(rootA, name));
writeFileSync(
  join(rootA, files[2]),
  "# Native open report\n\nAll three files should open together.\n",
);
writeFileSync(join(rootB, "other.txt"), "Other workspace remains unchanged.\n");
let browser, pid, launcher, watchdog;
const receipt = { steps: [], result: "RUNNING" };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const record = (step) => {
  receipt.steps.push(step);
  console.log(step);
};
const api = (request) =>
  browser.execute(
    (request) => window.__TAURI__.core.invoke("dispatch", { request }),
    request,
  );
async function until(check, label, timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await check()) return;
    await pause(80);
  }
  throw Error("Timed out: " + label);
}
async function focus(handle) {
  await browser.switchToWindow(handle);
  await until(
    () =>
      browser.execute(
        () =>
          !!window.__TAURI__?.core && !!document.querySelector(".brand-mark"),
      ),
    "renderer",
  );
  await browser.execute(() =>
    window.__TAURI__.window.getCurrentWindow().setFocus(),
  );
}
async function snapshot() {
  return browser.execute(() => ({
    tabs: [...document.querySelectorAll("[data-editor-tab]")].map((e) => [
      e.textContent,
      e.getAttribute("aria-selected"),
    ]),
    notice: document.querySelector(".notification-message")?.textContent ?? "",
    selected: [
      ...document.querySelectorAll(
        '[role="treeitem"][aria-selected="true"] .tree-label',
      ),
    ].map((e) => e.title),
  }));
}
async function expectTabs(names) {
  await until(
    () =>
      browser.execute(
        (names) =>
          names.every((name) =>
            [...document.querySelectorAll("[data-editor-tab]")].some(
              (e) => e.textContent === name,
            ),
          ),
        names,
      ),
    "all file tabs: " + names.join(", "),
  );
}
async function start(kind, paths, index) {
  const data = join(directory, "app-data-" + index);
  mkdirSync(data);
  const stderr = join(data, "stderr"),
    stdout = join(data, "stdout");
  writeFileSync(stderr, "");
  writeFileSync(stdout, "");
  const args = [
    "-W",
    "-n",
    "-a",
    bundle,
    "--stdout",
    stdout,
    "--stderr",
    stderr,
    "--env",
    `AW_APP_DATA_DIR=${data}`,
    "--env",
    "TAURI_WEBDRIVER_PORT=4445",
    "--env",
    "SHELL=/bin/sh",
    "--env",
    "ENV=",
    "--env",
    "BASH_ENV=",
  ];
  if (kind === "args") args.push("--args", ...paths);
  else args.push(...paths);
  launcher = spawn("/usr/bin/open", args, { stdio: "ignore" });
  await until(() => {
    pid = Number(
      /AW_METRIC process_started pid=(\d+)/.exec(
        readFileSync(stderr, "utf8"),
      )?.[1],
    );
    return !!pid;
  }, "fixture process");
  await until(
    () =>
      new Promise((resolve) => {
        const s = net.createConnection({ host: "127.0.0.1", port: 4445 });
        s.once("connect", () => {
          s.destroy();
          resolve(true);
        });
        s.once("error", () => resolve(false));
      }),
    "native driver",
  );
  const { remote } = await import("webdriverio");
  browser = await remote({
    hostname: "127.0.0.1",
    port: 4445,
    path: "/",
    capabilities: { browserName: "tauri" },
    logLevel: "warn",
    connectionRetryTimeout: 5000,
    connectionRetryCount: 0,
  });
  await focus("main");
}
async function stop() {
  if (browser) {
    try {
      await browser.deleteSession();
    } catch {}
    browser = null;
  }
  if (pid) {
    try {
      const path = execFileSync("/bin/ps", ["-p", String(pid), "-o", "comm="], {
        encoding: "utf8",
      }).trim();
      if (path === binary) process.kill(pid, "SIGTERM");
    } catch {}
    pid = null;
  }
  if (launcher) {
    launcher.kill();
    launcher = null;
  }
  await until(
    () =>
      new Promise((resolve) => {
        const s = net.createConnection({ host: "127.0.0.1", port: 4445 });
        s.once("connect", () => {
          s.destroy();
          resolve(false);
        });
        s.once("error", () => resolve(true));
      }),
    "driver exit",
  );
}
try {
  const occupied = await new Promise((resolve) => {
    const s = net.createConnection({ host: "127.0.0.1", port: 4445 });
    s.once("connect", () => {
      s.destroy();
      resolve(true);
    });
    s.once("error", () => resolve(false));
  });
  if (occupied) throw Error("Native driver already has an owner");
  watchdog = setTimeout(() => {
    if (pid)
      try {
        process.kill(pid, "SIGTERM");
      } catch {}
  }, 120000);
  await start(
    "documents",
    files.map((name) => join(rootA, name)),
    1,
  );
  await expectTabs(files);
  for (const name of files.slice(0, 2)) {
    await browser.execute(
      (name) =>
        [...document.querySelectorAll("[data-editor-tab]")]
          .find((node) => node.textContent === name)
          .click(),
      name,
    );
    await until(
      () =>
        browser.execute(() => {
          const video = document.querySelector(".media-preview video");
          return !!video && video.readyState >= 1 && !video.error;
        }),
      "native video preview: " + name,
    );
  }
  await browser.execute(
    (name) =>
      [...document.querySelectorAll("[data-editor-tab]")]
        .find((node) => node.textContent === name)
        .click(),
    files[2],
  );
  await browser.saveScreenshot(join(directory, "cold-file-open.png"));
  const initial = await api({ type: "bootstrap" });
  if (initial.project.root !== rootA || initial.project.trusted)
    throw Error("Cold file open did not use an untrusted containing workspace");
  record(
    "Cold LaunchServices open receives both videos and Markdown as one file batch",
  );
  const second = await api({ type: "newWindow", path: rootB });
  await focus(second.window);
  await until(
    async () => (await api({ type: "bootstrap" })).project?.root === rootB,
    "second project",
  );
  await until(
    () =>
      browser.execute(
        () => !!document.querySelector('.tree-label[title="other.txt"]'),
      ),
    "second project fully restored",
  );
  await until(
    () =>
      browser.execute(() =>
        document
          .querySelector(".notification-message")
          ?.textContent?.includes("Restricted project"),
      ),
    "initial layout persistence settled",
  );
  const before = await snapshot();
  const warm = ["Warm One.mp4", "Warm Two.mp4", "Warm REPORT.md"];
  for (const name of warm.slice(0, 2))
    copyFileSync(resolve("tests/fixtures/preview.mp4"), join(rootA, name));
  writeFileSync(join(rootA, warm[2]), "# Warm report\n");
  execFileSync("/usr/bin/open", [
    "-a",
    bundle,
    ...warm.map((name) => join(rootA, name)),
  ]);
  await focus("main");
  await expectTabs([...files, ...warm]);
  const active = await browser.execute(
    () =>
      document.querySelector('[data-editor-tab][aria-selected="true"]')
        ?.textContent,
  );
  if (active !== warm[2]) throw Error("Batch order was lost");
  await focus(second.window);
  const after = await snapshot();
  receipt.beforeOtherWindow = before;
  receipt.afterOtherWindow = after;
  if (JSON.stringify(after) !== JSON.stringify(before))
    throw Error("Opening A files changed B");
  record(
    "Warm multi-file open selects its owning workspace while the focused other window stays unchanged",
  );
  for (const name of warm) {
    execFileSync("/usr/bin/open", ["-a", bundle, join(rootA, name)]);
    await focus("main");
    await until(
      () =>
        browser.execute(
          (name) =>
            document.querySelector('[data-editor-tab][aria-selected="true"]')
              ?.textContent === name,
          name,
        ),
      "separate file request",
    );
  }
  if ((await snapshot()).tabs.length !== 6)
    throw Error("Repeated requests duplicated tabs");
  record("Separate macOS open requests arrive in order without duplicate tabs");
  await focus(second.window);
  mkdirSync(join(rootA, ".agent-workspace"), { recursive: true });
  writeFileSync(
    join(rootA, ".agent-workspace", "private-state.md"),
    "Internal state fixture",
  );
  execFileSync("/usr/bin/open", [
    "-a",
    bundle,
    join(rootA, ".agent-workspace", "private-state.md"),
  ]);
  await focus("main");
  await until(
    () =>
      browser.execute(() =>
        document
          .querySelector(".notification-message")
          ?.textContent?.includes("private-state.md"),
      ),
    "named unsupported-file error",
  );
  const failure = (await snapshot()).notice;
  if (failure.includes("operating system could not complete"))
    throw Error("Generic OS error retained");
  await focus(second.window);
  if (JSON.stringify(await snapshot()) !== JSON.stringify(before))
    throw Error("A file error leaked into B");
  record(
    "Unsupported-file failure identifies the file and stays in the owning window",
  );
  execFileSync("/usr/bin/open", ["-a", bundle, rootC]);
  await until(
    async () => (await browser.getWindowHandles()).length === 3,
    "folder-open window",
  );
  const third = (await browser.getWindowHandles()).find(
    (h) => h !== "main" && h !== second.window,
  );
  await focus(third);
  await until(
    () =>
      browser.execute(() =>
        document
          .querySelector('[role="dialog"]')
          ?.textContent?.includes("Open requested folder"),
      ),
    "folder confirmation",
  );
  await browser.execute(() =>
    document.querySelector('[role="dialog"] button.primary').click(),
  );
  await until(
    async () => (await api({ type: "bootstrap" })).project?.root === rootC,
    "folder opened as project",
  );
  record("Folder-open requests retain their existing folder workflow");
  await browser.saveScreenshot(join(directory, "warm-open.png"));
  await stop();
  await start(
    "args",
    files.map((name) => join(rootA, name)),
    2,
  );
  await expectTabs(files);
  record("Cold CLI launch opens all path arguments");
  await stop();
  await start(
    "args",
    [join(rootA, "missing-cli.mp4"), ...files.map((name) => join(rootA, name))],
    4,
  );
  await expectTabs(files);
  await until(
    () =>
      browser.execute(() =>
        document
          .querySelector(".notification-message")
          ?.textContent?.includes("missing-cli.mp4"),
      ),
    "cold-start filename error retained",
  );
  record("A cold-start bad path is named while the remaining files still open");
  await stop();
  await start("documents", [], 3);
  await until(
    () => browser.execute(() => !!document.querySelector("h1")),
    "welcome",
  );
  execFileSync("/usr/bin/open", [
    "-a",
    bundle,
    ...files.map((name) => join(rootA, name)),
  ]);
  await expectTabs(files);
  record(
    "An already-rendered empty welcome window opens files without a folder picker",
  );
  receipt.result = "PASS";
} catch (error) {
  receipt.result = "FAIL";
  receipt.error = String(error.stack ?? error);
  if (browser)
    try {
      await browser.saveScreenshot(join(directory, "failure.png"));
      writeFileSync(
        join(directory, "failure.html"),
        await browser.getPageSource(),
      );
    } catch {}
  throw error;
} finally {
  clearTimeout(watchdog);
  await stop();
  writeFileSync(
    join(directory, "result.json"),
    JSON.stringify(receipt, null, 2) + "\n",
  );
  closeSync(lock);
  unlinkSync(lockPath);
  console.log("Native file-open batch finished; keyboard and mouse are free.");
}
console.log(
  JSON.stringify({
    result: receipt.result,
    checks: receipt.steps.length,
    evidence: directory,
  }),
);
