#!/usr/bin/env node
/**
 * muse-packs — zero-dependency inspector for the Skill Pack Index.
 *
 * The index is packages/skills/catalog.json (machine-readable, schema-validated
 * by scripts/validate_skill_registry.py). This helper only reads that file and
 * the pack files it points at: it never writes, never fetches, never installs.
 *
 *   muse-packs list            # presets (roles) and packs
 *   muse-packs list --json     # same data as a JSON index
 *   muse-packs show <id>       # one pack or preset in detail
 *   muse-packs verify          # catalog <-> disk parity + sha256 check
 *
 * Exit codes: 0 ok, 1 verification failed, 2 usage error.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Piped output (e.g. `muse-packs list | head`) must not crash the CLI.
process.stdout.on("error", error => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CATALOG_PATH = join(ROOT, "catalog.json");

function fail(message) {
  process.stderr.write(`muse-packs: ${message}\n`);
  process.exit(2);
}

function loadCatalog() {
  if (!existsSync(CATALOG_PATH)) fail(`catalog not found: ${CATALOG_PATH}`);
  try {
    return JSON.parse(readFileSync(CATALOG_PATH, "utf8"));
  } catch (error) {
    fail(`catalog.json is not valid JSON: ${error.message}`);
  }
}

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function packsByPreset(catalog) {
  const map = new Map();
  for (const preset of catalog.presets) {
    for (const id of preset.skill_ids) {
      map.set(id, [...(map.get(id) ?? []), preset.id]);
    }
  }
  return map;
}

function listCommand(catalog, asJson) {
  const membership = packsByPreset(catalog);
  if (asJson) {
    const index = {
      schema_version: catalog.schema_version,
      counts: { presets: catalog.presets.length, packs: catalog.skills.length },
      presets: catalog.presets.map(p => ({
        id: p.id,
        name: p.name,
        description: p.description,
        version: p.version,
        path: p.path,
        packs: p.skill_ids,
      })),
      packs: catalog.skills.map(s => ({
        id: s.id,
        name: s.name,
        description: s.description,
        version: s.version,
        kind: s.kind,
        license: s.license,
        path: s.path,
        estimated_tokens: s.estimated_tokens,
        permission_hints: s.permission_hints ?? [],
        presets: membership.get(s.id) ?? [],
      })),
    };
    process.stdout.write(`${JSON.stringify(index, null, 2)}\n`);
    return;
  }

  process.stdout.write(`${catalog.presets.length} presets (roles), ${catalog.skills.length} packs\n\n`);
  for (const preset of catalog.presets) {
    process.stdout.write(`  ${preset.id.padEnd(24)} ${preset.skill_ids.length} packs — ${preset.name}\n`);
  }
  process.stdout.write("\n");
  for (const skill of catalog.skills) {
    const presets = membership.get(skill.id) ?? [];
    process.stdout.write(
      `  ${skill.id.padEnd(34)} ${String(skill.estimated_tokens).padStart(5)} tokens  ${presets.join(",") || "-"}\n`,
    );
  }
  process.stdout.write(`\n${readdirSync(join(ROOT, "bundles")).length} bundle directories on disk\n`);
}

function showCommand(catalog, id) {
  const membership = packsByPreset(catalog);
  const preset = catalog.presets.find(p => p.id === id);
  const skill = catalog.skills.find(s => s.id === id);
  if (!preset && !skill) fail(`unknown pack or preset: ${id}`);

  const path = join(ROOT, preset ? preset.path : skill.path);
  const lines = [];
  if (preset) {
    lines.push(`preset  ${preset.id} — ${preset.name} (v${preset.version})`, `${preset.description}`, "");
    lines.push(`packs   ${preset.skill_ids.join(", ")}`);
  }
  if (skill) {
    lines.push(
      `pack    ${skill.id} — ${skill.name} (v${skill.version})`,
      `${skill.description}`,
      "",
      `kind    ${skill.kind}`,
      `license ${skill.license}`,
      `tokens  ${skill.estimated_tokens}`,
      `presets ${(membership.get(skill.id) ?? []).join(", ") || "-"}`,
      `hints   ${(skill.permission_hints ?? []).join(", ") || "-"}`,
    );
  }
  lines.push(`file    ${preset ? preset.path : skill.path}`);
  if (existsSync(path)) {
    const head = readFileSync(path, "utf8").split("\n").slice(0, 12).join("\n");
    lines.push("", "--- SKILL.md (first 12 lines) ---", head);
  } else {
    lines.push("", `WARNING: file missing on disk: ${path}`);
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}

function verifyCommand(catalog) {
  const problems = [];
  const seen = new Set();
  for (const skill of catalog.skills) {
    if (seen.has(skill.id)) problems.push(`duplicate pack id: ${skill.id}`);
    seen.add(skill.id);
    const path = join(ROOT, skill.path);
    if (!existsSync(path)) {
      problems.push(`missing file for ${skill.id}: ${skill.path}`);
      continue;
    }
    const actual = sha256(path);
    if (actual !== skill.sha256) problems.push(`sha256 mismatch for ${skill.id}`);
  }

  for (const preset of catalog.presets) {
    const path = join(ROOT, preset.path);
    if (!existsSync(path)) problems.push(`missing file for preset ${preset.id}: ${preset.path}`);
    for (const id of [...preset.skill_ids, ...(preset.optional_skill_ids ?? [])]) {
      if (!seen.has(id)) problems.push(`preset ${preset.id} references unknown pack: ${id}`);
    }
  }

  const diskBundles = readdirSync(join(ROOT, "bundles"), { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name);
  for (const dir of diskBundles) {
    if (!seen.has(dir)) problems.push(`bundle directory not in catalog: ${dir}`);
  }
  const diskPresets = readdirSync(join(ROOT, "presets"), { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name);
  for (const dir of diskPresets) {
    if (!catalog.presets.some(preset => preset.id === dir)) problems.push(`preset directory not in catalog: ${dir}`);
  }

  if (problems.length) {
    for (const problem of problems) process.stdout.write(`FAIL ${problem}\n`);
    process.stdout.write(`${problems.length} problem(s)\n`);
    process.exit(1);
  }
  process.stdout.write(
    `OK ${catalog.skills.length} packs / ${catalog.presets.length} presets verified (sha256 + disk parity)\n`,
  );
}

const [command, ...args] = process.argv.slice(2);
const catalog = loadCatalog();

if (command === "list") {
  listCommand(catalog, args.includes("--json"));
} else if (command === "show") {
  if (!args[0]) fail("show requires a pack or preset id");
  showCommand(catalog, args[0]);
} else if (command === "verify") {
  verifyCommand(catalog);
} else {
  process.stderr.write(
    "usage: muse-packs <list [--json] | show <id> | verify>\n" +
      "  list    presets and packs from packages/skills/catalog.json\n" +
      "  show    detail plus the first lines of a pack's SKILL.md\n" +
      "  verify  catalog <-> disk parity and sha256 check\n",
  );
  process.exit(2);
}
