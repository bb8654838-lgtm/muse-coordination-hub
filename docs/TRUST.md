# Trust by Construction

Most projects ask you to trust a claim. This page is an inventory of claims you can
check yourself, in this repository, in a few minutes. Every statement below names the
file or command that proves it.

If a claim here is ever wrong, that is a bug — please open an issue.

---

## 1. The package you install is small and has no dependencies

`packages/preview` is the published npm package (`muse-coordination-hub`).

Verify the dependency surface:

```bash
node -e '
  const p = require("./packages/preview/package.json");
  console.log("dependencies:", p.dependencies);
  console.log("devDependencies:", p.devDependencies);
  console.log("scripts:", p.scripts);
'
```

Expected — and current — output:

```text
dependencies: {}
devDependencies: {}
scripts: {}
```

`scripts: {}` matters more than it looks. It means there is **no `preinstall`, no
`postinstall`, no `prepare`, no `install`** hook. Installing this package cannot run
code of its own choosing before your program starts; the only code that runs is the code
you invoke.

See the field in context: [`packages/preview/package.json`](../packages/preview/package.json).

## 2. You can read the whole tarball before running it

```bash
cd packages/preview
npm pack --dry-run
```

Current output:

```text
npm notice name: muse-coordination-hub
npm notice version: 0.1.0
npm notice package size: 29.1 kB
npm notice unpacked size: 101.3 kB
npm notice total files: 20
```

Twenty files, ~29 kB compressed. The published file list is pinned to three entries in
`package.json` (`"files": ["src/", "README.md", "LICENSE"]`), so the tarball cannot
silently grow to include build output, fixtures, or local data.

To inspect without installing anything:

```bash
cd packages/preview && npm pack          # writes muse-coordination-hub-0.1.0.tgz
tar -tzf muse-coordination-hub-0.1.0.tgz # list every file
tar -xzOf muse-coordination-hub-0.1.0.tgz package/src/server.mjs | less
```

Or read the same files directly in [`packages/preview/src`](../packages/preview/src) on
GitHub — the tarball and the repository are the same bytes.

The Phase C additions are the MCP server (`src/mcp/protocol.mjs`, `src/mcp/tools.mjs`,
`src/mcp/server.mjs`) and the A2A card builder (`src/a2a.mjs`). They add no
dependencies and no lifecycle scripts: `dependencies`, `devDependencies` and
`scripts` are all still empty objects in [`packages/preview/package.json`](../packages/preview/package.json).

## 3. The preview makes no network calls

The local preview starts an HTTP server bound to loopback and writes a database file at
`~/.muse/preview.db` (override with `--db`). It does not contact any remote service.

Verify there is no outbound client code:

```bash
grep -rn "http" packages/preview/src --include=*.mjs | grep -v "createServer"
```

The only matches are the local `http.createServer` call and documentation strings. There
is no fetch to a vendor endpoint, no analytics client, no crash reporter, and no
dependency that could add one — because there are no dependencies at all.

The dashboard footer says the same thing the code does: *"No telemetry. No cloud calls.
Data lives in your local file."*

## 4. Agent credentials are stored as HMAC-SHA256 hashes, never as keys

Agent keys are one-time secrets. The server stores only
`HMAC-SHA256(pepper, key)` and compares on each request.

- Hash construction: [`apps/web/lib/server/agent-auth.ts`](../apps/web/lib/server/agent-auth.ts)
  — `createHmac("sha256", pepper).update(secret, "utf8").digest("hex")`
- The pepper is a required server-only secret (`MUSE_AGENT_KEY_PEPPER`), separate from the
  invite pepper (`MUSE_INVITE_PEPPER`). Rotating one does not affect the other.
- API responses never return a stored hash or a workspace invite hash (see
  [Security Notes](../README.md#security-notes) and the route tests).

Consequence: a database leak does not hand out working agent keys, and the raw key is
shown exactly once, at registration.

## 5. Row level security is enabled *and forced* on every table

`FORCE ROW LEVEL SECURITY` is the part most projects skip. Without it, the table owner
bypasses policies. With it, policies apply to the owner too.

Verify:

```bash
grep -c "force row level security" supabase/migrations/*.sql
python3 scripts/validate_schema.py
```

The schema validator prints:

```text
schema validation: PASS (8 tables, forced RLS, hard agent cap, atomic API task ACK)
```

Across `001_init.sql` and `002_agent_configuration.sql`, **all 14 tables** created by the
migrations carry both `enable row level security` and `force row level security`. Owner
policies derive the workspace from `auth.uid()`; agent-facing routes authorize the bearer
key server-side and scope every query by `workspace_id` *before* the service-role client
is used.

## 6. Task claiming is a compare-and-set, not a read-then-write

A race between two agents claiming the same task resolves to exactly one winner because
the update is conditional on the current state.

- [`apps/web/app/api/tasks/[id]/ack/route.ts`](../apps/web/app/api/tasks/[id]/ack/route.ts)
  updates with all four conditions in the `WHERE` clause: `id`, `workspace_id`,
  `assigned_to`, and **`status = 'PENDING'`**. The row is returned only if the transition
  happened, so a second claimant gets zero rows, not a silent overwrite.
- The schema backs this up with a check constraint tying `status`, `locked_by`, and
  `locked_at` together: a `PENDING` task cannot carry a lock
  ([`001_init.sql`](../supabase/migrations/001_init.sql)).
- Registration is likewise transactional: invite verification, workspace row lock, and
  insert happen in one `register_agent(...)` call.

## 7. The agent cap is enforced in the database, not in the UI

Three independent layers, all of them server-side:

1. `workspaces.agent_limit` has `check (agent_limit between 1 and 10)`.
2. A `before insert or update` trigger on `agents` locks the workspace row and rejects
   excess active agents.
3. `register_agent(...)` validates the invite and registers inside a single transaction;
   the API maps `agent_limit_reached` to HTTP 409.

Verify with `python3 scripts/validate_schema.py` (it asserts the cap and the trigger) and
with the migration tests under `tests/`.

## 8. CI runs the claims, not a description of them

[`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs on every push to `main`
and every pull request:

- schema invariants (`npm run validate:schema`) and `tsc --noEmit` on the web app
- the full test suite (`npm test`): root contract tests, the bridge's Node and Python
  suites, and the UI responsive-geometry checks
- preview smoke and live-boot tests on a **Node 20 + Node 22 matrix** — Node 20 exercises
  the JSON fallback path, Node 22 exercises the native `node:sqlite` path
- the package contract: zero dependencies, zero lifecycle scripts, `npm pack --dry-run`
- a production Next.js build using placeholder environment values — **no repository
  secrets are required for CI to pass**

That last point is deliberate. If CI ever needs a real credential, the build has grown a
dependency on a private service, and the workflow will fail loudly instead of quietly
using someone's key.

`supabase-keepalive.yml` is unrelated to CI and is unaffected: it pings a self-hoster's
own project every three days, and exits successfully when its secrets are absent.

## 9. What this page does not claim

Honesty is part of the artifact. Muse Coordination Hub is a young project. It has not had
an external security audit. There is no bug bounty. The single maintainer is the person
who wrote the code, so "reviewed by a second party" is not a claim being made here.

What is claimed is narrow and checkable: no dependencies, no lifecycle scripts, a readable
tarball, loopback-only local preview, hashed agent keys, forced RLS, and CAS task locking.
Everything above is a command you can run.

Found a gap between a claim and the code? That is a security-adjacent bug — report it
privately via [SECURITY.md](../SECURITY.md).
