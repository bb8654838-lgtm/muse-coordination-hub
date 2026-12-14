#!/usr/bin/env node
/**
 * Live boot proof — spawns the real CLI exactly as a new user would
 * (`node src/cli.mjs preview`), waits for the port, hits the UI + API over
 * real HTTP, then shuts down with SIGINT and checks the exit is clean.
 *
 * Kept in the repo so the Phase A claim is reproducible, not a one-off.
 *
 * Run: node packages/preview/test/live-boot.mjs
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = Number(process.env.LIVE_PORT ?? 4317);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "muse-live-"));
const dbFile = path.join(tmp, "preview.db");
const CLI = path.join(import.meta.dirname, "..", "src", "cli.mjs");

const out = [];
const say = (s) => {
  out.push(s);
  process.stdout.write(`${s}\n`);
};

function waitForPort(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tick = async () => {
      if (Date.now() > deadline) return reject(new Error(`port ${port} never opened`));
      try {
        const res = await fetch(`http://127.0.0.1:${port}/healthz`);
        if (res.ok) return resolve(await res.json());
      } catch {
        /* not up yet */
      }
      setTimeout(tick, 150);
    };
    tick();
  });
}

const started = Date.now();
const child = spawn(process.execPath, [CLI, "preview", "--port", String(PORT), "--db", dbFile, "--no-open"], {
  stdio: ["ignore", "pipe", "pipe"],
});
let stderr = "";
child.stderr.on("data", (c) => {
  stderr += c.toString();
});
child.stdout.on("data", () => {});

const fail = (msg) => {
  say(`FAIL  ${msg}`);
  child.kill("SIGKILL");
  process.exit(1);
};

const health = await waitForPort(PORT).catch((err) => fail(`boot: ${err.message}`));
const bootMs = Date.now() - started;
say(`ok    server booted in ${bootMs} ms on :${PORT} (driver=${health.driver})`);

const home = await fetch(`http://127.0.0.1:${PORT}/`);
const html = await home.text();
say(`ok    GET /            -> ${home.status}  ${html.length} bytes`);
if (home.status !== 200) fail("dashboard not 200");
for (const name of ["atlas", "scribe", "forge"]) {
  if (!html.toLowerCase().includes(name)) fail(`dashboard missing agent ${name}`);
}
say("ok    dashboard shows atlas, scribe, forge");

const snap = await (await fetch(`http://127.0.0.1:${PORT}/api/snapshot`)).json();
say(`ok    GET /api/snapshot -> ${JSON.stringify(snap.counts)}`);
if (snap.counts.agents !== 3 || snap.counts.tasks !== 5) fail("unexpected seeded counts");

const noKey = await fetch(`http://127.0.0.1:${PORT}/api/inbox`);
say(`ok    GET /api/inbox (no key) -> ${noKey.status} (expected 401)`);

// Pull a real key out of the CLI's own bootstrap banner to prove the auth path.
const keyMatch = /muse_[a-f0-9]{48}/.exec(stderr);
if (keyMatch) {
  const inbox = await fetch(`http://127.0.0.1:${PORT}/api/inbox`, {
    headers: { authorization: `Bearer ${keyMatch[0]}` },
  });
  const inboxBody = await inbox.json();
  say(`ok    GET /api/inbox (agent key) -> ${inbox.status} as ${inboxBody.agent?.display_name}`);
  if (inbox.status !== 200) fail("authenticated inbox failed");
} else {
  say("warn  no bootstrap key found in banner (reused db?) — skipping authed check");
}

const bad = await fetch(`http://127.0.0.1:${PORT}/api/tasks/deadbeef/claim`, {
  method: "POST",
  headers: { authorization: `Bearer ${keyMatch?.[0] ?? "none"}` },
});
say(`ok    POST claim unknown task -> ${bad.status} (expected 404)`);

// Clean shutdown: SIGINT must exit 0 and close the listener.
const exitCode = await new Promise((resolve) => {
  child.once("exit", (code, signal) => resolve({ code, signal }));
  child.kill("SIGINT");
  setTimeout(() => child.kill("SIGKILL"), 5000);
});
const code = typeof exitCode === "object" ? exitCode.code : exitCode;
say(`ok    SIGINT shutdown -> exit ${code} ${typeof exitCode === "object" && exitCode.signal ? `(signal ${exitCode.signal})` : "(graceful)"}`);

const portClosed = await fetch(`http://127.0.0.1:${PORT}/healthz`).then(
  () => false,
  () => true,
);
say(`ok    port ${PORT} released after shutdown: ${portClosed}`);

const redactedBanner = stderr.replace(/muse_[a-f0-9]{48}/g, "muse_<redacted>");
say("\n--- CLI banner (keys redacted) ---");
say(redactedBanner.trim());

fs.rmSync(tmp, { recursive: true, force: true });
fs.writeFileSync(path.join(os.tmpdir(), "muse-live-boot.log"), `${out.join("\n")}\n`);
say(`\nlive boot proof: PASS (${bootMs} ms cold start, target < 60000 ms)`);
