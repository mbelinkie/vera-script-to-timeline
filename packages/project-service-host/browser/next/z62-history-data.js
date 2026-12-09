const id = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const digest = /^sha256:[0-9a-f]{64}$/u;
const pageSize = 20;
const unavailable = reason => ({ status: "unavailable", reason, revisions: [] });
const revisionNumber = value => Number.isSafeInteger(value) && value >= 0;
const matches = (pattern, value) => typeof value === "string" && pattern.test(value);
const nonempty = value => typeof value === "string" && value.trim().length > 0;

function currentProjectId(saved) {
  const projectId = saved?.project?.projectId;
  const head = saved?.head;
  return matches(id, projectId) && head?.projectId === projectId &&
    head.document?.projectId === projectId && revisionNumber(head.revision) &&
    matches(digest, head.digest) ? projectId : null;
}

// Project only the first authorized revision page. The separate checkpoint
// endpoint is intentionally not read, and design sample data is never used.
export function projectHistoryPage(body, saved) {
  const projectId = currentProjectId(saved);
  const head = saved?.head;
  if (!projectId || body?.projectId !== projectId || !Array.isArray(body.revisions) ||
      body.revisions.length > pageSize ||
      !(body.nextBeforeRevision === null || revisionNumber(body.nextBeforeRevision))) {
    return unavailable("Invalid history receipt");
  }
  let expected = head.revision;
  const revisions = [];
  for (const item of body.revisions) {
    if (!revisionNumber(item?.revision) || item.revision !== expected ||
        item.expectedRevision !== (item.revision === 0 ? null : item.revision - 1) ||
        !nonempty(item.actorId) || !nonempty(item.clientMutationId) ||
        typeof item.createdAt !== "string" || !Number.isFinite(Date.parse(item.createdAt)) ||
        !matches(digest, item.digest)) {
      return unavailable("Invalid or inconsistent history revision");
    }
    if (item.revision === head.revision && item.digest !== head.digest) {
      return unavailable("History does not match saved head");
    }
    const origin = item.restoreOrigin;
    if (origin !== null && (!origin || !matches(id, origin.checkpointId) ||
        !revisionNumber(origin.sourceRevision) || origin.sourceRevision >= item.revision ||
        origin.sourceDigest !== item.digest)) {
      return unavailable("Invalid restore attribution");
    }
    revisions.push({
      revision: item.revision, actorId: item.actorId, createdAt: item.createdAt,
      restoreOrigin: origin === null ? null : {
        checkpointId: origin.checkpointId, sourceRevision: origin.sourceRevision,
      },
    });
    expected--;
  }
  // The service uses an exclusive cursor on the last returned revision.
  // A successful empty page is distinct from a denied or malformed read.
  if (body.nextBeforeRevision !== null &&
      (revisions.length !== pageSize || body.nextBeforeRevision !== revisions.at(-1)?.revision ||
       body.nextBeforeRevision === 0)) {
    return unavailable("Invalid history cursor");
  }
  return { status: "available", revisions, nextBeforeRevision: body.nextBeforeRevision };
}

// Use the existing same-origin authoring session protocol; no new session,
// write, comparison, checkpoint, detail or pagination requests.
export async function readHistory(saved, request, proof, signal, current = () => true) {
  const projectId = currentProjectId(saved);
  const active = () => current() && !signal.aborted;
  if (!projectId || !active()) return unavailable("No current saved project");
  const headers = { "X-VERA-Authoring": "1" };
  const get = path => request(path, {
    method: "GET", headers: { ...headers }, credentials: "same-origin", cache: "no-store",
    redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
  });
  try {
    const account = await get("/authoring/account");
    if (!active()) return unavailable("Session changed");
    const identity = await account.json();
    if (!active() || identity?.mode !== saved.headerContext?.mode) return unavailable("Session changed");
    if (account.status === 404 && identity?.mode === "local") {
      if (!matches(/^[0-9a-f]{64}$/u, proof)) return unavailable("No local enrollment");
      headers["X-VERA-Session"] = proof;
    } else if (account.ok && identity?.mode === "account" && nonempty(identity.csrfToken)) {
      headers["X-VERA-CSRF"] = identity.csrfToken;
    } else return unavailable("History session unavailable");
    const response = await get("/authoring/projects/" + projectId + "/history?limit=" + pageSize);
    if (!active()) return unavailable("Session changed");
    if (!response.ok) return unavailable("History read returned HTTP " + response.status);
    const body = await response.json();
    return active() ? projectHistoryPage(body, saved) : unavailable("Session changed");
  } catch {
    return unavailable("History read failed");
  }
}
