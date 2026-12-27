// One prepared, bounded native batch. Preparation never launches a GUI.
import { spawn, execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  openSync,
  closeSync,
  unlinkSync,
  chmodSync,
  existsSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import net from "node:net";
import { AgentMcpClient } from "./agent-mcp-client.mjs";
const pointer = resolve("artifacts/desktop-test/project-windows-prepared.json");
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const hash = (path) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");
const binaryName =
  process.platform === "win32" ? "agent-workspace.exe" : "agent-workspace";
if (process.argv.includes("--prepare")) {
  const directory = resolve(
    "artifacts/evidence/project-windows-" +
      new Date().toISOString().replace(/[:.]/g, "-"),
  );
  mkdirSync(directory, { recursive: true });
  const binary = join(directory, binaryName);
  copyFileSync(resolve("artifacts/desktop-test", binaryName), binary);
  chmodSync(binary, 0o755);
  const data = join(directory, "app-data");
  mkdirSync(data);
  const roots = [join(directory, "Project A"), join(directory, "Project B")];
  const git =
    process.platform === "win32"
      ? "C:\\Program Files\\Git\\cmd\\git.exe"
      : "/usr/bin/git";
  const environment = {
    ...process.env,
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  for (const [index, root] of roots.entries()) {
    mkdirSync(root);
    writeFileSync(
      join(root, "hello.ts"),
      `export const project = ${JSON.stringify(index ? "B" : "A")};\n`,
    );
    copyFileSync(
      resolve("tests/fixtures/preview.png"),
      join(root, "preview.png"),
    );
    const run = (...args) =>
      execFileSync(git, args, { cwd: root, env: environment, stdio: "pipe" });
    run("init", "-b", "main");
    run("config", "user.name", "Window Fixture");
    run("config", "user.email", "fixture@example.invalid");
    run("config", "commit.gpgsign", "false");
    run("add", "--all");
    run("commit", "-m", "Fixture");
  }
  writeFileSync(
    join(data, "settings.json"),
    JSON.stringify({
      version: 2,
      git,
      theme: "dark",
      fontSize: 14,
      recent: [
        { id: "fixture", root: roots[0], name: "Project A", trusted: false },
      ],
      shell: process.platform === "win32" ? null : "/bin/sh",
      shellArgs: [],
      terminalFontSize: 14,
      terminalScrollback: 2000,
      autoSaveIdle: false,
      autoSaveDelay: 300,
      autoSaveOnFocusLoss: false,
      keybindings: {},
    }),
  );
  const manifest = {
    directory,
    binary,
    binarySha256: hash(binary),
    data,
    roots,
  };
  if (process.platform === "darwin") {
    manifest.dragHelper = resolve("artifacts/desktop-test/file-transfer-macos");
    execFileSync(
      "xcrun",
      [
        "swiftc",
        "tests/native/file-transfer-macos.swift",
        "-o",
        manifest.dragHelper,
        "-framework",
        "AppKit",
        "-framework",
        "ApplicationServices",
      ],
      { stdio: "pipe" },
    );
    manifest.dragHelperSha256 = hash(manifest.dragHelper);
  }
  writeFileSync(
    join(directory, "prepared.json"),
    JSON.stringify(manifest, null, 2),
  );
  writeFileSync(pointer, JSON.stringify(manifest, null, 2));
  console.log("Prepared native project-window batch; no GUI launched.");
  process.exit(0);
}
const fixture = JSON.parse(readFileSync(pointer, "utf8"));
if (hash(fixture.binary) !== fixture.binarySha256)
  throw Error(
    "Prepared binary changed; prepare a new batch before taking focus",
  );
const lockPath = resolve("artifacts/desktop-test/session.lock");
const lock = openSync(lockPath, "wx", 0o600);
writeFileSync(lock, String(process.pid));
let child,
  browser,
  watchdog,
  complete = false;
const agentClients = [];
const receipt = {
  foregroundFocusTaken: true,
  binarySha256: fixture.binarySha256,
  steps: [],
};
const record = (step) => {
  receipt.steps.push(step);
  console.log(step);
};
const alive = () => {
  if (!child?.pid) return false;
  try {
    process.kill(child.pid, 0);
    return true;
  } catch {
    return false;
  }
};
const api = (request) =>
  browser.execute(
    (request) => window.__TAURI__.core.invoke("dispatch", { request }),
    request,
  );
const command = (id) =>
  browser.execute(
    (id) =>
      window.dispatchEvent(
        new CustomEvent("workspace-command", { detail: id, cancelable: true }),
      ),
    id,
  );
async function until(check, label, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await check()) return;
    await pause(80);
  }
  throw Error("Timed out: " + label);
}
async function click(selector) {
  await browser.execute((selector) => {
    const element = document.querySelector(selector);
    if (!element) throw Error("Missing " + selector);
    element.click();
  }, selector);
}
async function textButton(text) {
  await browser.execute((text) => {
    const button = [
      ...document.querySelectorAll('[role="dialog"] button'),
    ].find((b) => b.textContent === text);
    if (!button) throw Error("Missing dialog button " + text);
    button.click();
  }, text);
}
async function dialog() {
  return browser.execute(
    () => document.querySelector('[role="dialog"]')?.textContent ?? "",
  );
}
async function focus(handle) {
  await browser.switchToWindow(handle);
  await until(
    () =>
      browser.execute(
        () =>
          typeof window.__TAURI__?.window?.getCurrentWindow === "function" &&
          !!document.querySelector(".brand-mark"),
      ),
    "new window initialization",
  );
  await browser.execute(() =>
    window.__TAURI__.window.getCurrentWindow().setFocus(),
  );
}
async function paste(selector, text) {
  await browser.execute(
    (selector, text) => {
      const input = document.querySelector(selector);
      if (!input) throw Error("Missing editor/terminal input");
      input.focus();
      const data = new DataTransfer();
      data.setData("text/plain", text);
      input.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    },
    selector,
    text,
  );
}
async function trust() {
  await until(
    () =>
      browser.execute(() => !!document.querySelector(".trust-banner button")),
    "trust banner",
  );
  await click(".trust-banner button");
  await until(() => dialog(), "trust question");
  await click('[role="dialog"] button.primary');
  await until(
    () => browser.execute(() => !document.querySelector(".trust-banner")),
    "trusted project",
  );
}
async function file(name) {
  await until(
    () =>
      browser.execute(
        (name) => !!document.querySelector(`.tree-label[title="${name}"]`),
        name,
      ),
    "file row",
  );
  await browser.execute((name) => {
    const row = document
      .querySelector(`.tree-label[title="${name}"]`)
      .closest('[role="treeitem"]');
    row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    row.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
    row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 }));
  }, name);
}
async function terminal(marker, root) {
  await click('button[aria-label="New terminal"]');
  await until(
    () =>
      browser.execute(
        () => !!document.querySelector(".terminal-view .xterm-helper-textarea"),
      ),
    "interactive terminal",
  );
  await paste(
    ".terminal-view .xterm-helper-textarea",
    `printf alive > ${marker}\n`,
  );
  await until(
    () => existsSync(join(root, marker)),
    "PTY command in correct project",
  );
}
async function terminalConnection(handle, root) {
  await focus(handle);
  const name = ".workspace-agent-connection";
  await paste(
    ".terminal-view .xterm-helper-textarea",
    `umask 077; printf '%s\n%s\n' "$WORKSPACE_AGENT_ADDRESS" "$WORKSPACE_AGENT_TOKEN" > ${name}\n`,
  );
  await until(() => existsSync(join(root, name)), "terminal editor connection");
  const values = readFileSync(join(root, name), "utf8").trim().split("\n");
  unlinkSync(join(root, name));
  if (
    values.length !== 2 ||
    !/^127\.0\.0\.1:\d+$/.test(values[0]) ||
    !values[1]
  )
    throw Error("PTY has no scoped editor connection");
  return values;
}
async function verifyAgentControl(second) {
  mkdirSync(join(fixture.roots[0], "nested folder"), { recursive: true });
  writeFileSync(
    join(fixture.roots[0], "nested folder", "agent file.ts"),
    "export const one = 1;\nexport const two = 2;\nexport const three = 3;\n",
  );
  for (const handle of ["main", second]) {
    await focus(handle);
    await browser.execute(async () => {
      const events = [];
      window.__windowIsolationEvents = events;
      const label =
        window.__TAURI__.webviewWindow.getCurrentWebviewWindow().label;
      await window.__TAURI__.event.listen(
        "workspace-agent-command",
        ({ payload }) =>
          events.push({
            name: "workspace-agent-command",
            action: payload.action,
            request: payload.request,
          }),
        { target: { kind: "WebviewWindow", label } },
      );
      const original = window.__TAURI_INTERNALS__.invoke.bind(
        window.__TAURI_INTERNALS__,
      );
      window.__TAURI_INTERNALS__.invoke = (command, args) => {
        if (command !== "agent_claim" && command !== "agent_reply")
          return original(command, args);
        events.push({ name: command, request: args?.request });
        return original(command, args).then(
          (result) => {
            events.push({ name: command + "-ok" });
            return result;
          },
          (error) => {
            events.push({ name: command + "-error", error });
            throw error;
          },
        );
      };
    });
  }
  const envA = await terminalConnection("main", fixture.roots[0]);
  const envB = await terminalConnection(second, fixture.roots[1]);
  if (envA[0] === envB[0] || envA[1] === envB[1])
    throw Error("Windows share an agent capability");
  const clients = [
    new AgentMcpClient(fixture.binary, envA),
    new AgentMcpClient(fixture.binary, envB),
    new AgentMcpClient(fixture.binary),
    new AgentMcpClient(fixture.binary, [envB[0], envA[1]]),
  ];
  agentClients.push(...clients);
  const [a, b, outside, wrong] = clients;
  const tools = await Promise.all(clients.map((client) => client.initialize()));
  if (
    tools[0].tools.length !== 5 ||
    tools[1].tools.length !== 5 ||
    tools[2].tools.length !== 0
  )
    throw Error("Incorrect MCP tools inside/outside terminal");
  console.log("MCP negotiation and tool discovery passed");
  if (!(await wrong.call("list_open_tabs")).isError)
    throw Error("Wrong window token accepted");
  console.log("MCP wrong token rejected");
  const [initialA, initialB] = await Promise.all([
    a.tool("list_open_tabs"),
    b.tool("list_open_tabs"),
  ]);
  if (
    initialA.project !== fixture.roots[0] ||
    initialB.project !== fixture.roots[1]
  )
    throw Error("MCP listed another window");
  const before = await windowSnapshot();
  // Codex itself must accept the generated stdio configuration. This checks the
  // CLI integration without starting an LLM task or touching user config.
  const codex =
    process.env.AW_CODEX_BINARY ||
    (process.platform === "darwin" ? "/usr/local/bin/codex" : "codex");
  const configured = JSON.parse(
    execFileSync(codex, ["mcp", "get", "workspace_editor", "--json"], {
      env: { ...process.env, CODEX_HOME: join(fixture.data, "codex") },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );
  if (
    configured.transport.command !== fixture.binary ||
    !configured.transport.env_vars.includes("WORKSPACE_AGENT_TOKEN")
  )
    throw Error("Codex did not recognize Workspace's generated config");
  const path = "nested folder/agent file.ts";
  const opened = await a.tool("open_file", { path, line: 3 });
  const afterOpen = await a.tool("list_open_tabs");
  if (
    afterOpen.activeTab !== opened.tabId ||
    !afterOpen.tabs.some((t) => t.tabId === opened.tabId && t.path === path)
  )
    throw Error("MCP did not open and activate the requested file");
  if (JSON.stringify(await windowSnapshot()) !== JSON.stringify(before))
    throw Error("A agent open changed B");
  await focus("main");
  await until(
    () =>
      browser.execute(() =>
        document
          .querySelector(".cursor-position")
          ?.textContent?.includes("Ln 3"),
      ),
    "MCP line navigation",
  );
  await a.tool("activate_tab", { tab_id: initialA.activeTab });
  await a.tool("reveal_file", { path });
  if ((await a.tool("list_open_tabs")).activeTab !== initialA.activeTab)
    throw Error("Explorer reveal switched editor");
  await until(
    () =>
      browser.execute(() =>
        [
          ...document.querySelectorAll(
            '[role="treeitem"][aria-selected="true"] .tree-label',
          ),
        ].some((n) => n.title === "nested folder/agent file.ts"),
      ),
    "MCP expanded and selected nested file",
  );
  if (!(await a.call("activate_tab", { path: "missing.ts" })).isError)
    throw Error("Missing file was activated");
  if (
    !(await a.call("open_file", { path: join(fixture.roots[1], "hello.ts") }))
      .isError
  )
    throw Error("Agent accessed another project");
  if (!(await a.call("open_file", { path: "../escape" })).isError)
    throw Error("Agent traversal accepted");
  await a.tool("close_tab", { tab_id: opened.tabId });
  if (
    (await a.tool("list_open_tabs")).tabs.some((t) => t.tabId === opened.tabId)
  )
    throw Error("MCP did not close the file");
  // Reopening an already-mounted file must also apply a new line request.
  await a.tool("open_file", { path, line: 1 });
  await until(
    () =>
      browser.execute(() =>
        document
          .querySelector(".cursor-position")
          ?.textContent?.includes("Ln 1"),
      ),
    "MCP navigation in mounted editor",
  );
  await paste(
    ".monaco-editor textarea.inputarea",
    "// saved through agent close\n",
  );
  await a.tool("close_tab", { path });
  const saved = readFileSync(join(fixture.roots[0], path), "utf8");
  if (!saved.includes("saved through agent close"))
    throw Error("Agent close lost modified file content");
  await a.tool("open_file", { path });
  await until(
    () =>
      browser.execute(
        () => !!document.querySelector(".editor-surface textarea.inputarea"),
      ),
    "agent close cancellation editor",
  );
  await paste(".monaco-editor textarea.inputarea", "// keep when canceled\n");
  writeFileSync(
    join(fixture.roots[0], path),
    saved + "\n// changed externally\n",
  );
  const canceled = a.call("close_tab", { path });
  await until(
    async () => (await dialog()).includes("Unsaved changes"),
    "agent close save-conflict guard",
  );
  await textButton("Cancel");
  if (!(await canceled).isError)
    throw Error("Agent reported canceled close as successful");
  const retained = (await a.tool("list_open_tabs")).tabs.find(
    (tab) => tab.path === path,
  );
  if (!retained?.dirty)
    throw Error("Canceled agent close lost the unsaved buffer");
  const discard = a.tool("close_tab", { tab_id: retained.tabId });
  await until(
    async () => (await dialog()).includes("Unsaved changes"),
    "explicit fixture discard",
  );
  await textButton("Discard");
  await discard;
  if (
    !readFileSync(join(fixture.roots[0], path), "utf8").includes(
      "changed externally",
    )
  )
    throw Error("Agent overwrote conflicting disk changes");
  await focus(second);
  if (JSON.stringify(await windowSnapshot()) !== JSON.stringify(before))
    throw Error("A agent actions changed B");
  let denied = false;
  try {
    await browser.execute(() =>
      window.__TAURI__.core.invoke("agent_claim", {
        request: "forged",
        scope: "wrong-window",
      }),
    );
  } catch {
    denied = true;
  }
  if (!denied) throw Error("Unowned agent request was claimable");
  receipt.agentControl = {
    tools: 5,
    codexConfigRecognized: true,
    terminalEnvironment: true,
    open: true,
    navigate: true,
    activate: true,
    revealNested: true,
    revealPreservesEditor: true,
    close: true,
    modifiedCloseSaved: true,
    canceledClosePreserved: true,
    repeatedLineNavigation: true,
    parallelWindowLists: true,
    otherWindowUnchanged: true,
    wrongTokenRejected: true,
    outsideTerminalInert: true,
    pathEscapeRejected: true,
  };
  record(
    "Codex-compatible MCP controls open/activate/close/reveal files only in its terminal's window",
  );
}
async function windowSnapshot() {
  return browser.execute(() => ({
    selection: [
      ...document.querySelectorAll(
        '[role="treeitem"][aria-selected="true"] .tree-label',
      ),
    ].map((node) => node.title),
    notice: document.querySelector(".notification-message")?.textContent ?? "",
    tabs: [...document.querySelectorAll("[data-editor-tab]")].map((node) => [
      node.dataset.editorTab,
      node.getAttribute("aria-selected"),
    ]),
    cursor:
      document.querySelector(".status-bar")?.lastElementChild?.textContent,
  }));
}
async function verifyWindowEvents(second) {
  for (const handle of ["main", second]) {
    await focus(handle);
    await browser.execute(async () => {
      const events = [];
      window.__windowIsolationEvents = events;
      const label =
        window.__TAURI__.webviewWindow.getCurrentWebviewWindow().label;
      for (const name of [
        "workspace-native-file",
        "workspace-native-file-end",
        "workspace-agent-command",
        "workspace-notice",
        "workspace-edit-command",
        "editor-view-command",
      ])
        await window.__TAURI__.event.listen(
          name,
          ({ payload }) => events.push({ name, phase: payload?.phase }),
          { target: { kind: "WebviewWindow", label } },
        );
      document.addEventListener(
        "pointerdown",
        (event) =>
          events.push({
            name: "pointerdown",
            path: event.target.closest?.(".tree-label")?.title,
            x: event.clientX,
            y: event.clientY,
          }),
        true,
      );
      const original = window.__TAURI_INTERNALS__.invoke.bind(
        window.__TAURI_INTERNALS__,
      );
      window.__TAURI_INTERNALS__.invoke = (command, args) => {
        if (command === "agent_claim" || command === "agent_reply")
          events.push({
            name: command,
            request: args?.request,
            scope: args?.scope,
            error: args?.error,
          });
        if (command === "dispatch" && args?.request?.type === "startFileDrag")
          events.push({ name: "startFileDrag", entries: args.request.entries });
        return original(command, args);
      };
    });
  }
  for (const [source, other] of [
    ["main", second],
    [second, "main"],
  ]) {
    await focus(other);
    const before = await windowSnapshot();
    await focus(source);
    await file("hello.ts");
    await browser.execute(async (label) => {
      document.querySelector(".monaco-editor textarea.inputarea").focus();
      await window.__TAURI__.event.emitTo(
        { kind: "WebviewWindow", label },
        "workspace-notice",
        `Only ${label}`,
      );
      await window.__TAURI__.event.emitTo(
        { kind: "WebviewWindow", label },
        "workspace-edit-command",
        "selectAll",
      );
    }, source);
    await until(
      () =>
        browser.execute(
          (label) =>
            document.querySelector(".notification-message")?.textContent ===
            `Only ${label}`,
          source,
        ),
      "window-local native notice",
    );
    await focus(other);
    if (JSON.stringify(await windowSnapshot()) !== JSON.stringify(before))
      throw Error(
        "A native notice or editing action changed another project window",
      );
  }
  record(
    "Native notices and editing commands stay with their owning window in both directions",
  );
  if (process.platform !== "darwin") return;
  if (
    !fixture.dragHelper ||
    hash(fixture.dragHelper) !== fixture.dragHelperSha256
  )
    throw Error(
      "Prepare the native drag fixture for this binary before testing",
    );
  const incoming = join(fixture.directory, "isolated-incoming.txt");
  const sink = join(fixture.directory, "native-file-sink");
  mkdirSync(sink);
  writeFileSync(incoming, "window-local incoming file\n");
  mkdirSync(join(fixture.roots[0], "drop-target"));
  writeFileSync(
    join(fixture.roots[0], "outgoing.txt"),
    "window-local outgoing file\n",
  );
  await focus("main");
  await browser.execute(async () => {
    const api = window.__TAURI__;
    const win = api.window.getCurrentWindow();
    await win.setPosition(new api.dpi.LogicalPosition(20, 30));
    await win.setSize(new api.dpi.LogicalSize(950, 700));
  });
  await click('button[aria-label="Refresh files"]');
  await until(
    () =>
      browser.execute(
        () => !!document.querySelector('.tree-label[title="drop-target"]'),
      ),
    "drop destination listed",
  );
  await focus(second);
  await browser.execute(async () => {
    const api = window.__TAURI__;
    const win = api.window.getCurrentWindow();
    await win.setPosition(new api.dpi.LogicalPosition(50, 60));
    await win.setSize(new api.dpi.LogicalSize(950, 700));
  });
  const before = await windowSnapshot();
  await focus("main");
  const point = (selector) =>
    browser.execute(async (selector) => {
      const win = window.__TAURI__.window.getCurrentWindow();
      const [position, scale] = await Promise.all([
        win.innerPosition(),
        win.scaleFactor(),
      ]);
      const rect = document.querySelector(selector).getBoundingClientRect();
      return {
        x: position.x / scale + rect.left + Math.min(rect.width / 2, 80),
        y: position.y / scale + rect.top + rect.height / 2,
        position,
        scale,
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      };
    }, selector);
  const incomingPoint = await point('.tree-label[title="drop-target"]');
  const helper = spawn(fixture.dragHelper, ["serve", incoming, sink], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "",
    errors = "";
  helper.stdout.on("data", (data) => (output += data));
  helper.stderr.on("data", (data) => (errors += data));
  const drag = (from, to, escape = false) =>
    execFileSync(
      fixture.dragHelper,
      [
        escape ? "drag-escape" : "drag",
        String(from.x),
        String(from.y),
        String(to.x),
        String(to.y),
      ],
      { timeout: 10000 },
    );
  try {
    await until(
      () => output.includes('"ready":true'),
      "native drag source: " + errors,
    );
    const ready = JSON.parse(
      output.split("\n").find((line) => line.includes('"ready":true')),
    );
    drag({ x: ready.sourceX, y: ready.sourceY }, incomingPoint, true);
    await until(
      () => output.includes('"operation":0'),
      "Escape ends incoming OS drag",
    );
    if (
      !existsSync(incoming) ||
      existsSync(join(fixture.roots[0], "drop-target/isolated-incoming.txt"))
    )
      throw Error("Canceled incoming drag moved the source");
    await until(
      () => browser.execute(() => !document.querySelector(".drop-target")),
      "incoming Escape clears drop highlight",
    );
    drag({ x: ready.sourceX, y: ready.sourceY }, incomingPoint);
    await until(
      () =>
        existsSync(
          join(fixture.roots[0], "drop-target/isolated-incoming.txt"),
        ) && !existsSync(incoming),
      "incoming OS drop moves into A",
    );
    await until(
      () =>
        browser.execute(
          () =>
            !!document.querySelector(
              '.tree-label[title="drop-target/isolated-incoming.txt"]',
            ),
        ),
      "incoming file selected in A",
    );
    await focus(second);
    if (JSON.stringify(await windowSnapshot()) !== JSON.stringify(before))
      throw Error(
        "An OS drop in A changed B's selection, editor, cursor or notification",
      );
    if (
      await browser.execute(() =>
        window.__windowIsolationEvents.some(
          (event) =>
            event.name === "workspace-native-file" && event.phase === "drop",
        ),
      )
    )
      throw Error("B received A's native file-drop event");
    await focus("main");
    // A fixed fixture grip starts the real production native drag command.
    // Its position is independent of virtualized Explorer row transitions.
    const project = (await api({ type: "bootstrap" })).project;
    const listing = await api({
      type: "list",
      scope: project.id,
      parent: null,
    });
    const outgoing = listing.entries.find(
      (entry) => entry.name === "outgoing.txt",
    );
    if (!outgoing) throw Error("Missing outgoing fixture file");
    await browser.execute(
      ({ scope, entry }) => {
        const grip = document.createElement("div");
        grip.id = "window-isolation-drag-source";
        grip.textContent = "Native drag fixture";
        Object.assign(grip.style, {
          position: "fixed",
          left: "70px",
          top: "300px",
          width: "180px",
          height: "120px",
          zIndex: "1000",
          background: "#224b42",
        });
        grip.addEventListener("pointerdown", (event) => {
          event.preventDefault();
          event.stopPropagation();
          void window.__TAURI__.core.invoke("dispatch", {
            request: { type: "startFileDrag", scope, entries: [entry] },
          });
        });
        document.body.append(grip);
      },
      { scope: project.id, entry: outgoing.id },
    );
    receipt.outgoingDragOrigin = await point("#window-isolation-drag-source");
    const previousEnds = await browser.execute(
      () =>
        window.__windowIsolationEvents.filter(
          (event) => event.name === "workspace-native-file-end",
        ).length,
    );
    drag(
      receipt.outgoingDragOrigin,
      { x: ready.targetX, y: ready.targetY },
      true,
    );
    await until(
      () =>
        browser.execute(
          (previous) =>
            window.__windowIsolationEvents.filter(
              (event) => event.name === "workspace-native-file-end",
            ).length > previous,
          previousEnds,
        ),
      "Escape ends outgoing OS drag",
    );
    if (
      !existsSync(join(fixture.roots[0], "outgoing.txt")) ||
      existsSync(join(sink, "outgoing.txt"))
    )
      throw Error("Canceled outgoing drag moved the file");
    drag(receipt.outgoingDragOrigin, {
      x: ready.targetX,
      y: ready.targetY,
    });
    await until(
      () =>
        existsSync(join(sink, "outgoing.txt")) &&
        !existsSync(join(fixture.roots[0], "outgoing.txt")),
      "outgoing OS drag moves A's file to native target",
    );
    await until(
      () =>
        browser.execute(() =>
          window.__windowIsolationEvents.some(
            (event) => event.name === "workspace-native-file-end",
          ),
        ),
      "source A receives its native drag-end",
    );
    await focus(second);
    if (JSON.stringify(await windowSnapshot()) !== JSON.stringify(before))
      throw Error(
        "A's outgoing OS drag changed B's selection, editor, cursor or notification",
      );
    if (
      await browser.execute(() =>
        window.__windowIsolationEvents.some(
          (event) =>
            event.name === "workspace-native-file-end" ||
            (event.name === "workspace-native-file" && event.phase === "drop"),
        ),
      )
    )
      throw Error("B received another window's drop or drag-end event");
    receipt.nativeWindowIsolation = {
      incomingDrop: true,
      incomingEscapeCanceled: true,
      outgoingEscapeCanceled: true,
      outgoingDragEnd: true,
      otherSelectionAndNoticesUnchanged: true,
    };
    record(
      "Real incoming and outgoing OS drags in A leave B's selection, editor and notifications unchanged",
    );
  } finally {
    for (const handle of ["main", second]) {
      try {
        await browser.switchToWindow(handle);
        if (handle === "main")
          await browser.execute(() =>
            document.getElementById("window-isolation-drag-source")?.remove(),
          );
        writeFileSync(
          join(fixture.directory, `${handle}-isolation-events.json`),
          JSON.stringify(
            await browser.execute(() => window.__windowIsolationEvents),
            null,
            2,
          ),
        );
      } catch {}
    }
    writeFileSync(
      join(fixture.directory, "native-drag-fixture.stdout"),
      output,
    );
    writeFileSync(
      join(fixture.directory, "native-drag-fixture.stderr"),
      errors,
    );
    receipt.nativeDragTrace = output
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return line;
        }
      });
    helper.kill("SIGTERM");
  }
}
try {
  const occupied = await new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port: 4445 });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
  if (occupied) throw Error("Native driver already running");
  const out = openSync(join(fixture.directory, "app.stdout"), "w");
  const err = openSync(join(fixture.directory, "app.stderr"), "w");
  const env = {
    ...process.env,
    AW_APP_DATA_DIR: fixture.data,
    TAURI_WEBDRIVER_PORT: "4445",
    SHELL: process.platform === "win32" ? process.env.SHELL : "/bin/sh",
  };
  delete env.ENV;
  delete env.BASH_ENV;
  child = spawn(fixture.binary, [], {
    cwd: fixture.directory,
    env,
    stdio: ["ignore", out, err],
    detached: process.platform !== "win32",
  });
  closeSync(out);
  closeSync(err);
  watchdog = setTimeout(() => {
    receipt.result = "INTERRUPTED";
    writeFileSync(
      join(fixture.directory, "result.json"),
      JSON.stringify(receipt, null, 2),
    );
    if (alive()) child.kill("SIGTERM");
  }, 180000);
  await until(async () => {
    if (!alive()) throw Error("Native app exited during startup");
    return new Promise((resolve) => {
      const socket = net.createConnection({ host: "127.0.0.1", port: 4445 });
      socket.once("connect", () => {
        socket.destroy();
        resolve(true);
      });
      socket.once("error", () => resolve(false));
    });
  }, "native driver");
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
  await until(
    () =>
      browser.execute(
        () => !!document.querySelector(".recent-projects button"),
      ),
    "welcome",
  );
  await click(".recent-projects button");
  await trust();
  await file("hello.ts");
  await until(
    () =>
      browser.execute(
        () => !!document.querySelector(".monaco-editor textarea.inputarea"),
      ),
    "editor A",
  );
  await paste(".monaco-editor textarea.inputarea", "// retained-window-A\n");
  const a = (await api({ type: "bootstrap" })).project;
  await terminal("alive-a.txt", fixture.roots[0]);
  record("Project A editor and real PTY running");
  await file("preview.png");
  await until(
    () => browser.execute(() => !!document.querySelector(".media-preview img")),
    "media A",
  );
  const image = await browser.execute(
    () => document.querySelector(".media-preview img").src,
  );
  const opened = await api({ type: "newWindow", path: fixture.roots[1] });
  if (opened.type !== "windowOpened" || opened.existing || !opened.window)
    throw Error("Second window did not open");
  const second = opened.window;
  await until(
    async () => (await browser.getWindowHandles()).length === 2,
    "two windows",
  );
  await focus(second);
  await trust();
  const b = (await api({ type: "bootstrap" })).project;
  if (a.id === b.id) throw Error("Projects share a scope");
  await file("hello.ts");
  await until(
    () =>
      browser.execute(
        () => !!document.querySelector(".monaco-editor textarea.inputarea"),
      ),
    "editor B",
  );
  await paste(".monaco-editor textarea.inputarea", "// retained-window-B\n");
  await terminal("alive-b.txt", fixture.roots[1]);
  let rejected = false;
  try {
    await api({ type: "list", scope: a.id, parent: null });
  } catch {
    rejected = true;
  }
  if (!rejected) throw Error("Cross-window project authority accepted");
  const blocked = await browser.execute(
    (src) =>
      new Promise((resolve) => {
        const image = new Image();
        image.onload = () => resolve(false);
        image.onerror = () => resolve(true);
        image.src = src;
      }),
    image,
  );
  if (!blocked) throw Error("Cross-window media capability accepted");
  record(
    "Project B isolated editor, PTY, filesystem scope and media capabilities",
  );
  if (!process.argv.includes("--agent-control"))
    await verifyWindowEvents(second);
  await verifyAgentControl(second);
  const existing = await api({ type: "newWindow", path: fixture.roots[0] });
  if (
    !existing.existing ||
    existing.window !== "main" ||
    (await browser.getWindowHandles()).length !== 2
  )
    throw Error("Duplicate project was opened twice");
  await focus("main");
  if ((await api({ type: "bootstrap" })).project.id !== a.id)
    throw Error("First project replaced");
  await browser.execute(() =>
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "n",
        code: "KeyN",
        metaKey: /Mac/.test(navigator.platform),
        ctrlKey: !/Mac/.test(navigator.platform),
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  await until(
    async () => (await browser.getWindowHandles()).length === 3,
    "configurable New Window shortcut",
  );
  const blank = (await browser.getWindowHandles()).find(
    (h) => h !== "main" && h !== second,
  );
  await focus(blank);
  // Native Close Window waits for destruction outside the closing WebView.
  // An awaited script cannot report success after its own IPC channel closes.
  await browser.closeWindow();
  await until(
    async () => (await browser.getWindowHandles()).length === 2,
    "blank window close",
  );
  record(
    "Existing project focused; New Window shortcut creates an independent window",
  );
  await focus(second);
  await browser.execute(() =>
    window.__TAURI__.window.getCurrentWindow().close(),
  );
  await until(() => dialog(), "window close guard");
  if (!(await dialog()).includes("Unsaved changes"))
    throw Error("Close saved dirty files despite disabled autosave");
  await textButton("Cancel");
  await until(async () => !(await dialog()), "cancel close");
  if ((await browser.getWindowHandles()).length !== 2)
    throw Error("Cancel closed a project");
  if (
    readFileSync(join(fixture.roots[1], "hello.ts"), "utf8").includes(
      "retained-window-B",
    )
  )
    throw Error("Cancelling close changed B's saved file");
  await command("app.quit");
  let target;
  await until(async () => {
    for (const handle of await browser.getWindowHandles()) {
      await browser.switchToWindow(handle);
      if (await dialog()) {
        target = handle;
        return true;
      }
    }
    return false;
  }, "application-wide quit guard");
  await textButton("Cancel");
  await until(async () => !(await dialog()), "cancel application quit");
  if ((await browser.getWindowHandles()).length !== 2)
    throw Error("Cancelled quit terminated another project");
  record(
    "Window close and application quit both preserve projects when cancelled",
  );
  await focus(second);
  await browser.execute(() =>
    window.__TAURI__.window.getCurrentWindow().close(),
  );
  await until(() => dialog(), "close B save decision");
  await textButton("Save all and close");
  await until(
    async () => (await dialog()).includes("terminals"),
    "close B owned-job decision",
  );
  let bCloseError;
  try {
    await textButton("Terminate and close");
  } catch (error) {
    if (!String(error).includes("Channel closed")) throw error;
    bCloseError = String(error);
  }
  await until(async () => {
    if (!(await browser.getWindowHandles()).includes(second)) return true;
    try {
      const error = await browser.execute(
        () => document.querySelector(".question-error")?.textContent,
      );
      if (error) throw Error(`Confirming close failed: ${error}`);
    } catch (error) {
      if (!/Channel closed|No window could be found/.test(String(error)))
        throw error;
      bCloseError = String(error);
    }
    return false;
  }, "only B closed");
  if (!(await agentClients[1].call("list_open_tabs")).isError)
    throw Error("Closed window retained agent authority");
  receipt.agentControl.closedWindowRevoked = true;
  await focus("main");
  if (bCloseError) receipt.bTransportClosedWithWindow = bCloseError;
  if (
    !readFileSync(join(fixture.roots[1], "hello.ts"), "utf8").includes(
      "retained-window-B",
    )
  )
    throw Error("B edits were not saved");
  await paste(
    ".terminal-view .xterm-helper-textarea",
    "printf alive > survived-b-close.txt\n",
  );
  await until(
    () => existsSync(join(fixture.roots[0], "survived-b-close.txt")),
    "A terminal survives B close",
  );
  const appearance = await browser.execute(() => {
    const logo = document.querySelector(".brand-mark");
    return {
      text: document.querySelector(".brand").textContent.trim(),
      loaded: logo.complete && logo.naturalWidth > 0,
      variants: (logo.srcset.match(/\s[123]x(?=,|$)/g) || []).length,
    };
  });
  if (appearance.text || !appearance.loaded || appearance.variants !== 3)
    throw Error("Logo-only header or density variants missing");
  receipt.logo = appearance;
  await browser.saveScreenshot(
    join(fixture.directory, "before-final-quit.png"),
  );
  record("B saved/closed; A buffer and PTY survive; header and logo verified");
  await command("app.quit");
  await until(() => dialog(), "final application quit");
  await textButton("Save all and close");
  await until(
    async () => (await dialog()).includes("terminals"),
    "final owned-job decision",
  );
  try {
    await textButton("Terminate and close");
  } catch (error) {
    if (
      alive() &&
      !/Channel closed|fetch failed|ECONNREFUSED|UND_ERR_SOCKET/.test(
        String(error),
      )
    )
      throw error;
    receipt.finalTransportClosedWithProcess = true;
  }
  await until(() => !alive(), "acknowledged final process exit");
  if (child.exitCode !== 0 || child.signalCode)
    throw Error("Final quit did not exit normally with status zero");
  if (
    !readFileSync(join(fixture.roots[0], "hello.ts"), "utf8").includes(
      "retained-window-A",
    )
  )
    throw Error("A edits were not saved on final quit");
  record(
    "Confirmed quit saves the final project, closes owned jobs and exits normally",
  );
  receipt.result = "PASS";
  complete = true;
} catch (error) {
  receipt.result = "FAIL";
  receipt.error = String(error.stack ?? error);
  if (browser && alive()) {
    receipt.agentDiagnostics = {};
    for (const handle of await browser.getWindowHandles()) {
      await focus(handle);
      receipt.agentDiagnostics[handle] = await browser.execute(
        () => window.__windowIsolationEvents ?? [],
      );
    }
  }
  if (browser && alive())
    try {
      await browser.saveScreenshot(join(fixture.directory, "failure.png"));
      writeFileSync(
        join(fixture.directory, "failure.html"),
        await browser.getPageSource(),
      );
    } catch {}
  throw error;
} finally {
  clearTimeout(watchdog);
  for (const client of agentClients) client.close();
  if (browser && alive())
    try {
      await browser.deleteSession();
    } catch {}
  if (alive()) child.kill("SIGTERM");
  receipt.inputFreeAt = new Date().toISOString();
  writeFileSync(
    join(fixture.directory, "result.json"),
    JSON.stringify(receipt, null, 2),
  );
  closeSync(lock);
  unlinkSync(lockPath);
  console.log(
    "Native project-window batch finished; keyboard and mouse are free.",
  );
}
if (complete)
  console.log(JSON.stringify({ result: "PASS", checks: receipt.steps.length }));
