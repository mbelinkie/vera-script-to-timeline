import { pendingStashActions } from "./z56-pending-stash.js";
// The Extras view (TL1107 r4, Stash's "From the script"): a read-only projection
// of the authorized saved document. An extra is a saved Stash row whose bundle
// left the script and kept its original gap (section and anchor row). No sample
// content from the design is a source of anything here.
import { projectZ44, clipPresentation, stashedStill } from "./z44-stash-model.js";
import { rowGaps } from "../row-model.js";
import { captureSavedPlacement, captureStashGroupPlacement } from "../stash-actions.js";
import { captureSelectedWordsPlacement, selectedDropPlacement } from "../visual-selection.js";
import { projectReturnCards } from "./z35-data.js";
import { sameAuthoringJsonV2 as same } from "../../../contracts/browser/authoring-v2-json.js";
import { matchesQuoteDestination } from "./z54-quote-placement-model.js";
import { rowHasApproximateTimes } from "./approximate-times.js";
import { plainResearchCard } from "../plain-research-card.js";

// TL1107 r4's helpers (FMT, OPEN, Q), the same words for the same input.
const clock = ms => { const s = Math.max(0, Math.round(ms / 1000)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
export const OPEN = (words, n = 5) => {
  const parts = String(words || "").split(/\s+/u).filter(Boolean);
  return parts.slice(0, n).join(" ") + (parts.length > n ? "…" : "");
};
export const Q = text => "“" + text + "”";
const pl = (n, one, many) => n + " " + (n === 1 ? one : many);
const hasWords = row => typeof row?.text === "string" && row.text.trim().length > 0;

// The saved script, in order: its sections and the rows that are live in it.
function liveScript(document) {
  const sections = [], rows = [];
  let sectionId = null;
  for (const block of document.activeDraft?.blocks ?? []) {
    if (!block || typeof block.id !== "string") continue;
    if (block.type === "section") {
      sectionId = block.id;
      sections.push({ id: block.id, title: block.title || "Untitled section" });
    } else if (["narration", "direction", "note_draft", "visual_only"].includes(block.type)) {
      rows.push({ id: block.id, sectionId, row: block });
    }
  }
  return { sections, rows };
}

// Resolve the historical place against the current adjacency. A deleted
// original heading wins over a surviving anchor; an empty original section
// is still a real gap. Do not guess from the other neighbour of a lost anchor.
export function originalExtraGap(document, origin) {
  const blocks = document?.activeDraft?.blocks;
  if (!Array.isArray(blocks) || !origin ||
      !["sectionId", "afterRowId", "beforeRowId"].every(key =>
        origin[key] === null || typeof origin[key] === "string" && origin[key].length > 0)) return null;
  const { sectionId, afterRowId, beforeRowId } = origin;
  if (sectionId !== null && !blocks.some(block => block.type === "section" && block.id === sectionId)) return null;
  const gaps = rowGaps(blocks);
  return gaps.find(gap => gap.sectionId === sectionId && gap.afterRowId === null && gap.beforeRowId === null) ??
    (afterRowId !== null ? gaps.find(gap => gap.afterRowId === afterRowId) :
      beforeRowId !== null ? gaps.find(gap => gap.beforeRowId === beforeRowId) : null) ?? null;
}

const sameGap = (a, b) => !!a && !!b && a.sectionId === b.sectionId &&
  a.afterRowId === b.afterRowId && a.beforeRowId === b.beforeRowId;
const completed = entry => entry.row.stashChecklist?.completed === true;

// Use the canonical group order, not a row's position in a filtered view.
// Mixed provenance cannot prove one original group destination. Compact
// clips need a separate cue/placement decision; a row gap is not a word anchor.
function directRestore(document, entry, members, gap, gapOf) {
  const destination = originalExtraGap(document, gap);
  if (!destination || entry.kind !== "row") return null;
  if (entry.groupId) {
    if (!members.every(member => sameGap(gap, gapOf.get(member.rowId)))) return null;
    return { kind: "place_stash_group", groupId: entry.groupId, destination };
  }
  const kind = entry.parentRowId === null && !entry.hasChildren ? "restore_stash_rows" : "place_stash_rows";
  if (kind === "place_stash_rows" && completed(entry)) return null;
  return { kind, rowIds: [entry.rowId], destination, includeDescendants: kind === "place_stash_rows" ? false : undefined };
}

export function captureExtraRestore(document, rowId) {
  const plan = projectZ68(document)?.extras.find(item => item.id === rowId)?.restorePlan;
  if (!plan) return null;
  if (plan.kind === "restore_visual_cue" || plan.kind === "restore_quote_cue") {
    const source = captureExtraSource(document, rowId);
    return source && Object.freeze({ ...plan, rowIds: Object.freeze(plan.rowIds),
      source: Object.freeze({ ...source, ids: Object.freeze(source.ids) }) });
  }
  if (plan.kind === "place_stash_group") {
    const intent = captureStashGroupPlacement(document, plan.groupId, plan.destination);
    return intent ? Object.freeze({ ...intent, kind: plan.kind }) : null;
  }
  return captureSavedPlacement(document, plan.kind, plan.rowIds, plan.destination, plan.includeDescendants);
}

// TL1107 rowLabel: a row by its first five words, or "Visual only".
const rowLabel = row => hasWords(row) ? OPEN(row.text, 5) : "Visual only";

// A visual-only row's line: its clip's title and length (TL1107 voClip.t · FMT).
function visualLine(row) {
  const range = row?.researchClip?.loggedSelection;
  const still = stashedStill(row);
  const { title, duration } = clipPresentation(row);
  if (still) return { title: still.displayName || still.researchStill.title || title, text: still.displayName || still.researchStill.title || title };
  if (plainResearchCard(row?.researchClip)) return { title, text: title + " · " + duration };
  const length = Number.isFinite(range?.exportStartMs) && Number.isFinite(range?.exportEndMs) && range.exportEndMs >= range.exportStartMs
    ? " · " + clock(range.exportEndMs - range.exportStartMs) : "";
  return { title, text: row?.researchClip || row?.payload?.displayName ? title + length : "Visual only" };
}

export function projectZ68(document) {
  const stash = projectZ44(document);
  if (!stash) return null;
  const gapOf = new Map(), cueOf = new Map();
  for (const bundle of document.stash ?? []) {
    for (const row of bundle.rows) {
      if (bundle.originalGap) gapOf.set(row.id, bundle.originalGap);
      if (bundle.originalVisualCue && bundle.rows.length === 1) cueOf.set(row.id, bundle.originalVisualCue);
    }
  }
  const script = liveScript(document);
  const sectionById = new Map(script.sections.map(section => [section.id, section]));
  const liveIndex = new Map(script.rows.map((row, index) => [row.id, index]));
  const entries = stash.sections.flatMap(section => section.entries);
  const byId = new Map(entries.map(entry => [entry.rowId, entry]));
  const title = id => id === null ? "Start of the script" : sectionById.get(id)?.title ?? "Deleted section";

  // Each extra once: a saved group is one item, its rows inside it.
  const extras = [], seenGroups = new Set();
  let notes = 0, all = 0;
  for (const entry of entries) {
    // Attached footage is a separate Notes/All item, not an outline row.
    if (entry.attachment) { notes++; all++; }
    if (entry.groupId && seenGroups.has(entry.groupId)) continue;
    const members = entry.groupId ? document.stashGroups.find(group => group.id === entry.groupId).rowIds.map(id => byId.get(id)) : [entry];
    if (entry.groupId) seenGroups.add(entry.groupId);
    const gap = ["row", "clip"].includes(entry.kind) ? members.map(member => gapOf.get(member.rowId)).find(Boolean) : undefined;
    const origin = members.map(member => cueOf.get(member.rowId)).find(Boolean);
    if (!gap && !origin) { notes += members.length; all += members.length; continue; }
    all++;
    if (entry.parentRowId !== null) notes++;
    extras.push({ entry, members, gap, origin, index: extras.length });
  }
  const research = stash.sections.reduce((n, section) => n + section.research.length +
    section.entries.reduce((m, entry) => m + entry.research.length, 0), 0);
  notes += research;
  all += research;

  const items = extras.map(({ entry, members, gap, origin, index }) => {
    const sectionId = (origin ?? gap).sectionId ?? null, deleted = sectionId !== null && !sectionById.has(sectionId);
    const sectionTitle = title(sectionId);
    const group = members.length > 1, row = entry.row, clip = entry.kind === "clip", visual = !group && !clip && !hasWords(row);
    const anchor = script.rows.find(live => live.id === (origin ? origin.rowId : gap.afterRowId));
    const next = !origin && gap.afterRowId === null ? script.rows.find(live => live.id === gap.beforeRowId) : undefined;
    const sectionEmpty = !origin && !deleted && !script.rows.some(live => live.sectionId === sectionId);
    let where = "";
    const cue = origin && !entry.groupId && !entry.hasChildren && !completed(entry) ? originalCueSelection(document, origin) : null;
    if (origin) {
      where = cue ? "On " + Q(cue.text.slice(cue.startOffset, cue.endOffset)) + " in " + Q(rowLabel(anchor.row)) +
        (anchor.sectionId !== sectionId ? " · its row is now in " + title(anchor.sectionId) : "") : "Its original words or row are gone or changed";
    } else if (deleted) where = "";
    else if (sectionEmpty) { where = sectionTitle + " is empty · Restore makes " + (group ? "these its only rows" : "this its only row"); }
    else if (anchor) {
      where = "After " + Q(rowLabel(anchor.row)) + (anchor.sectionId !== sectionId ? " · its row is now in " + title(anchor.sectionId) : "");
    } else if (gap.afterRowId === null && next) {
      // Stashed from the top of its section: the saved gap is "before the next
      // row", still a valid place while that row is live (stash-actions.js rowGaps).
      where = "Before " + Q(rowLabel(next.row)) + (next.sectionId !== sectionId ? " · its row is now in " + title(next.sectionId) : "");
    } else where = "Its place in the script is gone";
    const restorePlan = origin ? (cue ? { kind: "restore_visual_cue", rowIds: [entry.rowId], cue } : null) : directRestore(document, entry, members, gap, gapOf);
    const restoreOne = Boolean(restorePlan);
    const parent = entry.parentRowId !== null ? byId.get(entry.parentRowId) : null;
    if (parent) where += (where ? " · " : "") + "Under note " + Q(OPEN(parent.row.text, 5));
    const line = visual ? visualLine(row) : clip ? clipPresentation(row) : null;
    const sum = group ? members.length + " rows, " + Q(OPEN(members[0].row.text, 4)) + " to " + Q(OPEN(members.at(-1).row.text, 4))
      : clip ? "Clip " + Q(line.title) : visual ? "Visual-only row " + Q(line.title) : "Row " + Q(OPEN(row.text, 6));
    const plain = deleted && !origin ? "" : where;
    return {
      id: entry.rowId, restorePlan, ...(origin && !entry.groupId ? { visualCue: true } : {}), kind: group ? "group" : clip ? "clip" : "row", sectionId, sectionTitle, deleted, sectionEmpty, index,
      // Script order of its place: after its anchor, or just before its next row;
      // items with no live place sort last in their section.
      order: anchor ? liveIndex.get(anchor.id) : next ? liveIndex.get(next.id) - 0.5 : Infinity,
      badge: group ? members.length + " ROWS" : clip ? "CLIP" : visual ? "VISUAL ROW" : "ROW",
      text: group ? "" : clip ? line.title : visual ? line.text : row.text,
      ...(clip ? { duration: line.duration } : {}),
      approximateTimes: clip ? line.approximateTimes : visual && rowHasApproximateTimes(row),
      first: group ? members[0].row.text ?? "" : "", last: group ? members.at(-1).row.text ?? "" : "",
      sum, where: plain,
      restore: restoreOne ? "Restore" : "Restore in Sorting…",
      restoreAria: restoreOne ? "Restore: " + plain : "Restore in Sorting. " + plain,
      why: origin ? (restoreOne ? "" : "Sorting opens with it waiting for a row; choose one, then its words.") : deleted ? "Its section was deleted. Sorting opens with it at the end of the nearest section." :
        restoreOne ? "" : "Sorting opens with it waiting for a row; choose one, then its words.",
      aria: "From " + sectionTitle + (deleted ? ", section deleted" : "") + ". " + sum + (clip ? ", " + line.duration.replace(" · ", ", ") : "") + (plain ? ". " + plain : ""),
      rows: group ? members.length : 1, visual,
    };
  });

  for (const saved of stash.scriptResearch ?? []) {
    const origin = saved.originalQuoteCue, sectionId = origin.sectionId ?? null;
    const sectionTitle = title(sectionId), deleted = sectionId !== null && !sectionById.has(sectionId);
    const anchor = script.rows.find(live => live.id === origin.rowId);
    const cue = originalCueSelection(document, origin);
    const where = cue ? "On " + Q(cue.text.slice(cue.startOffset, cue.endOffset)) + " in " + Q(rowLabel(anchor.row)) +
      (anchor.sectionId !== sectionId ? " · its row is now in " + title(anchor.sectionId) : "") : "Its original words or row are gone or changed";
    const text = saved.quote.displayText, sum = "Quote " + Q(OPEN(text, 6));
    items.push({
      id: saved.id, kind: "quote", quoteCue: true, sectionId, sectionTitle, deleted, sectionEmpty: false,
      index: items.length, order: anchor ? liveIndex.get(anchor.id) : Infinity, badge: "QUOTE", text,
      detail: [saved.quote.speakerName, saved.quote.speakerTitle, saved.quote.citationText].filter(Boolean).join(" · "),
      sourceRemoved: saved.quote.sourceRemoved === true,
      sum, where, restorePlan: cue ? { kind: "restore_quote_cue", rowIds: [saved.id], cue } : null,
      restore: cue ? "Restore" : "Restore in Sorting…", restoreAria: (cue ? "Restore: " : "Restore in Sorting. ") + sum,
      why: cue ? "" : "Sorting opens with it waiting for a row; choose one, then its words.",
      aria: "From " + sectionTitle + ". " + sum + ". " + where, rows: 1, visual: false,
    });
    all++;
  }

  // TL1107 ordered(): script order of the section (deleted last), then the anchor's place.
  const sectionOrder = id => id === null ? -1 : sectionById.has(id) ? script.sections.findIndex(section => section.id === id) : 100;
  items.sort((a, b) => sectionOrder(a.sectionId) - sectionOrder(b.sectionId) || a.order - b.order || a.index - b.index);
  const counts = new Map();
  for (const item of items) counts.set(item.sectionId, (counts.get(item.sectionId) ?? 0) + 1);
  const keyOf = id => id ?? "_start";
  const used = [...new Set(items.map(item => item.sectionId))];
  const live = used.filter(id => id === null || sectionById.has(id)), gone = used.filter(id => id !== null && !sectionById.has(id));
  const options = [{ key: "all", label: "All sections (" + items.length + ")" },
    ...live.map(id => ({ key: keyOf(id), label: title(id) + " (" + counts.get(id) + ")" })),
    ...gone.map(id => ({ key: keyOf(id), label: title(id) + " · deleted (" + counts.get(id) + ")" }))];
  const blocks = [...live, ...gone].map(id => {
    const own = items.filter(item => item.sectionId === id), first = own[0];
    return { key: keyOf(id), title: title(id), items: own,
      sub: (first.deleted ? "section deleted · " : first.sectionEmpty ? "section is empty · " : "") + pl(own.length, "item", "items") };
  });
  return { extras: items, blocks, options, counts: { notes, script: items.length, all } };
}

// TL1107 breakdown() for the From the script view.
export function extrasBreakdown(extras) {
  const c = { row: 0, vo: 0, grp: 0, inGrp: 0, clip: 0, quote: 0 };
  for (const item of extras) {
    if (item.kind === "group") { c.grp++; c.inGrp += item.rows; } else if (item.kind === "clip") c.clip++; else if (item.kind === "quote") c.quote++; else if (item.visual) c.vo++; else c.row++;
  }
  const parts = [];
  if (c.row) parts.push(pl(c.row, "row", "rows"));
  if (c.vo) parts.push(pl(c.vo, "visual-only row", "visual-only rows"));
  if (c.grp) parts.push(pl(c.grp, "group", "groups") + " (" + c.inGrp + " rows inside)");
  if (c.clip) parts.push(pl(c.clip, "clip", "clips"));
  if (c.quote) parts.push(pl(c.quote, "quote", "quotes"));
  return parts.length ? "From the script · " + pl(extras.length, "saved item", "saved items") + ": " + parts.join(" · ") +
    (c.grp ? ". A group counts as one item." : "") : "Nothing here";
}

// TL1107 xCount: the line under the section filter.
export function extrasCountLine(model, section, canEdit) {
  const block = model.blocks.find(candidate => candidate.key === section);
  const lead = section === "all" || !block
    ? pl(model.extras.length, "saved item", "saved items") + " from the script, grouped by the section they came from"
    : block.items.length + " of " + model.extras.length + " from " + block.title + (block.items[0].deleted ? " (deleted)" : "");
  return lead + ". Not part of the build until restored." + (canEdit ? " Restore puts one back where it was; drag to choose a place." : "");
}

// Capture the saved source, including complete group and bundle metadata.
export function captureExtraSource(document, id) {
  const item = projectZ68(document)?.extras.find(candidate => candidate.id === id);
  if (!item) return null;
  if (item.quoteCue) {
    const quote = document.stashResearchItems?.find(saved => saved.id === id && saved.kind === "quote" && saved.originalQuoteCue);
    return quote && { projectId: document.projectId, documentId: document.id, id, ids: [id],
      groupId: null, kind: "quote", quoteCue: true, label: item.sum, snapshot: JSON.stringify(quote) };
  }
  const group = document.stashGroups?.find(group => group.rowIds.includes(id));
  const ids = group?.rowIds ?? [id];
  const bundles = (document.stash ?? []).filter(bundle => bundle.rows.some(row => ids.includes(row.id)));
  if (ids.some(id => !bundles.some(bundle => bundle.rows.some(row => row.id === id)))) return null;
  return { projectId: document.projectId, documentId: document.id, id, ids: [...ids],
    groupId: group?.id ?? null, kind: item.kind, ...(item.visualCue ? { visualCue: true } : {}), label: item.sum,
    snapshot: JSON.stringify([bundles, document.stashOutline?.filter(entry => ids.includes(entry.rowId)), group ?? null]) };
}

export function sameExtraSource(document, source) {
  const fresh = source && captureExtraSource(document, source.id);
  return !!fresh && fresh.projectId === source.projectId && fresh.documentId === source.documentId &&
    fresh.kind === source.kind && fresh.quoteCue === source.quoteCue && fresh.visualCue === source.visualCue &&
    same(fresh.ids, source.ids) && fresh.groupId === source.groupId && fresh.snapshot === source.snapshot;
}

export function extraMenuItems(document, id, trial, writable) {
  const pending = pendingStashActions(trial, id, writable);
  if (pending.length) return pending;
  const item = projectZ68(document)?.extras.find(item => item.id === id);
  if (!item || !writable) return [];
  const placed = trial?.placed?.includes(id);
  const held = trial?.held?.some(source => source.id === id);
  const action = (key, label, sub) => ({ key, label, wired: true, ...(sub ? { sub } : {}) });
  if (placed || held) return [
    ...(held ? [action("choose", (item.kind === "clip" || item.visualCue || item.quoteCue) ? "Attach to row…" : "Choose a place…")] : []),
    action("cancel-extra", "Cancel placement"),
  ];
  if (trial) return [action("add-extra", "Add to Sorting")];
  const back = item.restorePlan
    ? item.sectionEmpty ? "Back in " + item.sectionTitle : "Back " + item.where.charAt(0).toLowerCase() + item.where.slice(1)
    : (item.kind === "clip" || item.visualCue || item.quoteCue) && !item.deleted ? "Choose a row and its words in Sorting" : "Its place is gone; choose one in Sorting";
  return [action("restore-extra", item.restore, back),
    action("elsewhere", "Place elsewhere in Sorting…", (item.kind === "clip" || item.visualCue || item.quoteCue) ? "Choose a different row and words" : "Choose a different row"),
    ...(!item.quoteCue ? [action("duplicate-extra", "Duplicate"), action("delete", "Delete")] : [])];
}

export function extraCueRows(document) {
  return (document?.activeDraft?.blocks ?? []).filter(row => row.type === "narration" &&
    row.state === "active" && !row.plainDirection && Number.isSafeInteger(row.version) &&
    row.version > 0 && row.version < Number.MAX_SAFE_INTEGER - 1 &&
    Number.isSafeInteger(row.primaryVisualSequence?.version) && row.primaryVisualSequence.version > 0 &&
    row.primaryVisualSequence.version < Number.MAX_SAFE_INTEGER - 1 &&
    row.tokens?.some(token => token.spoken !== false && token.id &&
      Number.isSafeInteger(token.startOffset) && Number.isSafeInteger(token.endOffset)));
}

export function extraCueSelection(document, rowId, startTokenId, endTokenId) {
  const row = extraCueRows(document).find(row => row.id === rowId);
  return row ? captureSelectedWordsPlacement(document, { kind: "selected_words", rowId,
    expectedRowVersion: row.version, expectedSequenceVersion: row.primaryVisualSequence.version,
    startTokenId, endTokenId }) : null;
}

// An original cue proves the entire spoken interval, not just surviving
// endpoints. Identical words in another row or inserted words between the
// endpoints must never become an automatic destination.
export function originalCueSelection(document, origin) {
  if (!origin || !Array.isArray(origin.tokenIds) || !origin.tokenIds.length) return null;
  const cue = extraCueSelection(document, origin.rowId, origin.startTokenId, origin.endTokenId);
  if (!cue) return null;
  const row = extraCueRows(document).find(row => row.id === origin.rowId);
  const ids = row.tokens.filter(token => token.spoken !== false &&
    token.endOffset > cue.startOffset && token.startOffset < cue.endOffset).map(token => token.id);
  return ids.length === origin.tokenIds.length && ids.every((id, i) => id === origin.tokenIds[i]) ? cue : null;
}

// The writer must verify the original intent again against its saved head.
// A lost source is distinct from a destination which now requires Sorting.
export function resolveExtraCueRestore(document, intent, makeId) {
  if (intent?.kind !== "restore_visual_cue" || !sameExtraSource(document, intent.source))
    return { ok: false, message: "The saved item changed. Choose it again." };
  const fresh = captureExtraRestore(document, intent.source.id);
  if (!fresh || fresh.kind !== intent.kind || !same(fresh.cue, intent.cue))
    return { ok: false, chooseDestination: true, message: "The original words changed. Choose a destination in Sorting." };
  if (!same(fresh.source, intent.source) || !same(fresh.rowIds, intent.rowIds))
    return { ok: false, message: "The saved item changed. Choose it again." };
  const batch = extraTransferOperations(document, fresh.source, { cue: intent.cue, restoreOriginal: true }, makeId);
  return batch ? { ok: true, batch } : { ok: false, message: "The saved visual could not be restored." };
}

export function resolveQuoteCueRestore(document, intent) {
  if (intent?.kind !== "restore_quote_cue" || !sameExtraSource(document, intent.source))
    return { ok: false, message: "The saved quote changed. Choose it again." };
  const fresh = captureExtraRestore(document, intent.source.id);
  const placement = fresh && same(fresh.cue, intent.cue) && selectedDropPlacement(document, intent.cue);
  return placement ? { ok: true, placement } :
    { ok: false, chooseDestination: true, message: "The original words changed. Choose a row and its words in Sorting." };
}

export function matchesQuoteRestore(before, next, source, placement) {
  if (!sameExtraSource(before, source) || !source.quoteExpected ||
      next?.id !== before.id || next.projectId !== before.projectId ||
      !same(next.activeDraft?.blocks.map(row => row.id), before.activeDraft.blocks.map(row => row.id)) ||
      !same(next.stashResearchItems ?? [], before.stashResearchItems.filter(item => item.id !== source.id))) return false;
  const priorIds = new Set(before.activeDraft.blocks.flatMap(row => (row.overlayEvents ?? []).map(event => event.id)));
  const additions = next.activeDraft.blocks.flatMap(row => (row.overlayEvents ?? [])
    .filter(event => !priorIds.has(event.id)).map(event => ({ row, event })));
  if (additions.length !== 1) return false;
  const { row, event } = additions[0], box = event.quoteBox, expected = source.quoteExpected;
  const start = event.timing?.start, end = event.timing?.end;
  return placement?.kind === "selected_words" && event.timing?.kind === "timed" &&
    start?.kind === "word" && end?.kind === "audible_word_end" &&
    start.anchor?.blockId === row.id && end.anchor?.blockId === row.id &&
    start.anchor.affinity === "before" && end.anchor.affinity === "after" && !!box && ["researchProjectId", "researchSourceId", "researchQuoteId", "researchQuoteVersion",
    "displayText", "speakerName", "speakerTitle", "citationText", "italicSpan", "templateRevision",
    "templateProjectRevisionId", "citationOverridden", "sourceRemoved"].every(key => same(box[key], expected[key])) &&
    matchesQuoteDestination(before, placement, row, event, next);
}

export function canAttachExtraToWords(row, source) {
  if (source.quoteCue) return true;
  return !source.groupId && !!row && (row.type === "visual_only" && !row.clearedNarration &&
    !row.additionalVisuals?.length || !!stashedStill(row));
}

export function extraTransferOperations(document, source, choice, makeId) {
  if (!sameExtraSource(document, source)) return null;
  if (source.quoteCue) {
    const placement = choice?.cue && selectedDropPlacement(document, choice.cue);
    const review = source.quoteReview;
    if (!placement || !review || !/^[0-9a-f]{64}$/u.test(review.proof ?? "") ||
        !["current", "changed", "removed"].includes(review.kind) ||
        review.kind === "changed" && !["use_current", "keep_saved"].includes(review.choice)) return null;
    return { kind: "restore_quote", itemId: source.id, placement, review: structuredClone(review), seed: makeId() };
  }
  const bundle = document.stash?.find(bundle => bundle.rows.some(row => row.id === source.id));
  const row = bundle?.rows.find(row => row.id === source.id);
  if (choice?.cue) {
    if (!canAttachExtraToWords(row, source)) return null;
    const cue = selectedDropPlacement(document, choice.cue);
    if (!cue) return null;
    if (choice.restoreOriginal && !same(originalCueSelection(document, bundle.originalVisualCue), choice.cue)) return null;
    const slotId = makeId();
    return { kind: "batch", operations: [
      { kind: "command", command: { kind: "insert_stash_visual", stashRowId: source.id,
        destinationRowId: cue.rowId, destinationSlotId: slotId } },
      { kind: "visual", expectedSequenceVersion: cue.expectedSequenceVersion + 1,
        command: { kind: "attach_visual_to_words", blockId: cue.rowId, slotId,
          startTokenId: cue.startTokenId, endTokenId: cue.endTokenId,
          ...(choice.restoreOriginal ? { restoreCutaways: bundle.originalVisualCue.cameraCutaways ?? [] } : {}) } },
    ] };
  }
  if (!choice?.gap) return null;
  if (source.kind === "clip") {
    const range = row.visualOnlyTiming?.selectedSourceRange;
    if (!range || !Number.isSafeInteger(range.startFrame) || range.startFrame < 0 ||
        !Number.isSafeInteger(range.durationFrames) || range.durationFrames <= 0 ||
        !Number.isSafeInteger(range.startFrame + range.durationFrames)) return null;
  }
  if (source.groupId) {
    const intent = captureStashGroupPlacement(document, source.groupId, choice.gap);
    return intent && { kind: "command", command: { kind: "place_stash_group", groupId: source.groupId, destination: intent.destination } };
  }
  const entry = projectZ44(document)?.sections.flatMap(section => section.entries).find(entry => entry.rowId === source.id);
  if (!entry || completed(entry)) return null;
  const kind = entry.kind === "row" && entry.parentRowId === null && !entry.hasChildren ? "restore_stash_rows" : "place_stash_rows";
  const intent = captureSavedPlacement(document, kind, [source.id], choice.gap, kind === "place_stash_rows" ? false : undefined);
  return intent && { kind: "command", command: { kind, rowIds: [source.id], destination: intent.destination,
    ...(kind === "place_stash_rows" ? { includeDescendants: false } : {}) } };
}

// Verify the accepted transfer before handing its document to the save queue.
export function matchesExtraCueRestore(before, batch, result) {
  const next = result?.document;
  if (result?.ok !== true || result.changed !== true || next?.id !== before.id ||
      next.projectId !== before.projectId || next.schemaVersion !== before.schemaVersion ||
      next.rowEditRevision !== (before.rowEditRevision ?? 0) + 1 ||
      !Array.isArray(next.activeDraft?.blocks) || !Array.isArray(next.activeDraft?.supportingItems)) return false;
  const [insert, attach] = batch.operations.map(item => item.command);
  const source = before.stash.flatMap(bundle => bundle.rows).find(row => row.id === insert.stashRowId);
  const priorRows = before.activeDraft.blocks, rows = next.activeDraft.blocks;
  if (!same(priorRows.map(row => [row.id, row.type]), rows.map(row => [row.id, row.type]))) return false;
  const priorStash = before.stash.flatMap(bundle => bundle.rows).filter(row => row.id !== insert.stashRowId);
  const remaining = (next.stash ?? []).flatMap(bundle => bundle.rows);
  if (!same(priorStash, remaining) || next.stashOutline?.some(entry => entry.rowId === insert.stashRowId)) return false;
  const row = rows.find(row => row.id === insert.destinationRowId);
  const prior = priorRows.find(candidate => candidate.id === row?.id);
  if (!row || row.type !== "narration" || !same(row.tokens, prior.tokens) || row.text !== prior.text ||
      rows.some((other, i) => other.id !== row.id && !same(other, priorRows[i]))) return false;
  const slot = row.primaryVisualSequence?.slots.find(slot => slot.kind === "content" && slot.id === insert.destinationSlotId);
  const range = source?.visualOnlyTiming?.selectedSourceRange;
  const expectedPayload = stashedStill(source) ?? (source?.payload && {
    ...source.payload, sourceUsage: range ? { sourceInFrame: range.startFrame } : null,
    ...(range ? { selectedSourceRange: range } : {}),
    ...(source.researchClip ? { researchClip: source.researchClip } : {}),
    ...(source.frameBinding ? { frameBinding: source.frameBinding } : {}),
  });
  if (!slot || !expectedPayload || !same(slot.payload, expectedPayload) || row.unattachedVisuals?.some(item => item.slotId === slot.id)) return false;
  const spoken = row.tokens.filter(token => token.spoken !== false);
  const start = spoken.findIndex(token => token.id === attach.startTokenId);
  const end = spoken.findIndex(token => token.id === attach.endTokenId);
  const projection = projectReturnCards(row, rows);
  const cards = projection.cards.filter(card => card.slotId === slot.id);
  if (!projection.renderable || start < 0 || end < start || !cards.length ||
      cards[0].startTokenIndex !== start || cards.at(-1).endTokenIndexExclusive !== end + 1) return false;
  if (attach.restoreCutaways !== undefined) {
    const previous = projectReturnCards(prior, priorRows);
    if (!previous.renderable) return false;
    const intervals = (list, id) => list.filter(card => card.slotId === id)
      .map(card => [card.startTokenIndex, card.endTokenIndexExclusive]);
    for (const existing of prior.primaryVisualSequence.slots.filter(item => item.kind === "content" && item.payload.kind !== "on_camera")) {
      const nextSlot = row.primaryVisualSequence.slots.find(item => item.kind === "content" && item.id === existing.id);
      if (!nextSlot || !same(nextSlot.payload, existing.payload)) return false;
      // If the restored card is inside a surviving parent, it takes its words back from
      // that parent, not from any of the other pictures. The parent shows on both sides of
      // the card, but maybe not right beside it: another cutaway can be its neighbour.
      const old = intervals(previous.cards, existing.id);
      const parent = old.length > 0 && old[0][0] < start && end + 1 < old.at(-1)[1];
      const expected = !parent ? old : old.flatMap(([from, to]) => to <= start || end + 1 <= from ? [[from, to]]
        : [[from, start], [end + 1, to]].filter(([first, last]) => first < last));
      if (!same(intervals(projection.cards, existing.id), expected)) return false;
    }
    for (const range of attach.restoreCutaways) {
      const from = spoken.findIndex(token => token.id === range.startTokenId);
      const to = spoken.findIndex(token => token.id === range.endTokenId) + 1;
      if (from <= start || to <= from || to > end ||
          !projection.cards.some(card => card.kind === "on_camera" &&
            card.startTokenIndex <= from && card.endTokenIndexExclusive >= to)) return false;
    }
  }
  return true;
}
