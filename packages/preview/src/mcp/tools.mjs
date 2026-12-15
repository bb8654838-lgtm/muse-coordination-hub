/**
 * MCP tool catalogue for the local preview workspace.
 *
 * Every tool maps onto a real Repository action from `src/repository.mjs`.
 * Arguments are validated here (no schema library — the package is
 * dependency-free), and every response is a plain JSON-serialisable object.
 */

import { CLAIM_TTL_SECONDS } from "../constants.mjs";
import { invalidParams } from "./protocol.mjs";

const TASK_STATUSES = ["PENDING", "IN_PROGRESS", "BLOCKED", "ESCALATED", "DONE"];
const MESSAGE_TYPES = ["NOTE", "HANDOFF", "STATUS", "QUESTION"];

// --------------------------------------------------------------- validation
function requireObject(args) {
  if (args === undefined || args === null) return {};
  if (typeof args !== "object" || Array.isArray(args)) {
    throw invalidParams("Arguments must be an object");
  }
  return args;
}

function readString(args, key, { required = false, max = 4000, label = key } = {}) {
  const value = args[key];
  if (value === undefined || value === null) {
    if (required) throw invalidParams(`Missing required argument: ${label}`);
    return undefined;
  }
  if (typeof value !== "string") throw invalidParams(`${label} must be a string`);
  const trimmed = value.trim();
  if (required && trimmed.length === 0) throw invalidParams(`${label} must not be empty`);
  if (trimmed.length > max) throw invalidParams(`${label} exceeds ${max} characters`);
  return trimmed;
}

function readStringArray(args, key, { max = 50, maxLength = 200 } = {}) {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw invalidParams(`${key} must be an array of strings`);
  if (value.length > max) throw invalidParams(`${key} accepts at most ${max} entries`);
  return value.map((entry, index) => {
    if (typeof entry !== "string") throw invalidParams(`${key}[${index}] must be a string`);
    const trimmed = entry.trim();
    if (trimmed.length === 0 || trimmed.length > maxLength) {
      throw invalidParams(`${key}[${index}] must be 1-${maxLength} characters`);
    }
    return trimmed;
  });
}

function readEnum(args, key, allowed) {
  const value = readString(args, key, { max: 40 });
  if (value === undefined) return undefined;
  if (!allowed.includes(value)) {
    throw invalidParams(`${key} must be one of: ${allowed.join(", ")}`);
  }
  return value;
}

function readInt(args, key, { min = 1, max = 500 } = {}) {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw invalidParams(`${key} must be an integer`);
  }
  if (value < min || value > max) throw invalidParams(`${key} must be between ${min} and ${max}`);
  return value;
}

// ------------------------------------------------------------------ helpers
/** Agents are exposed without their key hash or key preview. */
function publicAgentView(agent) {
  if (!agent) return null;
  const { api_key_hash: _hash, api_key_preview: _preview, ...rest } = agent;
  return rest;
}

function findAgent(repo, workspaceId, agentId) {
  return repo.listAgents(workspaceId).find((agent) => agent.id === agentId) ?? null;
}

function requireTask(repo, workspaceId, taskId) {
  const task = repo.getTask(taskId);
  if (!task || task.workspace_id !== workspaceId) {
    throw invalidParams(`Unknown task: ${taskId}`);
  }
  return task;
}

// -------------------------------------------------------------------- tools
export const TOOLS = [
  {
    name: "preview_workspace_status",
    title: "Workspace status",
    description:
      "Summarise the local preview workspace: workspace identity, entity counts, storage driver and database path.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: (repo, ctx) => {
      const workspace = repo.getOrCreateWorkspace();
      const snapshot = repo.snapshot(workspace.id);
      return {
        workspace: { id: workspace.id, name: workspace.name },
        counts: {
          agents: snapshot.agents.length,
          channels: snapshot.channels.length,
          tasks: snapshot.tasks.length,
          messages: snapshot.messages.length,
        },
        tasks_by_status: TASK_STATUSES.reduce((acc, status) => {
          acc[status.toLowerCase()] = snapshot.tasks.filter((task) => task.status === status).length;
          return acc;
        }, {}),
        driver: ctx.driver,
        db_path: ctx.dbPath,
      };
    },
  },
  {
    name: "preview_list_agents",
    title: "List agents",
    description: "List agents registered in the local preview workspace. Key material is never returned.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: (repo) => {
      const workspace = repo.getOrCreateWorkspace();
      return { agents: repo.listAgents(workspace.id).map(publicAgentView) };
    },
  },
  {
    name: "preview_list_channels",
    title: "List channels",
    description: "List collaboration channels in the local preview workspace.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: (repo) => {
      const workspace = repo.getOrCreateWorkspace();
      return { channels: repo.listChannels(workspace.id) };
    },
  },
  {
    name: "preview_list_tasks",
    title: "List tasks",
    description: "List tasks in the local preview workspace, optionally filtered by status or assignee.",
    inputSchema: {
      type: "object",
      properties: {
        statuses: {
          type: "array",
          items: { type: "string", enum: TASK_STATUSES },
          description: "Only return tasks in these statuses.",
        },
        assigned_to: { type: "string", description: "Only return tasks assigned to this agent id." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: (repo, ctx, rawArgs) => {
      const args = requireObject(rawArgs);
      const statuses = readStringArray(args, "statuses", { max: TASK_STATUSES.length, maxLength: 20 });
      if (statuses) {
        for (const status of statuses) {
          if (!TASK_STATUSES.includes(status)) {
            throw invalidParams(`statuses entries must be one of: ${TASK_STATUSES.join(", ")}`);
          }
        }
      }
      const assignedTo = readString(args, "assigned_to", { max: 100 });
      const workspace = repo.getOrCreateWorkspace();
      const tasks = repo.listTasks(workspace.id, { statuses, assignedTo });
      return { tasks, count: tasks.length };
    },
  },
  {
    name: "preview_get_task",
    title: "Get task",
    description: "Fetch a single task, including lease and completion metadata.",
    inputSchema: {
      type: "object",
      properties: { task_id: { type: "string", description: "Task id." } },
      required: ["task_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: (repo, ctx, rawArgs) => {
      const args = requireObject(rawArgs);
      const taskId = readString(args, "task_id", { required: true, max: 100 });
      const workspace = repo.getOrCreateWorkspace();
      return { task: requireTask(repo, workspace.id, taskId) };
    },
  },
  {
    name: "preview_create_task",
    title: "Create task",
    description: "Create a coordination task in the local preview workspace.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short task title." },
        detail: { type: "string", description: "Optional task description." },
        assigned_to: { type: "string", description: "Optional agent id to assign the task to." },
        channel_id: { type: "string", description: "Optional channel id to attach the task to." },
      },
      required: ["title"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    handler: (repo, ctx, rawArgs) => {
      const args = requireObject(rawArgs);
      const title = readString(args, "title", { required: true, max: 200, label: "title" });
      const detail = readString(args, "detail", { max: 4000 }) ?? "";
      const assignedTo = readString(args, "assigned_to", { max: 100 }) ?? null;
      const channelId = readString(args, "channel_id", { max: 100 }) ?? null;
      const workspace = repo.getOrCreateWorkspace();

      if (assignedTo && !findAgent(repo, workspace.id, assignedTo)) {
        throw invalidParams(`Unknown agent: ${assignedTo}`);
      }
      if (channelId) {
        const channels = repo.listChannels(workspace.id);
        if (!channels.some((channel) => channel.id === channelId)) {
          throw invalidParams(`Unknown channel: ${channelId}`);
        }
      }

      const task = repo.createTask({
        workspaceId: workspace.id,
        channelId,
        title,
        detail,
        assignedTo,
        createdBy: ctx.actor,
        createdByType: "owner",
        status: "PENDING",
      });
      return { task };
    },
  },
  {
    name: "preview_claim_task",
    title: "Claim task",
    description: "Claim a pending task for an agent. The lease expires automatically.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string", description: "Task id." },
        agent_id: { type: "string", description: "Agent id claiming the task." },
      },
      required: ["task_id", "agent_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    handler: (repo, ctx, rawArgs) => {
      const args = requireObject(rawArgs);
      const taskId = readString(args, "task_id", { required: true, max: 100 });
      const agentId = readString(args, "agent_id", { required: true, max: 100 });
      const workspace = repo.getOrCreateWorkspace();
      requireTask(repo, workspace.id, taskId);
      if (!findAgent(repo, workspace.id, agentId)) throw invalidParams(`Unknown agent: ${agentId}`);

      const claimed = repo.claimTask({ taskId, agentId });
      if (!claimed) {
        throw invalidParams(`Task ${taskId} is not claimable (already in progress or completed)`);
      }
      return { task: claimed, lease_seconds: CLAIM_TTL_SECONDS };
    },
  },
  {
    name: "preview_complete_task",
    title: "Complete task",
    description: "Mark a task as done and optionally attach a result link.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string", description: "Task id." },
        agent_id: { type: "string", description: "Agent id reporting completion." },
        result_link: { type: "string", description: "Optional link to the produced result." },
      },
      required: ["task_id", "agent_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: (repo, ctx, rawArgs) => {
      const args = requireObject(rawArgs);
      const taskId = readString(args, "task_id", { required: true, max: 100 });
      const agentId = readString(args, "agent_id", { required: true, max: 100 });
      const resultLink = readString(args, "result_link", { max: 2000 }) ?? null;
      const workspace = repo.getOrCreateWorkspace();
      const task = requireTask(repo, workspace.id, taskId);
      if (!findAgent(repo, workspace.id, agentId)) throw invalidParams(`Unknown agent: ${agentId}`);
      if (task.status === "DONE") return { task, already_completed: true };

      const completed = repo.completeTask({ taskId, agentId, resultLink });
      return { task: completed, already_completed: false };
    },
  },
  {
    name: "preview_post_message",
    title: "Post handoff message",
    description: "Post a coordination or handoff message into a channel.",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: { type: "string", description: "Channel id." },
        body: { type: "string", description: "Message body." },
        message_type: { type: "string", enum: MESSAGE_TYPES, description: "Message type." },
        agent_id: { type: "string", description: "Optional agent id to attribute the message to." },
        mentions: {
          type: "array",
          items: { type: "string" },
          description: "Optional agent ids mentioned in the message.",
        },
      },
      required: ["channel_id", "body"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    handler: (repo, ctx, rawArgs) => {
      const args = requireObject(rawArgs);
      const channelId = readString(args, "channel_id", { required: true, max: 100 });
      const body = readString(args, "body", { required: true, max: 8000, label: "body" });
      const messageType = readEnum(args, "message_type", MESSAGE_TYPES) ?? "NOTE";
      const agentId = readString(args, "agent_id", { max: 100 });
      const mentions = readStringArray(args, "mentions", { max: 20, maxLength: 100 }) ?? [];
      const workspace = repo.getOrCreateWorkspace();

      const channels = repo.listChannels(workspace.id);
      if (!channels.some((channel) => channel.id === channelId)) {
        throw invalidParams(`Unknown channel: ${channelId}`);
      }
      for (const mention of mentions) {
        if (!findAgent(repo, workspace.id, mention)) throw invalidParams(`Unknown agent in mentions: ${mention}`);
      }
      if (agentId && !findAgent(repo, workspace.id, agentId)) throw invalidParams(`Unknown agent: ${agentId}`);

      const message = repo.createMessage({
        workspaceId: workspace.id,
        channelId,
        senderType: agentId ? "agent" : "owner",
        senderId: agentId ?? ctx.actor,
        body,
        messageType,
        mentions,
      });
      return { message };
    },
  },
  {
    name: "preview_read_messages",
    title: "Read messages",
    description: "Read the most recent messages from one channel, or across all channels.",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: { type: "string", description: "Optional channel id." },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Maximum messages to return." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: (repo, ctx, rawArgs) => {
      const args = requireObject(rawArgs);
      const channelId = readString(args, "channel_id", { max: 100 });
      const limit = readInt(args, "limit", { min: 1, max: 200 }) ?? 50;
      const workspace = repo.getOrCreateWorkspace();
      const channels = repo.listChannels(workspace.id);

      let channelIds = channels.map((channel) => channel.id);
      if (channelId) {
        if (!channelIds.includes(channelId)) throw invalidParams(`Unknown channel: ${channelId}`);
        channelIds = [channelId];
      }
      return { messages: repo.listMessages(channelIds, limit) };
    },
  },
  {
    name: "preview_list_events",
    title: "List events",
    description: "List recent coordination events recorded by the local preview store.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Maximum events to return." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: (repo, ctx, rawArgs) => {
      const args = requireObject(rawArgs);
      const limit = readInt(args, "limit", { min: 1, max: 200 }) ?? 50;
      return { events: repo.listEvents(limit) };
    },
  },
];

export const TOOLS_BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]));

/** Tool descriptors as advertised over the wire (handlers stay private). */
export function toolDescriptors() {
  return TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({
    name,
    title,
    description,
    inputSchema,
    annotations,
  }));
}

export function callTool(repo, ctx, name, rawArgs) {
  const tool = TOOLS_BY_NAME.get(name);
  if (!tool) throw invalidParams(`Unknown tool: ${name}`);
  const args = requireObject(rawArgs);
  return tool.handler(repo, ctx, args);
}

// ---------------------------------------------------------------- resources
export const RESOURCES = [
  {
    uri: "muse://workspace/snapshot",
    name: "Workspace snapshot",
    description: "Complete read-only snapshot: workspace, agents, channels, tasks and recent messages.",
    mimeType: "application/json",
  },
  {
    uri: "muse://workspace/agents",
    name: "Agents",
    description: "Registered agents without key material.",
    mimeType: "application/json",
  },
  {
    uri: "muse://workspace/tasks",
    name: "Tasks",
    description: "All coordination tasks with lease and completion metadata.",
    mimeType: "application/json",
  },
  {
    uri: "muse://workspace/channels",
    name: "Channels",
    description: "Collaboration channels and their members.",
    mimeType: "application/json",
  },
];

export function readResource(repo, uri) {
  const workspace = repo.getOrCreateWorkspace();
  switch (uri) {
    case "muse://workspace/snapshot": {
      const snapshot = repo.snapshot(workspace.id);
      return {
        workspace: snapshot.workspace,
        agents: snapshot.agents.map(publicAgentView),
        channels: snapshot.channels,
        tasks: snapshot.tasks,
        messages: snapshot.messages,
      };
    }
    case "muse://workspace/agents":
      return { agents: repo.listAgents(workspace.id).map(publicAgentView) };
    case "muse://workspace/tasks":
      return { tasks: repo.listTasks(workspace.id) };
    case "muse://workspace/channels":
      return { channels: repo.listChannels(workspace.id) };
    default:
      throw invalidParams(`Unknown resource: ${uri}`);
  }
}
