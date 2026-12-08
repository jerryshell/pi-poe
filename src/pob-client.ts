/**
 * CLI 侧的 PoB 通道：拉起 pob-mcp，按 MCP 的 JSON-RPC 调用工具。
 *
 * Pi 有 `ctx.executeTool`，CLI 没有；「快照落后就补导」要在两条路径上都成立，
 * 所以这里实现最小的 stdio 客户端。不引入 `@modelcontextprotocol/sdk`：
 * 那是 vendor/pob-mcp 的依赖，进项目依赖会把 vendor/ 从可选件变成硬前置。
 */

import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import type { PobCall } from "./build-import.ts";

const LAUNCHER = "scripts/pob-mcp.mjs";
const PROTOCOL_VERSION = "2024-11-05";
const INIT_TIMEOUT_MS = 60_000;
const CALL_TIMEOUT_MS = 300_000;
/** 失败时把服务端 stderr 的尾巴带出来，Lua 报错只看第一行没用。 */
const STDERR_TAIL = 4000;

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PobClient {
  call: PobCall;
  close: () => Promise<void>;
}

export async function connectPob(options: { cwd?: string } = {}): Promise<PobClient> {
  const cwd = options.cwd ?? process.cwd();
  const child = spawn("node", [resolve(cwd, LAUNCHER)], {
    cwd,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });

  const pending = new Map<number, Pending>();
  let nextId = 1;
  let stderr = "";
  let closed = false;
  let failure: Error | null = null;

  const crash = (error: Error) => {
    failure = error;
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
  };

  child.on("error", (error) => {
    crash(new Error(`无法启动 pob-mcp（${(error as Error).message}）：先 bun cli.ts pob`));
  });

  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-STDERR_TAIL);
  });

  child.on("exit", (code) => {
    if (closed) return;
    const tail = stderr.trim().split("\n").slice(-6).join("\n");
    crash(
      new Error(
        `pob-mcp 提前退出（code ${code ?? "?"}）${tail ? `：\n${tail}` : ""}。先 bun cli.ts pob`,
      ),
    );
  });

  const request = (method: string, params: unknown, timeoutMs = CALL_TIMEOUT_MS) => {
    if (failure) return Promise.reject(failure);
    const id = nextId++;
    return new Promise<any>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectPromise(new Error(`${method} 超时（${Math.round(timeoutMs / 1000)} 秒）`));
      }, timeoutMs);
      pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  };

  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    let message: any;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.id != null && pending.has(message.id)) {
      const entry = pending.get(message.id)!;
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) {
        const detail = message.error.message ?? JSON.stringify(message.error);
        entry.reject(new Error(detail));
      } else {
        entry.resolve(message.result);
      }
      return;
    }
    // 服务端反向请求（例如 ping）：按 JSON-RPC 要求回一个空结果，不能装没看见
    if (message.id != null && message.method) {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: {} }) + "\n");
    }
  });

  try {
    await request(
      "initialize",
      {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "pi-poe-cli", version: "0.1.0" },
      },
      INIT_TIMEOUT_MS,
    );
    child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }) + "\n",
    );
  } catch (error) {
    crash(error as Error);
    child.kill();
    throw error;
  }

  const call: PobCall = async (tool, args) =>
    request("tools/call", { name: tool, arguments: args });

  return {
    call,
    close: async () => {
      closed = true;
      child.stdin.end();
      const exited = new Promise<void>((resolveExit) => child.once("exit", () => resolveExit()));
      const timer = new Promise<void>((resolveTimer) => setTimeout(resolveTimer, 2000));
      await Promise.race([exited, timer]);
      if (child.exitCode == null) child.kill();
    },
  };
}
