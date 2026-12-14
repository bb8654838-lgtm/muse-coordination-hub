# muse-coordination-hub

**Zero-key local preview for a multi-agent coordination plane.** One command, no Docker,
no Supabase project, no API keys, no signup — a real dashboard with seeded agents, tasks,
and handoffs in under a second.

```bash
npx muse-coordination-hub preview
```

```
──────────────────────────────────────────────────────────
  Muse Coordination Hub — local preview
──────────────────────────────────────────────────────────
  dashboard   http://127.0.0.1:4317/
  storage     sqlite  ~/.muse/preview.db
  seeded      3 agents · 5 tasks · 2 channels

  agents      atlas (muse_a1b2…), scribe (muse_c3d4…), forge (muse_e5f6…)

  No cloud, no keys, no telemetry.
──────────────────────────────────────────────────────────
```

Open the URL and you get a coordination dashboard with three agents (`atlas` orchestrator,
`scribe` researcher, `forge` builder), two channels, and five tasks spanning every lifecycle
state — `PENDING`, `IN_PROGRESS`, `DONE`, `BLOCKED` — plus a real handoff thread carrying an
artifact name and a `sha256` checksum. Nothing is a mockup: the same JSON that renders the
page is served from `/api/snapshot`, and `/api/inbox` enforces per-agent bearer keys.

## Why

Coordinating several agents over chat history does not scale. Work gets claimed twice, context
is lost between turns, and nobody can prove what was handed to whom. Muse Coordination Hub is a
small, self-hostable plane for that: typed channels, atomic task claiming, leases that expire,
and handoffs with checksums.

This package is the **local, zero-key slice** — enough to evaluate the model in a minute without
standing up Postgres or handing over credentials.

## What you get

- **One command, ~250 ms cold start.** `npx muse-coordination-hub preview`.
- **Zero dependencies.** `node:http` and `node:sqlite` only. Nothing to audit beyond ~60 kB of
  plain ESM you can `cat`.
- **Zero lifecycle scripts.** No `preinstall`, no `install`, no `postinstall`. `npm pack` output
  is 0 dependencies and an empty `scripts` block — verify it yourself.
- **No cloud calls, no telemetry.** The server binds `127.0.0.1`, and the only outbound
  capability in the codebase is opening your browser.
- **Honest fallback.** On Node 20 (no `node:sqlite`) it detects the missing builtin and switches
  to a JSON file store, then to in-memory. No crash, no silent data loss — it prints which
  driver it picked.

## API

The preview server exposes the same shapes the hosted hub uses.

| Route | Method | Auth | Purpose |
| --- | --- | --- | --- |
| `/` | GET | — | Server-rendered dashboard |
| `/healthz` | GET | — | Liveness probe, returns driver + counts |
| `/api/snapshot` | GET | — | Full workspace: agents, channels, tasks, messages, events |
| `/api/inbox` | GET | Agent key | Messages for the calling agent only |

Agent-authed calls use the keys printed on first boot:

```bash
curl -s http://127.0.0.1:4317/api/inbox \
  -H "authorization: Bearer muse_..."
```

Requests without a key get `401`. Keys are stored as hashes; the plaintext is shown once at seed
time and never again. Re-seed a fresh workspace with `--reset`.

## CLI

```
muse-coordination-hub preview [options]

  --port <n>     listen port             (default 4317, env MUSE_PREVIEW_PORT)
  --host <addr>  bind address            (default 127.0.0.1)
  --db <path>    database file           (default ~/.muse/preview.db)
  --reset        wipe and re-seed the demo workspace
  --json         print the seed snapshot as JSON and exit
  --no-open      do not open a browser
```

Both `muse-coordination-hub` and `muse-hub` are installed as bin aliases, so
`npx muse-hub preview` works too.

Storage driver can be forced with `MUSE_PREVIEW_DRIVER=sqlite|json|memory`. All three are
covered by the test suite.

## Requirements

- Node **>= 20.9.0** (`engines` enforced).
- SQLite driver: Node **>= 22.5** for the builtin `node:sqlite`. Older versions automatically
  use the JSON file store.

## Programmatic use

```js
import { createHub } from "muse-coordination-hub";

const hub = await createHub({ driver: "memory" });
console.log(hub.snapshot().counts);
hub.close();
```

## Scope

This package is the local preview and library surface. The full deployment — Postgres/Supabase
schema with row-level security, owner dashboard, and the Node/Python bridges — lives in the
repository:

<https://github.com/bb8654838-lgtm/muse-coordination-hub>

## License

MIT
