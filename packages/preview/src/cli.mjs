#!/usr/bin/env node
import { DEFAULT_HOST, DEFAULT_PORT, DEMO_AGENTS } from "./constants.mjs";
import { Repository } from "./repository.mjs";
import { seedDemo } from "./seed.mjs";
import { createPreviewServer } from "./server.mjs";
import { runMcpServer } from "./mcp/server.mjs";
import { openStore, resolveDbPath } from "./store/index.mjs";

const USAGE = `
muse-coordination-hub — local preview

  npx muse-coordination-hub preview [options]
  npx muse-coordination-hub mcp [--db <path>] [--reset]

Commands
  preview          Serve the local dashboard + HTTP API (default)
  mcp              Serve MCP over stdio (JSON-RPC 2.0, newline-delimited)

Options
  --port <n>       Port to listen on (default ${DEFAULT_PORT})
  --host <addr>    Bind address (default ${DEFAULT_HOST})
  --db <path>      Database file (default ~/.muse/preview.db)
  --reset          Re-seed the demo workspace from scratch
  --json           Print the seeded snapshot and exit (for scripting/CI)
  --no-open        Do not print the browser hint
  -h, --help       Show this help

MCP
  \`mcp\` speaks MCP on stdout and logs on stderr, so it can be wired straight
  into an MCP client config. Tools operate on the same local store as preview.

Environment
  MUSE_PREVIEW_PORT, MUSE_PREVIEW_HOST, MUSE_PREVIEW_DB
  MUSE_PREVIEW_DRIVER=sqlite|json|memory   force a storage driver

Everything is local: no Supabase, no Docker, no API keys, no telemetry.
`.trim();

function parseArgs(argv) {
  const options = {
    command: argv[0] && !argv[0].startsWith("-") ? argv[0] : "preview",
    port: null,
    host: null,
    db: null,
    reset: false,
    json: false,
    open: true,
    help: false,
  };
  const rest = options.command === "preview" && argv[0] !== "preview" ? argv : argv.slice(1);
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--port") options.port = Number.parseInt(rest[++i] ?? "", 10);
    else if (arg.startsWith("--port=")) options.port = Number.parseInt(arg.split("=")[1], 10);
    else if (arg === "--host") options.host = rest[++i];
    else if (arg.startsWith("--host=")) options.host = arg.split("=")[1];
    else if (arg === "--db") options.db = rest[++i];
    else if (arg.startsWith("--db=")) options.db = arg.split("=")[1];
    else if (arg === "--reset") options.reset = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "--no-open") options.open = false;
    else if (arg === "-h" || arg === "--help") options.help = true;
  }
  return options;
}

const log = (msg) => process.stderr.write(`[muse] ${msg}\n`);

function banner({ url, driver, db, storageLabel, agents, openHint = true }) {
  const line = "─".repeat(58);
  return [
    "",
    line,
    "  Muse Coordination Hub — local preview",
    line,
    `  dashboard   ${url}`,
    `  storage     ${storageLabel}`,
    `  seeded      ${agents.length} agents · 5 tasks · 2 channels`,
    "",
    `  agents      ${agents.map((a) => `${a.key} (${a.apiKey.slice(0, 9)}…)`).join(", ")}`,
    "",
    "  Try an agent-authed call:",
    `  curl -s ${url}api/inbox -H "authorization: Bearer ${agents[0].apiKey}"`,
    "",
    openHint ? "  Ctrl+C to stop. No cloud, no keys, no telemetry." : "  No cloud, no keys, no telemetry.",
    line,
    "",
  ].join("\n");
}

async function main() {
  const options = parseArgs(process.argv.slice(2));

  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }

  if (options.command === "mcp") {
    const mcpFile = resolveDbPath(options.db);
    const mcpStore = await openStore({ file: mcpFile, log });
    const mcpRepo = new Repository(mcpStore);

    if (options.reset) {
      mcpRepo.reset();
      log("workspace reset");
    }
    if (mcpRepo.isEmpty()) {
      const seeded = seedDemo(mcpRepo);
      log(`seeded demo workspace with ${seeded.agents.length} agents`);
    }

    const mcpWorkspace = mcpRepo.getOrCreateWorkspace();
    log(
      `mcp: ${mcpStore.driver} ${mcpStore.file ?? mcpFile} · workspace ${mcpWorkspace.id} · transport stdio`,
    );

    await runMcpServer({
      repo: mcpRepo,
      ctx: { actor: "preview-owner", driver: mcpStore.driver, dbPath: mcpStore.file ?? mcpFile },
      stderr: process.stderr,
    });

    mcpStore.close();
    return 0;
  }

  if (options.command !== "preview") {
    log(`unknown command "${options.command}"`);
    process.stdout.write(`${USAGE}\n`);
    return 1;
  }

  const port = options.port ?? (Number.parseInt(process.env.MUSE_PREVIEW_PORT ?? "", 10) || DEFAULT_PORT);
  const host = options.host ?? process.env.MUSE_PREVIEW_HOST ?? DEFAULT_HOST;
  const dbFile = resolveDbPath(options.db);

  const store = await openStore({ file: dbFile, log });
  const repo = new Repository(store);

  if (options.reset) {
    repo.reset();
    log("workspace reset");
  }

  let seeded = null;
  if (repo.isEmpty()) {
    seeded = seedDemo(repo);
    log(`seeded demo workspace with ${seeded.agents.length} agents`);
  } else {
    log("existing workspace found — reusing (use --reset to re-seed)");
  }

  if (options.json) {
    const snapshot = repo.snapshot(repo.getOrCreateWorkspace().id);
    process.stdout.write(`${JSON.stringify({ driver: store.driver, seededKeys: seeded?.agents ?? [], snapshot }, null, 2)}\n`);
    store.close();
    return 0;
  }

  const server = createPreviewServer({ repo, driver: store.driver, log });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });

  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  const url = `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${actualPort}/`;

  // Keys are only available on first seed; on reuse show the preview instead.
  const agents =
    seeded?.agents ??
    repo.listAgents(repo.getOrCreateWorkspace().id).map((a) => ({
      key: a.display_name,
      apiKey: a.api_key_preview ?? "muse_…",
    }));

  // Show the file the driver actually writes, not the .db path we were handed.
  const storageFile = store.file ?? dbFile;
  const storageLabel = storageFile === ":memory:" ? `${store.driver}  in-memory (resets on exit)` : `${store.driver}  ${storageFile}`;

  process.stderr.write(`${banner({ url, driver: store.driver, db: dbFile, storageLabel, agents, openHint: options.open })}\n`);

  const shutdown = (signal) => {
    log(`${signal} received — shutting down`);
    server.close(() => {
      store.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  return null; // keep process alive
}

main()
  .then((code) => {
    if (typeof code === "number") process.exit(code);
  })
  .catch((err) => {
    log(`failed to start: ${err?.message ?? err}`);
    process.exit(1);
  });

export { DEMO_AGENTS };
