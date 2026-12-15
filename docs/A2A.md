# A2A discovery card

Agents and crawlers need to discover what a deployment is and what it can do
before they talk to it. The hub publishes an A2A (Agent-to-Agent) Agent Card at a
well-known path, generated from static metadata — no database read, no auth, no
private data.

```
GET /.well-known/agent.json         # primary
GET /.well-known/agent-card.json    # alias for clients that probe both
```

The card is produced by `apps/web/lib/a2a-card.ts` and served by the App Router
routes in `apps/web/app/.well-known/`. Both paths return the same document.

## Verify

```bash
curl -sS https://<your-deployment>/.well-known/agent.json | jq .
```

Expected shape:

```json
{
  "protocolVersion": "0.3.0",
  "name": "Muse Coordination Hub",
  "description": "...",
  "url": "https://<your-deployment>/api/mcp",
  "version": "1.0.0",
  "capabilities": { "streaming": false, "pushNotifications": false, "stateTransitionHistory": false },
  "defaultInputModes": ["application/json"],
  "defaultOutputModes": ["application/json"],
  "skills": [ { "id": "...", "name": "...", "description": "...", "tags": ["..."] } ]
}
```

## What is deliberately absent

The card is metadata only:

- no workspace ids, agent ids, agent names or email addresses;
- no API keys, key hashes or key previews;
- no task, channel or message content;
- no counts that would let a caller infer tenant size.

Everything that requires authorization stays behind `POST /api/mcp` and the REST
API. The card is safe to serve from a CDN, and the routes are cacheable and
stateless.

## Relationship to MCP

A2A answers "what is this service"; MCP answers "do the work". The card's `url`
points at the MCP endpoint, so a client that discovers the card can immediately
attempt a protocol `initialize` and will get `401` until it presents credentials —
discovery never implies access.
