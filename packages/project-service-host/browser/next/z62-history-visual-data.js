// Project the service's structured changes onto the two exact saved snapshots.
// The service owns change kinds (including relative moves); the browser owns
// passage order and uses the full saved rows, never a partial side as a row.
const kinds = new Set(["added", "removed", "moved", "edited"]);
const keyOf = (surface, id) => JSON.stringify([surface, id]);
const uint = n => Number.isSafeInteger(n) && n >= 0;
const nonempty = value => typeof value === "string" && value.length > 0;
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const unavailable = () => new Error("Saved comparison unavailable");
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

// JSON object order is not part of a saved receipt's identity.
export function sameSavedContent(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) &&
    a.length === b.length && a.every((item, i) => sameSavedContent(item, b[i]));
  if (!record(a) || !record(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length &&
    keys.every(key => Object.hasOwn(b, key) && sameSavedContent(a[key], b[key]));
}

// The live service stamps these on each saved revision, and never on the shared script a page
// holds (LIVE_FIELDS in project-collaboration/src/service.ts). The saved digest still covers them.
const liveFields = new Set(["liveHeadSequence", "liveStateVector", "liveContentHash"]);
export const withoutLiveFields = document => record(document) ?
  Object.fromEntries(Object.entries(document).filter(([key]) => !liveFields.has(key))) : document;
export const sameSavedScript = (shown, saved) => sameSavedContent(withoutLiveFields(shown), withoutLiveFields(saved));

// Match semantic-diff.ts's own-content boundary, not its change algorithm.
const own = (item, excluded = []) => Object.fromEntries(Object.entries(item)
  .filter(([key]) => key !== "version" && key !== "orderKey" && !excluded.includes(key)));
const documentFields = ["schemaVersion", "id", "projectId", "title", "scriptSettings", "stashOutline", "stashGroups"];
const areaOrder = { draft: 0, stash: 1, document: 2 };

function snapshotIndex(document) {
  if (!record(document) || !Array.isArray(document.activeDraft?.blocks) ||
      !Array.isArray(document.activeDraft?.supportingItems)) throw unavailable();
  const entities = new Map(), rows = new Map(), ordered = { draft: [], stash: [] };
  const add = (surface, entityId, area, parentId, index, content, item, placement = {}) => {
    const key = keyOf(surface, entityId);
    if (!nonempty(entityId) || entities.has(key)) throw unavailable();
    const entity = { key, surface, entityId, area, parentId, index, content, item, ordinal: index,
      rowId: null, sectionId: null, sectionTitle: null, ...placement };
    entities.set(key, entity);
    if (surface === "row") {
      rows.set(entityId, entity);
      ordered[area].push(entity);
    } else if (surface === "section") ordered[area].push(entity);
    return entity;
  };
  const metadata = Object.fromEntries(documentFields.filter(key => Object.hasOwn(document, key))
    .map(key => [key, document[key]]));
  const bundles = document.stash ?? [];
  if (bundles.length) metadata.stash = bundles.map(bundle => own(bundle, ["rows", "supportingItems"]));
  add("document", document.id, "document", null, 0, own(metadata), document);
  const row = (block, area, parentId, index, ordinal, section) => {
    const placement = { ordinal, rowId: block.id, sectionId: section?.id ?? null, sectionTitle: section?.title ?? null };
    const content = own(block, block.type === "narration" ?
      ["primaryVisualSequence", "overlayEvents", "unattachedVisuals"] : []);
    if (block.type === "narration") {
      const sequence = block.primaryVisualSequence;
      if (sequence) {
        content.primaryVisualSequence = own(sequence, ["slots"]);
        const returns = [];
        sequence.slots.forEach((slot, i) => {
          if (slot.kind === "content") add("visual", slot.id, area, block.id, i, own(slot), slot, placement);
          else if (slot.kind === "return") returns.push({ index: i, ...own(slot) });
        });
        if (returns.length) content.returnSlots = returns;
      }
      (block.unattachedVisuals ?? []).forEach((visual, i) =>
        add("visual", visual.slotId, area, block.id, (sequence?.slots.length ?? 0) + i, own(visual), visual, placement));
      (block.overlayEvents ?? []).forEach((overlay, i) =>
        add("overlay", overlay.id, area, block.id, i, own(overlay), overlay, placement));
    }
    add("row", block.id, area, parentId, index, content, block, placement);
  };
  let section = null;
  document.activeDraft.blocks.forEach((block, index) => {
    if (block.type === "section") {
      section = block;
      add("section", block.id, "draft", null, index, own(block), block,
        { sectionId: block.id, sectionTitle: block.title });
    } else row(block, "draft", section?.id ?? null, index, index, section);
  });
  document.activeDraft.supportingItems.forEach((item, index) =>
    add("supporting_item", item.id, "draft", null, index, own(item), item,
      { ordinal: document.activeDraft.blocks.length + index }));

  // Stash positions are per visible parent, not storage bundle. Preserve a
  // separate absolute ordinal for passage order, as for flat Draft blocks.
  const stashRows = new Map();
  for (const bundle of bundles) for (const block of bundle.rows) {
    if (stashRows.has(block.id)) throw unavailable();
    stashRows.set(block.id, block);
  }
  const sections = document.stashSections ?? [];
  const sectionById = new Map(sections.map(item => [item.id, item]));
  const sectionOf = new Map(sections.flatMap(item => item.rowIds.map(id => [id, item.id])));
  const entries = document.stashOutline ?
    document.stashOutline.filter(entry => stashRows.has(entry.rowId)) :
    [...stashRows.keys()].map(rowId => ({ rowId, parentRowId: null, sectionId: sectionOf.get(rowId) ?? null }));
  if (!document.stashOutline) {
    const rank = new Map(sections.map((item, i) => [item.id, i]));
    const within = new Map(sections.flatMap(item => item.rowIds.map((id, i) => [id, i])));
    entries.sort((a, b) => (rank.get(a.sectionId) ?? Number.MAX_SAFE_INTEGER) -
      (rank.get(b.sectionId) ?? Number.MAX_SAFE_INTEGER) || (within.get(a.rowId) ?? 0) - (within.get(b.rowId) ?? 0));
  }
  const seen = new Set(entries.map(entry => entry.rowId));
  for (const rowId of stashRows.keys()) if (!seen.has(rowId))
    entries.push({ rowId, parentRowId: null, sectionId: null });
  const counts = new Map(), sectionOrdinals = new Map();
  let ordinal = 0;
  for (const entry of entries) {
    const parentId = entry.parentRowId ?? entry.sectionId ?? null;
    const index = counts.get(parentId) ?? 0;
    counts.set(parentId, index + 1);
    if (entry.sectionId && !sectionOrdinals.has(entry.sectionId)) sectionOrdinals.set(entry.sectionId, ordinal++);
    row(stashRows.get(entry.rowId), "stash", parentId, index, ordinal++, sectionById.get(entry.sectionId));
  }
  sections.forEach((item, index) =>
    add("section", item.id, "stash", null, index, own(item), item,
      { ordinal: sectionOrdinals.get(item.id) ?? ordinal++, sectionId: item.id, sectionTitle: item.title }));
  ordered.stash.sort((a, b) => a.ordinal - b.ordinal);
  let supportIndex = 0;
  for (const bundle of bundles) for (const item of bundle.supportingItems)
    add("supporting_item", item.id, "stash", null, supportIndex++, own(item), item, { ordinal: ordinal++ });
  const researchCounts = new Map();
  for (const item of document.stashResearchItems ?? []) {
    const parentId = item.noteRowId ?? item.sectionId ?? null;
    const index = researchCounts.get(parentId) ?? 0;
    researchCounts.set(parentId, index + 1);
    add("stash_item", item.id, "stash", parentId, index, own(item), item, { ordinal: ordinal++,
      sectionId: item.sectionId ?? null, sectionTitle: sectionById.get(item.sectionId)?.title ?? null });
  }
  let draftOrdinal = document.activeDraft.blocks.length + document.activeDraft.supportingItems.length;
  for (const [surface, items] of [["transition", document.rowTransitions ?? []],
    ["audio_cue", document.rowAudioSpans ?? []], ["reference", document.rowReferences ?? []]]) {
    items.forEach((item, index) => add(surface, item.id, "draft", null, index, own(item), item,
      { ordinal: draftOrdinal++ }));
  }
  return { entities, rows, ordered };
}

function matchesSide(side, entity) {
  return !entity ? side === null : record(side) && side.area === entity.area &&
    side.parentId === entity.parentId && side.index === entity.index &&
    record(side.content) && sameSavedContent(side.content, entity.content);
}
const location = entity => entity ? {
  area: entity.area, parentId: entity.parentId, index: entity.index, ordinal: entity.ordinal,
  sectionId: entity.sectionId, sectionTitle: entity.sectionTitle, rowId: entity.rowId, item: entity.item,
} : null;

export function verifyStructuredComparison(diff, basis, checkpoint, before, after) {
  const exact = (view, revision, digest) => view?.projectId === basis.projectId &&
    view.revision === revision && view.digest === digest &&
    view.attribution?.revision === revision && view.attribution.digest === digest &&
    view.document?.projectId === basis.projectId && view.document.id === basis.documentId;
  if (!basis || !checkpoint || checkpoint.projectId !== basis.projectId ||
      checkpoint.documentId !== basis.documentId ||
      !uint(checkpoint.sourceRevision) || checkpoint.sourceRevision > basis.revision ||
      !exact(before, checkpoint.sourceRevision, checkpoint.sourceDigest) ||
      !exact(after, basis.revision, basis.digest) ||
      diff?.projectId !== basis.projectId ||
      !sameSavedContent(diff.from, before.attribution) ||
      !sameSavedContent(diff.to, after.attribution)) throw unavailable();
  const s = diff.structured;
  if (!record(s) || !Array.isArray(s.changes) || !uint(s.totalChanges) ||
      s.changes.length !== Math.min(200, s.totalChanges) ||
      s.truncated !== (s.totalChanges > s.changes.length) ||
      (before.revision === after.revision && s.totalChanges !== 0)) throw unavailable();
  const left = snapshotIndex(before.document), right = snapshotIndex(after.document);
  const seen = new Set();
  for (const change of s.changes) {
    if (!record(change) || !nonempty(change.entityId) || !Array.isArray(change.kinds) ||
        !change.kinds.length || change.kinds.some(kind => !kinds.has(kind)) ||
        new Set(change.kinds).size !== change.kinds.length || !Array.isArray(change.fields) ||
        change.fields.some(field => !nonempty(field))) throw unavailable();
    const key = keyOf(change.surface, change.entityId);
    const a = left.entities.get(key), b = right.entities.get(key);
    if (seen.has(key) || (!a && !b) || !matchesSide(change.before, a) ||
        !matchesSide(change.after, b)) throw unavailable();
    seen.add(key);
    if (!a || !b) {
      if (change.kinds.length !== 1 || change.kinds[0] !== (!a ? "added" : "removed") ||
          change.fields.length) throw unavailable();
    } else {
      const fields = [...new Set([...Object.keys(a.content), ...Object.keys(b.content)])]
        .filter(field => !sameSavedContent(a.content[field], b.content[field])).sort(compare);
      if (change.kinds.includes("added") || change.kinds.includes("removed") ||
          change.kinds.includes("edited") !== (fields.length > 0) ||
          !sameSavedContent([...change.fields].sort(compare), fields)) throw unavailable();
    }
  }
  return s;
}

// Place a removed passage next to its nearest surviving old neighbor, not at
// a misleading current array offset. Different parents/areas never share an index.
function passageOrder(before, after, left, right) {
  if (after) return [areaOrder[after.area], after.ordinal, 0, before?.ordinal ?? 0];
  const area = before.area;
  const old = left.ordered[area] ?? [];
  const surviving = entity => {
    const retained = right.entities.get(entity.key);
    return retained?.area === area ? retained : null;
  };
  for (const entity of old) if (entity.ordinal > before.ordinal) {
    const retained = surviving(entity);
    if (retained) return [areaOrder[area], retained.ordinal, -1, before.ordinal];
  }
  for (let i = old.length - 1; i >= 0; i--) if (old[i].ordinal < before.ordinal) {
    const retained = surviving(old[i]);
    if (retained) return [areaOrder[area], retained.ordinal, 1, before.ordinal];
  }
  return [areaOrder[area], before.ordinal, -1, before.ordinal];
}

/** One passage per stable row (including its cards), or non-row entity.
 * Each member retains its actual old/new locations, even for a card moved
 * between rows. Renderer consumers must not infer absent sides from the group.
 */
export function projectVisualPassages(before, after, changes) {
  const left = snapshotIndex(before), right = snapshotIndex(after), groups = new Map();
  for (const change of changes) {
    const key = keyOf(change.surface, change.entityId);
    const a = left.entities.get(key), b = right.entities.get(key);
    if (!a && !b) throw unavailable();
    const rowId = b?.rowId ?? a?.rowId;
    const groupKey = rowId ? keyOf("row", rowId) : key;
    let group = groups.get(groupKey);
    if (!group) {
      const oldAnchor = rowId ? left.rows.get(rowId) : a;
      const newAnchor = rowId ? right.rows.get(rowId) : b;
      group = { key: groupKey, surface: rowId ? "row" : change.surface, entityId: rowId ?? change.entityId,
        before: location(oldAnchor), after: location(newAnchor), changes: [],
        order: passageOrder(oldAnchor, newAnchor, left, right) };
      groups.set(groupKey, group);
    }
    group.changes.push({ ...change, beforeLocation: location(a), afterLocation: location(b) });
  }
  return [...groups.values()].sort((a, b) => {
    for (let i = 0; i < a.order.length; i++) if (a.order[i] !== b.order[i]) return a.order[i] - b.order[i];
    return compare(a.key, b.key);
  });
}
