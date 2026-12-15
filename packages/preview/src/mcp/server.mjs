/**
 * Zero-dependency MCP server for the local preview workspace.
 *
 * Transport: newline-delimited JSON-RPC 2.0 over stdio. Protocol output goes to
 * stdout only; every diagnostic goes to stderr so client parsing never breaks.
 */

import { readFileSync } from "node:fs";
import readline from "node:readline";

import { PREVIEW_PACKAGE_NAME } from "../constants.mjs";
import {
  JSONRPC_VERSION,
  LATEST_PROTOCOL_VERSION,
  RPC_ERROR,
  RpcError,
  error,
  invalidParams,
  isNotification,
  negotiateProtocolVersion,
  result,
  validateEnvelope,
} from "./protocol.mjs";
import { RESOURCES, callTool, readResource, toolDescriptors } from "./tools.mjs";

const PACKAGE_VERSION = readPackageVersion();

function readPackageVersion() {
  try {
    const raw = readFileSync(new URL("../../package.json", import.meta.url), "utf8");
    return JSON.parse(raw).version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

const INSTRUCTIONS = [
  "Local Muse coordination preview. Tools read and write the local preview store only",
  "(SQLite or JSON under ~/.muse): agents, channels, tasks, handoff messages and events.",
  "No network calls, no cloud credentials, no telemetry.",
].join(" ");

export function serverInfo() {
  return { name: PREVIEW_PACKAGE_NAME, version: PACKAGE_VERSION };
}

/**
 * Build the method router for one repository/context pair.
 * Returned handlers receive (params) and either return a result payload or throw.
 */
export function createDispatcher(repo, ctx, log = () => {}) {
  let initialized = false;

  const handlers = {
    initialize(params = {}) {
      const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : undefined;
      const protocolVersion = negotiateProtocolVersion(requested);
      initialized = true;
      log(`client initialize (requested=${requested ?? "none"} -> ${protocolVersion})`);
      return {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
          logging: {},
        },
        serverInfo: serverInfo(),
        instructions: INSTRUCTIONS,
      };
    },

    ping() {
      return {};
    },

    "tools/list"() {
      return { tools: toolDescriptors() };
    },

    "tools/call"(params = {}) {
      if (typeof params.name !== "string" || params.name.length === 0) {
        throw invalidParams("tools/call requires a tool name");
      }
      const payload = callTool(repo, ctx, params.name, params.arguments ?? {});
      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        structuredContent: payload,
        isError: false,
      };
    },

    "resources/list"() {
      return { resources: RESOURCES };
    },

    "resources/templates/list"() {
      return { resourceTemplates: [] };
    },

    "resources/read"(params = {}) {
      if (typeof params.uri !== "string" || params.uri.length === 0) {
        throw invalidParams("resources/read requires a uri");
      }
      const payload = readResource(repo, params.uri);
      const meta = RESOURCES.find((resource) => resource.uri === params.uri);
      return {
        contents: [
          {
            uri: params.uri,
            mimeType: meta?.mimeType ?? "application/json",
            text: JSON.stringify(payload, null, 2),
          },
        ],
      };
    },

    "prompts/list"() {
      return { prompts: [] };
    },

    "logging/setLevel"() {
      return {};
    },
  };

  const notifications = new Set(["notifications/initialized", "notifications/cancelled"]);

  return {
    isInitialized: () => initialized,
    isNotificationMethod: (method) => notifications.has(method),
    async dispatch(method, params) {
      const handler = handlers[method];
      if (!handler) {
        throw new RpcError(RPC_ERROR.METHOD_NOT_FOUND, `Method not found: ${method}`);
      }
      return handler(params ?? {});
    },
  };
}

/**
 * Turn one parsed message into a response object, or null when nothing must be
 * written back (notifications and client-to-server replies).
 */
export async function handleMessage(dispatcher, message, log = () => {}) {
  const envelopeError = validateEnvelope(message);
  if (envelopeError) {
    const id = message && typeof message === "object" && "id" in message ? message.id : null;
    return error(id, RPC_ERROR.INVALID_REQUEST, envelopeError);
  }

  const { id, method, params } = message;

  if (isNotification(message)) {
    if (!dispatcher.isNotificationMethod(method)) log(`ignored notification: ${method}`);
    return null;
  }

  if (!Number.isInteger(id) && typeof id !== "string" && id !== null) {
    return error(null, RPC_ERROR.INVALID_REQUEST, "id must be a string, number or null");
  }

  try {
    const payload = await dispatcher.dispatch(method, params);
    return result(id, payload);
  } catch (err) {
    if (err instanceof RpcError) {
      return error(id, err.code, err.message, err.data);
    }
    log(`internal error in ${method}: ${err && err.stack ? err.stack : err}`);
    return error(id, RPC_ERROR.INTERNAL, "Internal error");
  }
}

/** Process a batch, preserving order and dropping notification slots. */
export async function handleBatch(dispatcher, messages, log = () => {}) {
  const responses = [];
  for (const message of messages) {
    const response = await handleMessage(dispatcher, message, log);
    if (response) responses.push(response);
  }
  return responses;
}

/**
 * Run the stdio transport until stdin closes.
 * Resolves once the stream ends; never rejects for protocol-level problems.
 */
export async function runMcpServer({ repo, ctx = {}, stdin = process.stdin, stdout = process.stdout, stderr = process.stderr } = {}) {
  if (!repo) throw new Error("runMcpServer requires a repository");
  const log = (line) => stderr.write(`[muse-mcp] ${line}\n`);
  const dispatcher = createDispatcher(repo, { actor: "mcp-client", ...ctx }, log);

  log(`ready (${PREVIEW_PACKAGE_NAME} v${PACKAGE_VERSION}, protocol ${LATEST_PROTOCOL_VERSION}, stream=stdio)`);

  const write = (payload) => stdout.write(`${JSON.stringify(payload)}\n`);
  const rl = readline.createInterface({ input: stdin, crlfDelay: Infinity, terminal: false });

  for await (const line of rl) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;

    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      write(error(null, RPC_ERROR.PARSE, "Parse error"));
      continue;
    }

    if (Array.isArray(parsed)) {
      if (parsed.length === 0) {
        write(error(null, RPC_ERROR.INVALID_REQUEST, "Empty batch"));
        continue;
      }
      const responses = await handleBatch(dispatcher, parsed, log);
      if (responses.length > 0) write(responses);
      continue;
    }

    const response = await handleMessage(dispatcher, parsed, log);
    if (response) write(response);
  }

  log("stdin closed, exiting");
  return { jsonrpc: JSONRPC_VERSION };
}
