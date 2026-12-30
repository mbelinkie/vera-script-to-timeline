const id = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const digest = /^sha256:[0-9a-f]{64}$/u;
const pageSize = 20;
const maxPages = 5;
const openingLimit = pageSize * maxPages; // Bound the opening read; expose any remaining cursor.
const quickPageMs = 500;
const authorsChanged = "History author labels changed";
const unavailable = reason => ({ status: "unavailable", reason, revisions: [], checkpoints: [] });
const revisionNumber = value => Number.isSafeInteger(value) && value >= 0;
const matches = (pattern, value) => typeof value === "string" && pattern.test(value);
const nonempty = value => typeof value === "string" && value.trim().length > 0;
const labelsVersion = body => matches(digest, body?.authorLabelsVersion) ? body.authorLabelsVersion : undefined;

// Presentation values never replace the immutable actor/receipt fields.
const presentationText = (value, max) => typeof value === "string" && value.trim() &&
  value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value) ? value.trim() : undefined;
// Only recognized emoji ZWJ sequences may contain format characters in a summary.
const presentationSummary = value => typeof value === "string" && value.trim() &&
  value.length <= 160 && !/[\p{Cc}\p{Cf}]/u.test(value.replace(/\p{RGI_Emoji_ZWJ_Sequence}/gv, ""))
  ? value.trim() : undefined;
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

// Advance only from an acknowledged writer state, within the same mounted
// project/document. Keep the previous basis immutable for in-flight operations.
export function acknowledgedHistoryBasis(previous, state) {
  const projectId = currentProjectId(previous);
  if (!projectId) return null;
  if (!state) return previous; // Verified read-only session.
  const { revision, digest: headDigest, document } = state;
  if (state.save !== "saved" || document?.projectId !== projectId ||
      document.id !== previous.head.document.id || !revisionNumber(revision) ||
      revision < previous.head.revision || !matches(digest, headDigest)) return null;
  if (revision === previous.head.revision) return headDigest === previous.head.digest ? previous : null;
  return Object.freeze({ ...previous, head: Object.freeze({ projectId, revision, digest: headDigest, document }) });
}

// Project the authorized saved revision page; never use design sample data.
export function projectHistoryPage(body, saved, beforeRevision = null, limit = pageSize) {
  const projectId = currentProjectId(saved);
  const head = saved?.head;
  if (!projectId || body?.projectId !== projectId || !Array.isArray(body.revisions) ||
      body.revisions.length > limit ||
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
    const changeSummary = presentationSummary(item.changeSummary);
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
      (revisions.length !== limit || body.nextBeforeRevision !== revisions.at(-1)?.revision ||
       body.nextBeforeRevision === 0)) {
    return unavailable("Invalid history cursor");
  }
  return { status: "available", revisions, nextBeforeRevision: body.nextBeforeRevision };
}

// Checkpoint summaries omit projectId on each row; the page owns that identity.
export function projectCheckpointPage(body, saved, revisions = [], beforeCheckpointId = null, priorCheckpoints = [], limit = pageSize) {
  const projectId = currentProjectId(saved);
  if (!projectId || body?.projectId !== projectId || !Array.isArray(body.checkpoints) ||
      body.checkpoints.length > limit ||
      !(body.nextBeforeCheckpointId === null || matches(id, body.nextBeforeCheckpointId))) {
    return unavailable("Invalid checkpoint receipt");
  }
  const checkpoints = [];
  // The exclusive UUID cursor alone cannot express the chronological boundary.
  // Continuations must carry the previously validated last row and seen IDs.
  let previous = priorCheckpoints.at(-1) ?? null;
  if (beforeCheckpointId !== null ? (!matches(id, beforeCheckpointId) ||
      previous?.checkpointId !== beforeCheckpointId || previous.projectId !== projectId ||
      previous.documentId !== saved.head.document.id || !Number.isFinite(Date.parse(previous.createdAt))) :
      priorCheckpoints.length !== 0) return unavailable("Invalid checkpoint cursor");
  const seen = new Set(priorCheckpoints.map(row => row.checkpointId));
  for (const item of body.checkpoints) {
    const known = revisions.find(row => row.revision === item?.sourceRevision);
    if (!matches(id, item?.checkpointId) || seen.has(item.checkpointId) ||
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
    const time = Date.parse(item.createdAt);
    if (previous) {
      const boundary = Date.parse(previous.createdAt);
      if (time > boundary || (time === boundary && item.checkpointId >= previous.checkpointId)) {
        return unavailable("Invalid checkpoint order");
      }
    }
    seen.add(item.checkpointId);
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
    previous = item;
  }
  if (beforeCheckpointId !== null && !checkpoints.length) return unavailable("Invalid empty continuation");
  if (body.nextBeforeCheckpointId !== null &&
      (checkpoints.length !== limit || body.nextBeforeCheckpointId !== previous?.checkpointId)) {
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
    const list = /^\/(?:history|checkpoints)\?/u.test(suffix);
    const response = await request("/authoring/projects/" + projectId + suffix, {
      method: writing ? "POST" : "GET",
      headers: { ...headers, ...(writing ? { "Content-Type": "application/json" } : {}),
        ...(!writing && list ? { "x-vera-history-first-names": "1" } : {}) },
      ...(writing ? { body: JSON.stringify(body) } : {}),
      credentials: "same-origin", cache: "no-store", redirect: "error",
      signal: writing ? AbortSignal.timeout(12_000) : AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    });
    if (!active()) throw Error("Session changed");
    if (!response.ok) {
      const refusal = writing ? await response.json().catch(() => null) : null;
      throw Object.assign(Error("History returned HTTP " + response.status), { status: response.status, code: refusal?.error });
    }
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
  // Each read costs a round trip, so after a quick first page the rest of the
  // opening is one read (#1821). A very long script makes each row slow for the
  // server: then keep to short pages, each well inside its own time limit.
  // Never read two at once: on PostgreSQL one member's reads lock the same
  // membership row, and simultaneous ones can refuse each other.
  let quick = false;
  const nextLimit = rows => quick && rows.length ? openingLimit - rows.length : pageSize;
  try {
    const revisions = [], checkpoints = [];
    let authorLabelsVersion;
    let nextBeforeRevision = null, nextBeforeCheckpointId = null;
    const openedAt = performance.now();
    do {
      const limit = nextLimit(revisions);
      const suffix = "/history?limit=" + limit + (nextBeforeRevision === null ? "" : "&beforeRevision=" + nextBeforeRevision);
      const body = await get(suffix);
      const page = projectHistoryPage(body, saved, nextBeforeRevision, limit);
      if (page.status !== "available") return page;
      if (nextBeforeRevision === null) {
        authorLabelsVersion = labelsVersion(body);
        quick = performance.now() - openedAt < quickPageMs;
      } else if (authorLabelsVersion !== labelsVersion(body)) return unavailable(authorsChanged);
      revisions.push(...page.revisions);
      nextBeforeRevision = page.nextBeforeRevision;
    } while (nextBeforeRevision !== null && revisions.length < openingLimit);
    do {
      const limit = nextLimit(checkpoints);
      const suffix = "/checkpoints?limit=" + limit +
        (nextBeforeCheckpointId === null ? "" : "&beforeCheckpointId=" + nextBeforeCheckpointId);
      const body = await get(suffix);
      const page = projectCheckpointPage(body, saved, revisions, nextBeforeCheckpointId, checkpoints, limit);
      if (page.status !== "available") return page;
      if (authorLabelsVersion !== labelsVersion(body)) return unavailable(authorsChanged);
      checkpoints.push(...page.checkpoints);
      nextBeforeCheckpointId = page.nextBeforeCheckpointId;
    } while (nextBeforeCheckpointId !== null && checkpoints.length < openingLimit);
    if (!active()) return unavailable("Session changed");
    return { status: "available", revisions, checkpoints, nextBeforeRevision, nextBeforeCheckpointId,
      ...(authorLabelsVersion ? { authorLabelsVersion } : {}) };
  } catch {
    return unavailable("History read failed");
  }
}

// A collision can also appear between opening History and clicking Load more.
export async function readHistoryContinuation(saved, result, kind, request, headers, signal, current = () => true) {
  const page = await continueHistory(saved, result, kind, request, headers, signal, current);
  if (page.reason !== authorsChanged) return page;
  const fresh = await readHistory(saved, request, headers, signal, current);
  const refreshed = await refreshVerifiedHistory(saved, fresh, result, request, headers, signal, current);
  const cursor = kind === "revisions" ? "nextBeforeRevision" : "nextBeforeCheckpointId";
  if (refreshed.status !== "available" || refreshed[cursor] === null) return refreshed;
  return continueHistory(saved, refreshed, kind, request, headers, signal, current);
}

// One explicit continuation, using only the last verified cursor and basis.
async function continueHistory(saved, result, kind, request, headers, signal, current) {
  const active = () => current() && !signal.aborted;
  const get = historyTransport(saved, request, headers, signal, current);
  if (!get || !active() || result?.status !== "available") return unavailable("History session unavailable");
  try {
    if (kind === "revisions") {
      const cursor = result.nextBeforeRevision;
      if (!revisionNumber(cursor) || cursor === 0 || result.revisions.at(-1)?.revision !== cursor) return unavailable("Invalid history cursor");
      const body = await get("/history?limit=" + pageSize + "&beforeRevision=" + cursor);
      const page = projectHistoryPage(body, saved, cursor);
      if (page.status !== "available") return page;
      if (result.authorLabelsVersion !== labelsVersion(body)) return unavailable(authorsChanged);
      if (page.nextBeforeRevision === null && page.revisions.at(-1)?.revision !== 0) return unavailable("Incomplete history continuation");
      const known = new Map(page.revisions.map(row => [row.revision, row.digest]));
      if (result.checkpoints.some(row => known.has(row.sourceRevision) && known.get(row.sourceRevision) !== row.sourceDigest)) {
        return unavailable("Checkpoint does not match saved revision");
      }
      if (!active()) return unavailable("Session changed");
      return { ...result, revisions: [...result.revisions, ...page.revisions], nextBeforeRevision: page.nextBeforeRevision };
    }
    if (kind === "checkpoints") {
      const cursor = result.nextBeforeCheckpointId;
      if (!matches(id, cursor) || result.checkpoints.at(-1)?.checkpointId !== cursor) return unavailable("Invalid checkpoint cursor");
      const body = await get("/checkpoints?limit=" + pageSize + "&beforeCheckpointId=" + cursor);
      const page = projectCheckpointPage(body,
        saved, result.revisions, cursor, result.checkpoints);
      if (page.status !== "available") return page;
      if (result.authorLabelsVersion !== labelsVersion(body)) return unavailable(authorsChanged);
      if (!active()) return unavailable("Session changed");
      return { ...result, checkpoints: [...result.checkpoints, ...page.checkpoints], nextBeforeCheckpointId: page.nextBeforeCheckpointId };
    }
    return unavailable("Invalid history continuation");
  } catch {
    return unavailable("History continuation failed");
  }
}

// Inputs are projected, verified results from the same authorized document.
// Never use the cached tail to replace a fresh overlapping row.
const revisionIdentity = (a, b) =>
  a.digest === b.digest && a.expectedRevision === b.expectedRevision &&
  a.actorId === b.actorId && a.clientMutationId === b.clientMutationId &&
  a.createdAt === b.createdAt &&
  (a.restoreOrigin === null ? b.restoreOrigin === null :
    !!a.restoreOrigin && !!b.restoreOrigin &&
    a.restoreOrigin.checkpointId === b.restoreOrigin.checkpointId &&
    a.restoreOrigin.sourceRevision === b.restoreOrigin.sourceRevision &&
    a.restoreOrigin.sourceDigest === b.restoreOrigin.sourceDigest);
const checkpointIdentity = (a, b) =>
  a.projectId === b.projectId && a.documentId === b.documentId &&
  a.name === b.name && a.sourceRevision === b.sourceRevision &&
  a.sourceDigest === b.sourceDigest && a.createdBy === b.createdBy &&
  a.createdAt === b.createdAt;
const revisionOlder = (a, b) => a.revision < b.revision;
const checkpointOlder = (a, b) => Date.parse(a.createdAt) < Date.parse(b.createdAt) ||
  (Date.parse(a.createdAt) === Date.parse(b.createdAt) && a.checkpointId < b.checkpointId);

function mergeList(fresh, freshCursor, prior, priorCursor, key, same, older, follows, terminal, reuseTail) {
  const valid = (rows, cursor) => rows.every((row, i) => !i || follows(row, rows[i - 1])) &&
    new Set(rows.map(key)).size === rows.length &&
    (cursor === null ? terminal(rows) : rows.length > 0 && cursor === key(rows.at(-1)));
  if (!valid(fresh, freshCursor) || !valid(prior, priorCursor)) return { status: "invalid" };
  const previous = new Map(prior.map((row, index) => [key(row), { row, index }]));
  for (const row of fresh) {
    const overlap = previous.get(key(row));
    if (overlap && !same(row, overlap.row)) return { status: "invalid" };
  }
  const unchanged = { status: "ok", rows: fresh, cursor: freshCursor };
  // Fresh exhaustion is authoritative, as is coverage beyond the old tail.
  if (freshCursor === null || older(fresh.at(-1), prior.at(-1))) return unchanged;
  const boundary = previous.get(key(fresh.at(-1)));
  if (!boundary || (!reuseTail && boundary.index < prior.length - 1)) return { status: "bridge" };
  const suffix = prior.slice(boundary.index + 1);
  if (!suffix.length) return unchanged;
  const rows = [...fresh, ...suffix];
  if (!valid(rows, priorCursor)) return { status: "invalid" };
  return { status: "ok", rows, cursor: priorCursor };
}

export function mergeVerifiedHistory(fresh, prior) {
  if (fresh?.status !== "available") return fresh ?? unavailable("History read failed");
  if (prior?.status !== "available") return fresh;
  const keepRevisions = prior.revisions.length > openingLimit;
  const keepCheckpoints = prior.checkpoints?.length > openingLimit;
  if (!keepRevisions && !keepCheckpoints) return fresh;
  const reuseTail = fresh.authorLabelsVersion === prior.authorLabelsVersion;
  const revisions = keepRevisions ? mergeList(fresh.revisions, fresh.nextBeforeRevision,
    prior.revisions, prior.nextBeforeRevision, row => row.revision, revisionIdentity,
    revisionOlder, (a, b) => a.revision === b.revision - 1,
    rows => rows.at(-1)?.revision === 0, reuseTail) :
    { status: "ok", rows: fresh.revisions, cursor: fresh.nextBeforeRevision };
  const checkpoints = keepCheckpoints ? mergeList(fresh.checkpoints, fresh.nextBeforeCheckpointId,
    prior.checkpoints, prior.nextBeforeCheckpointId, row => row.checkpointId, checkpointIdentity,
    checkpointOlder, checkpointOlder, () => true, reuseTail) :
    { status: "ok", rows: fresh.checkpoints, cursor: fresh.nextBeforeCheckpointId };
  if ([revisions, checkpoints].some(list => list.status === "invalid"))
    return unavailable("History changed inconsistently");
  const kinds = [ ...(revisions.status === "bridge" ? ["revisions"] : []),
    ...(checkpoints.status === "bridge" ? ["checkpoints"] : []) ];
  if (kinds.length) return { status: "bridge", kinds };
  const known = new Map(revisions.rows.map(row => [row.revision, row.digest]));
  if (checkpoints.rows.some(row => known.has(row.sourceRevision) &&
      known.get(row.sourceRevision) !== row.sourceDigest))
    return unavailable("Checkpoint does not match saved revision");
  return { ...fresh, revisions: revisions.rows, checkpoints: checkpoints.rows,
    nextBeforeRevision: revisions.cursor, nextBeforeCheckpointId: checkpoints.cursor };
}

// Bridge a disconnected prefix using only freshly verified continuation
// cursors, never skipping to an old cursor. Bound extra reads per list.
export async function refreshVerifiedHistory(saved, fresh, prior, request, headers, signal, current) {
  const active = () => current() && !signal.aborted;
  const additional = kind => fresh?.status === "available" && prior?.status === "available" &&
    fresh.authorLabelsVersion !== prior.authorLabelsVersion
    ? Math.ceil(Math.max(0, prior[kind].length - openingLimit) / pageSize) : 0;
  const remaining = { revisions: maxPages + additional("revisions"), checkpoints: maxPages + additional("checkpoints") };
  while (active()) {
    const merged = mergeVerifiedHistory(fresh, prior);
    if (merged.status !== "bridge") return merged;
    const kind = merged.kinds[0];
    if (remaining[kind]-- <= 0) return unavailable("History changed beyond the refresh window");
    fresh = await continueHistory(saved, fresh, kind, request, headers, signal, current);
  }
  return unavailable("Session changed");
}

// A retained tail is not read again, so an approval there would stay unseen.
// Read that one row from the same authorized list, which also names the approver.
export async function refreshCheckpointRow(saved, result, checkpointId, request, headers, signal, current) {
  const index = result?.status === "available" ? result.checkpoints.findIndex(row => row.checkpointId === checkpointId) : -1;
  if (index < 1 || result.checkpoints[index].approval) return result;
  const get = historyTransport(saved, request, headers, signal, current);
  if (!get) return unavailable("History session unavailable");
  const before = result.checkpoints.slice(0, index), cursor = before.at(-1).checkpointId;
  const body = await get("/checkpoints?limit=1&beforeCheckpointId=" + cursor);
  const page = projectCheckpointPage(body,
    saved, result.revisions, cursor, before, 1);
  if (result.authorLabelsVersion !== labelsVersion(body)) return unavailable(authorsChanged);
  const row = page.checkpoints?.[0];
  if (row?.checkpointId !== checkpointId || !checkpointIdentity(row, result.checkpoints[index]))
    return unavailable("History changed inconsistently");
  return { ...result, checkpoints: result.checkpoints.with(index, row) };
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
