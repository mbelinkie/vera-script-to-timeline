import { isDeepStrictEqual } from "node:util";
import type { PrincipalRef, DraftOccurrenceReference, CreateCaptureRequest } from "@vera/contracts";
import type { LocalPageCaptureIdentityV2, ResearchSavedPageSourceV2, NarratedVisualPayloadV2, StandaloneVisualPayloadV2,
  ArticlePresentationV2, PageFramingV2, PageSpotlightCueV2, ScriptDocumentV2, NarrationBlockV2, VisualOnlyBlockV2 } from "@vera/contracts/v2";
import { applyExactPageRevision, readPageRevision, type PageRevision, type ExplicitApply } from "@vera/contracts/page-revision";
import { pageSource, type ResearchPageKey } from "@vera/contracts/research-clip-client";
import { readSavedPagePin, type SavedPage, type SavedPagePinV1, type SavedPageText } from "@vera/contracts/saved-page";
import { pagePlacementProblem, advancePageCuePin, pageCueRowPayloads, prunePageCues } from "@vera/contracts/authoring-v2-page";
import { projectArticlePresentation } from "./article-presentation.js";
import { articleAnchorProblem, articlePin, articlePresentationProblem } from "@vera/contracts/article-presentation";
import { validateArticlePresentationStructure } from "@vera/contracts/authoring-v2-structure";
import { isWordAnchorCurrentV2, planSpotlightCues, spokenTokensV2 } from "@vera/contracts/authoring-v2";
import { ProjectDocumentError, ProjectDocumentInputError, requireObject, requireRevision, requireUuid } from "./model.js";
import type { DocumentView, ProjectDocumentService, PageWriteGuard } from "./service.js";

type Visual = NarratedVisualPayloadV2 | StandaloneVisualPayloadV2;
type Owner = { id: string; version: number };
type Occurrence = { payload: Visual; owners: Owner[]; location: string; row: NarrationBlockV2 | undefined; start: number | undefined; end: number | undefined };
const invalid = () => new ProjectDocumentInputError("Invalid Page command.");
const stale = () => new ProjectDocumentError("version_conflict", 409);
const unavailable = () => new ProjectDocumentError("service_unavailable", 503);
const digest = (value: unknown): string => {
  if (typeof value !== "string" || !/^sha256:[0-9a-f]{64}$/u.test(value)) throw invalid();
  return value;
};
function exact(value: unknown, keys: string[], optional: string[] = []) {
  const r = requireObject(value);
  if (keys.some(k => !Object.hasOwn(r, k)) || Object.keys(r).some(k => !keys.includes(k) && !optional.includes(k))) throw invalid();
  return r;
}
function positive(value: unknown) {
  const number = requireRevision(value);
  if (!number) throw invalid();
  return number;
}
function pageKey(value: unknown): ResearchPageKey {
  const r = exact(value, ["researchProjectId", "sourceId", "pageId", "revision", "revisionHash"]);
  return { researchProjectId: requireUuid(r.researchProjectId), sourceId: requireUuid(r.sourceId),
    pageId: requireUuid(r.pageId), revision: positive(r.revision), revisionHash: digest(r.revisionHash) };
}
function framing(value: unknown): PageFramingV2 {
  const r = exact(value, ["startPercent", "endPercent", "target"]);
  const t = requireObject(r.target);
  if (typeof r.startPercent !== "number" || typeof r.endPercent !== "number" ||
      !Number.isFinite(r.startPercent) || !Number.isFinite(r.endPercent) ||
      r.startPercent < 0 || r.endPercent > 100 || r.startPercent > r.endPercent) throw invalid();
  let target: PageFramingV2["target"];
  if (t.kind === "auto") { exact(t, ["kind"]); target = { kind: "auto" }; }
  else if (t.kind === "group") {
    exact(t, ["kind", "groupId"]); target = { kind: "group", groupId: requireUuid(t.groupId) };
  } else if (t.kind === "box") {
    exact(t, ["kind", "rect"]);
    const box = exact(t.rect, ["x", "y", "width", "height"]);
    target = { kind: "box", rect: { x: requireRevision(box.x), y: requireRevision(box.y),
      width: positive(box.width), height: positive(box.height) } };
  } else throw invalid();
  return { startPercent: r.startPercent, endPercent: r.endPercent, target };
}
function savedPagePin(value: unknown): SavedPagePinV1 {
  try { return readSavedPagePin(value); } catch { throw invalid(); }
}
type PinExpectation = ExplicitApply["expectedPin"];
function expectation(value: unknown): PinExpectation {
  const r = exact(value, ["revision", "revisionHash", "placementVersion", "cuedGroupIds"]);
  if (!Array.isArray(r.cuedGroupIds)) throw invalid();
  return { revision: positive(r.revision), revisionHash: digest(r.revisionHash),
    placementVersion: positive(r.placementVersion), cuedGroupIds: r.cuedGroupIds.map(requireUuid) };
}
export type PageForwardCommand =
  | { kind: "insert_research"; target: ResearchPageKey; framing: PageFramingV2 }
  | { kind: "insert_saved_page"; pin: SavedPagePinV1; framing: PageFramingV2 }
  | { kind: "insert_local"; jobId: string; revisionId: string; rasterDigest: string; acknowledgeWarnings: boolean; expectedPreviousSelectionId: string | null; framing: PageFramingV2 }
  | { kind: "apply"; expectedPin: PinExpectation; target: ResearchPageKey; comparison?: ExplicitApply["comparison"] }
  | { kind: "cues"; expectedPin: PinExpectation; cues: PageSpotlightCueV2[] }
  | { kind: "article_presentation"; presentation: ArticlePresentationV2 };
export type PageCommand = PageForwardCommand |
  { kind: "undo"; originalRevision: number; originalMutationId: string; originalCommand: PageForwardCommand };
export interface PageBasis { occurrenceId: string; expectedRevision: number; expectedDigest: string; writeSessionId?: string }
export interface PageOperation extends PageBasis { clientMutationId: string; command: PageCommand }

function cues(value: unknown): PageSpotlightCueV2[] {
  if (!Array.isArray(value) || value.length > 256) throw invalid();
  return value.map(item => {
    const c = exact(item, ["id", "anchor", "changes"]);
    const a = exact(c.anchor, ["blockId", "tokenId", "affinity", "quotedWord", "anchorVersion"]);
    if (a.affinity !== "before" || typeof a.quotedWord !== "string" ||
        !Array.isArray(c.changes) || !c.changes.length || c.changes.length > 256) throw invalid();
    return { id: requireUuid(c.id), anchor: { blockId: requireUuid(a.blockId), tokenId: requireUuid(a.tokenId),
      affinity: a.affinity, quotedWord: a.quotedWord, anchorVersion: positive(a.anchorVersion) },
    changes: c.changes.map((change: unknown): PageSpotlightCueV2["changes"][number] => {
      const g = exact(change, ["groupId", "direction"]);
      if (g.direction !== "on" && g.direction !== "off") throw invalid();
      return { groupId: requireUuid(g.groupId), direction: g.direction };
    }) as PageSpotlightCueV2["changes"] };
  });
}
export function parsePageOperation(value: unknown): PageOperation {
  const r = exact(value, ["occurrenceId", "expectedRevision", "expectedDigest", "clientMutationId", "command"], ["writeSessionId"]);
  const c = requireObject(r.command);
  let command: PageCommand;
  switch (c.kind) {
    case "insert_research":
      exact(c, ["kind", "target", "framing"]); command = { kind: c.kind, target: pageKey(c.target), framing: framing(c.framing) }; break;
    case "insert_saved_page":
      exact(c, ["kind", "pin", "framing"]); command = { kind: c.kind, pin: savedPagePin(c.pin), framing: framing(c.framing) }; break;
    case "insert_local":
      exact(c, ["kind", "jobId", "revisionId", "rasterDigest", "acknowledgeWarnings", "expectedPreviousSelectionId", "framing"]);
      if (typeof c.acknowledgeWarnings !== "boolean") throw invalid();
      command = { kind: c.kind, jobId: requireUuid(c.jobId), revisionId: requireUuid(c.revisionId),
        rasterDigest: digest(c.rasterDigest), acknowledgeWarnings: c.acknowledgeWarnings, expectedPreviousSelectionId: c.expectedPreviousSelectionId === null ? null : requireUuid(c.expectedPreviousSelectionId), framing: framing(c.framing) }; break;
    case "apply": {
      exact(c, ["kind", "expectedPin", "target"], ["comparison"]);
      const comparison = c.comparison === undefined ? undefined : exact(c.comparison, ["fromCaptureId", "toCaptureId"]);
      command = { kind: c.kind, expectedPin: expectation(c.expectedPin), target: pageKey(c.target),
        ...(comparison && { comparison: { fromCaptureId: requireUuid(comparison.fromCaptureId), toCaptureId: requireUuid(comparison.toCaptureId) } }) }; break;
    }
    case "cues":
      exact(c, ["kind", "expectedPin", "cues"]); command = { kind: c.kind, expectedPin: expectation(c.expectedPin), cues: cues(c.cues) }; break;
    case "article_presentation":
      exact(c, ["kind", "presentation"]);
      if (!validateArticlePresentationStructure(c.presentation)) throw invalid();
      command = { kind: c.kind, presentation: c.presentation }; break;
    case "undo": {
      exact(c, ["kind", "originalRevision", "originalMutationId", "originalCommand"]);
      const original = requireObject(c.originalCommand);
      if (original.kind === "undo") throw invalid();
      const parsed = parsePageOperation({ ...r, command: original }).command;
      if (parsed.kind === "undo") throw invalid();
      command = { kind: c.kind, originalRevision: requireRevision(c.originalRevision),
        originalMutationId: requireUuid(c.originalMutationId), originalCommand: parsed }; break;
    }
    default: throw invalid();
  }
  return { ...parseBasis(r), clientMutationId: requireUuid(r.clientMutationId), command };
}
function parseBasis(r: Record<string, unknown>): PageBasis {
  return { occurrenceId: requireUuid(r.occurrenceId), expectedRevision: requireRevision(r.expectedRevision),
    expectedDigest: digest(r.expectedDigest), ...(r.writeSessionId !== undefined && { writeSessionId: requireUuid(r.writeSessionId) }) };
}
export function parseArticlePresentationRead(value: unknown): PageBasis {
  const r = exact(value, ["occurrenceId", "expectedRevision", "expectedDigest", "command"], ["writeSessionId"]);
  const c = exact(r.command, ["kind"]);
  if (c.kind !== "article_presentation") throw invalid();
  return parseBasis(r);
}
export function parseArticleRasterRead(value: unknown): PageBasis {
  const r = exact(value, ["occurrenceId", "expectedRevision", "expectedDigest"]);
  return parseBasis(r);
}
export function parsePageCompare(value: unknown): PageBasis & { target: ResearchPageKey } {
  const r = exact(value, ["occurrenceId", "expectedRevision", "expectedDigest", "target"], ["writeSessionId"]);
  return { ...parseBasis(r), target: pageKey(r.target) };
}

export type PageCaptureCommand =
  | { kind: "acquire"; commandId: string; url: string; regionIntent: CreateCaptureRequest["regionIntent"] }
  | { kind: "refresh"; commandId: string; captureId: string; expectedCaptureRowVersion: number }
  | { kind: "retry"; jobId: string; expectedCaptureRowVersion: number }
  | { kind: "job" | "preview"; jobId: string }
  | { kind: "current" };
export function parsePageCapture(value: unknown, route: string): PageBasis & { command: PageCaptureCommand } {
  const r = exact(value, ["occurrenceId", "expectedRevision", "expectedDigest", "command"], ["writeSessionId"]);
  const c = requireObject(r.command);
  let command: PageCaptureCommand;
  if (route === "acquire" && c.kind === "acquire") {
    exact(c, ["kind", "commandId", "url", "regionIntent"]);
    if (typeof c.url !== "string" || c.url.length > 8192) throw invalid();
    const region = requireObject(c.regionIntent);
    let regionIntent: CreateCaptureRequest["regionIntent"];
    if (region.kind === "full_viewport") {
      exact(region, ["kind"]); regionIntent = { kind: "full_viewport" };
    } else if (region.kind === "rectangle") {
      exact(region, ["kind", "x", "y", "width", "height"]);
      regionIntent = { kind: "rectangle", x: requireRevision(region.x), y: requireRevision(region.y),
        width: positive(region.width), height: positive(region.height) };
    } else if (region.kind === "passage") {
      exact(region, ["kind", "exact"], ["prefix", "suffix"]);
      if (typeof region.exact !== "string" || !region.exact.trim() || region.exact.length > 4096 ||
          region.prefix !== undefined && typeof region.prefix !== "string" ||
          region.suffix !== undefined && typeof region.suffix !== "string") throw invalid();
      regionIntent = { kind: "passage", exact: region.exact,
        ...(typeof region.prefix === "string" && { prefix: region.prefix }),
        ...(typeof region.suffix === "string" && { suffix: region.suffix }) };
    } else throw invalid();
    command = { kind: "acquire", commandId: requireUuid(c.commandId), url: c.url, regionIntent };
  } else if (route === "acquire" && c.kind === "refresh") {
    exact(c, ["kind", "commandId", "captureId", "expectedCaptureRowVersion"]);
    command = { kind: "refresh", commandId: requireUuid(c.commandId), captureId: requireUuid(c.captureId),
      expectedCaptureRowVersion: positive(c.expectedCaptureRowVersion) };
  } else if (route === "acquire" && c.kind === "retry") {
    exact(c, ["kind", "jobId", "expectedCaptureRowVersion"]);
    command = { kind: "retry", jobId: requireUuid(c.jobId), expectedCaptureRowVersion: positive(c.expectedCaptureRowVersion) };
  } else if (route === "current" && c.kind === route) {
    exact(c, ["kind"]); command = { kind: "current" };
  } else if ((route === "job" || route === "preview") && c.kind === route) {
    exact(c, ["kind", "jobId"]); command = { kind: route, jobId: requireUuid(c.jobId) };
  } else throw invalid();
  return { ...parseBasis(r), command };
}

/** One strip, or the page's details and words when no strip is named. */
export interface SavedPageRead { pin: SavedPagePinV1; strip?: number; writeSessionId?: string }
export function parseSavedPageRead(value: unknown): SavedPageRead {
  const r = exact(value, ["pin"], ["strip", "writeSessionId"]);
  return { pin: savedPagePin(r.pin), ...(r.strip !== undefined && { strip: requireRevision(r.strip) }),
    ...(r.writeSessionId !== undefined && { writeSessionId: requireUuid(r.writeSessionId) }) };
}

/** Traverse all actual visual payloads, including parked/stashed copies. */
function visualsById(document: unknown): Map<string, Visual[]> {
  const found = new Map<string, Visual[]>();
  function visit(value: unknown) {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (!value || typeof value !== "object") return;
    const object = value as Record<string, unknown>;
    if (object.kind === "visual" && typeof object.payloadId === "string") {
      const id = object.payloadId.toLowerCase();
      const list = found.get(id) ?? [];
      list.push(object as unknown as Visual);
      found.set(id, list);
    }
    Object.values(object).forEach(visit);
  }
  visit(document);
  return found;
}
function selected(p: Visual) {
  return p.source?.kind === "research_page_revision" || p.source?.kind === "research_saved_page" || p.source?.kind === "capture_revision" && p.source.identity !== undefined;
}
function protectedIntent(p: Visual) {
  return { payloadId: p.payloadId, source: p.source, pagePin: p.pagePin, pageCues: p.pageCues, pageFraming: p.pageFraming, articlePresentation: p.articlePresentation };
}
function protectedPages(visualsById: Map<string, Visual[]>): Map<string, unknown[]> {
  const found = new Map<string, unknown[]>();
  for (const [id, visuals] of visualsById) {
    const values = visuals.filter(selected).map(protectedIntent);
    if (values.length) found.set(id, values);
  }
  return found;
}
const pageCommandRequired = () => new ProjectDocumentError("invalid_request", 400, { operationCode: "PAGE_COMMAND_REQUIRED" });

/** A visual whose type was changed keeps its ID, for its comments, but holds no page. */
const holdsNoPage = (copies: readonly Visual[] | undefined) => !copies?.length || copies.length === 1 && !selected(copies[0]!);

/** Undefined means no page is there: the visual is absent, or its type was changed. Undo of
 * either brings back the last saved page, exactly and in the same place. Null means a page or
 * copies that are not one unambiguous active owner; history stops there and never skips back. */
export function pageRestorationState(document: unknown, id: string): unknown {
  const copies = visualsById(document).get(id.toLowerCase());
  if (!copies || holdsNoPage(copies)) return undefined;
  if (copies.length !== 1) return null;
  try {
    const occurrence = pageOccurrence(document as ScriptDocumentV2, copies[0]!.payloadId);
    if (occurrence.owners.some(owner => typeof owner.id !== "string")) return null;
    return { location: occurrence.location, owners: occurrence.owners.map(owner => owner.id),
      intent: protectedIntent(occurrence.payload) };
  } catch {
    // Waiting visuals are valid saved occurrences, but are deliberately not
    // addressable by Page commands. Prove their stable row/slot identity here
    // without expanding the command target lookup to parked or copied Pages.
    try {
      const matches = (document as ScriptDocumentV2).activeDraft.blocks.flatMap(row => row.type === "narration"
        ? (row.unattachedVisuals ?? []).filter(item => item.payload.payloadId === copies[0]!.payloadId)
          .map(item => ({ row, item })) : []);
      if (matches.length !== 1) return null;
      const { row, item } = matches[0]!;
      if (typeof row.id !== "string" || typeof item.slotId !== "string") return null;
      return { location: "unattached", owners: [row.id, item.slotId], intent: protectedIntent(item.payload) };
    } catch { return null; }
  }
}

type CueOwner = { row: NarrationBlockV2 | VisualOnlyBlockV2; ownerId: string; payload: Visual };

/** Do not infer ownership from a recursively found or parked copy. The shared
 * row owner IDs survive the normal coverage/waiting/clear transformation. */
function cueOwner(document: unknown, id: string): CueOwner | undefined {
  try {
    const matches = (document as ScriptDocumentV2).activeDraft.blocks.flatMap(row =>
      row.type === "narration" && row.state === "active" && !row.plainDirection || row.type === "visual_only"
        ? pageCueRowPayloads(row).filter(item => item.payload.payloadId === id).map(item => ({ row, ...item })) : []);
    return matches.length === 1 ? matches[0] : undefined;
  } catch { return undefined; }
}

function cueText(owner: CueOwner): string {
  return owner.row.type === "narration" ? owner.row.text : "";
}

function sameCueOwner(a: CueOwner, b: CueOwner): boolean {
  return a.row.id === b.row.id && a.ownerId === b.ownerId;
}

function prunedIntent(from: CueOwner, to: CueOwner): unknown {
  const row = to.row;
  try {
    return protectedIntent(prunePageCues(from.payload, anchor =>
      row.type === "narration" && isWordAnchorCurrentV2(anchor, row)));
  } catch { throw pageCommandRequired(); }
}

/** History proof for cue Undo is deliberately separate from deletion Undo.
 * It uses stable row/sequence/slot or event identity, including waiting pictures. */
export function pageCueRestorationState(document: unknown, id: string): unknown {
  const copies = visualsById(document).get(id.toLowerCase());
  if (copies?.length !== 1 || !selected(copies[0]!)) return undefined;
  const owner = cueOwner(document, copies[0]!.payloadId);
  return owner && { rowId: owner.row.id, ownerId: owner.ownerId, intent: protectedIntent(owner.payload) };
}

/** A compatible historic step is either unchanged protected intent or an
 * exact text-driven prune (or its previously verified inverse). For grouped
 * history, more than one version advance is possible, but every removed cue
 * must have lost its exact anchor and the version distance is bounded by the
 * number of removed cues. Such jumps always require actual saved evidence. */
function cuePruneDistance(from: CueOwner, to: CueOwner): number {
  if (!sameCueOwner(from, to) || cueText(from) === cueText(to)) return 0;
  const oldPin = from.payload.pagePin, newPin = to.payload.pagePin;
  if (!oldPin || !newPin) return 0;
  const delta = newPin.placementVersion - oldPin.placementVersion;
  if (!Number.isSafeInteger(delta) || delta <= 0 ||
      delta > (from.payload.pageCues?.length ?? 0) - (to.payload.pageCues?.length ?? 0)) return 0;
  const pruned = prunePageCues(from.payload, anchor => to.row.type === "narration" &&
    isWordAnchorCurrentV2(anchor, to.row));
  if (pruned === from.payload || !pruned.pagePin) return 0;
  const expected = protectedIntent({ ...pruned, pagePin: { ...pruned.pagePin, placementVersion: newPin.placementVersion } });
  return isDeepStrictEqual(expected, protectedIntent(to.payload)) ? delta : 0;
}

export function pageCueHistoryStep(previous: unknown, next: unknown, id: string): boolean {
  const before = pageCueRestorationState(previous, id), after = pageCueRestorationState(next, id);
  if (!before || !after) return false;
  if (isDeepStrictEqual(before, after)) return true;
  const from = cueOwner(previous, visualsById(previous).get(id.toLowerCase())![0]!.payloadId);
  const to = cueOwner(next, visualsById(next).get(id.toLowerCase())![0]!.payloadId);
  if (!from || !to) return false;
  try { return cuePruneDistance(from, to) > 0 || cuePruneDistance(to, from) > 0; }
  catch { return false; }
}

type PageRestoration = { state: unknown; kind: "deleted" | "cue_history" };
export type PageWriteCheck = { restorations: Map<string, PageRestoration>; cueChange: boolean };

/** Validate ordinary writes. The only new protected edit is the exact
 * deterministic subset of old cues after a text edit of the same owned row.
 * Its inverse requires verified saved history, not a client-provided Undo flag. */
export function pageWriteRestorations(previous: unknown, next: unknown): PageWriteCheck {
  const oldVisuals = visualsById(previous);
  const old = protectedPages(oldVisuals);
  const nextVisuals = visualsById(next);
  const restorations = new Map<string, PageRestoration>();
  let cueChange = false;
  for (const [id, visuals] of nextVisuals) {
    if (old.has(id) && visuals.some(p => p.source?.kind === "capture_revision" && !p.source.identity))
      throw pageCommandRequired();
  }
  for (const [id, values] of protectedPages(nextVisuals)) {
    const candidates = [...old.get(id) ?? []];
    // Only a unique same-owner actual text edit is eligible, even if the
    // incoming protected intent is unchanged (which would leave stale cues).
    if (oldVisuals.get(id)?.length === 1 && nextVisuals.get(id)?.length === 1 && candidates.length === 1 && values.length === 1) {
      const from = cueOwner(previous, oldVisuals.get(id)![0]!.payloadId);
      const to = cueOwner(next, nextVisuals.get(id)![0]!.payloadId);
      if (from && to && sameCueOwner(from, to)) {
        if (cueText(from) !== cueText(to)) {
          const derived = prunedIntent(from, to);
          if (isDeepStrictEqual(derived, values[0])) {
            cueChange ||= !isDeepStrictEqual(candidates[0], derived);
            continue;
          }
          // A grouped Redo or inverse must match exact server-owned saved
          // history; no arbitrary added cue or caller-selected version.
          if (cuePruneDistance(from, to) > 1 ||
              cuePruneDistance(to, from) > 0 && isDeepStrictEqual(prunedIntent(to, to), values[0])) {
            const state = pageCueRestorationState(next, id);
            if (state == null) throw pageCommandRequired();
            restorations.set(id, { state, kind: "cue_history" });
            cueChange = true;
            continue;
          }
          throw pageCommandRequired();
        }
        // Same-text changes must not invalidate an otherwise exact word
        // identity. Previously stale legacy cues are left for an actual edit.
        if (from.row.type === "narration" && to.row.type === "narration") {
          const oldRow = from.row, newRow = to.row;
          if (from.payload.pageCues?.some(cue => isWordAnchorCurrentV2(cue.anchor, oldRow) &&
              !isWordAnchorCurrentV2(cue.anchor, newRow))) throw pageCommandRequired();
        }
      }
    }
    for (const value of values) {
      const index = candidates.findIndex(candidate => isDeepStrictEqual(candidate, value));
      if (index === -1) {
        if (!holdsNoPage(oldVisuals.get(id)) || values.length !== 1) throw pageCommandRequired();
        const state = pageRestorationState(next, id);
        if (state == null) throw pageCommandRequired();
        restorations.set(id, { state, kind: "deleted" });
      } else candidates.splice(index, 1);
    }
  }
  return { restorations, cueChange };
}

/** No trusted history is available at this boundary (including creation). */
export function assertPageWrites(previous: unknown, next: unknown) {
  if (pageWriteRestorations(previous, next).restorations.size) throw pageCommandRequired();
}

/** Commands only address actual active visual owners, not projected or parked duplicates. */
export function pageOccurrence(document: ScriptDocumentV2, id: string): Occurrence {
  const found: Occurrence[] = [];
  function add(payload: Visual, owners: Owner[], location: string, row?: NarrationBlockV2, start?: number, end?: number) {
    if (payload.payloadId === id) found.push({ payload, owners, location, row, start, end });
  }
  for (const row of document.activeDraft.blocks) {
    if (row.type === "visual_only") {
      add(row.payload, [row], "visual_only");
      for (const child of row.additionalVisuals ?? []) add(child.payload, [row], "additional");
    } else if (row.type === "narration") {
      const seq = row.primaryVisualSequence;
      if (seq) {
        const slots = seq.slots;
        const boundary = (index: number): number | undefined => {
          const slot = slots[index];
          if (!slot) return spokenTokensV2(row).length;
          if (slot.kind === "return") {
            if (!slot.inpoint) return undefined;
            const index = spokenTokensV2(row).findIndex(t => t.id === slot.inpoint?.tokenId);
            return index < 0 ? undefined : index + (slot.inpoint.affinity === "after" ? 1 : 0);
          }
          const b = slot.boundaryBefore;
          if (b.kind === "row_start") return 0;
          if (b.kind !== "spoken_word" && b.kind !== "audible_word_end") return undefined;
          const n = spokenTokensV2(row).findIndex(t => t.id === b.anchor.tokenId);
          return n < 0 ? undefined : n + (b.kind === "audible_word_end" ? 1 : 0);
        };
        slots.forEach((slot, i) => {
          if (slot.kind === "content" && slot.payload.kind === "visual")
            add(slot.payload, [row, seq, slot], "primary", row, boundary(i), boundary(i + 1));
        });
      }
      // Overlay timing can be media-relative: no guessed cue word interval.
      for (const event of row.overlayEvents) {
        const offset = (point: typeof event.timing.start): number | undefined => {
          if (!point || point.kind !== "word" && point.kind !== "audible_word_end") return undefined;
          const index = spokenTokensV2(row).findIndex(t => t.id === point.anchor.tokenId);
          return index < 0 ? undefined : index + (point.kind === "audible_word_end" ? 1 : 0);
        };
        add(event.payload, [row, event], "overlay", row, offset(event.timing.start), offset(event.timing.end));
      }
    }
  }
  if (found.length !== 1 || (protectedPages(visualsById(document)).get(id.toLowerCase())?.length ?? 0) > 1) throw stale();
  return found[0]!;
}
export interface VerifiedPageEvidence {
  current?: PageRevision;
  target?: PageRevision;
  local?: LocalPageCaptureIdentityV2;
  savedPage?: ResearchSavedPageSourceV2;
}
export interface PageAuthoringPort {
  /** One exact saved page, read with this person's own Research access. */
  readSavedPage?(principal: PrincipalRef, pin: SavedPagePinV1, strip?: number): Promise<
    { page: SavedPage; text: SavedPageText } | { mimeType: string; base64: string }>;
  /** What a script stores for that page, made from every verified strip. */
  savedPageSource?(principal: PrincipalRef, pin: SavedPagePinV1): Promise<ResearchSavedPageSourceV2>;
  /** Independent per-principal exact Research raster verification. */
  readResearch(principal: PrincipalRef, key: ResearchPageKey): Promise<PageRevision>;
  readResearchPicture?(principal: PrincipalRef, source: Extract<Visual["source"], { kind: "research_page_revision" }>): Promise<{ revision: PageRevision; rasterBase64: string }>;
  latestResearch(principal: PrincipalRef, key: ResearchPageKey): Promise<PageRevision>;
  /** Verify candidate, warning decision and durable protection for this draft reference. */
  verifyLocal?(principal: PrincipalRef, reference: DraftOccurrenceReference, identity: LocalPageCaptureIdentityV2): Promise<void>;
  capture?(principal: PrincipalRef, reference: DraftOccurrenceReference, command: Exclude<PageCaptureCommand, { kind: "current" }>): Promise<unknown>;
  readLocal?(principal: PrincipalRef, reference: DraftOccurrenceReference, identity: LocalPageCaptureIdentityV2): Promise<unknown>;
  stageLocal(principal: PrincipalRef, reference: DraftOccurrenceReference,
    operation: PageOperation & { command: Extract<PageCommand, {kind: "insert_local"}> }): Promise<LocalPageCaptureIdentityV2>;
}
function verifyRevision(value: unknown, key: ResearchPageKey): PageRevision {
  let r: PageRevision;
  try { r = readPageRevision(value); } catch { throw stale(); }
  if (r.pageId !== key.pageId || r.sourceId !== key.sourceId || r.revision !== key.revision || r.revisionHash !== key.revisionHash) throw stale();
  return r;
}
function checkBasis(head: DocumentView, input: PageBasis) {
  if (head.revision !== input.expectedRevision || head.digest !== input.expectedDigest) throw stale();
}
/** Capture returns evidence only; unrelated rows may advance the saved head. */
function checkCaptureTarget(before: DocumentView, target: Occurrence, after: DocumentView) {
  if (before.projectId !== after.projectId || before.document.id !== after.document.id ||
      before.document.projectId !== after.document.projectId) throw stale();
  const current = pageOccurrence(after.document, target.payload.payloadId);
  // Owners are the actual saved row/sequence/slot/event objects, not just
  // their version stamps. Comparing their full structure also detects changes
  // to timing, payload or additional-visual location without a version bump.
  if (!isDeepStrictEqual(target.owners, current.owners)) throw stale();
}
function checkPin(p: Visual, expected: PinExpectation) {
  const pin = p.pagePin;
  if (!pin || pin.revision !== expected.revision || pin.revisionHash !== expected.revisionHash ||
      pin.placementVersion !== expected.placementVersion || !isDeepStrictEqual(pin.cuedGroupIds, expected.cuedGroupIds)) throw stale();
  return pin;
}
function checkGroups(p: Visual, r: PageRevision) {
  const group = p.pageFraming?.target;
  if (group?.kind === "group" && !r.groups.some(g => g.id === group.groupId))
    throw new ProjectDocumentError("version_conflict", 409, { operationCode: "PAGE_FRAMING_GROUP_MISSING" });
}
function bump(owners: Owner[]) {
  for (const owner of owners) {
    if (!Number.isSafeInteger(owner.version) || owner.version >= Number.MAX_SAFE_INTEGER) throw stale();
    owner.version++;
  }
}
function install(p: Visual, source: Visual["source"], framing: PageFramingV2, localSwitch = false) {
  if ((!localSwitch && selected(p)) || p.pictureKind !== "capture" && p.pictureKind !== "unresolved_visual" && p.pictureKind !== "intentional_placeholder") throw stale();
  p.source = source;
  p.pictureKind = "capture";
  p.audioPolicy = "mute";
  p.pageFraming = framing;
  p.framingPolicy ??= "contain";
  if ("sourceUsage" in p) p.sourceUsage = null;
  delete p.selectedSourceRange;
}
/** Recomputed on the locked head; evidence never comes from the request. */
export function editPage(document: ScriptDocumentV2, input: PageOperation, evidence: VerifiedPageEvidence,
  original?: ScriptDocumentV2): ScriptDocumentV2 {
  const copy = structuredClone(document);
  const occurrence = pageOccurrence(copy, input.occurrenceId);
  const p = occurrence.payload;
  const c = input.command;
  if ((c.kind === "insert_local" || c.kind === "insert_research" || c.kind === "insert_saved_page") &&
      (p.researchClip || p.frameBinding || occurrence.owners.some(owner => "researchClip" in owner && owner.researchClip ||
        "frameBinding" in owner && owner.frameBinding))) throw invalid();
  if (c.kind === "article_presentation") {
    if (!occurrence.row || occurrence.start === undefined || occurrence.end === undefined ||
        !validateArticlePresentationStructure(c.presentation) ||
        articleAnchorProblem(c.presentation, occurrence.row, occurrence.start, occurrence.end)) throw invalid();
    if (p.source.kind === "research_page_revision") {
      const current = verifyRevision(evidence.current, p.source);
      if (!isDeepStrictEqual(pageSource(p.source.researchProjectId, current), p.source)) throw stale();
    } else if (p.source.kind === "capture_revision" && p.source.identity) {
      if (!isDeepStrictEqual(evidence.local, p.source.identity)) throw stale();
    } else throw stale();
    if (isDeepStrictEqual(p.articlePresentation, c.presentation)) throw invalid();
    p.articlePresentation = structuredClone(c.presentation);
    if (pagePlacementProblem(p, document.projectId)) throw invalid();
  } else if (c.kind === "insert_local") {
    const local = evidence.local;
    if (!local || local.projectId !== document.projectId || local.revisionId !== c.revisionId || local.rasterDigest !== c.rasterDigest ||
      (local.status === "review_required" && (!c.acknowledgeWarnings || !local.useDecisionId))) throw stale();
    const localSwitch = p.source.kind === "capture_revision" && p.source.identity !== undefined;
    if (localSwitch && p.source.kind === "capture_revision" && p.source.revisionId === local.revisionId) throw stale();
    install(p, { kind: "capture_revision", captureId: local.captureId, revisionId: local.revisionId, identity: local }, c.framing, localSwitch);
  } else if (c.kind === "insert_research") {
    const target = verifyRevision(evidence.target, c.target);
    install(p, pageSource(c.target.researchProjectId, target), c.framing);
    p.pagePin = { schema: "vera.page-placement-pin.v1", placementId: p.payloadId, pageId: target.pageId,
      revision: target.revision, revisionHash: target.revisionHash, captureId: target.capture.captureId,
      cuedGroupIds: [], placementVersion: 1 };
    checkGroups(p, target);
  } else if (c.kind === "insert_saved_page") {
    const page = evidence.savedPage;
    if (!page || !isDeepStrictEqual(c.pin, { researchProjectId: page.researchProjectId, sourceId: page.sourceId,
      savedPageId: page.savedPageId, digest: page.savedPageDigest })) throw stale();
    install(p, page, c.framing);
    if (pagePlacementProblem(p, document.projectId)) throw invalid();
  } else if (c.kind === "undo") {
    if (!original || !selected(p)) throw stale();
    const before = structuredClone(pageOccurrence(original, input.occurrenceId).payload);
    if (before.source.kind === "capture_revision" && before.source.identity && !isDeepStrictEqual(evidence.local, before.source.identity)) throw stale();
    // No command replaces a saved page, so none can bring one back.
    if (before.source.kind === "research_saved_page") throw stale();
    if (before.source.kind === "research_page_revision") {
      const old = verifyRevision(evidence.target, before.source);
      if (!isDeepStrictEqual(pageSource(before.source.researchProjectId, old), before.source)) throw stale();
      checkGroups(before, old);
    }
    if (p.pagePin && before.pagePin && c.originalCommand.kind !== "article_presentation") {
      if (p.pagePin.placementVersion >= Number.MAX_SAFE_INTEGER) throw stale();
      before.pagePin = { ...before.pagePin, placementVersion: p.pagePin.placementVersion + 1 };
    }
    // Restore only Page-specific fields, not unrelated document changes.
    for (const key of ["source", "pictureKind", "audioPolicy", "pagePin", "pageCues", "pageFraming", "articlePresentation", "framingPolicy", "sourceUsage", "selectedSourceRange"] as const) {
      if (Object.hasOwn(before, key)) Object.assign(p, { [key]: before[key] });
      else delete p[key];
    }
  } else {
    if (p.source.kind !== "research_page_revision") throw stale();
    const pin = checkPin(p, c.expectedPin);
    const current = verifyRevision(evidence.current, p.source);
    if (!isDeepStrictEqual(pageSource(p.source.researchProjectId, current), p.source)) throw stale();
    if (c.kind === "apply") {
      if (c.target.researchProjectId !== p.source.researchProjectId) throw stale();
      const target = verifyRevision(evidence.target, c.target);
      const result = applyExactPageRevision(current, target, pin, { kind: "explicit_apply", authorized: true,
        placementId: p.payloadId, expectedPin: c.expectedPin, toRevision: c.target.revision,
        toRevisionHash: c.target.revisionHash, comparison: c.comparison });
      if (!result.ok) throw new ProjectDocumentError("version_conflict", 409, { operationCode: result.reason,
        ...(result.missingGroupIds && { missingGroupIds: result.missingGroupIds.join(",") }) });
      p.source = pageSource(p.source.researchProjectId, target);
      p.pagePin = result.pin;
      checkGroups(p, target);
    } else {
      if (isDeepStrictEqual(p.pageCues ?? [], c.cues)) throw invalid();
      if (c.cues.length) {
        if (!occurrence.row || occurrence.start === undefined || occurrence.end === undefined) throw invalid();
        const plan = planSpotlightCues({ row: occurrence.row, startTokenIndex: occurrence.start,
          endTokenIndexExclusive: occurrence.end, cues: c.cues, groupIds: current.groups.map(g => g.id), fadeMs: 0 });
        if (!plan.ok) throw new ProjectDocumentError("invalid_request", 400, { operationCode: plan.code });
      }
      if (pin.placementVersion >= Number.MAX_SAFE_INTEGER) throw stale();
      p.pagePin = advancePageCuePin(pin, current, c.cues);
      p.pageCues = c.cues;
    }
  }
  if (p.articlePresentation && (c.kind === "insert_local" || c.kind === "apply")) {
    // Page positions share one logical width across captures. Move the saved camera and
    // highlights to the chosen capture; never drop one that no longer fits.
    const pin = articlePin(p);
    if (!pin) throw stale();
    p.articlePresentation = { ...p.articlePresentation, ...pin };
    if (articlePresentationProblem(p))
      throw new ProjectDocumentError("version_conflict", 409, { operationCode: "ARTICLE_PRESENTATION_OUTSIDE_CAPTURE" });
  }
  bump(occurrence.owners);
  if (c.kind === "article_presentation" || c.kind === "undo" && c.originalCommand.kind === "article_presentation") {
    const rowRevision = copy.rowEditRevision ?? 0;
    if (!Number.isSafeInteger(rowRevision) || rowRevision >= Number.MAX_SAFE_INTEGER) throw stale();
    copy.rowEditRevision = rowRevision + 1;
  }
  return copy;
}

export class PageAuthoringService {
  constructor(private readonly documents: ProjectDocumentService, private readonly port: PageAuthoringPort,
    private readonly writeGuard?: PageWriteGuard) {}
  async capture(projectId: string, principal: PrincipalRef, input: PageBasis & { command: PageCaptureCommand }) {
    const head = await this.documents.getEditableResearchChoiceDocument(projectId, principal, input.writeSessionId);
    checkBasis(head, input);
    const target = pageOccurrence(head.document, input.occurrenceId);
    const reference: DraftOccurrenceReference = { projectId, kind: "draft_occurrence", resourceId: head.document.id,
      resourceVersionDigest: head.document.liveContentHash, occurrenceId: target.payload.payloadId };
    let result: unknown;
    if (input.command.kind === "current") {
      if (!this.port.readLocal) throw unavailable();
      const source = target.payload.source;
      if (source.kind !== "capture_revision" || !source.identity) throw stale();
      result = await this.port.readLocal(principal, reference, source.identity);
    } else {
      if (!this.port.capture) throw unavailable();
      // A refresh is scoped to the exact saved capture for this occurrence.
      if (input.command.kind === "refresh" && (target.payload.source.kind !== "capture_revision" ||
          target.payload.source.captureId !== input.command.captureId)) throw stale();
      result = await this.port.capture(principal, reference, input.command);
    }
    const after = await this.documents.getEditableResearchChoiceDocument(projectId, principal, input.writeSessionId);
    checkCaptureTarget(head, target, after);
    return result;
  }
  async presentation(projectId: string, principal: PrincipalRef, input: PageBasis) {
    const head = await this.documents.getEditableResearchChoiceDocument(projectId, principal, input.writeSessionId);
    checkBasis(head, input);
    const target = pageOccurrence(head.document, input.occurrenceId);
    const { payload, row, start, end } = target;
    if (!row || start === undefined || end === undefined) throw invalid();
    const { rasterBase64, researchRevision } = await this.readArticleRaster(head, target, principal);
    const after = await this.documents.getEditableResearchChoiceDocument(projectId, principal, input.writeSessionId);
    checkBasis(after, input);
    checkCaptureTarget(head, target, after);
    return projectArticlePresentation({ payload, row, start, end, projectId, documentId: head.document.id,
      revision: head.revision, digest: head.digest, rowEditRevision: head.document.rowEditRevision ?? 0,
      rasterBase64, ...(researchRevision && { researchRevision }) });
  }
  /** Read-only script preview: the saved occurrence owns the raster even when its cue words are stale.
   * Verify the same head and the viewer's authorization on both sides of the external read. */
  async articleRaster(projectId: string, principal: PrincipalRef, input: PageBasis) {
    const head = await this.documents.getVerifiedSecondaryTimingBasis(projectId, principal);
    checkBasis(head, input);
    const target = pageOccurrence(head.document, input.occurrenceId);
    const { payload } = target;
    const pin = articlePin(payload);
    if (payload.pictureKind !== "capture" || !payload.articlePresentation || !pin) throw stale();
    const source = payload.source;
    const raster = source.kind === "research_page_revision" ? source : source.kind === "capture_revision" ? source.identity : undefined;
    if (!raster) throw stale();
    const { rasterBase64 } = await this.readArticleRaster(head, target, principal);
    const after = await this.documents.getVerifiedSecondaryTimingBasis(projectId, principal);
    checkBasis(after, input);
    checkCaptureTarget(head, target, after);
    return { pin, width: raster.width, height: raster.height, mimeType: "image/png", base64: rasterBase64 };
  }
  private async readArticleRaster(head: DocumentView, target: Occurrence, principal: PrincipalRef) {
    const { payload } = target, { projectId } = head;
    const source = payload.source;
    let rasterBase64: string, researchRevision: PageRevision | undefined;
    if (source.kind === "research_page_revision") {
      if (!this.port.readResearchPicture) throw unavailable();
      const read = await this.port.readResearchPicture(principal, source);
      researchRevision = verifyRevision(read.revision, source);
      if (!isDeepStrictEqual(pageSource(source.researchProjectId, researchRevision), source)) throw stale();
      rasterBase64 = read.rasterBase64;
    } else if (source.kind === "capture_revision" && source.identity) {
      if (!this.port.readLocal) throw unavailable();
      const read = requireObject(await this.port.readLocal(principal, {
        projectId, kind: "draft_occurrence", resourceId: head.document.id,
        resourceVersionDigest: head.document.liveContentHash, occurrenceId: payload.payloadId,
      }, source.identity));
      if (!isDeepStrictEqual(read.identity, source.identity) || typeof read.rasterBase64 !== "string") throw stale();
      rasterBase64 = read.rasterBase64;
    } else throw stale();
    return { rasterBase64, researchRevision };
  }
  async savedPage(projectId: string, principal: PrincipalRef, input: SavedPageRead) {
    if (!this.port.readSavedPage) throw unavailable();
    const { pin, strip, writeSessionId } = input;
    await this.documents.getEditableResearchChoiceDocument(projectId, principal, writeSessionId);
    const read = await this.port.readSavedPage(principal, pin, strip);
    // Editing can be taken away while Research answers.
    await this.documents.getEditableResearchChoiceDocument(projectId, principal, writeSessionId);
    return read;
  }
  async compare(projectId: string, principal: PrincipalRef, input: PageBasis & { target: ResearchPageKey }) {
    const head = await this.documents.getEditableResearchChoiceDocument(projectId, principal, input.writeSessionId);
    checkBasis(head, input);
    const p = pageOccurrence(head.document, input.occurrenceId).payload;
    if (p.source.kind !== "research_page_revision" || !p.pagePin ||
      p.source.researchProjectId !== input.target.researchProjectId ||
      p.source.pageId !== input.target.pageId || p.source.sourceId !== input.target.sourceId) throw stale();
    const current = verifyRevision(await this.port.readResearch(principal, p.source), p.source);
    if (!isDeepStrictEqual(pageSource(p.source.researchProjectId, current), p.source)) throw stale();
    const target = verifyRevision(await this.port.readResearch(principal, input.target), input.target);
    checkBasis(await this.documents.getEditableResearchChoiceDocument(projectId, principal, input.writeSessionId), input);
    return { occurrenceId: p.payloadId, revision: head.revision, digest: head.digest, pin: p.pagePin,
      current: pageSource(p.source.researchProjectId, current), target: pageSource(input.target.researchProjectId, target),
      missingGroupIds: p.pagePin.cuedGroupIds.filter(id => !target.groups.some(g => g.id === id)) };
  }
  async apply(projectId: string, principal: PrincipalRef, input: PageOperation) {
    const replay = await this.documents.getPageReplay(projectId, principal, input);
    if (replay) return replay;
    const head = await this.documents.getEditableResearchChoiceDocument(projectId, principal, input.writeSessionId);
    if (head.revision !== input.expectedRevision || head.digest !== input.expectedDigest) {
      const concurrentReplay = await this.documents.getPageReplay(projectId, principal, input);
      if (concurrentReplay) return concurrentReplay;
      throw stale();
    }
    const p = pageOccurrence(head.document, input.occurrenceId).payload;
    const c = input.command;
    const evidence: VerifiedPageEvidence = {};
    if (c.kind === "insert_research") {
      evidence.target = verifyRevision(await this.port.latestResearch(principal, c.target), c.target);
    } else if (c.kind === "insert_saved_page") {
      if (!this.port.savedPageSource) throw unavailable();
      evidence.savedPage = await this.port.savedPageSource(principal, c.pin);
    } else if (c.kind === "insert_local") {
      if (p.source.kind === "research_page_revision" || p.source.kind === "research_saved_page") throw stale();
      evidence.local = await this.port.stageLocal(principal, { kind: "draft_occurrence", projectId,
        resourceId: head.document.id, resourceVersionDigest: head.document.liveContentHash, occurrenceId: p.payloadId },
        { ...input, command: c });
    } else if (c.kind === "article_presentation") {
      if (p.source.kind === "research_page_revision") {
        evidence.current = verifyRevision(await this.port.readResearch(principal, p.source), p.source);
      } else if (p.source.kind === "capture_revision" && p.source.identity) {
        if (!this.port.verifyLocal) throw unavailable();
        await this.port.verifyLocal(principal, { projectId, kind: "draft_occurrence", resourceId: head.document.id,
          resourceVersionDigest: head.document.liveContentHash, occurrenceId: p.payloadId }, p.source.identity);
        evidence.local = p.source.identity;
      } else throw stale();
    } else if (c.kind === "apply" || c.kind === "cues") {
      if (p.source.kind !== "research_page_revision") throw stale();
      checkPin(p, c.expectedPin);
      evidence.current = verifyRevision(await this.port.readResearch(principal, p.source), p.source);
      if (c.kind === "apply") {
        if (c.target.researchProjectId !== p.source.researchProjectId || c.target.pageId !== p.source.pageId ||
          c.target.sourceId !== p.source.sourceId) throw stale();
        evidence.target = verifyRevision(await this.port.readResearch(principal, c.target), c.target);
      }
    } else if (c.kind === "undo") {
      if (c.originalRevision + 1 !== head.revision) throw stale();
      const original = await this.documents.getDocumentRevision(projectId, principal, c.originalRevision);
      const before = pageOccurrence(original.document, input.occurrenceId).payload;
      if (before.source.kind === "research_page_revision") {
        evidence.target = verifyRevision(await this.port.readResearch(principal, before.source), before.source);
      } else if (before.source.kind === "capture_revision" && before.source.identity) {
        if (!this.port.verifyLocal) throw unavailable();
        await this.port.verifyLocal(principal, { projectId, kind: "draft_occurrence", resourceId: original.document.id,
          resourceVersionDigest: original.document.liveContentHash, occurrenceId: before.payloadId }, before.source.identity);
        evidence.local = before.source.identity;
      }
    }
    return await this.documents.applyPageOperation(projectId, principal, input, evidence, this.writeGuard);
  }
}
