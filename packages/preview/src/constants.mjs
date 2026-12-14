export const PREVIEW_PACKAGE_NAME = "muse-coordination-hub";

export const DEFAULT_PORT = 4317;
export const DEFAULT_HOST = "127.0.0.1";

export const DEMO_OWNER_ID = "00000000-0000-4000-8000-000000000001";
export const DEFAULT_WORKSPACE_NAME = "Muse Preview Workspace";

/** Claim lease, in seconds. Expired leases are reaped back to PENDING. */
export const CLAIM_TTL_SECONDS = 120;

export const DEMO_AGENTS = [
  {
    display_name: "atlas",
    role: "orchestrator",
    status: "online",
  },
  {
    display_name: "scribe",
    role: "researcher",
    status: "online",
  },
  {
    display_name: "forge",
    role: "builder",
    status: "idle",
  },
];
