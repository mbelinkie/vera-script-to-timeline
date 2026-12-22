import type { AgentCredentialInput, ProjectAgentAuthenticationService } from "./agent-auth.js";

type Delivery = (enqueue: () => void) => Promise<void>;
const deliveries = new WeakMap<Response, Delivery>();

export function guardedAgentResponse(response: Response, agents: ProjectAgentAuthenticationService,
  credential: AgentCredentialInput): Response {
  deliveries.set(response, enqueue => agents.deliver(credential, enqueue));
  return response;
}

/** Internal host-only capability; cannot be manufactured by response headers. */
export function agentResponseDelivery(response: Response): Delivery | undefined {
  return deliveries.get(response);
}
