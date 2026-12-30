/**
 * In-app "Report a problem" (#1396). A project member's description is filed as
 * an issue in a PRIVATE intake repository: reports may carry project names,
 * script text or personal details, so they never go to this public repository.
 */
import { createHash } from "node:crypto";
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
  submissionId?: string;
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
  const body = input as { submissionId?: unknown; projectId?: unknown; description?: unknown;
    context?: Record<string, unknown> } | null;
  // Measured as sent, so trailing whitespace cannot stretch the limit.
  const description = typeof body?.description === "string" ? body.description : "";
  const mode = body?.context?.mode;
  const page = contextLine(body?.context?.page, 500);
  const appVersion = contextLine(body?.context?.appVersion, 100);
  if (typeof body?.projectId !== "string" || !description.trim() || characters(description) > MAX_DESCRIPTION ||
      (mode !== "authoring" && mode !== "research") || !page || !appVersion) return null;
  const { submissionId } = body;
  if (submissionId !== undefined && (typeof submissionId !== "string" ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(submissionId))) return null;
  return { projectId: body.projectId, description, mode, page, appVersion,
    ...(submissionId !== undefined && { submissionId: submissionId.toLowerCase() }) };
}

function issueRequest(config: ProblemReportConfig, token: string, timeout: number) {
  return (suffix: string, init: RequestInit) => (config.fetch ?? fetch)(
    `https://api.github.com/repos/${config.repository || DEFAULT_REPOSITORY}/issues${suffix}`,
    { ...init,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "user-agent": "vera-problem-reports",
        "x-github-api-version": "2022-11-28",
      },
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
    },
  );
}

type IssueRequest = ReturnType<typeof issueRequest>;

async function listIssues(github: IssueRequest, page: number) {
  const response = await github(`?state=all&per_page=100&page=${page}`, { method: "GET" });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Issue listing failed");
  }
  const issues = await response.json() as { body?: unknown; pull_request?: unknown }[];
  if (!Array.isArray(issues)) throw new Error("Issue listing failed");
  return issues;
}

export function createProblemReportsReadiness(config?: ProblemReportConfig): () => Promise<boolean> {
  let probe: { expires: number; ready: Promise<boolean> } | undefined;
  return async () => {
    if (!config?.token) return false;
    const now = Date.now();
    if (!probe || now >= probe.expires) {
      // Coalesce asset loads and finish within Research's two-second status request.
      const github = issueRequest(config, config.token, 1_500);
      probe = { expires: now + 30_000, ready: listIssues(github, 1).then(() => true, () => false) };
    }
    return probe.ready;
  };
}

/** Read the repository directly, including closed issues. Search indexing can lag a new issue. */
async function alreadyFiled(github: IssueRequest, marker: string): Promise<boolean> {
  for (let page = 1; ; page += 1) {
    const issues = await listIssues(github, page);
    if (issues.some(issue => !issue.pull_request && typeof issue.body === "string" && issue.body.endsWith("\n" + marker))) return true;
    if (issues.length < 100) return false;
  }
}

/** A code fence longer than any backtick run in `text`, so nothing typed can close it. */
function fence(text: string): string {
  const longest = Math.max(0, ...Array.from(text.matchAll(/`+/gu), (run) => run[0].length));
  return "`".repeat(Math.max(3, longest + 1));
}

function title(description: string): string {
  const characters = Array.from(description.trim().split(/\r?\n/u)[0]!.trim());
  return characters.length <= MAX_TITLE ? characters.join("") : `${characters.slice(0, MAX_TITLE - 1).join("")}…`;
}

export function createProblemReportHandler(
  services: { identity: SuiteIdentityPort; authorization: ProjectAuthorizationService },
  config: ProblemReportConfig = {},
): (request: Request) => Promise<Response> {
  // Held in memory: restarting this single-process host resets the allowance.
  let recent: { actorId: string; at: number; marker: string | undefined; sent: boolean }[] = [];
  const inFlight = new Map<string, Promise<boolean>>();
  const unresolved = new Set<string>();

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

      // Scope the marker to the verified account and project. It is appended outside the
      // report's text fence so a reporter cannot impersonate another submission in their text.
      const marker = report.submissionId && `<!-- vera-report:${createHash("sha256")
        .update(JSON.stringify([principal.principalId, report.projectId.toLowerCase(), report.submissionId]))
        .digest("hex")} -->`;
      const result = (sent: boolean) => sent ? Response.json({ status: "sent" }, { status: 201 }) :
        refuse(502, "problem_report_not_sent", "Your report couldn't be sent. Try again.");
      const pending = marker ? inFlight.get(marker) : undefined;
      if (pending) return result(await pending);
      const at = (config.now ?? Date.now)();
      recent = recent.filter((entry) => at - entry.at < DAY_MS);
      const prior = marker ? recent.find((entry) => entry.marker === marker) : undefined;
      if (prior?.sent) return result(true);
      const mine = recent.filter((entry) => entry.actorId === principal.principalId && at - entry.at < HOUR_MS);
      if (!prior && mine.length >= PER_USER_PER_HOUR) {
        return refuse(429, "too_many_reports", "You've sent 5 reports in the last hour. Try again later.");
      }
      if (!prior && recent.length >= ALL_USERS_PER_DAY) {
        return refuse(429, "too_many_reports", "Today's limit for problem reports has been reached. Try again tomorrow.");
      }
      // Take the slot before the slow call so parallel requests cannot overshoot.
      const slot = prior ?? { actorId: principal.principalId, at, marker, sent: false };
      if (!prior) recent.push(slot);
      const releaseSlot = () => { recent = recent.filter((entry) => entry !== slot); };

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
        ...(marker ? ["", marker] : []),
      ].join("\n");
      const github = issueRequest(config, token, GITHUB_TIMEOUT_MS);
      const delivery = (async () => {
        if (marker) {
          const found = await alreadyFiled(github, marker).catch(() => undefined);
          if (found === true) {
            unresolved.delete(marker);
            return slot.sent = true;
          }
          // An empty list cannot tell us whether a disconnected create is still running.
          if (found === undefined || unresolved.has(marker)) {
            if (!prior) releaseSlot();
            return false;
          }
          unresolved.add(marker);
        }
        try {
          const answer = await github("", { method: "POST", body: JSON.stringify({
            title: title(report.description), body, labels: ["source:in-app-report", `mode:${report.mode}`],
          }) });
          if (answer.status === 201) {
            if (marker) unresolved.delete(marker);
            return slot.sent = true;
          }
          // GitHub refused the create before filing. A timeout or server error is ambiguous.
          if (!marker || [400, 401, 403, 404, 410, 422, 429].includes(answer.status)) {
            if (marker) unresolved.delete(marker);
            releaseSlot();
          }
        } catch {
          // No answer may mean GitHub filed it. The next try will reconcile it.
        }
        return false;
      })();
      if (marker) inFlight.set(marker, delivery);
      try {
        return result(await delivery);
      } finally {
        if (marker) inFlight.delete(marker);
      }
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
