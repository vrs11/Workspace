// Real stdio MCP client for the native editor-control checks. No test-only
// control endpoints are involved; the child uses production helper mode.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
export class AgentMcpClient {
  constructor(binary, connection = []) {
    this.pending = new Map();
    this.sequence = 0;
    const env = { ...process.env };
    delete env.WORKSPACE_AGENT_ADDRESS;
    delete env.WORKSPACE_AGENT_TOKEN;
    if (connection.length) {
      env.WORKSPACE_AGENT_ADDRESS = connection[0];
      env.WORKSPACE_AGENT_TOKEN = connection[1];
    }
    this.child = spawn(binary, ["--workspace-mcp"], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.lines = createInterface({ input: this.child.stdout });
    this.lines.on("line", (line) => {
      const message = JSON.parse(line);
      const pending = this.pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result);
    });
    this.child.on("exit", () => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error("MCP helper exited"));
      }
      this.pending.clear();
    });
  }
  request(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.sequence;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP ${method} ${params.name ?? ""} timed out`));
      }, 20000);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n",
      );
    });
  }
  async initialize() {
    const result = await this.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "workspace-native-test", version: "1" },
    });
    if (result.protocolVersion !== "2025-06-18")
      throw Error("MCP negotiation failed");
    this.child.stdin.write(
      '{"jsonrpc":"2.0","method":"notifications/initialized"}\n',
    );
    return this.request("tools/list");
  }
  async call(name, args = {}) {
    return this.request("tools/call", { name, arguments: args });
  }
  async tool(name, args = {}) {
    const response = await this.call(name, args);
    if (response.isError)
      throw Error(response.content?.[0]?.text ?? "Workspace tool failed");
    return response.structuredContent;
  }
  close() {
    this.child.stdin.end();
    this.lines.close();
    this.child.kill();
  }
}
