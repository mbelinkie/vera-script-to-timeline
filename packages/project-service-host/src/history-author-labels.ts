import { createHash } from "node:crypto";
import type { ProjectAuthorizationService, SuiteIdentityPort } from "@vera/project-authorization";
import type { CheckpointPage, DocumentHistoryPage, HistoryAuthorNames } from "@vera/project-documents";

export const HISTORY_FIRST_NAMES = "x-vera-history-first-names";
const pagePath = /^\/v1\/projects\/([a-f0-9-]{36})\/(history|checkpoints)$/iu;
const firstName = (name: string) => name.split(/\s+/u, 1)[0]!;
const nameKey = (name: string) => firstName(name).normalize().toLowerCase();

export async function presentHistoryAuthors(request: Request, response: Response,
  auth: ProjectAuthorizationService, identity: SuiteIdentityPort, historyAuthorNames?: HistoryAuthorNames): Promise<Response> {
  if (!response.ok || request.method !== "GET" || request.headers.get(HISTORY_FIRST_NAMES) !== "1") return response;
  const match = pagePath.exec(new URL(request.url).pathname);
  if (!match) return response;
  const projectId = match[1]!.toLowerCase();
  try {
    const page = await response.clone().json() as DocumentHistoryPage | CheckpointPage;
    if (page.projectId !== projectId) return response;
    const principal = await auth.authenticateRequest(request, identity);
    const names = await auth.withAuthorizedMutation(projectId, principal, "view_history", async db => {
      // Resolve names only inside the server. Read the active project IDs to include
      // members who have never edited the script or are absent from this page.
      const { rows } = await db.query<{ actor_id: string }>(auth.sharedCatalog
        ? "SELECT user_id AS actor_id FROM public.project_members WHERE project_id=$1"
        : "SELECT actor_id FROM vera_project_members WHERE project_id=$1 AND active=true", [projectId]);
      const actorIds = rows.map(row => row.actor_id);
      return historyAuthorNames
        ? historyAuthorNames(projectId, actorIds)
        : await auth.historyAuthorNamesInTransaction(db, projectId, actorIds);
    });
    const counts = new Map<string, number>();
    for (const name of names.values()) {
      const key = nameKey(name);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const label = (actor: string, name: string) =>
      names.get(actor) === name && counts.get(nameKey(name)) === 1 ? firstName(name) : name;
    if ("revisions" in page) {
      for (const row of page.revisions) {
        if (row.actorDisplayName) row.actorDisplayName = label(row.actorId, row.actorDisplayName);
      }
    } else {
      for (const row of page.checkpoints) {
        if (row.createdByDisplayName) row.createdByDisplayName = label(row.createdBy, row.createdByDisplayName);
        if (row.approvedByDisplayName && row.approval) {
          row.approvedByDisplayName = label(row.approval.approvedBy, row.approvedByDisplayName);
        }
      }
    }
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.append("vary", HISTORY_FIRST_NAMES);
    // All list pages share a version, including pages with no matching authors.
    // Expose no names or membership IDs beyond the projected rows.
    const authorLabelsVersion = "sha256:" + createHash("sha256")
      .update(JSON.stringify([...names].sort(([a], [b]) => a.localeCompare(b)))).digest("hex");
    return Response.json({ ...page, authorLabelsVersion }, { status: response.status, headers });
  } catch {
    // The original page was already authorized. Its full author names are safe
    // to retain if a fresh collision check cannot be completed.
    return response;
  }
}
