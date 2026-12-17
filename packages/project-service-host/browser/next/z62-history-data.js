const id = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const digest = /^sha256:[0-9a-f]{64}$/u;
const pageSize = 20;
const maxPages = 5; // Bound the opening read; expose any remaining cursor.
const unavailable = reason => ({ status: "unavailable", reason, revisions: [], checkpoints: [] });
const revisionNumber = value => Number.isSafeInteger(value) && value >= 0;
const matches = (pattern, value) => typeof value === "string" && pattern.test(value);
const nonempty = value => typeof value === "string" && value.trim().length > 0;

// Presentation values never replace the immutable actor/receipt fields.
const presentationText = (value, max) => typeof value === "string" && value.trim() &&
  value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value) ? value.trim() : undefined;
const displayName = (value, actor) => {
  const name = presentationText(value, 100);
  return name && name !== actor && !/@|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/iu.test(name) ? name : undefined;
};

export function currentProjectId(saved) {
  const projectId = saved?.project?.projectId;
  const head = saved?.head;
  return matches(id, projectId) && head?.projectId === projectId &&
    head.document?.projectId === projectId && matches(id, head.document.id) && revisionNumber(head.revision) &&
    matches(digest, head.digest) ? projectId : null;
}

// Project the authorized saved revision page; never use design sample data.
export function projectHistoryPage(body, saved, beforeRevision = null) {
  const projectId = currentProjectId(saved);
  const head = saved?.head;
  if (!projectId || body?.projectId !== projectId || !Array.isArray(body.revisions) ||
      body.revisions.length > pageSize ||
      !(body.nextBeforeRevision === null || revisionNumber(body.nextBeforeRevision))) {
    return unavailable("Invalid history receipt");
  }
  if (beforeRevision !== null && (!revisionNumber(beforeRevision) || beforeRevision === 0 || beforeRevision > head.revision)) return unavailable("Invalid history cursor");
  let expected = beforeRevision === null ? head.revision : beforeRevision - 1;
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
    const actorDisplayName = displayName(item.actorDisplayName, item.actorId);
    const changeSummary = presentationText(item.changeSummary, 160);
    revisions.push({
      ...(actorDisplayName ? { actorDisplayName } : {}),
      ...(changeSummary ? { changeSummary } : {}),
      revision: item.revision, actorId: item.actorId, createdAt: item.createdAt,
      digest: item.digest, expectedRevision: item.expectedRevision, clientMutationId: item.clientMutationId,
      restoreOrigin: origin === null ? null : {
        checkpointId: origin.checkpointId, sourceRevision: origin.sourceRevision, sourceDigest: origin.sourceDigest,
      },
    });
    expected--;
  }
  if (beforeRevision !== null && !revisions.length) return unavailable("Invalid empty continuation");
  // The service uses an exclusive cursor on the last returned revision.
  // A successful empty page is distinct from a denied or malformed read.
  if (body.nextBeforeRevision !== null &&
      (revisions.length !== pageSize || body.nextBeforeRevision !== revisions.at(-1)?.revision ||
       body.nextBeforeRevision === 0)) {
    return unavailable("Invalid history cursor");
  }
  return { status: "available", revisions, nextBeforeRevision: body.nextBeforeRevision };
}

// Checkpoint summaries omit projectId on each row; the page owns that identity.
export function projectCheckpointPage(body, saved, revisions = [], beforeCheckpointId = null) {
  const projectId = currentProjectId(saved);
  if (!projectId || body?.projectId !== projectId || !Array.isArray(body.checkpoints) ||
      body.checkpoints.length > pageSize ||
      !(body.nextBeforeCheckpointId === null || matches(id, body.nextBeforeCheckpointId))) {
    return unavailable("Invalid checkpoint receipt");
  }
  const checkpoints = [];
  if (beforeCheckpointId !== null && !matches(id, beforeCheckpointId)) return unavailable("Invalid checkpoint cursor");
  let previous = beforeCheckpointId;
  for (const item of body.checkpoints) {
    const known = revisions.find(row => row.revision === item?.sourceRevision);
    if (!matches(id, item?.checkpointId) || (previous && item.checkpointId >= previous) ||
        item.documentId !== saved.head.document.id || !nonempty(item.name) ||
        !revisionNumber(item.sourceRevision) || item.sourceRevision > saved.head.revision ||
        !matches(digest, item.sourceDigest) || (known && known.digest !== item.sourceDigest) ||
        (item.sourceRevision === saved.head.revision && item.sourceDigest !== saved.head.digest) ||
        !nonempty(item.createdBy) || !nonempty(item.createdAt) ||
        !Number.isFinite(Date.parse(item.createdAt)) ||
        (item.approval !== null && (!nonempty(item.approval?.approvedBy) ||
          !nonempty(item.approval?.approvedAt) || !Number.isFinite(Date.parse(item.approval.approvedAt))))) {
      return unavailable("Invalid or inconsistent checkpoint");
    }
    const createdByDisplayName = displayName(item.createdByDisplayName, item.createdBy);
    const approvedByDisplayName = item.approval && displayName(item.approvedByDisplayName, item.approval.approvedBy);
    checkpoints.push({
      ...(createdByDisplayName ? { createdByDisplayName } : {}),
      ...(approvedByDisplayName ? { approvedByDisplayName } : {}),
      projectId, checkpointId: item.checkpointId, documentId: item.documentId,
      name: item.name, sourceRevision: item.sourceRevision, sourceDigest: item.sourceDigest,
      createdBy: item.createdBy, createdAt: item.createdAt,
      approval: item.approval === null ? null : {
        approvedBy: item.approval.approvedBy, approvedAt: item.approval.approvedAt,
      },
    });
    previous = item.checkpointId;
  }
  if (beforeCheckpointId !== null && !checkpoints.length) return unavailable("Invalid empty continuation");
  if (body.nextBeforeCheckpointId !== null &&
      (checkpoints.length !== pageSize || body.nextBeforeCheckpointId !== previous)) {
    return unavailable("Invalid checkpoint cursor");
  }
  return { status: "available", checkpoints, nextBeforeCheckpointId: body.nextBeforeCheckpointId };
}

// A scoped transport for authorized history operations; no caller-provided project path.
export function historyTransport(saved, request, headers, signal, current = () => true) {
  const projectId = currentProjectId(saved);
  const mode = saved?.headerContext?.mode;
  if (!projectId || headers?.["X-VERA-Authoring"] !== "1" ||
      (mode === "local" ? !matches(/^[0-9a-f]{64}$/u, headers["X-VERA-Session"]) :
        mode !== "account" || !nonempty(headers["X-VERA-CSRF"]))) return null;
  return async (suffix, body) => {
    const active = () => current() && !signal.aborted;
    if (!active()) throw Error("Session changed");
    const writing = body !== undefined;
    const response = await request("/authoring/projects/" + projectId + suffix, {
      method: writing ? "POST" : "GET",
      headers: { ...headers, ...(writing ? { "Content-Type": "application/json" } : {}) },
      ...(writing ? { body: JSON.stringify(body) } : {}),
      credentials: "same-origin", cache: "no-store", redirect: "error",
      signal: writing ? AbortSignal.timeout(12_000) : AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    });
    if (!active()) throw Error("Session changed");
    if (!response.ok) throw Object.assign(Error("History returned HTTP " + response.status), { status: response.status });
    const value = await response.json();
    if (!active()) throw Error("Session changed");
    return value;
  };
}

// Reuse verified project-session headers; keep both lists atomic on denied/stale read.
export async function readHistory(saved, request, headers, signal, current = () => true) {
  const active = () => current() && !signal.aborted;
  if (!currentProjectId(saved) || !active()) return unavailable("No current saved project");
  const get = historyTransport(saved, request, headers, signal, current);
  if (!get) return unavailable("History session unavailable");
  try {
    const revisions = [], checkpoints = [];
    let nextBeforeRevision = null, nextBeforeCheckpointId = null;
    for (let i = 0; i < maxPages; i++) {
      const suffix = "/history?limit=" + pageSize + (nextBeforeRevision === null ? "" : "&beforeRevision=" + nextBeforeRevision);
      const page = projectHistoryPage(await get(suffix), saved, nextBeforeRevision);
      if (page.status !== "available") return page;
      revisions.push(...page.revisions);
      nextBeforeRevision = page.nextBeforeRevision;
      if (nextBeforeRevision === null) break;
    }
    for (let i = 0; i < maxPages; i++) {
      const suffix = "/checkpoints?limit=" + pageSize +
        (nextBeforeCheckpointId === null ? "" : "&beforeCheckpointId=" + nextBeforeCheckpointId);
      const page = projectCheckpointPage(await get(suffix), saved, revisions, nextBeforeCheckpointId);
      if (page.status !== "available") return page;
      checkpoints.push(...page.checkpoints);
      nextBeforeCheckpointId = page.nextBeforeCheckpointId;
      if (nextBeforeCheckpointId === null) break;
    }
    if (!active()) return unavailable("Session changed");
    return { status: "available", revisions, checkpoints, nextBeforeRevision, nextBeforeCheckpointId };
  } catch {
    return unavailable("History read failed");
  }
}

// Detail and create receipts must identify the exact immutable source; the
// summary's project identity comes from its enclosing page.
export function matchesCheckpointDetail(saved, row, detail) {
  if (!row || row.projectId !== currentProjectId(saved) || detail?.projectId !== row.projectId ||
      detail.checkpointId !== row.checkpointId || detail.documentId !== row.documentId ||
      detail.document?.id !== row.documentId || detail.document?.projectId !== row.projectId ||
      detail.sourceRevision !== row.sourceRevision || detail.sourceDigest !== row.sourceDigest ||
      detail.name !== row.name || detail.createdBy !== row.createdBy || detail.createdAt !== row.createdAt) return false;
  return projectCheckpointPage({ projectId: detail.projectId, checkpoints: [detail],
    nextBeforeCheckpointId: null }, saved).status === "available";
}
