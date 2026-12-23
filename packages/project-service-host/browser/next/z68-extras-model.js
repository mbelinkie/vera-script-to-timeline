// The Extras view (TL1107 r4, Stash's "From the script"): a read-only projection
// of the authorized saved document. An extra is a saved Stash row whose bundle
// left the script and kept its original gap (section and anchor row). No sample
// content from the design is a source of anything here.
import { projectZ44, clipPresentation } from "./z44-stash-model.js";
import { rowHasApproximateTimes } from "./approximate-times.js";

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

// TL1107 rowLabel: a row by its first five words, or "Visual only".
const rowLabel = row => hasWords(row) ? OPEN(row.text, 5) : "Visual only";

// A visual-only row's line: its clip's title and length (TL1107 voClip.t · FMT).
function visualLine(row) {
  const range = row?.researchClip?.loggedSelection;
  const { title } = clipPresentation(row);
  const length = Number.isFinite(range?.exportStartMs) && Number.isFinite(range?.exportEndMs) && range.exportEndMs >= range.exportStartMs
    ? " · " + clock(range.exportEndMs - range.exportStartMs) : "";
  return { title, text: row?.researchClip || row?.payload?.displayName ? title + length : "Visual only" };
}

export function projectZ68(document) {
  const stash = projectZ44(document);
  if (!stash) return null;
  const gapOf = new Map();
  for (const bundle of document.stash ?? []) {
    for (const row of bundle.rows) if (bundle.originalGap) gapOf.set(row.id, bundle.originalGap);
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
    const gap = ["row", "clip"].includes(entry.kind) ? gapOf.get(entry.rowId) : undefined;
    if (!gap) { notes++; all++; continue; }
    if (entry.groupId && seenGroups.has(entry.groupId)) continue;
    const members = entry.groupId ? entries.filter(other => other.groupId === entry.groupId) : [entry];
    if (entry.groupId) seenGroups.add(entry.groupId);
    all++;
    if (entry.parentRowId !== null) notes++;
    extras.push({ entry, members, gap, index: extras.length });
  }
  const research = stash.sections.reduce((n, section) => n + section.research.length +
    section.entries.reduce((m, entry) => m + entry.research.length, 0), 0);
  notes += research;
  all += research;

  const items = extras.map(({ entry, members, gap, index }) => {
    const sectionId = gap.sectionId ?? null, deleted = sectionId !== null && !sectionById.has(sectionId);
    const sectionTitle = title(sectionId);
    const group = members.length > 1, row = entry.row, clip = entry.kind === "clip", visual = !group && !clip && !hasWords(row);
    const anchor = script.rows.find(live => live.id === gap.afterRowId);
    const next = gap.afterRowId === null ? script.rows.find(live => live.id === gap.beforeRowId) : undefined;
    const sectionEmpty = !deleted && !script.rows.some(live => live.sectionId === sectionId);
    let where = "", restoreOne = false;
    if (deleted) where = "";
    else if (sectionEmpty) { where = sectionTitle + " is empty · Restore makes " + (group ? "these its only rows" : "this its only row"); restoreOne = true; }
    else if (anchor) {
      where = "After " + Q(rowLabel(anchor.row)) + (anchor.sectionId !== sectionId ? " · its row is now in " + title(anchor.sectionId) : "");
      restoreOne = true;
    } else if (gap.afterRowId === null && next) {
      // Stashed from the top of its section: the saved gap is "before the next
      // row", still a valid place while that row is live (stash-actions.js rowGaps).
      where = "Before " + Q(rowLabel(next.row)) + (next.sectionId !== sectionId ? " · its row is now in " + title(next.sectionId) : "");
      restoreOne = true;
    } else where = "Its place in the script is gone";
    const parent = entry.parentRowId !== null ? byId.get(entry.parentRowId) : null;
    if (parent) where += (where ? " · " : "") + "Under note " + Q(OPEN(parent.row.text, 5));
    const line = visual ? visualLine(row) : clip ? clipPresentation(row) : null;
    const sum = group ? members.length + " rows, " + Q(OPEN(members[0].row.text, 4)) + " to " + Q(OPEN(members.at(-1).row.text, 4))
      : clip ? "Clip " + Q(line.title) : visual ? "Visual-only row " + Q(line.title) : "Row " + Q(OPEN(row.text, 6));
    const plain = deleted ? "" : where;
    return {
      id: entry.rowId, kind: group ? "group" : clip ? "clip" : "row", sectionId, sectionTitle, deleted, sectionEmpty, index,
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
      why: deleted ? "Its section was deleted. Sorting opens with it at the end of the nearest section." :
        restoreOne ? "" : "Sorting opens with it waiting for a row; choose one, then its words.",
      aria: "From " + sectionTitle + (deleted ? ", section deleted" : "") + ". " + sum + (clip ? ", " + line.duration.replace(" · ", ", ") : "") + (plain ? ". " + plain : ""),
      rows: group ? members.length : 1, visual,
    };
  });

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
  const c = { row: 0, vo: 0, grp: 0, inGrp: 0, clip: 0 };
  for (const item of extras) {
    if (item.kind === "group") { c.grp++; c.inGrp += item.rows; } else if (item.kind === "clip") c.clip++; else if (item.visual) c.vo++; else c.row++;
  }
  const parts = [];
  if (c.row) parts.push(pl(c.row, "row", "rows"));
  if (c.vo) parts.push(pl(c.vo, "visual-only row", "visual-only rows"));
  if (c.grp) parts.push(pl(c.grp, "group", "groups") + " (" + c.inGrp + " rows inside)");
  if (c.clip) parts.push(pl(c.clip, "clip", "clips"));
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
