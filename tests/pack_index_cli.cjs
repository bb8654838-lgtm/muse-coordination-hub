#!/usr/bin/env node
/**
 * Guard for the Skill Pack Index and its zero-dependency inspector.
 * Counts come from catalog.json, never from hardcoded numbers.
 */
const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { dirname, join, resolve } = require("node:path");

const REPO_ROOT = resolve(__dirname, "..");
const CLI = join(REPO_ROOT, "packages/skills/bin/packs.mjs");
const catalog = JSON.parse(readFileSync(join(REPO_ROOT, "packages/skills/catalog.json"), "utf8"));

let failures = 0;
function check(label, condition, detail = "") {
  if (condition) {
    console.log(`ok   ${label}`);
  } else {
    failures += 1;
    console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

function run(args, expectStatus = 0) {
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...args], { cwd: REPO_ROOT, encoding: "utf8" });
    check(`packs ${args.join(" ")} exits ${expectStatus}`, expectStatus === 0);
    return stdout;
  } catch (error) {
    check(`packs ${args.join(" ")} exits ${expectStatus}`, error.status === expectStatus, `got ${error.status}`);
    return `${error.stdout ?? ""}`;
  }
}

const header = run(["list"]).split("\n")[0];
check(
  "list header reports catalog counts",
  header.includes(`${catalog.presets.length} presets`) && header.includes(`${catalog.skills.length} packs`),
  header,
);

const index = JSON.parse(run(["list", "--json"]));
check("json index counts match catalog", index.counts.packs === catalog.skills.length && index.counts.presets === catalog.presets.length);
check("every pack has a preset membership list", index.packs.every(pack => Array.isArray(pack.presets)));
check("every pack carries license + token estimate", index.packs.every(pack => pack.license && pack.estimated_tokens > 0));
check(
  "preset membership resolves both ways",
  index.presets.every(preset => preset.packs.every(id => index.packs.some(pack => pack.id === id))),
);

const first = catalog.skills[0];
const shown = run(["show", first.id]);
check("show prints pack id", shown.includes(first.id));
check("show prints the pack file path", shown.includes(first.path));

const presetId = catalog.presets[0].id;
check("show prints preset packs", run(["show", presetId]).includes(catalog.presets[0].skill_ids[0]));

run(["verify"]);
run(["show", "no-such-pack"], 2);
run([], 2);

console.log(`\n${failures === 0 ? "pack index guard passed" : `${failures} failure(s)`}`);
process.exit(failures === 0 ? 0 : 1);
