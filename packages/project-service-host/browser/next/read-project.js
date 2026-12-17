const projectIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const digestPattern = /^sha256:[0-9a-f]{64}$/u;

/** Existing account session or local enrollment; never create a lease or write a document. */
export async function readProjectSession(projectId, sessionProof, request = fetch, { includeHeaderContext = false, includePictureHeaders = false } = {}) {
  if (typeof projectId !== "string" || !projectIdPattern.test(projectId)) {
    throw new Error("Invalid project link.");
  }
  const headers = { "X-VERA-Authoring": "1" };
  const get = async (path, options = {}) => {
    if (typeof path !== "string" || !path.startsWith("/authoring/")) {
      throw new Error("Expected an authoring read path.");
    }
    const timeoutMs = options?.timeoutMs ?? 12_000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) {
      throw new Error("Invalid authoring read timeout.");
    }
    return request(path, {
      method: "GET", headers: { ...headers }, credentials: "same-origin", cache: "no-store",
      redirect: "error", signal: AbortSignal.timeout(timeoutMs),
    });
  };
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
  if (!includeHeaderContext) return { savedProject: result, get };
  let actorId = null, membershipVersion = null, accountAccess = null;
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
        actorId = access.actorId;
        if (identity.mode === "account" && identity.scriptPresence !== false) membershipVersion = access.membershipVersion;
        headerContext.role = access.role;
        if (identity.mode === "account") accountAccess = {actorId: access.actorId, role: access.role, membershipVersion: access.membershipVersion};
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
  return { savedProject: { ...result, headerContext }, get, actorId, membershipVersion, accountAccess };
}

// Existing core-only readers receive the saved receipt, not the session capability.
export async function readProject(projectId, sessionProof, request, options) {
  return (await readProjectSession(projectId, sessionProof, request, options)).savedProject;
}
