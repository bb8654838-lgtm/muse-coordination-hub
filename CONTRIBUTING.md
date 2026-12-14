# Contributing to Muse Coordination Hub

Thanks for taking the time to contribute. This document covers the practical
parts: getting the repo running, running the tests we actually gate on, and what
makes a pull request easy to merge.

## Before you start

- For **anything security-related**, stop and read [SECURITY.md](SECURITY.md)
  instead. Do not open a public issue.
- For a **large feature or a refactor**, open an issue first so we can agree on
  the shape before you spend a weekend on it. Small fixes can go straight to a PR.
- Be decent to people. See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Requirements

| Tool | Version | Why |
| ---- | ------- | --- |
| Node.js | **20.9+** (22 LTS or 24 recommended) | `engines` in the root `package.json` |
| npm | 10+ | workspaces |
| Python | 3.11+ | schema validation and the Python bridge tests |

Node 20 works fully, but the local preview uses the built-in `node:sqlite`
module when it is available (Node 22.5+) and transparently falls back to a JSON
store when it is not. If you are touching `packages/preview/src/store/`, test on
both — CI runs exactly that matrix.

## Setup

```bash
git clone https://github.com/bb8654838-lgtm/muse-coordination-hub.git
cd muse-coordination-hub
npm ci
```

No secrets are needed for the test suite, the type checker, or the production
build. Those three are designed to run with dummy values so contributors never
need access to a live Supabase project.

### Optional: run the web app locally

The web app needs a Supabase project. If you want to work on the dashboard:

```bash
cp .env.example apps/web/.env.local
# fill in NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY,
# SUPABASE_SERVICE_ROLE_KEY, MUSE_AGENT_KEY_PEPPER, MUSE_INVITE_PEPPER
```

Then apply `supabase/migrations/001_init.sql`, `002_agent_configuration.sql`, and
`003_agent_configuration_sync.sql` in order, and follow the Beginner Quickstart in
the [README](README.md) for owner creation.

**Never commit `.env.local` or any real key.** `.gitignore` covers `.env*` except
`.env.example`; keep it that way.

### Zero-setup alternative

You do not need Supabase to see the product working:

```bash
npx muse-coordination-hub preview
```

That is the thing most PRs should keep green.

## Running the tests

Everything below is what CI runs. Run it before you push and you will not be
surprised.

```bash
# Full suite: schema validation, Python contracts, Node behavior tests, UI geometry
npm test

# Just the schema invariants
npm run validate:schema

# Typecheck the Next.js app
npm run typecheck

# Preview smoke tests (all storage drivers)
node packages/preview/test/smoke.mjs

# Preview live boot (spawns the real CLI, real HTTP, clean SIGINT)
node packages/preview/test/live-boot.mjs

# Production build, no secrets required
npm run build
```

### What each suite protects

| Command | Guards against |
| ------- | -------------- |
| `npm run validate:schema` | Drift between the migrations and the contract: missing tables, RLS not forced, a task-claim route that stops being an atomic compare-and-set |
| `npm test` (Python part) | Phase 0 / Phase 1 contract regressions, skill registry and pack-hub bridge contracts |
| `npm test` (Node part) | Skill, owner, bridge, agent configuration behavior; task API semantics; live sync integration |
| `npm run test:ui-responsive` | Dashboard geometry across viewports — layout regressions that unit tests cannot see |
| `node packages/preview/test/smoke.mjs` | The published package: seeding, HTTP surface, auth on `/api/inbox`, atomic claim, double-claim returning 409, no key hash ever leaving the process |
| `npm run build` | The Vercel deploy. If this fails, `main` is broken for everyone |

`npm test` runs the preview-independent suites. The preview smoke tests are
separate because they spawn servers and a child CLI process; CI runs them in their
own job on a Node 20 + 22 matrix.

## Pull request guidelines

1. **One logical change per PR.** A feature and an unrelated formatting sweep in
   the same branch makes review expensive and reverts risky.
2. **Branch from `main`, target `main`.** Name it `feat/…`, `fix/…`, `docs/…`, or
   `chore/…`.
3. **Describe the why.** The PR template asks for the problem, the approach, and
   how you verified it. "Fixes bug" is not a description.
4. **Add or update tests when behavior changes.** If you fix a bug, the test that
   would have caught it belongs in the same PR.
5. **Keep the diff reviewable.** Unrelated reformatting, drive-by renames, and
   dependency bumps in a feature PR will get the PR sent back.
6. **Do not break the zero-dependency promise.** `packages/preview` must keep
   `dependencies: {}`, `devDependencies: {}`, and **no** `preinstall` /
   `postinstall` / `prepare` scripts. This is a trust commitment, not a style
   preference. A PR that adds a runtime dependency to the published package needs a
   very good reason and a maintainer discussion first.
7. **No personal data in the repo.** No real workspace URLs, no personal agent
   names, no tokens, no screenshots of a live instance with real data. Use the
   local preview for screenshots.

### Commit messages

Conventional-commit style prefixes, imperative mood, one line summary:

```
fix(preview): fall back to the JSON store when node:sqlite is absent
docs: document the FORCE ROW LEVEL SECURITY guarantee
test(web): cover double-claim returning 409
```

## Schema and migration changes

The database is the security boundary, so migrations get extra scrutiny:

- Add a **new** migration file (`004_…`, `005_…`). Do not edit `001`–`003` once they
  have shipped; people have already applied them.
- **Every new table gets both** `enable row level security` **and**
  `force row level security`, plus an explicit policy. A table without a policy is
  a table nobody can read — including you.
- Do not widen an existing policy without explaining why in the PR.
- Run `npm run validate:schema` — it parses the migrations and fails if the
  expected tables or the atomic claim predicate disappear.

## Working on the published package

`packages/preview` is `muse-coordination-hub` on npm. If your change touches it:

```bash
cd packages/preview
npm pack --dry-run   # confirm the file list and the size (~21 kB)
```

The `files` allowlist is `src/`, `README.md`, `LICENSE`. If you add a file that
must ship, add it there deliberately — do not switch to a denylist.

## Review process

- A maintainer reviews every PR. Expect questions rather than silent merges.
- CI must be green. If CI is flaky, say so in the PR rather than re-running until
  it passes.
- Squash-merge is the default, so your PR title becomes the commit subject — write
  it accordingly.

## License

By contributing you agree that your contribution is licensed under the MIT
License, the same terms as the rest of the repository. See [LICENSE](LICENSE).
