/**
 * In-app "Report a problem" (#1396). A project member's description is filed as
 * an issue in a PRIVATE intake repository: reports may carry project names,
 * script text or personal details, so they never go to this public repository.
 */
import { ProjectAuthError, type ProjectAuthorizationService, type SuiteIdentityPort } from "@vera/project-authorization";

/** What the app's own browser calls; the gateways forward it to the API path with the user's credentials. */
export const PROBLEM_REPORT_BROWSER_PATH = "/api/problem-reports";
export const PROBLEM_REPORT_API_PATH = "/v1/problem-reports";

const DEFAULT_REPOSITORY = "mbelinkie/vera-intake";
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const PER_USER_PER_HOUR = 5;
const ALL_USERS_PER_DAY = 50;
const MAX_DESCRIPTION = 5_000;
const MAX_TITLE = 80;
const GITHUB_TIMEOUT_MS = 10_000;

export interface ProblemReportConfig {
  /** Fine-grained GitHub token that can only write issues in the intake repository. */
  token?: string;
  /** `owner/name` of the private intake repository. */
  repository?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

interface ProblemReport {
  projectId: string;
  description: string;
  mode: "authoring" | "research";
  page: string;
  appVersion: string;
}

function refuse(status: number, error: string, message: string): Response {
  return Response.json({ error, message }, { status });
}

/** Characters as the user sees them counted; `.length` would count an emoji as two. */
function characters(value: string): number {
  return Array.from(value).length;
}

/** One line of client-supplied context, so it cannot break out of the issue's context block. */
function contextLine(value: unknown, max: number): string | null {
  if (typeof value !== "string" || characters(value) > max) return null;
  return value.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").trim() || null;
}

/** Reads only the fields a client may set; anything else, such as a role, is ignored. */
function parseReport(input: unknown): ProblemReport | null {
  const body = input as { projectId?: unknown; description?: unknown; context?: Record<string, unknown> } | null;
  // Measured as sent, so trailing whitespace cannot stretch the limit.
  const typed = typeof body?.description === "string" ? body.description : "";
  const description = typed.trim();
  const mode = body?.context?.mode;
  const page = contextLine(body?.context?.page, 500);
  const appVersion = contextLine(body?.context?.appVersion, 100);
  if (typeof body?.projectId !== "string" || !description || characters(typed) > MAX_DESCRIPTION ||
      (mode !== "authoring" && mode !== "research") || !page || !appVersion) return null;
  return { projectId: body.projectId, description, mode, page, appVersion };
}

/** A code fence longer than any backtick run in `text`, so nothing typed can close it. */
function fence(text: string): string {
  const longest = Math.max(0, ...Array.from(text.matchAll(/`+/gu), (run) => run[0].length));
  return "`".repeat(Math.max(3, longest + 1));
}

function title(description: string): string {
  const characters = Array.from(description.split(/\r?\n/u)[0]!.trim());
  return characters.length <= MAX_TITLE ? characters.join("") : `${characters.slice(0, MAX_TITLE - 1).join("")}…`;
}

export function createProblemReportHandler(
  services: { identity: SuiteIdentityPort; authorization: ProjectAuthorizationService },
  config: ProblemReportConfig = {},
): (request: Request) => Promise<Response> {
  // Held in memory: restarting this single-process host resets the allowance.
  let recent: { actorId: string; at: number }[] = [];

  return async (request) => {
    if (request.method !== "POST") return refuse(404, "not_found", "Not found.");
    try {
      const principal = await services.authorization.authenticateRequest(request, services.identity);
      const report = parseReport(await request.json().catch(() => null));
      if (!report) return refuse(400, "invalid_request", "Describe the problem in 1 to 5,000 characters.");
      // The client only names the project; membership and role come from the database.
      const access = await services.authorization.authorizeRequest(report.projectId, principal, "view_document");
      const { token } = config;
      if (!token) {
        return refuse(503, "problem_reports_unavailable", "Problem reports aren't set up on this server.");
      }

      const at = (config.now ?? Date.now)();
      recent = recent.filter((entry) => at - entry.at < DAY_MS);
      const mine = recent.filter((entry) => entry.actorId === principal.principalId && at - entry.at < HOUR_MS);
      if (mine.length >= PER_USER_PER_HOUR) {
        return refuse(429, "too_many_reports", "You've sent 5 reports in the last hour. Try again later.");
      }
      if (recent.length >= ALL_USERS_PER_DAY) {
        return refuse(429, "too_many_reports", "Today's limit for problem reports has been reached. Try again tomorrow.");
      }
      // Take the slot before the slow call so parallel requests cannot overshoot.
      const slot = { actorId: principal.principalId, at };
      recent.push(slot);

      // Fenced, the description is filed exactly as typed, and typed HTML or Markdown
      // (such as an unclosed comment or fence) cannot hide the context block below.
      const descriptionFence = fence(report.description);
      const body = [
        `${descriptionFence}text`,
        report.description,
        descriptionFence,
        "",
        "---",
        "```text",
        `mode: ${report.mode}`,
        `page: ${report.page}`,
        `app version: ${report.appVersion}`,
        `role: ${access.role}`,
        `project ID: ${report.projectId}`,
        `reporter account ID: ${principal.principalId}`,
        "```",
      ].join("\n");
      const answer = await (config.fetch ?? fetch)(
        `https://api.github.com/repos/${config.repository || DEFAULT_REPOSITORY}/issues`,
        {
          method: "POST",
          headers: {
            accept: "application/vnd.github+json",
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            "user-agent": "vera-problem-reports",
            "x-github-api-version": "2022-11-28",
          },
          body: JSON.stringify({
            title: title(report.description),
            body,
            labels: ["source:in-app-report", `mode:${report.mode}`],
          }),
          redirect: "error",
          signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
        },
      ).catch(() => null);
      if (answer?.status !== 201) {
        // A refusal means nothing was filed, so it doesn't count. With no answer, it may have been.
        if (answer) recent = recent.filter((entry) => entry !== slot);
        return refuse(502, "problem_report_not_sent", "Your report couldn't be sent. Try again.");
      }
      return Response.json({ status: "sent" }, { status: 201 });
    } catch (error) {
      if (error instanceof ProjectAuthError) return Response.json({ error: error.code }, { status: error.status });
      return refuse(503, "problem_reports_unavailable", "Your report couldn't be sent. Try again.");
    }
  };
}

/**
 * Host startup's reading of the intake settings. The token is removed from `env` so
 * child processes, such as the media worker, never inherit it.
 */
export function problemReportsFromEnvironment(env: NodeJS.ProcessEnv): ProblemReportConfig {
  const config: ProblemReportConfig = {
    ...(env.VERA_INTAKE_GITHUB_TOKEN && { token: env.VERA_INTAKE_GITHUB_TOKEN }),
    ...(env.VERA_INTAKE_REPOSITORY && { repository: env.VERA_INTAKE_REPOSITORY }),
  };
  delete env.VERA_INTAKE_GITHUB_TOKEN;
  return config;
}
