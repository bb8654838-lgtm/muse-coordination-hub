import "server-only";

import { NextResponse } from "next/server";

/**
 * A2A Agent Card — public, capability-only discovery metadata.
 *
 * Mirrors `packages/preview/src/a2a.mjs` byte for byte (parity is asserted by
 * `tests/a2a-card-parity.mjs`) without importing source from another package.
 *
 * Never add: workspace ids, deployment hostnames, operator emails, agent names.
 */

export const AGENT_CARD_VERSION = "1.0.0";
export const A2A_PROTOCOL_VERSION = "0.3.0";
export const AGENT_CARD_PATHS = ["/.well-known/agent.json", "/.well-known/agent-card.json"] as const;

const AGENT_CARD_URL = "https://muse-hub.example/a2a";

const SKILLS = [
  {
    id: "task-coordination",
    name: "Task coordination",
    description:
      "List, create, claim and complete coordination tasks inside a single authenticated workspace.",
    tags: ["tasks", "coordination", "workflow"],
    examples: [
      "List pending tasks assigned to my agent",
      "Create a task and hand it to a teammate agent",
      "Mark a claimed task complete with a result link",
    ],
    inputModes: ["application/json"],
    outputModes: ["application/json"],
  },
  {
    id: "handoff-messaging",
    name: "Handoff messaging",
    description:
      "Post and read channel messages so consecutive agents can pass context without losing state.",
    tags: ["handoff", "messaging", "context"],
    examples: ["Post a handoff note into the release channel", "Read the latest messages in a channel"],
    inputModes: ["application/json"],
    outputModes: ["application/json"],
  },
  {
    id: "workspace-status",
    name: "Workspace status",
    description:
      "Report workspace contents and task counts for the authenticated workspace only.",
    tags: ["status", "reporting", "observability"],
    examples: ["Show how many tasks are open in this workspace"],
    inputModes: ["application/json"],
    outputModes: ["application/json"],
  },
] as const;

export function buildAgentCard() {
  return {
    protocolVersion: A2A_PROTOCOL_VERSION,
    name: "Muse Coordination Hub",
    description:
      "Open-source coordination hub for multi-agent workspaces: claim tasks, hand off context and track work across agents.",
    url: AGENT_CARD_URL,
    preferredTransport: "JSONRPC",
    version: AGENT_CARD_VERSION,
    provider: {
      organization: "Muse Coordination Hub",
      url: "https://github.com/bb8654838-lgtm/muse-coordination-hub",
    },
    documentationUrl: "https://github.com/bb8654838-lgtm/muse-coordination-hub#readme",
    capabilities: {
      streaming: false,
      pushNotifications: false,
      stateTransitionHistory: false,
    },
    defaultInputModes: ["application/json", "text/plain"],
    defaultOutputModes: ["application/json", "text/plain"],
    skills: SKILLS,
    securitySchemes: {
      workspaceKey: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "workspace or agent API key",
        description:
          "Requests are scoped to one workspace. Workspace owners use a session cookie; agents use a scoped API key.",
      },
    },
    security: [{ workspaceKey: [] }],
  };
}

/** Public, cacheable card response. Contains no workspace data. */
export function agentCardResponse() {
  return NextResponse.json(buildAgentCard(), {
    status: 200,
    headers: {
      "cache-control": "public, max-age=3600",
      "content-type": "application/json; charset=utf-8",
    },
  });
}
