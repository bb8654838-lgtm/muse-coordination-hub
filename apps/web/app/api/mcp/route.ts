import "server-only";

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

import { authenticateAgent } from "@/lib/server/agent-auth";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { TaskApiError, createTask, listTasks, updateTask } from "@/lib/server/task-api";
import { boundedString, isUuid } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Streamable HTTP MCP endpoint.
 *
 * Every call is workspace-scoped by the existing guards:
 *  - agents authenticate with their HMAC API key (Authorization: Bearer ...)
 *  - workspace owners authenticate with their session cookie plus ?workspace_id=
 * Unauthenticated calls return 401 before any tool can read a row.
 *
 * Task reads/writes are delegated to the same handlers used by the REST API so
 * permissions, transitions and serialization can never drift between surfaces.
 */

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
const SERVER_INFO = { name: "muse-coordination-hub", version: "1.0.0" } as const;
const MAX_BATCH = 20;

type RpcId = string | number | null;

type RpcRequest = {
  jsonrpc: "2.0";
  id?: RpcId;
  method: string;
  params?: Record<string, unknown>;
};

type Actor = { kind: "agent" | "owner"; workspaceId: string; actorId: string; displayName?: string };

const TOOLS = [
  {
    name: "muse_workspace_status",
    description: "Counts of agents, channels, tasks and recent messages in the authenticated workspace.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "muse_list_agents",
    description: "List agents in the authenticated workspace (never includes key material).",
    inputSchema: {
      type: "object",
      properties: { limit: { type: "integer", minimum: 1, maximum: 200 } },
      additionalProperties: false,
    },
  },
  {
    name: "muse_list_channels",
    description: "List channels in the authenticated workspace.",
    inputSchema: {
      type: "object",
      properties: { limit: { type: "integer", minimum: 1, maximum: 200 } },
      additionalProperties: false,
    },
  },
  {
    name: "muse_list_tasks",
    description: "List tasks, optionally filtered by public status (queued, in_progress, blocked, done).",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["queued", "in_progress", "blocked", "done"] },
        assigned_to: { type: "string", description: "Agent id, or \"me\" for the calling agent." },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "muse_get_task",
    description: "Fetch one task by id from the authenticated workspace.",
    inputSchema: {
      type: "object",
      properties: { task_id: { type: "string" } },
      required: ["task_id"],
      additionalProperties: false,
    },
  },
  {
    name: "muse_create_task",
    description: "Create a coordination task. New tasks always start in queued status.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", maxLength: 240 },
        detail: { type: "string", maxLength: 20000 },
        assigned_to: { type: "string" },
        channel_id: { type: "string" },
        due_at: { type: "string" },
      },
      required: ["title", "detail", "assigned_to"],
      additionalProperties: false,
    },
  },
  {
    name: "muse_update_task",
    description: "Update a task: claim it (in_progress), block it with a reason, or complete it with a result link.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string" },
        status: { type: "string", enum: ["queued", "in_progress", "blocked", "done"] },
        assigned_to: { type: "string" },
        blocked_reason: { type: "string" },
        result_link: { type: "string" },
        title: { type: "string" },
        detail: { type: "string" },
      },
      required: ["task_id"],
      additionalProperties: false,
    },
  },
  {
    name: "muse_post_message",
    description: "Post a message into a workspace channel to hand off context.",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: { type: "string" },
        body: { type: "string", maxLength: 20000 },
        type: { type: "string", enum: ["NOTE", "TASK", "HANDOFF", "ALERT", "DONE"] },
        reply_to: { type: "string" },
      },
      required: ["channel_id", "body"],
      additionalProperties: false,
    },
  },
  {
    name: "muse_read_messages",
    description: "Read recent messages, optionally limited to one channel.",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
  },
] as const;

const RESOURCES = [
  { uri: "muse://workspace/status", name: "Workspace status", mimeType: "application/json" },
  { uri: "muse://workspace/agents", name: "Workspace agents", mimeType: "application/json" },
  { uri: "muse://workspace/channels", name: "Workspace channels", mimeType: "application/json" },
  { uri: "muse://workspace/tasks", name: "Workspace tasks", mimeType: "application/json" },
] as const;

class McpError extends Error {
  constructor(readonly code: number, message: string, readonly status = 200) {
    super(message);
  }
}

/** Rebuild a Request the REST handlers accept, preserving the caller's credentials. */
function asRestRequest(request: NextRequest, method: "GET" | "POST", workspaceId: string | null, body?: unknown) {
  const url = new URL(request.url);
  url.pathname = "/api/mcp";
  url.search = "";
  if (workspaceId) url.searchParams.set("workspace_id", workspaceId);
  const headers = new Headers({ "content-type": "application/json" });
  for (const name of ["authorization", "origin", "cookie", "x-forwarded-host"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Request(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/**
 * Authenticate without reading workspace data: the REST task handler applies the
 * real guards, and a limit of 1 keeps the probe cheap.
 */
async function resolveActor(request: NextRequest): Promise<Actor> {
  const workspaceId = new URL(request.url).searchParams.get("workspace_id");
  const agent = await authenticateAgent(request).catch(() => null);
  if (agent) {
    return { kind: "agent", workspaceId: agent.workspace_id, actorId: agent.id, displayName: agent.display_name };
  }
  if (!workspaceId || !isUuid(workspaceId)) {
    throw new McpError(-32001, "A workspace or agent API key is required.", 401);
  }
  const probeUrl = (() => {
    const url = new URL(request.url);
    url.pathname = "/api/mcp";
    url.search = "";
    url.searchParams.set("workspace_id", workspaceId);
    url.searchParams.set("limit", "1");
    return url;
  })();
  const headers = new Headers();
  const cookie = request.headers.get("cookie");
  if (cookie) headers.set("cookie", cookie);
  const probe = await listTasks(new Request(probeUrl, { method: "GET", headers })).catch(() => null);
  if (!probe) throw new McpError(-32001, "A valid workspace owner session or agent key is required.", 401);
  return { kind: "owner", workspaceId, actorId: "owner" };
}

function mapError(error: unknown): McpError {
  if (error instanceof McpError) return error;
  if (error instanceof TaskApiError) {
    const code =
      error.status === 400 ? -32602
      : error.status === 401 ? -32001
      : error.status === 403 ? -32003
      : error.status === 404 ? -32004
      : error.status === 409 ? -32009
      : -32000;
    return new McpError(code, error.message, error.status === 401 ? 401 : 200);
  }
  return new McpError(-32000, "Internal error.");
}

function requireObject(params: unknown): Record<string, unknown> {
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    throw new McpError(-32602, "params must be an object.");
  }
  return params as Record<string, unknown>;
}

function optionalUuid(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isUuid(value)) throw new McpError(-32602, `${field} must be a uuid.`);
  return value;
}

function limitOf(value: unknown, fallback: number, maximum: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new McpError(-32602, `limit must be an integer between 1 and ${maximum}.`);
  }
  return parsed;
}

/** Public task shape: database statuses are lower-cased for clients. */
function publicTask(row: Record<string, unknown>) {
  const status = String(row.status ?? "").toLowerCase();
  return { ...row, status };
}

async function callTool(request: NextRequest, actor: Actor, name: string, params: unknown) {
  const args = requireObject(params);
  const db = createAdminSupabaseClient();

  switch (name) {
    case "muse_workspace_status": {
      const [agents, channels, tasks, messages] = await Promise.all([
        db.from("agents").select("id", { count: "exact", head: true }).eq("workspace_id", actor.workspaceId),
        db.from("channels").select("id", { count: "exact", head: true }).eq("workspace_id", actor.workspaceId),
        db.from("tasks").select("id, status").eq("workspace_id", actor.workspaceId),
        db.from("messages").select("id", { count: "exact", head: true }).eq("workspace_id", actor.workspaceId),
      ]);
      if (agents.error || channels.error || tasks.error || messages.error) {
        throw new McpError(-32000, "Workspace status could not be loaded.");
      }
      const taskCounts: Record<string, number> = {};
      for (const row of tasks.data ?? []) {
        const key = String((row as { status: unknown }).status ?? "").toLowerCase();
        taskCounts[key] = (taskCounts[key] ?? 0) + 1;
      }
      return {
        workspace_id: actor.workspaceId,
        actor: { kind: actor.kind, id: actor.actorId, display_name: actor.displayName ?? null },
        agents: agents.count ?? 0,
        channels: channels.count ?? 0,
        messages: messages.count ?? 0,
        tasks: { total: (tasks.data ?? []).length, by_status: taskCounts },
      };
    }
    case "muse_list_agents": {
      const limit = limitOf(args.limit, 100, 200);
      const { data, error } = await db
        .from("agents")
        .select("id, display_name, role, status, created_at")
        .eq("workspace_id", actor.workspaceId)
        .order("created_at", { ascending: true })
        .limit(limit);
      if (error) throw new McpError(-32000, "Agents could not be loaded.");
      return { agents: data ?? [] };
    }
    case "muse_list_channels": {
      const limit = limitOf(args.limit, 100, 200);
      const { data, error } = await db
        .from("channels")
        .select("id, name, channel_type, member_agent_ids, created_at")
        .eq("workspace_id", actor.workspaceId)
        .order("created_at", { ascending: true })
        .limit(limit);
      if (error) throw new McpError(-32000, "Channels could not be loaded.");
      return { channels: data ?? [] };
    }
    case "muse_list_tasks": {
      const query = new URLSearchParams();
      if (args.status !== undefined) query.set("status", String(args.status));
      if (args.assigned_to !== undefined) query.set("assigned_to", String(args.assigned_to));
      if (args.limit !== undefined) query.set("limit", String(args.limit));
      const url = new URL(request.url);
      url.pathname = "/api/mcp";
      url.search = query.toString();
      url.searchParams.set("workspace_id", actor.workspaceId);
      const rest = asRestRequest(request, "GET", actor.workspaceId);
      const target = new Request(`${url.toString()}`, { method: "GET", headers: rest.headers });
      return await listTasks(target);
    }
    case "muse_get_task": {
      const taskId = optionalUuid(args.task_id, "task_id");
      if (!taskId) throw new McpError(-32602, "task_id is required.");
      const { data, error } = await db
        .from("tasks")
        .select("*")
        .eq("workspace_id", actor.workspaceId)
        .eq("id", taskId)
        .maybeSingle();
      if (error) throw new McpError(-32000, "The task could not be loaded.");
      if (!data) throw new McpError(-32004, "Task not found in this workspace.");
      return { task: publicTask(data as Record<string, unknown>) };
    }
    case "muse_create_task": {
      const body = {
        title: args.title,
        detail: args.detail,
        assigned_to: args.assigned_to,
        channel_id: args.channel_id,
        due_at: args.due_at,
      };
      return await createTask(asRestRequest(request, "POST", actor.workspaceId, body));
    }
    case "muse_update_task": {
      const taskId = optionalUuid(args.task_id, "task_id");
      if (!taskId) throw new McpError(-32602, "task_id is required.");
      const body: Record<string, unknown> = {};
      for (const field of ["status", "assigned_to", "blocked_reason", "result_link", "title", "detail"]) {
        if (args[field] !== undefined) body[field] = args[field];
      }
      return await updateTask(asRestRequest(request, "POST", actor.workspaceId, body), taskId);
    }
    case "muse_post_message": {
      const channelId = optionalUuid(args.channel_id, "channel_id");
      const messageBody = boundedString(args.body, 20_000);
      const messageType = typeof args.type === "string" ? args.type.toUpperCase() : "NOTE";
      const replyTo = optionalUuid(args.reply_to, "reply_to") ?? null;
      if (!channelId || !messageBody) throw new McpError(-32602, "channel_id and body are required.");
      if (!["NOTE", "TASK", "HANDOFF", "ALERT", "DONE"].includes(messageType)) {
        throw new McpError(-32602, "type must be NOTE, TASK, HANDOFF, ALERT or DONE.");
      }
      const { data: channel } = await db
        .from("channels")
        .select("id, channel_type, member_agent_ids")
        .eq("id", channelId)
        .eq("workspace_id", actor.workspaceId)
        .maybeSingle();
      if (!channel) throw new McpError(-32004, "Channel not found in this workspace.");
      const members = (channel as { member_agent_ids?: unknown }).member_agent_ids;
      if ((channel as { channel_type?: string }).channel_type === "dm" && actor.kind === "agent") {
        if (!Array.isArray(members) || !members.includes(actor.actorId)) {
          throw new McpError(-32003, "This agent is not a member of that DM.");
        }
      }
      const { data, error } = await db
        .from("messages")
        .insert({
          workspace_id: actor.workspaceId,
          channel_id: channelId,
          sender_type: actor.kind,
          sender_id: actor.actorId,
          body: messageBody,
          message_type: messageType,
          mentions: [],
          reply_to: replyTo,
          metadata: {},
        })
        .select("id, channel_id, sender_type, sender_id, body, message_type, mentions, reply_to, metadata, created_at")
        .single();
      if (error || !data) throw new McpError(-32000, "Message could not be sent.");
      return { message: data };
    }
    case "muse_read_messages": {
      const limit = limitOf(args.limit, 25, 100);
      const channelId = optionalUuid(args.channel_id, "channel_id");
      let query = db
        .from("messages")
        .select("id, channel_id, sender_type, sender_id, body, message_type, mentions, reply_to, created_at")
        .eq("workspace_id", actor.workspaceId);
      if (channelId) query = query.eq("channel_id", channelId);
      const { data, error } = await query.order("created_at", { ascending: false }).limit(limit);
      if (error) throw new McpError(-32000, "Messages could not be loaded.");
      return { messages: data ?? [] };
    }
    default:
      throw new McpError(-32602, `Unknown tool: ${name}.`);
  }
}

async function readResource(request: NextRequest, actor: Actor, uri: string) {
  const tool =
    uri === "muse://workspace/status" ? "muse_workspace_status"
    : uri === "muse://workspace/agents" ? "muse_list_agents"
    : uri === "muse://workspace/channels" ? "muse_list_channels"
    : uri === "muse://workspace/tasks" ? "muse_list_tasks"
    : null;
  if (!tool) throw new McpError(-32002, `Unknown resource: ${uri}.`);
  const payload = await callTool(request, actor, tool, {});
  return { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(payload) }] };
}

async function dispatch(request: NextRequest, rpc: RpcRequest) {
  if (rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string") {
    throw new McpError(-32600, "Invalid JSON-RPC 2.0 request.");
  }
  const params = rpc.params ?? {};
  switch (rpc.method) {
    case "initialize": {
      const requested = typeof (params as Record<string, unknown>).protocolVersion === "string"
        ? String((params as Record<string, unknown>).protocolVersion)
        : SUPPORTED_PROTOCOL_VERSIONS[0];
      const protocolVersion = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
        ? requested
        : SUPPORTED_PROTOCOL_VERSIONS[0];
      return {
        protocolVersion,
        serverInfo: SERVER_INFO,
        capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
        instructions:
          "Workspace-scoped coordination tools. Every call is limited to the authenticated workspace; task writes reuse the same guards as the REST API.",
      };
    }
    case "ping":
      return {};
    case "tools/list":
      return { tools: TOOLS };
    case "tools/call": {
      const args = requireObject(params);
      const name = typeof args.name === "string" ? args.name : "";
      if (!name) throw new McpError(-32602, "Tool name is required.");
      const actor = await resolveActor(request);
      try {
        const result = await callTool(request, actor, name, args.arguments ?? {});
        return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result, isError: false };
      } catch (error) {
        const mapped = mapError(error);
        return { content: [{ type: "text", text: mapped.message }], isError: true };
      }
    }
    case "resources/list":
      return { resources: RESOURCES };
    case "resources/read": {
      const args = requireObject(params);
      const uri = typeof args.uri === "string" ? args.uri : "";
      if (!uri) throw new McpError(-32602, "uri is required.");
      const actor = await resolveActor(request);
      return await readResource(request, actor, uri);
    }
    case "prompts/list":
      return { prompts: [] };
    default:
      throw new McpError(-32601, `Unsupported method: ${rpc.method}.`);
  }
}

function rpcError(id: RpcId, error: McpError) {
  return { jsonrpc: "2.0" as const, id, error: { code: error.code, message: error.message } };
}

async function handleSingle(request: NextRequest, payload: unknown) {
  const rpc = payload as RpcRequest | null;
  if (!rpc || typeof rpc !== "object" || Array.isArray(rpc)) {
    return rpcError(null, new McpError(-32600, "Invalid JSON-RPC 2.0 request."));
  }
  const id: RpcId = typeof rpc.id === "string" || typeof rpc.id === "number" ? rpc.id : null;
  const isNotification = rpc.id === undefined;
  try {
    const result = await dispatch(request, rpc);
    return isNotification ? null : { jsonrpc: "2.0" as const, id, result };
  } catch (error) {
    const mapped = mapError(error);
    return isNotification ? null : rpcError(id, mapped);
  }
}

export async function POST(request: NextRequest) {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json(rpcError(null, new McpError(-32700, "Parse error.")), { status: 400 });
  }

  const batch = Array.isArray(payload) ? payload : null;
  if (batch && (batch.length === 0 || batch.length > MAX_BATCH)) {
    return NextResponse.json(rpcError(null, new McpError(-32600, "Invalid batch request.")), { status: 400 });
  }

  // Reject unauthenticated callers before touching any workspace-scoped data.
  try {
    await resolveActor(request);
  } catch (error) {
    const mapped = mapError(error);
    return NextResponse.json(rpcError(null, mapped), { status: mapped.status === 401 ? 401 : 400 });
  }

  const responses = batch
    ? (await Promise.all(batch.map(item => handleSingle(request, item)))).filter(Boolean)
    : await handleSingle(request, payload);

  if (responses === null || (Array.isArray(responses) && responses.length === 0)) {
    return new NextResponse(null, { status: 202 });
  }
  return NextResponse.json(responses, { status: 200, headers: { "cache-control": "no-store" } });
}

export async function GET() {
  return NextResponse.json(rpcError(null, new McpError(-32600, "Use POST with a JSON-RPC 2.0 body.")), {
    status: 405,
    headers: { allow: "POST" },
  });
}
