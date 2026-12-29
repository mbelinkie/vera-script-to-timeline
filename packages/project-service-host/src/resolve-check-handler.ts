import { ProjectAuthError, type ProjectAuthorizationService, type SuiteIdentityPort } from "@vera/project-authorization";
import { parseResolveAttempt, ResolveCheckUnavailable, type ResolveCheckPort, type ResolveCheckReceipt } from "./resolve-check.js";

const ROOT = /^\/projects\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/resolve-check$/u;
export const isResolveCheckBrowserRoute = (path: string, method: string): boolean =>
  method === "POST" && ROOT.test(path);
export const isResolveCheckApiPath = (path: string): boolean =>
  path.startsWith("/v1/") && ROOT.test(path.slice(3));

const reply = (status: number, body: unknown) => Response.json(body, { status,
  headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
const unavailable = () => reply(503, { error: "resolve_check_unavailable" });

function validatedReceipt(receipt: ResolveCheckReceipt, projectId: string, started: number): ResolveCheckReceipt {
  const { projectId: reportedProject, computer, ...attempt } = receipt;
  if (reportedProject !== projectId || typeof computer !== "string" || !computer.trim() ||
      computer.length > 255 || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(computer)) throw new ResolveCheckUnavailable();
  return { projectId, computer, ...parseResolveAttempt(JSON.stringify(attempt), started, Date.now()) };
}

/** A diagnostic, not a saved inventory report, a settings mutation or a Build. */
export function createResolveCheckHandler(auth: ProjectAuthorizationService, identity: SuiteIdentityPort,
  port?: ResolveCheckPort) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const projectId = isResolveCheckApiPath(url.pathname) ? ROOT.exec(url.pathname.slice(3))?.[1] : undefined;
    if (!projectId || request.method !== "POST") return reply(404, { error: "not_found" });
    if (url.search || request.body !== null) return reply(400, { error: "invalid_request" });
    try {
      const principal = await auth.authenticateRequest(request, identity);
      await auth.authorizeRequest(projectId, principal, "manage_settings");
      if (!port || !port.permits(projectId, principal) || request.signal.aborted) return unavailable();
      const started = Date.now();
      const receipt = await port.check(projectId, principal, request.signal);
      // Do not hold an authorization transaction across the native call; access
      // can change while Resolve answers. Reauthenticate and check again before delivery.
      const current = await auth.authenticateRequest(request, identity);
      await auth.authorizeRequest(projectId, current, "manage_settings");
      if (current.principalKind !== principal.principalKind || current.principalId !== principal.principalId ||
          !port.permits(projectId, current) || request.signal.aborted) return unavailable();
      return reply(200, validatedReceipt(receipt, projectId, started));
    } catch (error) {
      if (error instanceof ProjectAuthError) return reply(error.status, { error: error.code });
      return unavailable();
    }
  };
}
