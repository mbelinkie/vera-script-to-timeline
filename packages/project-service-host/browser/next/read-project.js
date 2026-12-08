import { matchingCommentView } from "./z22-data.js";

const projectIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const digestPattern = /^sha256:[0-9a-f]{64}$/u;

/** Existing account session or local enrollment; never create a lease or write a document. */
export async function readProject(projectId, sessionProof, request = fetch, { includeHeaderContext = false, includeCommentContext = false, includeCommentPanel = false, includeLibraryFootage = false, includeLibraryStatus = false, includePictureHeaders = false } = {}) {
  if (typeof projectId !== "string" || !projectIdPattern.test(projectId)) {
    throw new Error("Invalid project link.");
  }
  const headers = { "X-VERA-Authoring": "1" };
  const get = (path) => request(path, {
    method: "GET", headers: { ...headers }, credentials: "same-origin", cache: "no-store",
    redirect: "error", signal: AbortSignal.timeout(12_000),
  });
  const account = await get("/authoring/account");
  const identity = await account.json();
  if (account.status === 404 && identity?.mode === "local") {
    if (typeof sessionProof !== "string" || !/^[0-9a-f]{64}$/u.test(sessionProof)) {
      throw new Error("Open the project in an enrolled browser.");
    }
    headers["X-VERA-Session"] = sessionProof;
  } else if (account.ok && identity?.mode === "account" &&
      typeof identity.csrfToken === "string" && identity.csrfToken.length > 0) {
    headers["X-VERA-CSRF"] = identity.csrfToken;
  } else {
    throw new Error("Project access unavailable.");
  }
  const path = `/authoring/projects/${projectId}`;
  const [metadata, saved] = await Promise.all([get(path), get(path + "/document")]);
  if (!metadata.ok || !saved.ok) throw new Error("Project access unavailable.");
  const [{ project }, head] = await Promise.all([metadata.json(), saved.json()]);
  const document = head?.document;
  if (project?.projectId !== projectId || typeof project.title !== "string" ||
      head?.projectId !== projectId || document?.projectId !== projectId ||
      !Number.isSafeInteger(head.revision) || head.revision < 0 ||
      typeof head.digest !== "string" || !digestPattern.test(head.digest) ||
      document.schemaVersion !== "script-document/v2" ||
      !Array.isArray(document.activeDraft?.blocks) || !Array.isArray(document.activeDraft?.supportingItems)) {
    throw new Error("Invalid saved project.");
  }
  const result = { project, head };
  // Card pictures reuse exactly the verified headers of this read.
  if (includePictureHeaders) result.pictureHeaders = { ...headers };
  if (includeLibraryFootage) {
    // Only readers requesting the optional footage projection need its module.
    const { readFootageCatalog } = await import("./z41-library-data.js");
    result.libraryFootage = await readFootageCatalog(get, projectId, document);
  }
  if (includeLibraryStatus) {
    // Library-wide empty / pictures-unavailable evidence from the same authorized catalog.
    const { readLibraryStatus } = await import("./z43-library-state-data.js");
    result.libraryStatus = await readLibraryStatus(get, projectId, result.libraryFootage);
  }
  if (includeCommentContext || includeCommentPanel) {
    if (includeCommentContext) result.commentView = null;
    if (includeCommentPanel) result.commentPanelView = null;
    if (identity.mode === "account") {
      try {
        const response = await get(path + "/comments");
        if (response.ok) {
          const view = await response.json();
          if (includeCommentContext) result.commentView = matchingCommentView(view, head);
          if (includeCommentPanel) {
            // Only account readers requesting this optional projection need its module.
            const { commentPanelView } = await import("./z45-comments-model.js");
            result.commentPanelView = commentPanelView(view, head);
          }
        }
      } catch { /* Optional comment evidence is unavailable; preserve the saved snapshot. */ }
    }
  }
  if (!includeHeaderContext) return result;
  const headerContext = { mode: identity.mode, role: null, memberCount: null };
  try {
    const accessResponse = await get(path + "/access");
    if (accessResponse.ok) {
      const access = await accessResponse.json();
      const validRole = (role) => ["producer", "editor", "viewer"].includes(role);
      const validMember = (member) => typeof member?.actorId === "string" &&
        projectIdPattern.test(member.actorId) && validRole(member.role) &&
        Number.isSafeInteger(member.membershipVersion) && member.membershipVersion > 0;
      if (validMember(access) && (identity.mode === "local" || access.actorId === identity.actorId)) {
        headerContext.role = access.role;
        if (access.role === "producer") {
          const rosterResponse = await get(path + "/members");
          if (rosterResponse.ok) {
            const roster = await rosterResponse.json();
            if (roster?.projectId === projectId && Array.isArray(roster.members) &&
                roster.members.every(validMember) &&
                new Set(roster.members.map((member) => member.actorId)).size === roster.members.length &&
                roster.members.some((member) => member.actorId === access.actorId &&
                  member.role === access.role && member.membershipVersion === access.membershipVersion)) {
              headerContext.memberCount = roster.members.length;
            }
          }
        }
      }
    }
  } catch { /* Optional context must never fabricate a role or prevent a saved snapshot read. */ }
  return { ...result, headerContext };
}
