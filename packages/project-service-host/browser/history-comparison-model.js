// Read-only comparison of two acknowledged, immutable revisions. The server's
// semantic changes remain authoritative (including relative order, #717).
const MAX_EXCERPT = 480;
const MAX_VISIBLE_CHANGES = 200;
const fieldLabels = {
  order: "Relative row order", orderKey: "Order key", type: "Row type",
  text: "Prose", content: "Content", tokens: "Word identities / anchors",
  primaryVisualSequence: "Picture cards / boundaries", overlayEvents: "Overlay cards / timing anchors",
  payload: "Card properties", additionalVisuals: "Additional picture cards",
  visualOnlyTiming: "Card timing", placement: "Placement / anchors",
  displayAttachment: "Display attachment / anchors", annotations: "Annotations / anchors",
  rowReferences: "Row references / anchors", rowTransitions: "Transitions",
  rowAudioSpans: "Audio spans / anchors",
  presenterReadings: "Take choices", presenterPickups: "Pickups", presenterCuts: "Cut flags and settings",
  presenterShortlist: "Shortlisted takes", presenterRemoved: "Take choices of deleted sentences", state: "Row state",
  title: "Title", version: "Entity version", notes: "Notes", role: "Card role",
};
const surfaceLabels = { document: "Document", draft_block: "Row", supporting_item: "Supporting card" };
const kindLabels = { added: "Added", removed: "Removed", modified: "Modified", reordered: "Reordered" };
const labelField = field => Object.hasOwn(fieldLabels, field) ? fieldLabels[field] : field.replace(/([a-z])([A-Z])/g, "$1 $2");

function excerpt(value, start) {
  if (value === null) return { text: null, truncated: false };
  const chars = Array.from(value);
  const offset = Math.min(Math.max(0, start - 80), Math.max(0, chars.length - MAX_EXCERPT));
  const end = Math.min(chars.length, offset + MAX_EXCERPT);
  return { text: (offset ? "…" : "") + chars.slice(offset, end).join("") + (end < chars.length ? "…" : ""),
    truncated: offset > 0 || end < chars.length };
}
function prosePair(before, after) {
  if (before === after || (before === null && after === null)) return null;
  const a = Array.from(before ?? ""), b = Array.from(after ?? "");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  return { before: excerpt(before, start), after: excerpt(after, start) };
}

function index(document, surface) {
  const items = surface === "draft_block" ? document.activeDraft.blocks :
    surface === "supporting_item" ? document.activeDraft.supportingItems : [document];
  return new Map(items.map((item, i) => [item.id, { item, position: i + 1 }]));
}
function prose(item, surface) {
  if (!item) return null;
  const value = surface === "document" ? item.title : surface === "supporting_item" ? item.content : item.type === "section" ? item.title : item.text;
  return typeof value === "string" ? value : null;
}
function validRevision(view, projectId, revision, documentId) {
  return view?.projectId === projectId && view.revision === revision &&
    view.attribution?.revision === revision && view.attribution.digest === view.digest &&
    view.document?.projectId === projectId && view.document.id === documentId;
}

/** Load only the named checkpoint's source and the explicitly supplied saved head. */
export async function loadHistoryComparison({ projectId, checkpoint, savedHead, getRevision, compareRevisions }) {
  const validNumber = n => Number.isSafeInteger(n) && n >= 0;
  if (!projectId || (checkpoint.projectId !== undefined && checkpoint.projectId !== projectId) ||
      !validNumber(checkpoint.sourceRevision) || !validNumber(savedHead)) throw new Error("Saved comparison unavailable");
  const fromRevision = checkpoint.sourceRevision;
  const [before, after, diff] = await Promise.all([
    getRevision(projectId, fromRevision),
    getRevision(projectId, savedHead),
    compareRevisions(projectId, fromRevision, savedHead),
  ]);
  if (!validRevision(before, projectId, fromRevision, checkpoint.documentId) ||
      !validRevision(after, projectId, savedHead, checkpoint.documentId) ||
      before.digest !== checkpoint.sourceDigest || diff?.projectId !== projectId ||
      diff.from?.revision !== fromRevision || diff.from.digest !== before.digest ||
      diff.to?.revision !== savedHead || diff.to.digest !== after.digest ||
      !Array.isArray(diff.changes) || !validNumber(diff.totalChanges) ||
      diff.totalChanges < diff.changes.length || diff.truncated !== (diff.totalChanges > diff.changes.length)) {
    throw new Error("Saved comparison unavailable");
  }
  const surfaces = ["document", "draft_block", "supporting_item"];
  const left = new Map(surfaces.map(s => [s, index(before.document, s)]));
  const right = new Map(surfaces.map(s => [s, index(after.document, s)]));
  const changes = diff.changes.slice(0, MAX_VISIBLE_CHANGES).map(change => {
    const a = left.get(change.surface)?.get(change.entityId);
    const b = right.get(change.surface)?.get(change.entityId);
    if (!surfaces.includes(change.surface) || !Object.hasOwn(kindLabels, change.kind) ||
        (change.kind === "added" ? a || !b : change.kind === "removed" ? !a || b : !a || !b)) {
      throw new Error("Saved comparison unavailable");
    }
    const position = change.surface === "document" ? "" :
      a && b && a.position !== b.position && change.fields.includes("order")
        ? " " + a.position + " → " + b.position : " " + (b ?? a).position;
    return {
      heading: kindLabels[change.kind] + " " + surfaceLabels[change.surface] + position,
      fields: change.fields.map(labelField),
      prose: prosePair(prose(a?.item, change.surface), prose(b?.item, change.surface)),
    };
  });
  return { changes, totalChanges: diff.totalChanges, truncated: diff.truncated || diff.totalChanges > changes.length };
}
