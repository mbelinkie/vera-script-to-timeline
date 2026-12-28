import { rowCommentAnchor } from "./z20-model.js";
import { cardPayloadIdentity, cardAnchorPayload } from "./z45-comments-model.js";
import { captureSavedCommentAnchor } from "../live-authoring.js";
import { isAuthoringRole, canEditAuthoring } from "./authoring-role.js";

// Narrow, page-scoped account authority for comment editing only. No lease on read,
// no local session proof, no document writer and no lease stored in the saved receipt.
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(value);
const OWN = ["edit", "delete"];
const denied = () => Object.assign(new Error("Comment editing access changed."), {status: 403});

// In an archived project (Research #286) everyone reads the comments and nobody changes them.
export function createCommentAccountCapability({mode, projectId, access, headers, request = fetch, capture = captureSavedCommentAnchor}) {
  if (mode !== "account" || !uuid(projectId) || !uuid(access?.actorId) || !isAuthoringRole(access.role) ||
      !Number.isSafeInteger(access.membershipVersion) || access.membershipVersion < 1 ||
      typeof headers?.["X-VERA-CSRF"] !== "string" || !headers["X-VERA-CSRF"]) return null;
  let basis = {...access};
  let readOnly = access.archived === true;
  const accountHeaders = {"X-VERA-Authoring": "1", "X-VERA-CSRF": headers["X-VERA-CSRF"]};
  const lifetime = new AbortController();
  const path = "/authoring/projects/" + projectId;
  let busy = false;
  const dispose = () => lifetime.abort();
  const check = () => { if (lifetime.signal.aborted) throw denied(); };
  async function send(suffix, method = "GET", body, lease) {
    check();
    const response = await request(path + suffix, {method, credentials: "same-origin", cache: "no-store", redirect: "error",
      signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(12_000)]),
      headers: {...accountHeaders, ...(body && {"Content-Type": "application/json"}),
        ...(lease && {"X-VERA-Write-Session": lease})}, ...(body && {body: JSON.stringify(body)})});
    check();
    const data = await response.json().catch(() => null);
    check();
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) dispose();
      throw Object.assign(new Error("Comment request failed."), {status: response.status, body: data});
    }
    return data;
  }
  async function verify() {
    const current = await send("/access");
    if (current?.actorId !== basis.actorId || current.role !== basis.role || current.membershipVersion !== basis.membershipVersion ||
        current.admissionGeneration !== basis.admissionGeneration) {
      dispose();
      throw denied();
    }
  }
  const cardCaptures = new WeakMap();
  const captureAnchor = async (head, anchor, previous) => {
    if (busy || readOnly || head?.projectId !== projectId || !["text", "card", "block"].includes(anchor?.kind)) return null;
    if (anchor.kind === "block" && (Object.keys(anchor).length !== 2 || !rowCommentAnchor(head.document, anchor.blockId))) return null;
    const payload = anchor.kind === "card" && cardAnchorPayload(head.document, anchor);
    if (anchor.kind === "card" && (!payload || previous && cardCaptures.get(previous) !== cardPayloadIdentity(payload))) return null;
    busy = true;
    try {
      await verify();
      const evidence = await capture({...basis, projectId, csrfToken: accountHeaders["X-VERA-CSRF"]}, head, anchor, lifetime.signal);
      await verify();
      if (readOnly) return null;
      if (payload && evidence) cardCaptures.set(evidence, cardPayloadIdentity(payload));
      return evidence;
    } finally { busy = false; }
  };
  return Object.freeze({
    get active() { return !lifetime.signal.aborted; },
    projectId,
    /** The signed-in person, to tell their own messages from everyone else's. */
    actorId: basis.actorId,
    get canStatus() { return canEditAuthoring(basis.role) && !readOnly && !lifetime.signal.aborted; },
    /** May write a comment, a reply, or change their own. */
    get canComment() { return !readOnly && !lifetime.signal.aborted; },
    get readOnly() { return readOnly; },
    /**
     * The project was archived or restored while the page is open. While it is archived the server calls
     * everyone a Viewer, so the role changes with it. Any other change of role still ends this capability.
     * True when that changes anything here.
     */
    setArchived(archived, role) {
      if (readOnly === archived || !isAuthoringRole(role)) return false;
      readOnly = archived;
      basis = {...basis, role};
      return true;
    },
    dispose,
    // Moving a discussion needs an Editor; a new comment does not.
    capture: (head, anchor, {reattach = false} = {}) =>
      reattach && (!canEditAuthoring(basis.role) || anchor?.kind === "block") ? Promise.resolve(null) : captureAnchor(head, anchor),
    recaptureCard: (head, previous) => previous?.anchor?.kind === "card"
      ? captureAnchor(head, previous.anchor, previous) : null,
    async create(input) {
      if (busy || readOnly || input?.operation?.kind !== "create") throw denied();
      busy = true;
      try {
        await verify();
        return await send("/comments/operations", "POST", input);
      } finally { busy = false; }
    },
    // Changing your own message needs no editing lease, in any role. The server checks whose it is.
    async own(input) {
      if (busy || readOnly || !OWN.includes(input?.operation?.kind)) throw denied();
      busy = true;
      try {
        await verify();
        return await send("/comments/operations", "POST", input);
      } finally { busy = false; }
    },
    async status(input) {
      if (busy || readOnly || !canEditAuthoring(basis.role) || !["resolve", "reopen", "reattach", "reattach_history"].includes(input?.operation?.kind)) throw denied();
      busy = true;
      try {
        await verify();
        const result = await send("/write-session", "POST", {});
        if (!uuid(result?.writeSessionId)) throw denied();
        await verify();
        return await send("/comments/operations", "POST", input, result.writeSessionId);
      } finally { busy = false; }
    },
    async read() {
      await verify();
      const result = await send("/comments");
      await verify();
      return result;
    },
  });
}
