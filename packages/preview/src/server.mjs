import http from "node:http";

import { AGENT_CARD_PATHS, buildAgentCard } from "./a2a.mjs";
import { createDispatcher, handleMessage } from "./mcp/server.mjs";
import { boundedString, clampLimit, redact } from "./util.mjs";

const MAX_BODY_BYTES = 64 * 1024;

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-allow-methods": "GET, POST, PATCH, OPTIONS",
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    ...CORS,
  });
  res.end(body);
}

function error(res, status, code, message) {
  return sendJson(res, status, { error: { code, message } });
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      const err = new Error("payload_too_large");
      err.code = "payload_too_large";
      throw err;
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    const err = new Error("invalid_json");
    err.code = "invalid_json";
    throw err;
  }
}

function bearer(req) {
  const raw = req.headers.authorization;
  if (typeof raw !== "string") return null;
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return match ? match[1].trim() : null;
}

/**
 * Builds the preview HTTP server. Exported separately from `startServer` so
 * tests can bind it to port 0 and drive it without side effects.
 */
export function createPreviewServer({ repo, driver = "sqlite", log = () => {}, dbPath = null }) {
  const workspace = repo.getOrCreateWorkspace();
  const storeFile = () => dbPath ?? repo.store?.file ?? null;

  const authenticate = (req) => {
    const key = bearer(req);
    if (!key) return null;
    const agent = repo.findAgentByApiKey(key);
    if (!agent || agent.status === "revoked") return null;
    return agent;
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = req.method ?? "GET";

    if (method === "OPTIONS") {
      res.writeHead(204, CORS);
      return res.end();
    }

    try {
      // ------------------------------------------------------------ UI / meta
      if (method === "GET" && (path === "/" || path === "/index.html")) {
        const { renderDashboard } = await import("./ui/dashboard.mjs");
        const html = renderDashboard(repo.snapshot(workspace.id), { driver, port: server.address()?.port });
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        return res.end(html);
      }

      if (method === "GET" && path === "/healthz") {
        return sendJson(res, 200, {
          status: "ok",
          mode: "local-preview",
          driver,
          workspace: workspace.id,
          uptimeSeconds: Math.round(process.uptime()),
        });
      }

      // ------------------------------------------------------- discovery (public)
      if (method === "GET" && AGENT_CARD_PATHS.includes(path)) {
        return sendJson(res, 200, buildAgentCard());
      }

      if (path === "/api/mcp" && method !== "POST") {
        res.writeHead(405, { ...CORS, allow: "POST, OPTIONS" });
        return res.end();
      }

      // ------------------------------------------- agent-authed MCP (HTTP/JSON-RPC)
      if (path === "/api/mcp" && method === "POST") {
        const agent = authenticate(req);
        if (!agent) return error(res, 401, "unauthorized", "A valid agent key is required.");
        repo.touchAgent(agent.id);
        const body = await readJsonBody(req);
        const dispatcher = createDispatcher(repo, { actor: agent.id, driver, dbPath: storeFile() }, log);
        const batch = Array.isArray(body);
        const incoming = batch ? body : [body];
        if (incoming.length === 0) {
          return error(res, 400, "invalid_request", "Empty JSON-RPC batch.");
        }
        const responses = [];
        for (const message of incoming) {
          const response = await handleMessage(dispatcher, message, log);
          if (response) responses.push(response);
        }
        if (responses.length === 0) return sendJson(res, 202, { accepted: true });
        return sendJson(res, 200, batch ? responses : responses[0]);
      }

      if (method === "GET" && path === "/api/snapshot") {
        return sendJson(res, 200, repo.snapshot(workspace.id));
      }

      if (method === "GET" && path === "/api/agents") {
        return sendJson(res, 200, { agents: repo.listAgents(workspace.id) });
      }

      if (method === "GET" && path === "/api/tasks") {
        const status = url.searchParams.get("status");
        const statuses = status ? status.split(",").map((s) => s.toUpperCase()) : null;
        return sendJson(res, 200, { tasks: repo.listTasks(workspace.id, { statuses }) });
      }

      // ------------------------------------------------------- agent-authed API
      if (path === "/api/inbox" && method === "GET") {
        const agent = authenticate(req);
        if (!agent) return error(res, 401, "unauthorized", "A valid agent key is required.");
        repo.touchAgent(agent.id);
        const limit = clampLimit(url.searchParams.get("limit"));
        const channels = repo
          .listChannels(workspace.id)
          .filter(
            (c) =>
              c.channel_type === "group" ||
              (Array.isArray(c.member_agent_ids) && c.member_agent_ids.includes(agent.id)),
          );
        const messages = repo.listMessages(channels.map((c) => c.id), limit);
        const tasks = repo.listTasks(workspace.id, {
          statuses: ["PENDING", "IN_PROGRESS", "BLOCKED", "ESCALATED"],
          assignedTo: agent.id,
        });
        return sendJson(res, 200, {
          agent: repo.publicAgent(agent),
          channels,
          messages,
          tasks,
        });
      }

      if (path === "/api/agents/heartbeat" && method === "POST") {
        const agent = authenticate(req);
        if (!agent) return error(res, 401, "unauthorized", "A valid agent key is required.");
        const body = await readJsonBody(req);
        const status = ["online", "idle"].includes(body?.status) ? body.status : "online";
        const updated = repo.touchAgent(agent.id);
        repo.store.update("agents", agent.id, { status });
        return sendJson(res, 200, { agent: repo.publicAgent(updated) });
      }

      if (path === "/api/messages" && method === "POST") {
        const agent = authenticate(req);
        if (!agent) return error(res, 401, "unauthorized", "A valid agent key is required.");
        const body = await readJsonBody(req);
        const text = boundedString(body?.body, 20000);
        const channelId = boundedString(body?.channelId, 64);
        if (!text) return error(res, 400, "invalid_body", "`body` must be 1-20000 characters.");
        if (!channelId) return error(res, 400, "invalid_channel", "`channelId` is required.");
        const channel = repo.listChannels(workspace.id).find((c) => c.id === channelId);
        if (!channel) return error(res, 404, "channel_not_found", "Channel not found in this workspace.");
        const messageType = ["NOTE", "TASK", "HANDOFF", "ALERT", "DONE"].includes(body?.messageType)
          ? body.messageType
          : "NOTE";
        const message = repo.createMessage({
          workspaceId: workspace.id,
          channelId,
          senderType: "agent",
          senderId: agent.id,
          body: text,
          messageType,
          metadata: typeof body?.metadata === "object" && body.metadata ? body.metadata : {},
        });
        return sendJson(res, 201, { message });
      }

      const claimMatch = /^\/api\/tasks\/([^/]+)\/claim$/.exec(path);
      if (claimMatch && method === "POST") {
        const agent = authenticate(req);
        if (!agent) return error(res, 401, "unauthorized", "A valid agent key is required.");
        const taskId = claimMatch[1];
        const task = repo.getTask(taskId);
        if (!task) return error(res, 404, "task_not_found", "Task not found.");
        const claimed = repo.claimTask({ taskId, agentId: agent.id });
        if (!claimed) {
          return error(res, 409, "not_claimable", "Task is not PENDING or its lease is still held.");
        }
        return sendJson(res, 200, { task: claimed });
      }

      const completeMatch = /^\/api\/tasks\/([^/]+)\/complete$/.exec(path);
      if (completeMatch && method === "POST") {
        const agent = authenticate(req);
        if (!agent) return error(res, 401, "unauthorized", "A valid agent key is required.");
        const taskId = completeMatch[1];
        const task = repo.getTask(taskId);
        if (!task) return error(res, 404, "task_not_found", "Task not found.");
        if (task.locked_by && task.locked_by !== agent.id) {
          return error(res, 409, "not_owner", "Task is leased by a different agent.");
        }
        const body = await readJsonBody(req);
        const resultLink = typeof body?.resultLink === "string" ? body.resultLink.slice(0, 2048) : null;
        const completed = repo.completeTask({ taskId, agentId: agent.id, resultLink });
        return sendJson(res, 200, { task: completed });
      }

      if (path === "/api/tasks" && method === "POST") {
        const agent = authenticate(req);
        if (!agent) return error(res, 401, "unauthorized", "A valid agent key is required.");
        const body = await readJsonBody(req);
        const title = repo.validateTitle(body?.title);
        if (!title) return error(res, 400, "invalid_title", "`title` must be 1-240 characters.");
        const task = repo.createTask({
          workspaceId: workspace.id,
          channelId: boundedString(body?.channelId, 64),
          title,
          detail: typeof body?.detail === "string" ? body.detail.slice(0, 20000) : "",
          assignedTo: boundedString(body?.assignedTo, 64),
          createdBy: agent.id,
          createdByType: "agent",
        });
        return sendJson(res, 201, { task });
      }

      return error(res, 404, "not_found", `No route for ${method} ${path}`);
    } catch (err) {
      if (err?.code === "payload_too_large") {
        return error(res, 413, "payload_too_large", "Request body exceeds 64 KiB.");
      }
      if (err?.code === "invalid_json") {
        return error(res, 400, "invalid_json", "Request body must be valid JSON.");
      }
      log(`error ${method} ${path}: ${redact(err?.message ?? err)}`);
      return error(res, 500, "internal_error", "Unexpected preview server error.");
    }
  });

  // Lease reaper: keeps the demo honest when a viewer closes a tab mid-claim.
  const reaper = setInterval(() => {
    try {
      const reaped = repo.reapExpiredLeases();
      if (reaped.length) log(`reaped ${reaped.length} expired lease(s)`);
    } catch {
      /* never let the reaper take the server down */
    }
  }, 15000);
  reaper.unref?.();

  server.on("close", () => clearInterval(reaper));
  return server;
}
