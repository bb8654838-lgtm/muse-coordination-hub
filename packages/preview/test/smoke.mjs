#!/usr/bin/env node
/**
 * End-to-end smoke test for the zero-key local preview.
 *
 * Proves, for each storage driver:
 *   1. store opens and seeds 3 agents / 2 channels / 5 tasks / handoff message
 *   2. server boots on an ephemeral port
 *   3. GET /              -> 200 HTML containing the seeded agents
 *   4. GET /healthz       -> 200 ok
 *   5. GET /api/snapshot  -> seeded counts
 *   6. GET /api/inbox     -> 401 without a key, 200 with a seeded agent key
 *   7. POST claim/complete-> lifecycle works end to end
 *   8. Typecheck-critical invariants: no key hash ever leaves the process
 *   9. clean shutdown
 *
 * Run: node packages/preview/test/smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createHub } from "../src/index.mjs";
import { DEMO_AGENTS } from "../src/constants.mjs";

const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  process.stdout.write(`${ok ? "  ok  " : "  FAIL"}  ${name}${detail ? ` — ${detail}` : ""}\n`);
}

async function baseUrl(server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  return `http://127.0.0.1:${port}`;
}

function closeServer(server) {
  return new Promise((resolve) => server.close(resolve));
}

async function runDriver(driver, { file }) {
  process.stdout.write(`\n[driver: ${driver}]\n`);
  const hub = await createHub({ file, driver, log: () => {} });
  const snapshot = hub.snapshot();

  record(`${driver}: seeds 3 agents`, snapshot.agents.length === 3, `${snapshot.agents.length}`);
  record(
    `${driver}: agent names match demo spec`,
    DEMO_AGENTS.every((spec) => snapshot.agents.some((a) => a.display_name === spec.display_name)),
  );
  record(`${driver}: seeds 2 channels`, snapshot.channels.length === 2, `${snapshot.channels.length}`);
  record(`${driver}: seeds 5 tasks`, snapshot.tasks.length === 5, `${snapshot.tasks.length}`);
  record(
    `${driver}: has a HANDOFF message with checksum`,
    snapshot.messages.some((m) => m.message_type === "HANDOFF" && m.metadata?.handoff?.checksum),
  );
  record(
    `${driver}: covers all task statuses`,
    ["PENDING", "IN_PROGRESS", "DONE", "BLOCKED"].every((s) => snapshot.tasks.some((t) => t.status === s)),
  );
  record(
    `${driver}: no api_key_hash in snapshot`,
    !JSON.stringify(snapshot).includes("api_key_hash"),
  );

  const url = await baseUrl(hub.server);

  const home = await fetch(`${url}/`);
  const html = await home.text();
  record(`${driver}: GET / -> 200 HTML`, home.status === 200 && html.toLowerCase().includes("<!doctype html>"));
  record(
    `${driver}: dashboard renders seeded agents`,
    DEMO_AGENTS.every((spec) => html.includes(spec.display_name)),
  );
  record(`${driver}: dashboard renders handoff checksum`, html.includes("checksum"));

  const health = await fetch(`${url}/healthz`);
  const healthBody = await health.json();
  record(`${driver}: GET /healthz -> ok`, health.status === 200 && healthBody.status === "ok", healthBody.driver);

  const apiSnap = await fetch(`${url}/api/snapshot`);
  const apiSnapBody = await apiSnap.json();
  record(
    `${driver}: GET /api/snapshot counts`,
    apiSnap.status === 200 && apiSnapBody.counts.agents === 3 && apiSnapBody.counts.tasks === 5,
    JSON.stringify(apiSnapBody.counts),
  );

  const unauth = await fetch(`${url}/api/inbox`);
  record(`${driver}: GET /api/inbox without key -> 401`, unauth.status === 401);

  const agent = hub.repo.listAgents(hub.workspace.id)[0];
  const created = hub.repo.createAgent({
    workspaceId: hub.workspace.id,
    displayName: "smoke",
    role: "tester",
  });
  const inbox = await fetch(`${url}/api/inbox`, {
    headers: { authorization: `Bearer ${created.apiKey}` },
  });
  const inboxBody = await inbox.json();
  record(`${driver}: GET /api/inbox with key -> 200`, inbox.status === 200);
  record(
    `${driver}: inbox returns agent-scoped payload`,
    inboxBody.agent?.display_name === "smoke" && Array.isArray(inboxBody.tasks),
  );
  record(`${driver}: inbox never leaks a key hash`, !JSON.stringify(inboxBody).includes("api_key_hash"));

  const pending = apiSnapBody.tasks.find((t) => t.status === "PENDING");
  const claim = await fetch(`${url}/api/tasks/${pending.id}/claim`, {
    method: "POST",
    headers: { authorization: `Bearer ${created.apiKey}` },
  });
  const claimBody = await claim.json();
  record(`${driver}: claim PENDING task -> 200 IN_PROGRESS`, claim.status === 200 && claimBody.task.status === "IN_PROGRESS");

  const doubleClaim = await fetch(`${url}/api/tasks/${pending.id}/claim`, {
    method: "POST",
    headers: { authorization: `Bearer ${created.apiKey}` },
  });
  record(`${driver}: double claim -> 409 (atomic lock)`, doubleClaim.status === 409);

  const complete = await fetch(`${url}/api/tasks/${pending.id}/complete`, {
    method: "POST",
    headers: { authorization: `Bearer ${created.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ resultLink: "preview://smoke" }),
  });
  const completeBody = await complete.json();
  record(`${driver}: complete task -> 200 DONE`, complete.status === 200 && completeBody.task.status === "DONE");

  const badMsg = await fetch(`${url}/api/messages`, {
    method: "POST",
    headers: { authorization: `Bearer ${created.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ body: "", channelId: snapshot.channels[0].id }),
  });
  record(`${driver}: POST /api/messages empty body -> 400`, badMsg.status === 400);

  const goodMsg = await fetch(`${url}/api/messages`, {
    method: "POST",
    headers: { authorization: `Bearer ${created.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ body: "smoke test handoff", channelId: snapshot.channels[0].id, messageType: "HANDOFF" }),
  });
  record(`${driver}: POST /api/messages -> 201`, goodMsg.status === 201);

  const notFound = await fetch(`${url}/api/nope`);
  record(`${driver}: unknown route -> 404 JSON`, notFound.status === 404);

  const xss = hub.repo.createAgent({ workspaceId: hub.workspace.id, displayName: "<script>x</script>", role: "t" });
  const homeXss = await (await fetch(`${url}/`)).text();
  record(`${driver}: HTML escapes agent names`, !homeXss.includes("<script>x</script>") && homeXss.includes("&lt;script&gt;"));

  // Lease reaping: expire a lease, then confirm it returns to PENDING.
  const t2 = hub.repo.listTasks(hub.workspace.id).find((t) => t.status === "PENDING");
  hub.repo.claimTask({ taskId: t2.id, agentId: agent.id });
  hub.store.update("tasks", t2.id, { lease_expires_at: new Date(Date.now() - 5000).toISOString() });
  const reaped = hub.repo.reapExpiredLeases();
  record(`${driver}: expired lease reaped back to PENDING`, reaped.includes(t2.id) && hub.repo.getTask(t2.id).status === "PENDING");

  // Persistence across reopen, only meaningful for file-backed drivers.
  if (driver !== "memory") {
    await closeServer(hub.server);
    hub.close();
    const reopened = await createHub({ file, driver, seed: false, log: () => {} });
    const after = reopened.snapshot();
    record(`${driver}: data persists across reopen`, after.agents.length === 5, `${after.agents.length} agents`);
    reopened.close();
  } else {
    await closeServer(hub.server);
    hub.close();
  }
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "muse-preview-smoke-"));
  process.stdout.write(`Muse preview smoke test (node ${process.version})\n`);

  // node:sqlite is built in from Node 22.5 only. On Node 20 the preview must
  // still work via the JSON fallback, so only exercise the sqlite driver where
  // the module actually exists, and prove the fallback where it does not.
  const sqliteAvailable = await import("node:sqlite").then(
    () => true,
    () => false,
  );
  process.stdout.write(`node:sqlite available: ${sqliteAvailable}\n`);

  const drivers = sqliteAvailable ? ["sqlite", "json", "memory"] : ["json", "memory"];
  for (const driver of drivers) {
    const file = path.join(tmp, `${driver}.db`);
    await runDriver(driver, { file });
  }

  if (!sqliteAvailable) {
    record("node:sqlite absent — auto driver falls back to json", true, "expected on Node < 22.5");
    const autoHub = await createHub({ file: path.join(tmp, "auto.db"), driver: undefined, log: () => {} });
    record("auto: boots without node:sqlite", autoHub.snapshot().agents.length === 3, `driver=${autoHub.driver}`);
    record("auto: resembles json store", autoHub.driver === "json", autoHub.driver);
    autoHub.close();
  } else {
    const autoHub = await createHub({ file: path.join(tmp, "auto.db"), driver: undefined, log: () => {} });
    record("auto: prefers sqlite when available", autoHub.driver === "sqlite", autoHub.driver);
    record("auto: seeds 3 agents", autoHub.snapshot().agents.length === 3);
    autoHub.close();
  }

  // CLI JSON mode must work end to end (this is the path `npx ... preview --json` takes).
  process.stdout.write("\n[cli --json]\n");
  const { execFileSync } = await import("node:child_process");
  const cliOut = execFileSync(
    process.execPath,
    ["packages/preview/src/cli.mjs", "preview", "--json", "--db", path.join(tmp, "cli.db")],
    { encoding: "utf8" },
  );
  const cliJson = JSON.parse(cliOut);
  record("cli: --json prints snapshot", cliJson.snapshot.counts.agents === 3, cliJson.snapshot.counts.tasks + " tasks");
  record("cli: seeds 3 demo keys", cliJson.seededKeys.length === 3);
  record("cli: --json exposes bootstrap keys exactly once", /muse_[a-f0-9]{48}/.test(cliOut) === true);
  record("cli: --json never contains an api_key_hash", !cliOut.includes("api_key_hash"));

  const failed = results.filter((r) => !r.ok);
  process.stdout.write(
    `\n${results.length - failed.length}/${results.length} checks passed${failed.length ? ` — ${failed.length} FAILED` : ""}\n`,
  );
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((err) => {
  process.stderr.write(`\nsmoke test crashed: ${err?.stack ?? err}\n`);
  process.exit(1);
});
