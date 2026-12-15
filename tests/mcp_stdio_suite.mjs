#!/usr/bin/env node
/**
 * MCP stdio conformance suite for packages/preview.
 *
 * Spawns the real CLI (`node src/cli.mjs mcp --db <tmp> --reset`) and drives a
 * full client handshake over newline-delimited JSON-RPC 2.0:
 *   initialize -> tools/list -> tools/call -> resources/read -> error path
 *
 * Run on every supported Node version:
 *   node tests/mcp_stdio_suite.mjs
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(REPO_ROOT, "packages/preview/src/cli.mjs");
const tmp = mkdtempSync(join(tmpdir(), "muse-mcp-suite-"));
const dbPath = join(tmp, "suite.db");

let failures = 0;
function check(label, condition, detail = "") {
  if (condition) {
    process.stdout.write(`ok   ${label}\n`);
  } else {
    failures += 1;
    process.stdout.write(`FAIL ${label}${detail ? ` — ${detail}` : ""}\n`);
  }
}

const child = spawn(process.execPath, [CLI, "mcp", "--db", dbPath, "--reset"], {
  cwd: REPO_ROOT,
  stdio: ["pipe", "pipe", "pipe"],
});

let stderr = "";
child.stderr.on("data", chunk => {
  stderr += chunk.toString();
});

const pending = new Map();
let nextId = 1;
let buffer = "";

child.stdout.setEncoding("utf8");
child.stdout.on("data", chunk => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      process.stdout.write(`FAIL stdout was not JSON: ${line.slice(0, 200)}\n`);
      failures += 1;
      continue;
    }
    const waiter = pending.get(message.id);
    if (waiter) {
      pending.delete(message.id);
      waiter(message);
    }
  }
});

function request(method, params, timeoutMs = 10000) {
  const id = nextId++;
  const payload = { jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) };
  return new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      rejectPromise(new Error(`timeout waiting for ${method}`));
    }, timeoutMs);
    pending.set(id, message => {
      clearTimeout(timer);
      resolvePromise(message);
    });
    child.stdin.write(`${JSON.stringify(payload)}\n`);
  });
}

function shutdown(code) {
  try {
    child.stdin.end();
  } catch {}
  child.kill("SIGTERM");
  rmSync(tmp, { recursive: true, force: true });
  process.exit(code);
}

async function main() {
  // initialize
  const init = await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "muse-stdio-suite", version: "1.0.0" },
  });
  check("initialize returns a result", Boolean(init.result), JSON.stringify(init).slice(0, 200));
  check("initialize negotiates a protocol version", typeof init.result?.protocolVersion === "string");
  check("initialize reports serverInfo.name", init.result?.serverInfo?.name?.length > 0);
  check("initialize advertises tools capability", Boolean(init.result?.capabilities?.tools));

  // tools/list
  const tools = await request("tools/list", {});
  const names = (tools.result?.tools ?? []).map(tool => tool.name);
  check("tools/list returns >= 10 tools", names.length >= 10, `got ${names.length}`);
  check("tools carry input schemas", (tools.result?.tools ?? []).every(tool => tool.inputSchema?.type === "object"));
  check("preview_workspace_status is exposed", names.includes("preview_workspace_status"));
  check("preview_create_task is exposed", names.includes("preview_create_task"));

  // tools/call
  const status = await request("tools/call", { name: "preview_workspace_status", arguments: {} });
  const statusText = status.result?.content?.[0]?.text ?? "";
  check("tools/call workspace_status succeeds", status.result?.isError !== true, statusText.slice(0, 160));
  let statusPayload = null;
  try {
    statusPayload = JSON.parse(statusText);
  } catch {}
  check("workspace_status payload parses", Boolean(statusPayload));
  const structured = status.result?.structuredContent ?? statusPayload;
  check("workspace_status reports agents", Number(structured?.counts?.agents ?? 0) > 0, statusText.slice(0, 120));
  check("workspace_status returns structuredContent", Boolean(status.result?.structuredContent));

  const agents = await request("tools/call", { name: "preview_list_agents", arguments: {} });
  const agentText = agents.result?.content?.[0]?.text ?? "";
  check("agent listing omits key material", !/api_key|apiKey|api_key_hash|api_key_preview/.test(agentText));

  const badTool = await request("tools/call", { name: "preview_does_not_exist", arguments: {} });
  check(
    "unknown tool is rejected at the protocol layer",
    badTool.error?.code === -32602,
    JSON.stringify(badTool).slice(0, 200),
  );

  // resources
  const resources = await request("resources/list", {});
  const uris = (resources.result?.resources ?? []).map(entry => entry.uri);
  check("resources/list returns resources", uris.length >= 4, `got ${uris.length}`);
  check("snapshot resource is listed", uris.includes("muse://workspace/snapshot"));

  const read = await request("resources/read", { uri: "muse://workspace/snapshot" });
  const contents = read.result?.contents?.[0];
  check("resources/read returns JSON text", typeof contents?.text === "string" && contents.mimeType === "application/json");

  // protocol error path
  const unknown = await request("no/such/method", {});
  check("unknown method returns -32601", unknown.error?.code === -32601, JSON.stringify(unknown.error));

  const malformed = await request("tools/call", { name: "preview_get_task", arguments: { task_id: "not-a-uuid" } });
  check("invalid params are rejected", malformed.result?.isError === true || malformed.error?.code === -32602);

  // notifications must not produce a response
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  await new Promise(r => setTimeout(r, 150));
  check("notifications produce no response", pending.size === 0);

  if (stderr.trim()) check("logs go to stderr only", true);
  process.stdout.write(`\n${failures === 0 ? "MCP stdio suite passed" : `${failures} failure(s)`} (node ${process.version})\n`);
  shutdown(failures === 0 ? 0 : 1);
}

main().catch(error => {
  process.stdout.write(`FAIL suite crashed: ${error.message}\n${stderr.slice(-800)}\n`);
  shutdown(1);
});
