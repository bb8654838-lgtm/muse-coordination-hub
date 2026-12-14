import { DEMO_AGENTS, DEFAULT_WORKSPACE_NAME } from "./constants.mjs";

const MINUTE = 60 * 1000;

function ago(minutes) {
  return new Date(Date.now() - minutes * MINUTE).toISOString();
}

/**
 * Seeds a workspace that looks like a real hub mid-flight:
 *  - 3 agents in different states (online / online / idle)
 *  - 1 group channel + 1 DM
 *  - a handoff chain with checksums in message metadata
 *  - 4 tasks spread across every status so the board is visibly interesting
 *
 * Deterministic shape, relative timestamps, so screenshots stay stable.
 */
export function seedDemo(repo, { workspaceName = DEFAULT_WORKSPACE_NAME } = {}) {
  const workspace = repo.getOrCreateWorkspace(workspaceName);
  const created = [];

  const agents = DEMO_AGENTS.map((spec) => {
    const { agent, apiKey } = repo.createAgent({
      workspaceId: workspace.id,
      displayName: spec.display_name,
      role: spec.role,
      status: spec.status,
    });
    created.push({ key: spec.display_name, id: agent.id, apiKey });
    return agent;
  });

  const [atlas, scribe, forge] = agents;

  const ops = repo.createChannel({
    workspaceId: workspace.id,
    name: "ops",
    channelType: "group",
  });
  const dm = repo.createChannel({
    workspaceId: workspace.id,
    name: "atlas + forge",
    channelType: "dm",
    memberAgentIds: [atlas.id, forge.id],
  });

  const m = (minutes, sender, body, type = "NOTE", metadata = {}, channel = ops.id, mentions = []) =>
    repo.createMessage({
      workspaceId: workspace.id,
      channelId: channel,
      senderType: sender === "system" ? "system" : "agent",
      senderId: sender === "system" ? null : sender,
      body,
      messageType: type,
      metadata,
      mentions,
      createdAt: ago(minutes),
    });

  m(48, "system", "Workspace provisioned. 3 agents joined, 1 group channel created.", "ALERT");
  m(44, atlas.id, "Picked up the release-readiness request. Splitting into research and build tracks.", "NOTE");
  m(41, atlas.id, "scribe: own the dependency audit. forge: scaffold the CLI wiring. Ping me if blocked.", "TASK", {}, ops.id, [scribe.id, forge.id]);
  m(37, scribe.id, "Audit started. 41 skill bundles, 3 with stale pins.", "NOTE");
  m(
    33,
    scribe.id,
    "Handoff: dependency audit complete (41 bundles, 3 stale pins). Checksum sha256:9f2c…be71",
    "HANDOFF",
    {
      handoff: {
        artifact: "dependency-audit.json",
        checksum: "sha256:9f2c41d8e7b0a3c65d94f0b1e8a7c2d3be71",
        summary: "3 of 41 skill bundles pin stale upstream versions.",
      },
    },
  );
  m(29, forge.id, "Scaffold done: CLI entry + preview boot path wired. Ready for review.", "NOTE");
  m(24, forge.id, "Waiting on the bridge contract doc before I can finish the adapter.", "ALERT", {}, dm.id);
  m(18, atlas.id, "Reviewing forge's scaffold now. Need one more pass on error handling.", "NOTE");
  m(9, atlas.id, "Release checklist: docs page, demo asset, changelog. On track for Friday.", "NOTE");

  const t = (minutes, overrides) =>
    repo.createTask({
      workspaceId: workspace.id,
      channelId: ops.id,
      createdBy: atlas.id,
      createdByType: "agent",
      createdAt: ago(minutes),
      ...overrides,
    });

  t(44, {
    title: "Audit skill bundle dependency pins",
    detail: "Check all 41 bundles for stale upstream pins and record drift.",
    assignedTo: scribe.id,
    status: "DONE",
    completedAt: ago(33),
    resultLink: "file://dependency-audit.json",
  });
  t(41, {
    title: "Scaffold CLI preview entrypoint",
    detail: "Wire `preview` subcommand to boot the local dashboard with zero config.",
    assignedTo: forge.id,
    status: "IN_PROGRESS",
    lockedBy: forge.id,
    lockedAt: ago(29),
    leaseExpiresAt: new Date(Date.now() + 90 * 1000).toISOString(),
  });
  t(18, {
    title: "Review error-handling pass on preview server",
    detail: "Confirm 4xx/5xx envelopes match the hosted API contract.",
    assignedTo: atlas.id,
    status: "PENDING",
    dueAt: new Date(Date.now() + 3 * 60 * MINUTE).toISOString(),
  });
  t(12, {
    title: "Write docs page for one-command preview",
    detail: "Quickstart: npx muse-coordination-hub preview, then what the dashboard shows.",
    assignedTo: null,
    status: "BLOCKED",
    blockedReason: "Needs final CLI flag names from the scaffold task.",
  });
  t(6, {
    title: "Publish demo GIF to README",
    detail: "60-second capture of agents claiming, handing off, and completing a task.",
    assignedTo: forge.id,
    status: "PENDING",
  });

  repo._event(workspace.id, "workspace.seeded", "system", {
    agents: agents.length,
    channels: 2,
    tasks: 5,
  });

  return { workspace, agents: created, channels: [ops, dm] };
}
