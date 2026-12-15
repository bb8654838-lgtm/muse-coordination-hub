/**
 * Minimal JSON-RPC 2.0 framing shared by the MCP server and its tests.
 *
 * Node built-ins only: this module must stay dependency-free so the published
 * preview package keeps its zero-dependency guarantee.
 */

export const JSONRPC_VERSION = "2.0";

export const RPC_ERROR = {
  PARSE: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL: -32603,
};

/** MCP revisions this server understands, newest first. */
export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

export class RpcError extends Error {
  constructor(code, message, data = undefined) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.data = data;
  }
}

export function invalidParams(message, data) {
  return new RpcError(RPC_ERROR.INVALID_PARAMS, message, data);
}

export function result(id, value) {
  return { jsonrpc: JSONRPC_VERSION, id, result: value ?? {} };
}

export function error(id, code, message, data = undefined) {
  const payload = { code, message };
  if (data !== undefined) payload.data = data;
  return { jsonrpc: JSONRPC_VERSION, id: id ?? null, error: payload };
}

export function isNotification(message) {
  return message && typeof message === "object" && !("id" in message);
}

/**
 * Structural validation for an incoming message.
 * Returns an error string, or null when the envelope is acceptable.
 */
export function validateEnvelope(message) {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    return "Request must be a JSON object";
  }
  if (message.jsonrpc !== JSONRPC_VERSION) {
    return `jsonrpc must be "${JSONRPC_VERSION}"`;
  }
  if (typeof message.method !== "string" || message.method.length === 0) {
    return "method must be a non-empty string";
  }
  if ("id" in message && !["string", "number", "null"].includes(typeof message.id)) {
    return "id must be a string, number or null";
  }
  if ("params" in message && (message.params === null || typeof message.params !== "object")) {
    return "params must be an object or array";
  }
  return null;
}

/** Echo the client's revision when supported, otherwise advertise our newest. */
export function negotiateProtocolVersion(requested) {
  return SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : LATEST_PROTOCOL_VERSION;
}
