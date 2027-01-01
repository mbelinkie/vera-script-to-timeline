import { isAuthoringRole } from "./authoring-role.js";
import { matchedYouTubeCommentsSession } from "./youtube-comments-model.js";

const projectIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const digestPattern = /^sha256:[0-9a-f]{64}$/u;
const validAdmission = (value) => typeof value === "string" && /^(0|[1-9][0-9]{0,18})$/u.test(value) && BigInt(value) <= 9223372036854775807n;
const admissionReceipt = (member) => member.admissionGeneration === undefined ? {} : { admissionGeneration: member.admissionGeneration };
// The person's own name and who changed their role, for the page's notices (#1184). Never an authority.
const noticeNames = (member) => Object.fromEntries(["displayName", "roleChangedBy"]
  .filter((key) => typeof member[key] === "string" && member[key]).map((key) => [key, member[key]]));
export const validMember = (member) => typeof member?.actorId === "string" &&
  projectIdPattern.test(member.actorId) && isAuthoringRole(member.role) &&
  Number.isSafeInteger(member.membershipVersion) && member.membershipVersion > 0 &&
  (member.admissionGeneration === undefined || validAdmission(member.admissionGeneration));

async function sharedAccountProfile(request, actorId) {
  try {
    const response = await request("/api/session", {
      method: "GET", credentials: "same-origin", cache: "no-store", redirect: "error",
      signal: AbortSignal.timeout(3_000),
    });
    const session = response.ok && !response.redirected ? await response.json() : null;
    if (session?.authenticated !== true || session.user?.id !== actorId) return {};
    const { displayName, email } = session.user;
    const downtime = session.plannedDowntime;
    return {
      ...(matchedYouTubeCommentsSession(session, actorId) && { youtubeComments: true }),
      ...(typeof displayName === "string" && displayName.trim() && { accountName: displayName.trim() }),
      ...(typeof email === "string" && email.trim() && { accountEmail: email.trim() }),
      ...(downtime?.canManage === true && downtime.unavailable !== true && downtime.editorPath === "/?plannedDowntime=edit" &&
        { downtimeEditorPath: downtime.editorPath }),
    };
  } catch { return {}; }
}

// A refresh retry belongs to its caller's lifetime, not to a global poller.
export function waitForPresenceRetry(signal, delay) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, delay);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal?.addEventListener("abort", abort, { once: true });
  });
}

// Re-read just the authenticated Script presence receipt, never the saved
// document or a local enrollment. A changed identity cannot inherit a socket.
export async function readScriptPresenceAccess(projectId, expectedActorId, request = fetch, signal) {
  if (typeof projectId !== "string" || !projectIdPattern.test(projectId) ||
      typeof expectedActorId !== "string" || !projectIdPattern.test(expectedActorId)) return null;
  // undefined means a transient failure; null is a terminal refusal. Each
  // attempt starts again at account, with its own deadline and fresh CSRF.
  async function attempt() {
    const timeout = AbortSignal.timeout(12_000);
    const readSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const headers = { "X-VERA-Authoring": "1" };
    const get = async (path) => {
      readSignal.throwIfAborted();
      const response = await request(path, {
        method: "GET", headers: { ...headers }, credentials: "same-origin", cache: "no-store",
        redirect: "error", signal: readSignal,
      });
      readSignal.throwIfAborted();
      return response;
    };
    async function refusal(response) {
      if (response.status < 500) return null;
      // Do not leave the failed attempt's body downloading during backoff.
      await response.body?.cancel().catch(() => {});
      return undefined;
    }
    try {
      const account = await get("/authoring/account");
      if (!account.ok) return await refusal(account);
      const identity = await account.json();
      readSignal.throwIfAborted();
      if (identity?.mode !== "account" || identity.actorId !== expectedActorId ||
          identity.scriptPresence === false ||
          typeof identity.csrfToken !== "string" || !identity.csrfToken.trim()) return null;
      headers["X-VERA-CSRF"] = identity.csrfToken;
      const response = await get(`/authoring/projects/${projectId}/access`);
      if (!response.ok) return await refusal(response);
      const member = await response.json();
      readSignal.throwIfAborted();
      if (!validMember(member) || member.actorId !== expectedActorId ||
          (identity.membershipManagedByCatalog === true && !validAdmission(member.admissionGeneration))) return null;
      return { projectId, actorId: member.actorId, role: member.role,
        membershipVersion: member.membershipVersion, ...admissionReceipt(member), csrfToken: identity.csrfToken, ...noticeNames(member),
        ...(member.archived === true && { archived: true }) };
    } catch (error) {
      signal?.throwIfAborted();
      if (timeout.aborted || error instanceof TypeError) return undefined;
      if (error instanceof SyntaxError) return null;
      throw error;
    }
  }
  for (let delay = 250; ; delay = Math.min(delay * 2, 4000)) {
    const result = await attempt();
    signal?.throwIfAborted();
    if (result !== undefined) return result;
    await waitForPresenceRetry(signal, delay);
  }
}

// Why a project could not be read, so the page can say what to do next.
const refusal = (reason, message) => Object.assign(new Error(message), { reason });

/** Existing account session or local enrollment; never create a lease or write a document.
 * The one exception is a catalog project nobody has opened here yet: its empty script is
 * made on that first open (Research #286). Opening it again changes nothing. */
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
  async function readAccount() {
    delete headers["X-VERA-CSRF"];
    const account = await get("/authoring/account");
    const identity = await account.json();
    if (account.status === 404 && identity?.mode === "local") {
      if (typeof sessionProof !== "string" || !/^[0-9a-f]{64}$/u.test(sessionProof)) {
        throw refusal("not-connected", "Open the project in an enrolled browser.");
      }
      headers["X-VERA-Session"] = sessionProof;
    } else if (account.ok && identity?.mode === "account" &&
        typeof identity.csrfToken === "string" && identity.csrfToken.length > 0) {
      headers["X-VERA-CSRF"] = identity.csrfToken;
    } else {
      throw refusal(account.status === 401 ? "signed-out" : undefined, "Project access unavailable.");
    }
    return identity;
  }
  let identity = await readAccount();
  const path = `/authoring/projects/${projectId}`;
  const refuse = status => refusal(status === 401 ? (identity.mode === "local" ? "not-connected" : "signed-out") :
    [403, 404].includes(status) ? "no-access" : undefined, "Project access unavailable.");
  let retriedAccount = false;
  async function read() {
    for (;;) {
      const responses = await Promise.all([get(path), get(path + "/document")]);
      const denials = identity.mode === "account" ? await Promise.all(responses
        .filter(response => [403, 404].includes(response.status))
        .map(async response => (await response.json().catch(() => null))?.error)) : [];
      if (!denials.includes("csrf_required") || responses.some(response => response.status === 401)) {
        return [...responses, denials];
      }
      // A changed session can reject the old token before checking project access.
      if (retriedAccount) throw refusal(undefined, "Project access unavailable.");
      retriedAccount = true;
      identity = await readAccount();
    }
  }
  let [metadata, saved, denials] = await read();
  // Either one: another tab may make the script between these two reads.
  if ([metadata.status, saved.status].includes(404) && identity.membershipManagedByCatalog === true) {
    const opened = await request(path + "/open", {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: "{}",
      credentials: "same-origin", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12_000),
    });
    // Its first open is refused only while it is archived (Research #286).
    if (!opened.ok) throw opened.status === 409 ? refusal("archived", "Project access unavailable.") : refuse(opened.status);
    [metadata, saved, denials] = await read();
  }
  if (!metadata.ok || !saved.ok) {
    // If either read lost its account session, never include the earlier identity.
    const status = [metadata.status, saved.status].includes(401) ? 401 : (metadata.ok ? saved : metadata).status;
    const error = refuse(status);
    if (error.reason === "no-access" && identity.mode === "account" && identity.membershipManagedByCatalog !== true &&
        (denials.includes("action_not_allowed") || denials.includes("not_found")) &&
        typeof identity.actorId === "string" && projectIdPattern.test(identity.actorId)) {
      error.memberCode = identity.actorId;
    } else if (error.reason === "no-access" && identity.mode === "local") {
      try {
        const account = await get("/authoring/account?memberCode=1");
        if (account.ok) {
          const enrolled = await account.json();
          if (enrolled?.mode === "local" && typeof enrolled.actorId === "string" &&
              projectIdPattern.test(enrolled.actorId)) error.memberCode = enrolled.actorId;
        }
      } catch { /* Show the original denial if the optional code cannot be read. */ }
    }
    throw error;
  }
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
  let actorId = null, membershipVersion = null, accountAccess = null, youtubeComments = false;
  const headerContext = { mode: identity.mode, role: null, memberCount: null };
  try {
    const accessResponse = await get(path + "/access");
    if (accessResponse.ok) {
      const access = await accessResponse.json();
      if (validMember(access) && (identity.membershipManagedByCatalog !== true || validAdmission(access.admissionGeneration)) && (identity.mode === "local" || access.actorId === identity.actorId)) {
        actorId = access.actorId;
        if (identity.mode === "account" && identity.scriptPresence !== false) membershipVersion = access.membershipVersion;
        headerContext.role = access.role;
        if (access.archived === true) headerContext.archived = true;
        if (identity.mode === "account") {
          const names = noticeNames(access);
          accountAccess = { actorId: access.actorId, role: access.role, membershipVersion: access.membershipVersion,
            ...admissionReceipt(access), ...names, ...(access.archived === true && { archived: true }) };
          if (names.displayName) headerContext.accountName = names.displayName;
          if (identity.membershipManagedByCatalog === true) {
            const { youtubeComments: supported, ...profile } = await sharedAccountProfile(request, actorId);
            youtubeComments = supported === true;
            Object.assign(headerContext, profile);
          }
        }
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
  return { savedProject: { ...result, headerContext }, get, actorId, membershipVersion, accountAccess,
    ...(youtubeComments && { youtubeComments: true }),
    ...(identity.mode === "account" && identity.contributions === true && { contributions: true }),
    ...(identity.membershipManagedByCatalog === true && { sharedCatalog: true }) };
}

// Existing core-only readers receive the saved receipt, not the session capability.
export async function readProject(projectId, sessionProof, request, options) {
  return (await readProjectSession(projectId, sessionProof, request, options)).savedProject;
}
