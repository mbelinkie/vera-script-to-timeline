import type { CommentAnchorV2 } from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, ScriptDocumentV2, VisualOnlyBlockV2 } from "@vera/contracts/v2";
import type { CurrentContributionTarget } from "./contribution-projection.js";

import { sameJson } from "./tree.js";

export type ContributionTargetKind = "script" | "stash" | "comment" | "project";
export type ContributionChangeKind = "added" | "removed" | "modified" | "moved" | "reordered" |
  "create" | "reply" | "edit" | "resolve" | "reopen" | "reattach" | "seed" | "unattributed";

export interface ContributionLocation {
  surface: "script" | "stash";
  collection: string;
  parentId: string | null;
  sectionId: string | null;
  index: number;
}

export interface ContributionText {
  value: string;
  /** Exact UTF-16 intervals in this version of the text. */
  tokens: { id: string; startOffset: number; endOffset: number }[];
}

export type ContributionEvidence =
  | {
    kind: "entity";
    fields: string[];
    /** Source and successor IDs of complete words retained by the Yjs fold. */
    rekeys?: [string, string][];
    /** Source IDs whose retained span conflicts with another duplicate's surviving ID. */
    ambiguousRekeys?: string[];
    before: ContributionLocation | null;
    after: ContributionLocation | null;
    beforeContentId: string | null;
    afterContentId: string | null;
    beforeText: ContributionText | null;
    afterText: ContributionText | null;
    /** A removed card's kind ("on_camera", or its picture kind), so a removed row can say what it showed. Never its content. */
    beforeKind?: string;
    /** A row that left the script: the row it stood after, or null for the first. An index alone goes stale as other rows come and go. */
    beforePrevious?: string | null;
  }
  | {
    kind: "comment";
    documentRevision: number;
    message?: { id: string; body: string; mentionActorIds: string[] };
    anchor?: CommentAnchorV2;
  }
  | { kind: "system"; reason: "seed" }
  | { kind: "unknown"; reason: "unlinked_reconciliation" };

export interface ContributionFact {
  targetKind: ContributionTargetKind;
  semanticId: string;
  changeKind: ContributionChangeKind;
  evidence: ContributionEvidence;
}

type Fields = Record<string, unknown>;
type Row = ScriptDocumentV2["activeDraft"]["blocks"][number];
interface Entity {
  id: string;
  location: ContributionLocation;
  fields: Fields;
  text: ContributionText | null;
  contentId: string | null;
  cardKind: string | null;
}

const ignoredFields = new Set(["id", "version", "orderKey", "tokens", "rowEditRevision"]);
const maxEntities = 8_192;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;

export class EvidenceLimitError extends Error {}

function object(value: unknown): Fields | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : undefined;
}

function textEvidence(value: Fields): ContributionText | null {
  const text = typeof value.text === "string" ? value.text : value.title;
  if (typeof text !== "string") return null;
  const tokens: ContributionText["tokens"] = [];
  if (value.tokens !== undefined && !Array.isArray(value.tokens)) throw new Error("Invalid contribution tokens");
  for (const raw of (value.tokens ?? []) as unknown[]) {
    const { id, startOffset, endOffset } = object(raw) ?? {};
    if (typeof id !== "string" || !id || typeof startOffset !== "number" || typeof endOffset !== "number" ||
        !Number.isSafeInteger(startOffset) || !Number.isSafeInteger(endOffset) ||
        startOffset < 0 || endOffset <= startOffset || endOffset > text.length) {
      throw new Error("Invalid contribution text interval");
    }
    tokens.push({ id, startOffset, endOffset });
  }
  return { value: text, tokens };
}

function entities(document: ScriptDocumentV2): Map<string, Entity> {
  const result = new Map<string, Entity>();
  const ordinals = new Map<string, number>();
  function add(
    surface: ContributionLocation["surface"], collection: string, id: string, value: object,
    parentId: string | null = null, sectionId: string | null = null, textSource?: object,
  ): void {
    if (result.size >= maxEntities) throw new EvidenceLimitError();
    if ([parentId, sectionId].some((location) => location !== null && typeof location !== "string")) {
      throw new Error("Invalid contribution location");
    }
    const entries = Object.entries(value).filter(([key]) => !ignoredFields.has(key));
    const payload = object((value as Fields).payload);
    const kind = payload && (payload.kind === "visual" ? payload.pictureKind : payload.kind);
    const contentId = typeof payload?.payloadId === "string" && uuid.test(payload.payloadId) ? payload.payloadId : null;
    // Each card property has its own attribution. Mention field names and the
    // local payload ID without including the values of linked source fields.
    const fields = Object.fromEntries(entries.flatMap(([key, field]) =>
      key === "payload" && payload ? Object.entries(payload).map(([name, value]) => ["payload." + name, value]) : [[key, field]]));
    const group = JSON.stringify([surface, collection, parentId, sectionId]);
    const index = ordinals.get(group) ?? 0;
    ordinals.set(group, index + 1);
    const key = JSON.stringify([collection, id]);
    if (typeof id !== "string" || !id || result.has(key)) throw new Error("Invalid contribution entity identity");
    result.set(key, { id, fields, contentId, cardKind: typeof kind === "string" ? kind : null, location: { surface, collection, parentId, sectionId, index },
      text: textSource ? textEvidence(textSource as Fields) : null });
  }

  function row(
    value: Row, surface: ContributionLocation["surface"], parentId: string | null, sectionId: string | null,
  ): void {
    const { overlayEvents, primaryVisualSequence, unattachedVisuals, attachedFootage, additionalVisuals, ...fields } =
      value as Row & Partial<Pick<NarrationBlockV2, "overlayEvents" | "primaryVisualSequence" | "unattachedVisuals" |
        "attachedFootage"> & Pick<VisualOnlyBlockV2, "additionalVisuals">>;
    add(surface, "row", value.id, fields, parentId, sectionId, value);
    for (const card of primaryVisualSequence?.slots ?? []) add(surface, "visual", card.id, card, value.id);
    for (const card of overlayEvents ?? []) add(surface, "overlay", card.id, card, value.id);
    for (const card of unattachedVisuals ?? []) add(surface, "visual", card.slotId, card, value.id);
    for (const card of additionalVisuals ?? []) add(surface, "visual", card.payload.payloadId, card, value.id);
    if (attachedFootage) row(attachedFootage.clip, surface, value.id, sectionId);
  }

  add("script", "document", document.id, { title: document.title, scriptSettings: document.scriptSettings },
    null, null, document);
  // The Draft order is the one sequence of rows, including section breaks.
  for (const value of document.activeDraft.blocks) row(value, "script", null, null);
  for (const item of document.activeDraft.supportingItems) add("script", "supporting_item", item.id, item);
  for (const item of document.rowTransitions ?? []) add("script", "transition", item.id, item);
  for (const item of document.rowAudioSpans ?? []) add("script", "audio", item.id, item);
  for (const item of document.rowReferences ?? []) add("script", "reference", item.id, item);

  const stashedRows = new Map<string, Row>();
  for (const bundle of document.stash ?? []) {
    for (const value of bundle.rows) {
      if (stashedRows.has(value.id)) throw new Error("Duplicate saved row identity");
      stashedRows.set(value.id, value);
    }
    for (const item of bundle.supportingItems) add("stash", "supporting_item", item.id, item);
  }
  const placed = new Set<string>();
  function stashed(id: string, parentId: string | null, sectionId: string | null): void {
    const found = stashedRows.get(id);
    if (!found || placed.has(id)) throw new Error("Invalid saved row location");
    placed.add(id);
    row(found, "stash", parentId, sectionId);
  }
  if (document.stashOutline) {
    for (const entry of document.stashOutline) stashed(entry.rowId, entry.parentRowId, entry.sectionId);
  }
  for (const section of document.stashSections ?? []) {
    add("stash", "section", section.id, { title: section.title }, null, null, section);
    if (!document.stashOutline) for (const id of section.rowIds) stashed(id, null, section.id);
  }
  for (const id of stashedRows.keys()) if (!placed.has(id)) stashed(id, null, null);
  for (const group of document.stashGroups ?? []) {
    add("stash", "group", group.id, { rowIds: group.rowIds });
  }
  for (const item of document.stashResearchItems ?? []) {
    // Compare saved occurrences and expose only local placement and changed
    // field names. Linked Research content is subject to its own authorization.
    add("stash", "research_item", item.id, item, item.noteRowId, item.sectionId);
  }
  return result;
}

/** Use exactly the same semantic identities, placements and text intervals as
 * evidence normalization. A complete document can prove absence; a missing or
 * invalid document must never be passed here as an empty one. */
export function documentContributionTargets(document: ScriptDocumentV2,
  requested: readonly Pick<CurrentContributionTarget, "collection" | "semanticId">[]): CurrentContributionTarget[] {
  const view = entities(document);
  const collections = new Set(["document", "row", "visual", "overlay", "supporting_item", "transition", "audio",
    "reference", "section", "group", "research_item"]);
  return requested.map(target => {
    const entity = view.get(JSON.stringify([target.collection, target.semanticId]));
    return entity ? { ...target, state: "present", location: entity.location, text: entity.text, contentId: entity.contentId }
      : { ...target, state: collections.has(target.collection) ? "absent" : "unknown", location: null };
  });
}

const isScriptRow = (at: ContributionLocation) => at.surface === "script" && at.collection === "row" && at.parentId === null;

function sameContainer(left: ContributionLocation, right: ContributionLocation): boolean {
  return left.surface === right.surface && left.parentId === right.parentId && left.sectionId === right.sectionId;
}

/** Find both endpoints of relative-order inversions among surviving peers. */
function reorderedEntities(before: Map<string, Entity>, after: Map<string, Entity>): Set<string> {
  const groups = new Map<string, { key: string; prior: number }[]>();
  for (const [key, value] of after) {
    const old = before.get(key)?.location;
    const at = value.location;
    if (!old || !sameContainer(old, at)) continue;
    const group = JSON.stringify([at.surface, at.collection, at.parentId, at.sectionId]);
    const peers = groups.get(group) ?? [];
    groups.set(group, peers);
    peers.push({ key, prior: old.index });
  }
  const result = new Set<string>();
  for (const peers of groups.values()) {
    let highest = -1;
    for (const { key, prior } of peers) {
      if (prior < highest) result.add(key);
      highest = Math.max(highest, prior);
    }
    let lowest = Infinity;
    for (const { key, prior } of peers.reverse()) {
      if (prior > lowest) result.add(key);
      lowest = Math.min(lowest, prior);
    }
  }
  return result;
}

// Diff only user-facing script/Stash entities. A transfer retains the same row
// identity across surfaces. Live bookkeeping and token rekeying are not edits.
export function documentContributionFacts(before: ScriptDocumentV2, after: ScriptDocumentV2): ContributionFact[] {
  if (before.id !== after.id || before.projectId !== after.projectId) throw new Error("Document identity changed");
  const left = entities(before);
  const right = entities(after);
  const reordered = reorderedEntities(left, right);
  const previousRow = new Map<string, string | null>();
  let previous: string | null = null;
  for (const { id } of before.activeDraft.blocks) { previousRow.set(id, previous); previous = id; }
  const facts: ContributionFact[] = [];
  for (const key of [...new Set([...left.keys(), ...right.keys()])].sort()) {
    const old = left.get(key);
    const next = right.get(key);
    const at = (next ?? old)!.location;
    const fields = old && next
      ? [...new Set([...Object.keys(old.fields), ...Object.keys(next.fields)])]
        .sort().filter((name) => !sameJson(old.fields[name], next.fields[name]))
      : [];
    const changeKind = !old ? "added" : !next ? "removed"
      : !sameContainer(old.location, next.location) ? "moved"
      : fields.length ? "modified" : reordered.has(key) ? "reordered" : null;
    if (!changeKind) continue;
    if (reordered.has(key)) fields.push("order");
    facts.push({
      targetKind: at.surface, semanticId: (next ?? old)!.id, changeKind,
      evidence: { kind: "entity", fields, before: old?.location ?? null, after: next?.location ?? null,
        beforeContentId: old?.contentId ?? null, afterContentId: next?.contentId ?? null,
        beforeText: old?.text ?? null, afterText: next?.text ?? null,
        ...(old?.cardKind && !next && { beforeKind: old.cardKind }),
        ...(old && isScriptRow(old.location) && !(next && isScriptRow(next.location)) &&
          { beforePrevious: previousRow.get(old.id) ?? null }) },
    });
  }
  return facts;
}
