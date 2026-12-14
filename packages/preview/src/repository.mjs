import {
  CLAIM_TTL_SECONDS,
  DEFAULT_WORKSPACE_NAME,
  DEMO_OWNER_ID,
} from "./constants.mjs";
import {
  boundedString,
  generateApiKey,
  newId,
  nowIso,
  sha256,
} from "./util.mjs";

/**
 * Repository layer: the only place that knows about storage.
 *
 * The preview server talks to this, never to a driver directly. Swapping in a
 * Postgres/Supabase-backed implementation later means implementing this same
 * method surface -- the HTTP surface and the dashboard stay unchanged.
 */
export class Repository {
  constructor(store) {
    this.store = store;
  }

  // ---------------------------------------------------------------- workspace
  getOrCreateWorkspace(name = DEFAULT_WORKSPACE_NAME) {
    const existing = this.store.list("workspaces", {}, { limit: 1 })[0];
    if (existing) return existing;
    const workspace = {
      id: newId(),
      name,
      owner_id: DEMO_OWNER_ID,
      agent_limit: 10,
      created_at: nowIso(),
    };
    this.store._insert("workspaces", workspace);
    return this.store.get("workspaces", workspace.id);
  }

  // ------------------------------------------------------------------- agent
  createAgent({ workspaceId, displayName, role, status = "online" }) {
    const apiKey = generateApiKey();
    const ts = nowIso();
    const agent = {
      id: newId(),
      workspace_id: workspaceId,
      display_name: displayName,
      role,
      api_key_hash: sha256(apiKey),
      api_key_preview: `${apiKey.slice(0, 9)}...${apiKey.slice(-4)}`,
      status,
      last_seen_at: ts,
      created_at: ts,
      updated_at: ts,
    };
    this.store._insert("agents", agent);
    // The raw key is returned exactly once, at creation time, and never stored.
    return { agent: this.store.get("agents", agent.id), apiKey };
  }

  /** Public projection: never exposes the key hash. */
  publicAgent(agent) {
    if (!agent) return null;
    const { api_key_hash, ...rest } = agent;
    return rest;
  }

  listAgents(workspaceId) {
    return this.store
      .list("agents", { workspace_id: workspaceId }, { order: "created_at asc" })
      .map((a) => this.publicAgent(a));
  }

  findAgentByApiKey(rawKey) {
    if (typeof rawKey !== "string" || !rawKey.startsWith("muse_")) return null;
    const hash = sha256(rawKey.trim());
    const match = this.store.list("agents", { api_key_hash: hash }, { limit: 1 })[0];
    return match ?? null;
  }

  touchAgent(agentId) {
    return this.store.update("agents", agentId, {
      status: "online",
      last_seen_at: nowIso(),
      updated_at: nowIso(),
    });
  }

  // ----------------------------------------------------------------- channel
  createChannel({ workspaceId, name, channelType = "group", memberAgentIds = [] }) {
    const channel = {
      id: newId(),
      workspace_id: workspaceId,
      name,
      channel_type: channelType,
      member_agent_ids: memberAgentIds,
      created_at: nowIso(),
    };
    this.store._insert("channels", channel);
    return this.store.get("channels", channel.id);
  }

  listChannels(workspaceId) {
    return this.store.list("channels", { workspace_id: workspaceId }, { order: "created_at asc" });
  }

  // ----------------------------------------------------------------- message
  createMessage({
    workspaceId,
    channelId,
    senderType,
    senderId,
    body,
    messageType = "NOTE",
    mentions = [],
    replyTo = null,
    metadata = {},
    createdAt = null,
  }) {
    const message = {
      id: newId(),
      workspace_id: workspaceId,
      channel_id: channelId,
      sender_type: senderType,
      sender_id: senderId,
      body,
      message_type: messageType,
      mentions,
      reply_to: replyTo,
      metadata,
      created_at: createdAt ?? nowIso(),
    };
    this.store._insert("messages", message);
    return this.store.get("messages", message.id);
  }

  listMessages(channelIds, limit = 50) {
    if (channelIds.length === 0) return [];
    const all = this.store.list("messages", {}, { order: "created_at asc", limit: 5000 });
    const visible = all.filter((m) => channelIds.includes(m.channel_id));
    return visible.slice(Math.max(0, visible.length - limit));
  }

  // -------------------------------------------------------------------- task
  createTask({
    workspaceId,
    channelId = null,
    title,
    detail = "",
    assignedTo = null,
    createdBy,
    createdByType = "owner",
    status = "PENDING",
    dueAt = null,
    resultLink = null,
    lockedBy = null,
    lockedAt = null,
    leaseExpiresAt = null,
    completedAt = null,
    createdAt = null,
  }) {
    const ts = createdAt ?? nowIso();
    const task = {
      id: newId(),
      workspace_id: workspaceId,
      channel_id: channelId,
      title,
      detail,
      assigned_to: assignedTo,
      created_by: createdBy,
      created_by_type: createdByType,
      status,
      due_at: dueAt,
      result_link: resultLink,
      blocked_reason: null,
      locked_by: lockedBy,
      locked_at: lockedAt,
      lease_expires_at: leaseExpiresAt,
      completed_at: completedAt,
      created_at: ts,
      updated_at: ts,
    };
    this.store._insert("tasks", task);
    return this.store.get("tasks", task.id);
  }

  listTasks(workspaceId, { statuses = null, assignedTo = null } = {}) {
    let tasks = this.store.list("tasks", { workspace_id: workspaceId }, { order: "created_at asc" });
    if (statuses) tasks = tasks.filter((t) => statuses.includes(t.status));
    if (assignedTo) tasks = tasks.filter((t) => t.assigned_to === assignedTo);
    return tasks;
  }

  getTask(taskId) {
    return this.store.get("tasks", taskId);
  }

  claimTask({ taskId, agentId }) {
    const now = nowIso();
    const leaseUntil = new Date(Date.now() + CLAIM_TTL_SECONDS * 1000).toISOString();
    const claimed = this.store.claimTask({ taskId, agentId, leaseSeconds: CLAIM_TTL_SECONDS, now, leaseUntil });
    if (claimed) this._event(claimed.workspace_id, "task.claimed", agentId, { taskId });
    return claimed;
  }

  completeTask({ taskId, agentId, resultLink = null }) {
    const task = this.store.get("tasks", taskId);
    if (!task) return null;
    const ts = nowIso();
    const updated = this.store.update("tasks", taskId, {
      status: "DONE",
      completed_at: ts,
      updated_at: ts,
      result_link: resultLink ?? task.result_link,
      lease_expires_at: null,
    });
    this._event(task.workspace_id, "task.completed", agentId, { taskId });
    return updated;
  }

  reapExpiredLeases() {
    return this.store.reapExpiredLeases(nowIso());
  }

  // ------------------------------------------------------------------- event
  _event(workspaceId, eventType, actor, payload = {}) {
    this.store._insert("events", {
      id: newId(),
      workspace_id: workspaceId,
      event_type: eventType,
      actor,
      payload,
      created_at: nowIso(),
    });
  }

  listEvents(limit = 50) {
    const events = this.store.list("events", {}, { order: "created_at desc", limit });
    return events.reverse();
  }

  // -------------------------------------------------------------------- view
  /** Everything the dashboard needs in one round trip. */
  snapshot(workspaceId) {
    const agents = this.listAgents(workspaceId);
    const channels = this.listChannels(workspaceId);
    const tasks = this.listTasks(workspaceId);
    const channelIds = channels.map((c) => c.id);
    const messages = this.listMessages(channelIds, 60);
    return {
      workspace: this.store.list("workspaces", {}, { limit: 1 })[0] ?? null,
      agents,
      channels,
      tasks,
      messages,
      events: this.listEvents(20),
      counts: {
        agents: agents.length,
        tasks: tasks.length,
        open: tasks.filter((t) => t.status === "PENDING" || t.status === "IN_PROGRESS").length,
        done: tasks.filter((t) => t.status === "DONE").length,
        messages: messages.length,
      },
    };
  }

  /** Guard used by the CLI so a demo cannot be accidentally oversized. */
  isEmpty() {
    return this.store.count("workspaces") === 0;
  }

  reset() {
    this.store.reset();
  }

  validateTitle(raw) {
    return boundedString(raw, 240);
  }
}
