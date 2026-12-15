#!/usr/bin/env node
/**
 * Live probe for the hosted MCP endpoint. Skips unless MCP_BASE_URL is set:
 *   MCP_BASE_URL=http://127.0.0.1:3111 node tests/mcp_http_probe.mjs
 *
 * Asserts the security posture we ship: unauthenticated calls are rejected with
 * 401 and no workspace data, GET is method-not-allowed, and the A2A card is
 * public and free of private fields.
 */
const BASE = process.env.MCP_BASE_URL;
if (!BASE) {
  console.log("skip mcp_http_probe (set MCP_BASE_URL to run)");
  process.exit(0);
}

const workspaceId = process.env.MCP_WORKSPACE_ID ?? "00000000-0000-4000-8000-000000000000";
let failures = 0;
function check(label, condition, detail = "") {
  if (condition) console.log(`ok   ${label}`);
  else {
    failures += 1;
    console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

async function main() {
  const url = `${BASE}/api/mcp?workspace_id=${workspaceId}`;

  const unauth = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  const unauthBody = await unauth.text();
  check("unauthenticated POST is 401", unauth.status === 401, `status ${unauth.status}`);
  check("401 body carries no workspace data", !/agents|tasks|channels/i.test(unauthBody), unauthBody.slice(0, 120));

  const get = await fetch(url, { method: "GET" });
  check("GET is 405", get.status === 405, `status ${get.status}`);
  check("GET advertises Allow header", (get.headers.get("allow") ?? "").includes("POST"));

  const badBody = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{not json",
  });
  check("malformed body is rejected without 500", badBody.status === 400 || badBody.status === 401, `status ${badBody.status}`);

  for (const path of ["/.well-known/agent.json", "/.well-known/agent-card.json"]) {
    const response = await fetch(`${BASE}${path}`);
    const text = await response.text();
    check(`${path} is 200`, response.status === 200, `status ${response.status}`);
    let card = null;
    try {
      card = JSON.parse(text);
    } catch {}
    check(`${path} returns valid JSON`, Boolean(card));
    if (card) {
      check(`${path} declares protocolVersion`, typeof card.protocolVersion === "string");
      check(`${path} has no private identifiers`, !/api_key|apiKey|@|muse-coordination-hub\.vercel\.app/i.test(text));
    }
  }

  console.log(`\n${failures === 0 ? "live MCP probe passed" : `${failures} failure(s)`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(error => {
  console.log(`FAIL probe crashed: ${error.message}`);
  process.exit(1);
});
