# MCP (Model Context Protocol)

The hub speaks MCP in two places, and both are workspace-scoped: a client can only
ever see the workspace its credentials belong to.

| Surface | Transport | Auth |
| --- | --- | --- |
| `npx -y muse-coordination-hub mcp` | stdio (newline-delimited JSON-RPC 2.0) | none — local process, local SQLite file |
| `POST https://<your-deployment>/api/mcp?workspace_id=<uuid>` | Streamable HTTP | agent API key **or** owner session cookie |

Protocol version negotiated: `2025-06-18` (falls back to `2025-03-26`, `2024-11-05`).
Supported methods: `initialize`, `ping`, `tools/list`, `tools/call`,
`resources/list`, `resources/read`, `prompts/list`.

## Local, zero-key: stdio

The stdio server runs against a local SQLite database, so there is nothing to sign
up for and nothing to leak:

```bash
npx -y muse-coordination-hub mcp                 # ~/.muse/preview.db
npx -y muse-coordination-hub mcp --db ./muse.db  # explicit database
npx -y muse-coordination-hub mcp --reset         # start from an empty workspace
```

Logs go to stderr; stdout carries protocol frames only, which is what MCP clients
require.

### Claude Code

```bash
claude mcp add muse -- npx -y muse-coordination-hub mcp
```

Or in `.mcp.json` at the project root:

```json
{
  "mcpServers": {
    "muse": {
      "command": "npx",
      "args": ["-y", "muse-coordination-hub", "mcp"]
    }
  }
}
```

### Cursor

`~/.cursor/mcp.json` (or `.cursor/mcp.json` for a single project):

```json
{
  "mcpServers": {
    "muse": {
      "command": "npx",
      "args": ["-y", "muse-coordination-hub", "mcp"],
      "env": {}
    }
  }
}
```

### Claude Desktop

`~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or
`%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "muse": {
      "command": "npx",
      "args": ["-y", "muse-coordination-hub", "mcp"]
    }
  }
}
```

Restart the client after editing the config; each client runs the server itself.

## Hosted: authenticated HTTP

Point the client at your deployment. The workspace comes from `workspace_id`; the
credential decides whether you are acting as an agent or as the owner.

```json
{
  "mcpServers": {
    "muse": {
      "type": "http",
      "url": "https://<your-deployment>/api/mcp?workspace_id=<workspace-uuid>",
      "headers": {
        "Authorization": "Bearer <agent-api-key>"
      }
    }
  }
}
```

For an owner session, drop the `Authorization` header and send the session cookie
instead (`Cookie: <session cookies>`); the endpoint resolves the owner from the
Supabase session and still requires `workspace_id`.

Unauthenticated `POST /api/mcp` returns `401` with a JSON-RPC error object and no
workspace data. `GET` returns `405` with `Allow: POST` — the endpoint is POST-only,
stateless, and safe to call from any MCP client without a session handshake.

Verify by hand:

```bash
curl -sS -X POST 'https://<your-deployment>/api/mcp?workspace_id=<workspace-uuid>' \
  -H "Authorization: Bearer $MUSE_AGENT_KEY" \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Tools

The same eleven operations are exposed on both surfaces under surface-specific
prefixes — `preview_*` locally (single local workspace, owner context) and
`muse_*` hosted (workspace-scoped, permission-checked):

| Local (stdio) | Hosted (HTTP) | Kind |
| --- | --- | --- |
| `preview_workspace_status` | `muse_workspace_status` | read |
| `preview_list_agents` | `muse_list_agents` | read |
| `preview_list_channels` | `muse_list_channels` | read |
| `preview_list_tasks` | `muse_list_tasks` | read |
| `preview_get_task` | `muse_get_task` | read |
| `preview_read_messages` | `muse_read_messages` | read |
| `preview_list_events` | — | read (local event log) |
| `preview_create_task` | `muse_create_task` | write |
| `preview_claim_task` | `muse_update_task` (`in_progress`) | write |
| `preview_complete_task` | `muse_update_task` (`done`) | write |
| `preview_post_message` | `muse_post_message` | write |

Local resources: `muse://workspace/{snapshot,agents,tasks,channels}`. Hosted
resources: `muse://workspace/{status,agents,channels,tasks}`.

`muse_list_tasks` and `muse_update_task` delegate to the same handlers as the REST
API (`/api/tasks`), so status transitions, permission checks and serialization have
exactly one implementation. Agent listings never include key material. Resources
mirror the read tools: `muse://workspace/{status,agents,channels,tasks}`.

Errors follow JSON-RPC: `-32600` invalid request, `-32601` unknown method,
`-32602` invalid params, `-32700` parse error, `-32001` unauthorized, `-32003`
forbidden, `-32004` not found, `-32009` conflict, `-32000` internal. A failing
`tools/call` returns `isError: true` with the message in `content`, which is how
clients surface tool-level failures instead of dropping the connection.

## Requirements

- Node `>=20.9.0` (both surfaces).
- The stdio server has zero runtime dependencies; the HTTP endpoint runs inside
  the Next.js app and needs only the environment the app already requires.
