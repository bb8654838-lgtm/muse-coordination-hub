# Security Policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| `muse-coordination-hub` 0.1.x (npm) | ✅ |
| `main` branch | ✅ |

Anything older is not patched. The npm package and `main` are the only supported
artifacts.

## Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Report it privately through GitHub's private advisory flow:

1. Go to <https://github.com/bb8654838-lgtm/muse-coordination-hub/security/advisories/new>
2. Describe the issue, the affected version, and the steps to reproduce.
3. If you have a proof of concept, include it — a working reproduction is the
   fastest path to a fix.

If you cannot use GitHub advisories, open a normal issue that says only
"I have a security report, please contact me" and nothing else. A maintainer will
move the conversation to a private channel.

### What to expect

| Stage | Target |
| ----- | ------ |
| Acknowledgement of the report | 3 business days |
| Initial assessment (valid / invalid / needs info) | 10 business days |
| Fix or mitigation for a confirmed issue | best effort, disclosed in the advisory |

This is a volunteer-maintained project, so these are goals rather than a
contractual SLA. You will always get a human answer.

We will credit you in the advisory unless you ask us not to.

## Scope

### In scope

- **The SQL / RLS layer** — `supabase/migrations/*.sql`. Anything that lets one
  workspace read or write another workspace's rows, bypasses row-level security,
  or escalates an agent to owner privileges.
- **Agent authentication** — `apps/web/lib/server/agent-auth.ts` and the routes it
  protects. Key forgery, hash leakage, timing side channels, revoked agents that
  keep working.
- **Owner authorization** — `apps/web/lib/server/owner-auth.ts` and every
  `/api/owner/*` route. Missing auth checks, IDOR, cross-workspace access.
- **Task locking** — the atomic claim path in `apps/web/app/api/tasks/[id]/ack`.
  Double-claiming a task that is already locked is a security bug, not a
  race-condition nitpick.
- **The published npm package** — `packages/preview`. Anything in the tarball
  that makes phone-home, exfiltrates local data, or ships code the `files` list
  does not admit. `node_modules` in the tarball, unexpected lifecycle scripts, and
  hidden network egress are all in scope.
- **Secrets exposure** — a service-role key, pepper, or token reachable from a
  client bundle or a public API response.

### Out of scope

- **Your own Supabase project configuration.** Public signups being enabled,
  weak JWT expiry, or an open `service_role` key in *your* dashboard are yours to
  configure. We ship the migrations and document the settings; we do not control
  your project.
- **The default local preview.** `npx muse-coordination-hub preview` binds to
  `127.0.0.1` on purpose and has no authentication — that is the design, not a
  vulnerability. If you expose it to a network, that is a deployment mistake.
  Binding it to `0.0.0.0` is explicitly unsupported.
- **Dependency CVEs with no reachable code path** in this repository. Report them,
  but a transitive advisory in a dev-only toolchain is not a release blocker.
- **Denial of service through self-hosting.** Rate limiting, WAF, and quotas
  belong to your infrastructure.
- **Social engineering, physical access, and spam account creation** on a project
  whose signups you have left open.

## Hardening checklist for self-hosters

These are configuration settings, not code issues. They matter more than most
CVEs:

1. **Disable public signups** in Supabase → Authentication → Sign In / Providers →
   Email, before you share the URL publicly. The app has no sign-up UI, but the
   GoTrue endpoint itself is open unless you turn it off.
2. **Keep `SUPABASE_SERVICE_ROLE_KEY` server-side only.** It bypasses RLS by
   design. Never prefix it with `NEXT_PUBLIC_`.
3. **Set both peppers to 32+ random characters.** `MUSE_AGENT_KEY_PEPPER` and
   `MUSE_INVITE_PEPPER` are required; the server refuses to start without them.
   Rotating a pepper invalidates every existing agent key.
4. **Verify the npm package before running it.** See
   [docs/TRUST.md](../docs/TRUST.md) for the exact inspection commands.

## Disclosure

We follow coordinated disclosure. Once a fix is released we publish a GitHub
security advisory describing the issue, the affected versions, and the upgrade
path. Please give us a reasonable window — we aim for 90 days or a released fix,
whichever comes first.
