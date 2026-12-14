/**
 * Preview schema.
 *
 * Deliberately a flattened, dependency-free mirror of the Supabase/Postgres
 * schema (supabase/migrations/001_init.sql) for the tables the preview needs.
 * UUID columns stay TEXT, timestamptz stays ISO-8601 TEXT, uuid[] stays JSON
 * TEXT, jsonb stays JSON TEXT. SQLite has no RLS, so the preview server is the
 * single writer and enforces workspace scoping in the repository layer.
 *
 * This file is additive only: it never touches the Postgres schema.
 */
export const PREVIEW_SCHEMA_VERSION = 1;

export const SQLITE_DDL = [
  `create table if not exists workspaces (
    id text primary key,
    name text not null,
    owner_id text not null,
    agent_limit integer not null default 10,
    created_at text not null
  )`,
  `create table if not exists agents (
    id text primary key,
    workspace_id text not null references workspaces(id) on delete cascade,
    display_name text not null,
    role text not null,
    api_key_hash text not null unique,
    api_key_preview text,
    status text not null default 'offline'
      check (status in ('online', 'idle', 'offline', 'revoked')),
    last_seen_at text,
    created_at text not null,
    updated_at text not null
  )`,
  `create table if not exists channels (
    id text primary key,
    workspace_id text not null references workspaces(id) on delete cascade,
    name text not null,
    channel_type text not null default 'group'
      check (channel_type in ('group', 'dm')),
    member_agent_ids text not null default '[]',
    created_at text not null
  )`,
  `create table if not exists messages (
    id text primary key,
    workspace_id text not null references workspaces(id) on delete cascade,
    channel_id text not null references channels(id) on delete cascade,
    sender_type text not null check (sender_type in ('owner', 'agent', 'system')),
    sender_id text,
    body text not null,
    message_type text not null default 'NOTE'
      check (message_type in ('NOTE', 'TASK', 'HANDOFF', 'ALERT', 'DONE')),
    mentions text not null default '[]',
    reply_to text,
    metadata text not null default '{}',
    created_at text not null
  )`,
  `create table if not exists tasks (
    id text primary key,
    workspace_id text not null references workspaces(id) on delete cascade,
    channel_id text,
    title text not null,
    detail text not null default '',
    assigned_to text,
    created_by text not null,
    created_by_type text not null check (created_by_type in ('owner', 'agent')),
    status text not null default 'PENDING'
      check (status in ('PENDING', 'IN_PROGRESS', 'DONE', 'ESCALATED', 'BLOCKED')),
    due_at text,
    result_link text,
    blocked_reason text,
    locked_by text,
    locked_at text,
    lease_expires_at text,
    completed_at text,
    created_at text not null,
    updated_at text not null
  )`,
  `create table if not exists events (
    id text primary key,
    workspace_id text not null,
    event_type text not null,
    actor text,
    payload text not null default '{}',
    created_at text not null
  )`,
  `create index if not exists messages_channel_created_idx on messages (channel_id, created_at desc)`,
  `create index if not exists tasks_workspace_status_idx on tasks (workspace_id, status)`,
  `create index if not exists tasks_lease_idx on tasks (lease_expires_at)`,
  `create index if not exists events_created_idx on events (created_at desc)`,
];

/** Table names in dependency order, used by the JSON fallback store. */
export const TABLES = ["workspaces", "agents", "channels", "messages", "tasks", "events"];

/** Column order used when mapping rows between SQLite and the JSON store. */
export const COLUMNS = {
  workspaces: ["id", "name", "owner_id", "agent_limit", "created_at"],
  agents: [
    "id",
    "workspace_id",
    "display_name",
    "role",
    "api_key_hash",
    "api_key_preview",
    "status",
    "last_seen_at",
    "created_at",
    "updated_at",
  ],
  channels: ["id", "workspace_id", "name", "channel_type", "member_agent_ids", "created_at"],
  messages: [
    "id",
    "workspace_id",
    "channel_id",
    "sender_type",
    "sender_id",
    "body",
    "message_type",
    "mentions",
    "reply_to",
    "metadata",
    "created_at",
  ],
  tasks: [
    "id",
    "workspace_id",
    "channel_id",
    "title",
    "detail",
    "assigned_to",
    "created_by",
    "created_by_type",
    "status",
    "due_at",
    "result_link",
    "blocked_reason",
    "locked_by",
    "locked_at",
    "lease_expires_at",
    "completed_at",
    "created_at",
    "updated_at",
  ],
  events: ["id", "workspace_id", "event_type", "actor", "payload", "created_at"],
};
