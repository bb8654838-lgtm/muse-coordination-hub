/**
 * Public entrypoint for programmatic use.
 *
 *   import { createHub } from "muse-coordination-hub";
 *   const hub = await createHub({ file: "/tmp/demo.db" });
 *   await hub.listen(4317);
 *
 * Nothing here touches the network or requires credentials.
 */
export { Repository } from "./repository.mjs";
export { seedDemo } from "./seed.mjs";
export { createPreviewServer } from "./server.mjs";
export { openStore, resolveDbPath, DEFAULT_DB_FILE } from "./store/index.mjs";
export { buildAgentCard, serializeAgentCard, AGENT_CARD_PATHS, AGENT_CARD_VERSION } from "./a2a.mjs";
export { runMcpServer, createDispatcher, handleMessage } from "./mcp/server.mjs";
export { toolDescriptors, RESOURCES } from "./mcp/tools.mjs";
export { DEFAULT_HOST, DEFAULT_PORT, DEMO_AGENTS, CLAIM_TTL_SECONDS } from "./constants.mjs";

import { Repository } from "./repository.mjs";
import { seedDemo } from "./seed.mjs";
import { createPreviewServer } from "./server.mjs";
import { openStore, resolveDbPath } from "./store/index.mjs";

/**
 * @param {{file?: string, driver?: string, seed?: boolean, log?: (m: string) => void}} [options]
 */
export async function createHub({ file, driver, seed = true, log = () => {} } = {}) {
  const store = await openStore({ file: resolveDbPath(file), driver, log });
  const repo = new Repository(store);
  if (seed && repo.isEmpty()) seedDemo(repo);
  const workspace = repo.getOrCreateWorkspace();

  return {
    repo,
    store,
    workspace,
    driver: store.driver,
    server: createPreviewServer({ repo, driver: store.driver, log }),
    snapshot: () => repo.snapshot(workspace.id),
    close: () => store.close(),
  };
}
