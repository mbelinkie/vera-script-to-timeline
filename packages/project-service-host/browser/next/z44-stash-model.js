// Read-only projection of the authorized saved document. No active draft or
// prototype content is a source of Stash entries.
import { savedStashCount } from "./z11-row2-data.js";

const validId = id => typeof id === "string" && id.length > 0;
const text = (...values) => values.find(value => typeof value === "string" && value.length > 0);
export function clipPresentation(row) {
  const snapshot = row?.researchClip;
  const range = snapshot?.loggedSelection;
  const start = range?.exportStartMs, end = range?.exportEndMs;
  return {
    label: text(snapshot?.video?.title, row?.payload?.displayName, row?.title) ?? "Saved clip",
    duration: Number.isFinite(start) && Number.isFinite(end) && end >= start
      ? ((end - start) / 1000).toFixed(1) + " s" : "Logged range unavailable",
    // The saved snapshot does not certify current source or thumbnail availability.
    author: text(snapshot?.createdBy), date: text(snapshot?.createdAt),
  };
}

function researchPresentation(item) {
  if (item.kind === "quote") return { label: item.quote?.displayText,
    detail: [item.quote?.speakerName, item.quote?.speakerTitle, item.quote?.citationText].filter(Boolean).join(" · "), type: "Quote" };
  if (item.kind === "still") return { label: item.still?.title, detail: item.still?.credit, type: "Still image" };
  if (item.kind === "audio") return { label: item.source?.researchSelection?.title ?? item.source?.researchClipAudio?.snapshot?.video?.title,
    type: { music: "Music", ambience: "Ambience", effects: "Sound effect", dialogue: "Dialogue" }[item.role] ?? "Audio" };
  return null;
}

export function projectZ44(document) {
  if (!document || document.schemaVersion !== "script-document/v2") return null;
  for (const field of ["stash", "stashSections", "stashOutline", "stashGroups", "stashResearchItems"]) {
    if (document[field] !== undefined && (!Array.isArray(document[field]) ||
        document[field].some(item => !item || typeof item !== "object"))) return null;
  }
  if ((document.stash ?? []).some(bundle => !Array.isArray(bundle.rows) ||
      bundle.rows.some(row => !row || !validId(row.id)))) return null;
  const rows = (document.stash ?? []).flatMap(bundle => bundle.rows);
  const byId = new Map(rows.map(row => [row.id, row]));
  if (rows.some(row => !validId(row.id)) || byId.size !== rows.length) return null;
  const sections = [{ id: null, title: "Unsectioned", entries: [], research: [] }];
  const sectionById = new Map([[null, sections[0]]]);
  const legacy = new Map();
  for (const section of document.stashSections ?? []) {
    if (!validId(section.id) || sectionById.has(section.id) || typeof section.title !== "string" ||
      !Array.isArray(section.rowIds) || (document.stashOutline && section.rowIds.length)) return null;
    const entry = { id: section.id, title: section.title, entries: [], research: [] };
    sections.push(entry);
    sectionById.set(entry.id, entry);
    for (const rowId of section.rowIds ?? []) {
      if (legacy.has(rowId) || !byId.has(rowId)) return null;
      legacy.set(rowId, section.id);
    }
  }
  const outline = document.stashOutline ?? rows.map(row => ({
    rowId: row.id, kind: "row", sectionId: legacy.get(row.id) ?? null, parentRowId: null,
  }));
  const entries = new Map();
  const counts = { notes: 0, clips: 0, rows: 0, research: 0 };
  const attachedIds = new Set();
  for (const item of outline) {
    const row = byId.get(item.rowId), section = sectionById.get(item.sectionId);
    if (!row || !section || entries.has(item.rowId) || !["note", "clip", "row"].includes(item.kind)) return null;
    const attachment = row.attachedFootage?.clip;
    if (attachment && (item.kind !== "note" || !validId(attachment.id) || byId.has(attachment.id) || attachedIds.has(attachment.id))) return null;
    if (attachment) attachedIds.add(attachment.id);
    const entry = { ...item, row, depth: 0, hasChildren: false, research: [],
      label: item.kind === "clip" ? clipPresentation(row).label :
        text(row.text, row.title, row.payload?.displayName, row.researchClip?.video?.title) ?? "Saved row",
      completed: item.kind === "note" && row.stashChecklist?.completed === true,
      attachment: attachment ? clipPresentation(attachment) : null };
    entries.set(item.rowId, entry);
    section.entries.push(entry);
    counts[item.kind === "note" ? "notes" : item.kind === "clip" ? "clips" : "rows"]++;
    if (attachment) counts.clips++;
  }
  if (entries.size !== rows.length) return null;
  for (const entry of entries.values()) {
    const seen = new Set([entry.rowId]);
    let parentId = entry.parentRowId;
    while (parentId !== null) {
      const parent = entries.get(parentId);
      if (!parent || parent.sectionId !== entry.sectionId || parent.kind !== "note" || seen.has(parentId)) return null;
      seen.add(parentId);
      parent.hasChildren = true;
      entry.depth++;
      parentId = parent.parentRowId;
    }
  }
  // The canonical saved outline is depth-first preorder, not arbitrary flat order.
  const parents = [];
  for (const entry of entries.values()) {
    if (entry.depth > parents.length || (entry.depth > 0 && parents[entry.depth - 1] !== entry.parentRowId)) return null;
    parents.length = entry.depth;
    parents.push(entry.rowId);
  }
  const groupIds = new Set(), grouped = new Set();
  const positions = new Map(outline.map((entry, index) => [entry.rowId, index]));
  for (const group of document.stashGroups ?? []) {
    if (!validId(group.id) || groupIds.has(group.id) || !Array.isArray(group.rowIds) || group.rowIds.length < 2) return null;
    groupIds.add(group.id);
    const members = group.rowIds.map(id => entries.get(id));
    if (members.some(member => !member || member.kind !== "row" ||
      member.sectionId !== members[0]?.sectionId || member.parentRowId !== members[0]?.parentRowId ||
      grouped.has(member.rowId)) || group.rowIds.some((id, index) => positions.get(id) !== positions.get(group.rowIds[0]) + index) || new Set(group.rowIds).size !== members.length) return null;
    for (const member of members) {
      grouped.add(member.rowId);
      member.groupId = group.id;
      member.groupSize = members.length;
    }
  }
  const researchIds = new Set();
  for (const item of document.stashResearchItems ?? []) {
    const section = sectionById.get(item.sectionId), presentation = researchPresentation(item);
    if (!section || !presentation || !validId(item.id) || researchIds.has(item.id) || byId.has(item.id) || attachedIds.has(item.id)) return null;
    researchIds.add(item.id);
    const entry = { id: item.id, kind: item.kind, ...presentation };
    if (item.noteRowId !== null) {
      const note = entries.get(item.noteRowId);
      if (note?.kind !== "note" || note.sectionId !== item.sectionId) return null;
      note.research.push(entry);
    } else section.research.push(entry);
    counts.research++;
  }
  const count = Object.values(counts).reduce((sum, value) => sum + value, 0);
  if (count !== savedStashCount(document)) return null;
  return { sections, counts, count };
}

export function stashBreakdown(projection) {
  const { count, counts } = projection;
  if (!count) return "Nothing in Stash";
  const quantity = (n, label) => n + " " + label + (n === 1 ? "" : "s");
  return quantity(count, "item") + " · " + [
    quantity(counts.notes, "note"), quantity(counts.clips, "clip"),
    quantity(counts.rows, "saved row"), ...(counts.research ? [quantity(counts.research, "Research item")] : []),
  ].join(" · ");
}
