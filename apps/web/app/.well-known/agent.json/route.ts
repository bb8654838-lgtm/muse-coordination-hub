import { agentCardResponse } from "@/lib/a2a-card";

export const dynamic = "force-static";
export const revalidate = 3600;

export function GET() {
  return agentCardResponse();
}
