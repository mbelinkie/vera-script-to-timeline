import type { AgentCredentialInput, ProjectAgentAuthenticationService } from "./agent-auth.js";

type Delivery = (enqueue: () => void) => Promise<void>;
const deliveries = new WeakMap<Response, Delivery>();

export function guardedAgentResponse(response: Response, agents: ProjectAgentAuthenticationService,
  credential: AgentCredentialInput): Response {
  return guardResponseDelivery(response, enqueue => agents.deliver(credential, enqueue));
}

export function guardResponseDelivery(response: Response, deliver: Delivery): Response {
  deliveries.set(response, deliver);
  return response;
}

/** Internal host-only capability; cannot be manufactured by response headers. */
export function agentResponseDelivery(response: Response): Delivery | undefined {
  return deliveries.get(response);
}
