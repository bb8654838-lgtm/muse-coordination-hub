## What does this PR change?

<!-- One or two sentences. What is different after this merges? -->

## Why?

<!-- The problem. Link the issue if there is one: Closes #123 -->

## How was it verified?

<!-- Paste the commands you ran and their real output. "Tests pass" is not evidence. -->

```bash
# e.g.
npm test
node packages/preview/test/smoke.mjs
npm run build
```

## Type of change

- [ ] Bug fix (behavior changes, existing tests still pass)
- [ ] New feature (new behavior, tests added)
- [ ] Refactor / cleanup (no behavior change)
- [ ] Documentation only
- [ ] CI / repository automation

## Checklist

- [ ] Branched from `main`, targeting `main`
- [ ] Tests added or updated for behavior changes
- [ ] `npm test` passes locally
- [ ] `npm run build` passes locally (with dummy env values, no secrets)
- [ ] No secrets, tokens, or personal data added — no `.env*`, no real URLs, no screenshots of live instances
- [ ] If this touches `packages/preview`: still zero `dependencies`, zero `devDependencies`, and **no** `preinstall` / `postinstall` / `prepare` scripts
- [ ] If this adds a migration: it is a **new** file, and new tables have both `enable` and `force` row level security plus an explicit policy
- [ ] Diff is limited to the stated change — no drive-by reformatting or unrelated dependency bumps

## Security impact

<!-- Does this touch auth, RLS, task locking, or the published package's file list? Say so. -->

- [ ] This PR does not change the security boundary
- [ ] This PR changes auth / RLS / task locking / package contents — explained above
