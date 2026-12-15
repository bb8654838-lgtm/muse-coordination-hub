# Skill Pack Index

The hub ships a curated pack library so an operator can give an agent a role
without hand-assembling prompts. The machine-readable index lives in
`packages/skills/catalog.json`; the pack bodies live next to it.

```
packages/skills/
  catalog.json          # the index: presets (roles) + packs, schema-versioned
  presets/<role>/       # role bundles (PRESET.md + skill_ids)
  bundles/<pack>/       # individual packs (SKILL.md)
  schemas/              # JSON Schema for the catalog
  bin/packs.mjs         # `muse-packs` inspector (zero dependencies)
  src/index.ts          # typed loader used by the web app
```

## Browse the index

From the repo root, no install step and no dependencies:

```bash
node packages/skills/bin/packs.mjs list        # presets and packs
node packages/skills/bin/packs.mjs list --json # same data as a stable JSON index
node packages/skills/bin/packs.mjs show sales-growth
node packages/skills/bin/packs.mjs verify      # catalog <-> disk parity + sha256
```

`list --json` is the index to consume from tooling: it carries preset membership
per pack, license, kind (`adapted` for third-party packs with provenance,
`original` for first-party ones) and an `estimated_tokens` figure so you can see
what a role costs in context before loading it.

`verify` recomputes the sha256 of every catalog file, checks both directions of
the catalog/disk mapping (a bundle directory that is not indexed fails, an index
entry with no file fails) and resolves preset membership. It exits non-zero on
any drift, so it is safe to run in CI and before publishing.

## Apply a pack

Three surfaces read the same catalog:

1. **Bridges / agents** — `packages/skills/src/index.ts` loads a preset by id and
   resolves its `skill_ids` to pack text. Bridges attach the resolved text to an
   agent's system prompt.
2. **Web app** — the workspace UI lists presets from the same loader; assigning a
   role to an agent stores the preset id, not a copy of the prompt.
3. **MCP clients** — the workspace MCP server exposes `muse_list_agents` with each
   agent's role, so a client can read which preset an agent runs before delegating
   work to it.

Applying a preset never mutates the pack library: packs are immutable, versioned
inputs. Editing a pack means editing `bundles/<pack>/SKILL.md`, re-running
`python3 scripts/build_skill_registry.py`, and letting `verify` and
`scripts/validate_skill_registry.py` confirm the new hash.

## Add a pack

```bash
mkdir -p packages/skills/bundles/my-pack
$EDITOR packages/skills/bundles/my-pack/SKILL.md   # frontmatter: name, description
python3 scripts/build_skill_registry.py            # regenerates catalog.json
node packages/skills/bin/packs.mjs verify          # must print OK
python3 scripts/validate_skill_registry.py         # schema + provenance gates
```

Adapted (third-party) packs additionally need their upstream entry, license file
and provenance metadata — `scripts/build_skill_registry.py` refuses to index a
pack without them, which is what keeps the license story in `docs/TRUST.md`
accurate.

## Guarantees

- The catalog is generated, never hand-edited, so hashes and counts cannot drift.
- `muse-packs` is read-only: it opens the catalog and the files it points at.
- Counts in this document are intentionally absent — run `muse-packs list` and
  read the header line for the live numbers.
