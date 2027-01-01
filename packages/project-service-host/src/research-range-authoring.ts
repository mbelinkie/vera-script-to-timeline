/** The writer's Compare, Keep, Use and Undo for a changed Research range (#84). */
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { isTimedVersionV2, takeUpTimedVersionV2, type TimedCutV2 } from "@vera/contracts/research-timed-version";
import { ResearchReadError } from "@vera/contracts/research-clip-client";
import { ProjectAuthError } from "@vera/project-authorization";
import { ProjectDocumentError, type FootageReplacementSave, type ProjectDocumentService,
  type ResearchChoicesView, type ResearchCompareView } from "@vera/project-documents";
import type { OccurrenceMediaResolutionV2, ResearchClipSnapshotV2, ResearchFrameBindingV2,
  ScriptDocumentV2 } from "@vera/contracts/v2";

import { resolveResearchMedia, runResearchMediaWorker, type ResearchMediaConfig } from "./research-media-authoring.js";

const ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
// The occurrence is in the path, so the account gateway's no-query rule still holds.
const ROUTE = new RegExp(`^/projects/(${ID})/research-choices(?:/(undo|${ID})(?:/(preview|prepare|timed))?)?$`, "u");
const UUID = new RegExp(`^${ID}$`, "u");
const DIGEST = /^sha256:[0-9a-f]{64}$/u;

export interface ResearchRangePorts {
  origin: string;
  authorization: string;
  projects: (request: Request) => Promise<Response>;
  media: ResearchMediaConfig | undefined;
  authorizeEdit: ((projectId: string) => Promise<void>) | undefined;
  acquireTimedCut?: (pin: ResearchClipSnapshotV2, signal: AbortSignal) => Promise<void>;
  /** Present only for the enrolled local writer; without it these routes are read-only. */
  saveUndo: ((projectId: string, input: FootageReplacementSave) =>
    ReturnType<ProjectDocumentService["saveFootageReplacement"]>) | undefined;
  /** `followUp`: the choice was saved with the item's next move (#2229). Neither proof stands in for the other. */
  signUndo: (projectId: string, originalRevision: number, digest: string, followUp: boolean) => string;
  verifyUndo: (proof: string, projectId: string, originalRevision: number, digest: string, followUp: boolean) => boolean;
  resolveMedia?: typeof resolveResearchMedia;
  runWorker?: typeof runResearchMediaWorker;
}

const reply = (status: number, body: unknown) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const exact = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const whole = (value: unknown, minimum = 0): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= minimum;

export function isResearchRangeRoute(path: string, method: string): boolean {
  const route = ROUTE.exec(path);
  if (!route) return false;
  return method === "GET" ? route[2] !== "undo" && !route[3]
    : method === "POST" && !!route[2] && !(route[2] === "undo" && route[3]);
}

/** Only what Compare draws. Transcript, notes and people stay on the host. */
function rangeView(pin: ResearchClipSnapshotV2) {
  return { clipVersion: pin.clipVersion, title: pin.video.title,
    startMs: pin.loggedSelection.exportStartMs, endMs: pin.loggedSelection.exportEndMs };
}

interface SavedUse {
  binding?: ResearchFrameBindingV2 | undefined;
  range?: { startFrame: number; durationFrames: number } | undefined;
}

/** One saved use's own verified cut and trim, found by the identity the choices API gave it. */
export function savedResearchUse(document: ScriptDocumentV2, occurrenceId: string): SavedUse | null {
  const id = (value: string) => value.toLowerCase() === occurrenceId;
  for (const row of [...document.activeDraft.blocks, ...(document.stash ?? []).flatMap(bundle => bundle.rows)]) {
    if (row.type === "visual_only") {
      if (id(row.id)) return { binding: row.frameBinding, range: row.visualOnlyTiming.selectedSourceRange };
      const child = row.additionalVisuals?.find(({ payload }) => id(payload.payloadId));
      if (child) return { binding: child.frameBinding, range: child.visualOnlyTiming.selectedSourceRange };
    } else if (row.type === "narration") {
      const clip = row.attachedFootage?.clip;
      if (clip && id(clip.id)) return { binding: clip.frameBinding, range: clip.visualOnlyTiming.selectedSourceRange };
      const payloads = [
        ...(row.primaryVisualSequence?.slots ?? []).flatMap((slot) => slot.kind === "content" ? [slot.payload] : []),
        ...(row.unattachedVisuals ?? []).map(({ payload }) => payload),
        ...row.overlayEvents.map(({ payload }) => payload),
      ];
      for (const payload of payloads) {
        if (payload.kind === "visual" && id(payload.payloadId)) {
          return { binding: payload.frameBinding, range: payload.selectedSourceRange };
        }
      }
    }
  }
  return null;
}

/** Match the builder's signed-origin refusal: more than one source frame, not cut rounding. */
export function soundStartsTooEarlyForBuild(descriptor: Pick<OccurrenceMediaResolutionV2, "sourceFrameMap">): boolean {
  const { loggedTimeAtPackageFrameZero: video, decodedPackageFrameRate: rate,
    sourceAudioStreamMappings } = descriptor.sourceFrameMap;
  return sourceAudioStreamMappings.some(({ loggedTimeAtPackageOrigin: audio }) => {
    if (audio.numerator >= 0) return false;
    // The verified descriptor has positive denominators and rate. Compare exact rationals.
    const leadNumerator = BigInt(video.numerator) * BigInt(audio.denominator) -
      BigInt(audio.numerator) * BigInt(video.denominator);
    const leadDenominator = BigInt(video.denominator) * BigInt(audio.denominator);
    return leadNumerator * BigInt(rate.numerator) > leadDenominator * BigInt(rate.denominator);
  });
}

export async function handleResearchRange(request: Request, path: string, ports: ResearchRangePorts): Promise<Response> {
  const route = ROUTE.exec(path);
  if (!route || !isResearchRangeRoute(path, request.method)) return reply(404, { error: "not_found" });
  const projectId = route[1]!, target = route[2], action = route[3];
  const { media } = ports;
  const call = (suffix: string, init: RequestInit = {}) => ports.projects(new Request(
    `${ports.origin}/v1/projects/${projectId}${suffix}`,
    { ...init, headers: { authorization: ports.authorization, ...(init.body ? { "Content-Type": "application/json" } : {}) } }));
  // Every call authorizes the script and, as this person, Research. Nothing is cached.
  const compare = async () => {
    const response = await call(`/research-choices/compare?occurrenceId=${target}`);
    return response.ok ? await response.json() as ResearchCompareView : response;
  };

  if (request.method === "GET" && !target) {
    const response = await call("/research-choices");
    // No Research to ask is "unknown", never "nothing changed".
    if (response.status === 503) return reply(200, { available: false });
    if (!response.ok) return response;
    const view = await response.json() as ResearchChoicesView;
    return reply(200, { available: true, revision: view.revision, occurrences: view.occurrences
      .map(({ occurrenceId, location, pinnedVersion, state, latestVersion, timed }) => ({ occurrenceId, location, pinnedVersion, state,
        ...(timed ? { timed, latestVersion } : {}) })) });
  }
  if (request.method === "GET") {
    const view = await compare();
    if (view instanceof Response) return view;
    const { assessment } = view;
    if (assessment.kind === "inconsistent") return reply(409, { error: "version_conflict" });
    return reply(200, { occurrenceId: view.occurrenceId, revision: view.revision, digest: view.digest,
      kind: assessment.kind, researchProjectId: assessment.pinned.researchProjectId, clipId: assessment.pinned.clipId,
      saved: rangeView(assessment.pinned),
      ...(ports.acquireTimedCut && view.footageConfirmation && assessment.kind === "update_available" &&
        isTimedVersionV2(assessment.pinned, assessment.latest) && { footageConfirmation: view.footageConfirmation }),
      ...(assessment.kind === "update_available" ? { changed: rangeView(assessment.latest) } : {}) });
  }

  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return reply(400, { error: "invalid_request" });
  }
  const body: unknown = await request.json().catch(() => null);
  if (!record(body)) return reply(400, { error: "invalid_request" });

  if (action === "preview") {
    if (!exact(body, ["side", "revision", "digest", "savedVersion", "changedVersion"]) ||
        (body.side !== "saved" && body.side !== "changed") || !whole(body.revision) ||
        typeof body.digest !== "string" || !DIGEST.test(body.digest) ||
        !whole(body.savedVersion, 1) || !whole(body.changedVersion, 1)) return reply(400, { error: "invalid_request" });
    return await preview(body as unknown as PreviewRequest);
  }
  if (action === "prepare") {
    if (!exact(body, ["clipVersion"]) || !whole(body.clipVersion, 1)) return reply(400, { error: "invalid_request" });
    return await prepare(body.clipVersion);
  }

  if (!ports.saveUndo) return reply(404, { error: "not_found" });
  const { saveUndo } = ports;
  if (action === "timed") {
    const { savedVersion, latestVersion, expectedRevision, expectedDigest, clientMutationId, authorizationConfirmed,
      researchProjectId, clipId } = body;
    const confirmation = authorizationConfirmed === true && typeof researchProjectId === "string" && UUID.test(researchProjectId) &&
      typeof clipId === "string" && UUID.test(clipId) ? { researchProjectId, clipId } : undefined;
    if (!exact(body, ["savedVersion", "latestVersion", "expectedRevision", "expectedDigest", "clientMutationId",
      ...(confirmation ? ["authorizationConfirmed", "researchProjectId", "clipId"] : [])]) ||
        !whole(savedVersion, 1) || !whole(latestVersion, 1) || !whole(expectedRevision) ||
        typeof expectedDigest !== "string" || !DIGEST.test(expectedDigest) ||
        typeof clientMutationId !== "string" || !UUID.test(clientMutationId)) return reply(400, { error: "invalid_request" });
    return await takeUpTimed({ savedVersion, latestVersion, expectedRevision, expectedDigest, clientMutationId,
      ...(confirmation && { confirmation }) });
  }
  if (target === "undo") {
    const { expectedRevision, originalRevision, expectedDigest, clientMutationId, undoProof, savedDigest } = body;
    const followUp = savedDigest !== undefined;
    if (!exact(body, ["expectedRevision", "expectedDigest", "clientMutationId", "originalRevision", "undoProof",
      ...(followUp ? ["savedDigest"] : [])]) ||
        (savedDigest !== undefined && (typeof savedDigest !== "string" || !DIGEST.test(savedDigest))) ||
        !whole(expectedRevision, 1) || !whole(originalRevision) || originalRevision >= expectedRevision ||
        typeof expectedDigest !== "string" || !DIGEST.test(expectedDigest) ||
        typeof clientMutationId !== "string" || !UUID.test(clientMutationId) || typeof undoProof !== "string") {
      return reply(400, { error: "invalid_request" });
    }
    if (!ports.verifyUndo(undoProof, projectId, originalRevision, savedDigest ?? expectedDigest, followUp)) {
      return reply(409, { error: "version_conflict" });
    }
    try {
      // The exact revision before the choice, only while the head is exactly the choice. One saved
      // with a follow-up may have other people's saves after it: only its own change is reversed.
      const saved = await saveUndo(projectId, { clientMutationId, expectedRevision, expectedDigest,
        edit: { kind: "undo", originalRevision, ...(savedDigest === undefined ? {} : { savedDigest }) } });
      return reply(200, { projectId, revision: saved.revision, digest: saved.digest });
    } catch (error) { return saveRefusal(error); }
  }

  // The occurrence is the path's; the API validates every other field.
  if (Object.hasOwn(body, "occurrenceId")) return reply(400, { error: "invalid_request" });
  const response = await call("/research-choices/choice", { method: "POST",
    body: JSON.stringify({ ...body, occurrenceId: target }) });
  if (!response.ok || body.choice !== "update") return response;
  const receipt = await response.json() as { revision: number; digest: string };
  return reply(200, { ...receipt, undoProof: ports.signUndo(projectId, Number(body.expectedRevision), receipt.digest,
    Object.hasOwn(body, "followUp")) });

  function saveRefusal(error: unknown): Response {
    if (error instanceof ProjectAuthError || error instanceof ProjectDocumentError) {
      const operationCode = error instanceof ProjectDocumentError ? error.metadata?.operationCode : undefined;
      return reply(error.status, { error: error.code, ...(operationCode === undefined ? {} : { operationCode }) });
    }
    return reply(503, { error: "service_unavailable" });
  }

  function mediaCode(error: unknown) {
    // Worker exit codes: 3 is a missing cut, 5 a refused one.
    return record(error) ? error.code : undefined;
  }

  function mediaRefusal(error: unknown): Response {
    request.signal.throwIfAborted();
    const code = mediaCode(error);
    if (error instanceof ResearchReadError) {
      if (error.status === 401 || error.status === 403) return reply(403, { error: "action_not_allowed" });
      if (error.status === 409) return reply(409, { error: "version_conflict" });
      if (error.status === 503) return reply(503, { error: "research_media_unavailable" });
    }
    return code === 5 ? reply(403, { error: "action_not_allowed" })
      : reply(code === 3 ? 404 : 422, { error: "research_media_unavailable" });
  }

  async function preview(input: PreviewRequest): Promise<Response> {
    const view = await compare();
    if (view instanceof Response) return view;
    const { assessment } = view;
    if (assessment.kind !== "update_available" || view.revision !== input.revision || view.digest !== input.digest ||
        assessment.pinned.clipVersion !== input.savedVersion || assessment.latest.clipVersion !== input.changedVersion) {
      return reply(409, { error: "version_conflict" });
    }
    if (media?.projectId !== projectId) return reply(404, { error: "research_media_unavailable" });
    const saved = input.side === "saved";
    const pin = saved ? assessment.pinned : assessment.latest;
    let use: SavedUse | null = null;
    if (saved) {
      const response = await call("/document");
      if (!response.ok) return response;
      const head = await response.json() as { document: ScriptDocumentV2; revision: number; digest: string };
      if (head.revision !== input.revision || head.digest !== input.digest) return reply(409, { error: "version_conflict" });
      use = savedResearchUse(head.document, view.occurrenceId.toLowerCase());
      if (!use) return reply(404, { error: "research_media_unavailable" });
    }
    const rowId = randomUUID(), payloadId = randomUUID();
    let bytes: Buffer;
    try {
      const cut = await (ports.resolveMedia ?? resolveResearchMedia)(media, pin, rowId, payloadId, false, false, request.signal, {});
      if (use?.binding && !isDeepStrictEqual(use.binding, cut.binding)) return reply(409, { error: "version_conflict" });
      // Like Compare's own label: a use without a verified trim, as the Library adds it, plays its whole cut.
      const trim = use?.binding && use.range;
      const startFrame = trim ? trim.startFrame : cut.binding.loggedStartFrame;
      const endFrame = trim ? startFrame + trim.durationFrames : cut.binding.loggedEndFrame;
      bytes = await (ports.runWorker ?? runResearchMediaWorker)(media, { action: "library_preview", pin, rowId, payloadId,
        binding: cut.binding, startFrame, endFrame, ...(cut.receipt ? { receipt: cut.receipt } : {}) }, undefined, request.signal);
      if (bytes.length <= 12 || bytes.toString("ascii", 4, 8) !== "ftyp") throw new Error("Unverified preview");
    } catch (error) { return mediaRefusal(error); }
    // Release nothing if access, the script or either range changed meanwhile.
    const after = await compare();
    if (after instanceof Response) return after;
    if (!isDeepStrictEqual(after, view)) return reply(409, { error: "version_conflict" });
    return new Response(new Uint8Array(bytes), { headers: { "Content-Type": "video/mp4", "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin" } });
  }

  /** Fetch and verify the chosen range's cut. The script never changes here. */
  async function prepare(clipVersion: number): Promise<Response> {
    const refused = await editRefusal();
    if (refused) return refused;
    const view = await compare();
    if (view instanceof Response) return view;
    const { assessment } = view;
    // A timed version's cut is fetched before the script moves to it, so its footage never goes missing.
    const pin = assessment.kind === "current" ? assessment.pinned
      : assessment.kind === "update_available" && isTimedVersionV2(assessment.pinned, assessment.latest) ? assessment.latest : null;
    if (pin?.clipVersion !== clipVersion) return reply(409, { error: "version_conflict" });
    if (media?.projectId !== projectId) return reply(404, { error: "research_media_unavailable" });
    try {
      const cut = await (ports.resolveMedia ?? resolveResearchMedia)(media, pin, randomUUID(), randomUUID(),
        true, false, request.signal, ports.acquireTimedCut && view.footageConfirmation ? { requireRevision: true } : undefined);
      return reply(200, { clipVersion, buildable: !soundStartsTooEarlyForBuild(cut.descriptor) });
    } catch (error) {
      request.signal.throwIfAborted();
      if (mediaCode(error) === 3 && ports.acquireTimedCut && view.footageConfirmation && assessment.kind === "update_available") {
        return reply(409, { error: view.footageConfirmation.code, reason: view.footageConfirmation.reason });
      }
      return mediaRefusal(error);
    }
  }

  async function editRefusal(): Promise<Response | undefined> {
    if (!ports.authorizeEdit) return reply(404, { error: "not_found" });
    try { await ports.authorizeEdit(projectId); } catch (error) {
      return error instanceof ProjectAuthError ? reply(error.status, { error: error.code })
        : reply(503, { error: "service_unavailable" });
    }
  }

  /**
   * Move one use to its timed version and that version's prepared cut, in one save (#2465). A use placed without
   * footage has no cut to protect: it moves alone, so Prep Media can fetch the version Research has now.
   */
  async function takeUpTimed(input: TimedRequest): Promise<Response> {
    const view = await compare();
    if (view instanceof Response) return view;
    const { assessment } = view;
    const { confirmation } = input;
    if (assessment.kind === "inconsistent" || confirmation && (confirmation.researchProjectId !== assessment.pinned.researchProjectId ||
        confirmation.clipId !== assessment.pinned.clipId)) return reply(409, { error: "version_conflict" });
    // The answer to this very save was lost: the next revision already has it.
    if (assessment.kind === "current" && assessment.pinned.clipVersion === input.latestVersion &&
        view.revision === input.expectedRevision + 1) return reply(200, { projectId, revision: view.revision, digest: view.digest });
    if (assessment.kind !== "update_available" || !isTimedVersionV2(assessment.pinned, assessment.latest) ||
        assessment.pinned.clipVersion !== input.savedVersion || assessment.latest.clipVersion !== input.latestVersion ||
        view.revision !== input.expectedRevision || view.digest !== input.expectedDigest) {
      return reply(409, { error: "version_conflict" });
    }
    const response = await call("/document");
    if (!response.ok) return response;
    const head = await response.json() as { document: ScriptDocumentV2; revision: number; digest: string };
    if (head.revision !== view.revision || head.digest !== view.digest) return reply(409, { error: "version_conflict" });
    const occurrenceId = view.occurrenceId.toLowerCase(), use = savedResearchUse(head.document, occurrenceId);
    const { pinned, latest } = assessment;
    let cut: TimedCutV2 | undefined;
    if (confirmation) {
      const refused = await editRefusal();
      if (refused) return refused;
      if (!use?.binding || !ports.acquireTimedCut) return reply(409, { error: "version_conflict" });
    }
    if (use?.binding) try {
      if (media?.projectId !== projectId) return reply(404, { error: "research_media_unavailable" });
      const resolve = (pin: ResearchClipSnapshotV2, options?: { materialize: boolean; requireRevision: boolean }) =>
        (ports.resolveMedia ?? resolveResearchMedia)(media, pin, randomUUID(), randomUUID(), options?.materialize ?? false,
          false, request.signal, options?.requireRevision ? { requireRevision: true } : undefined);
      const replacement = { materialize: !!confirmation, requireRevision: !!(confirmation || ports.acquireTimedCut && view.footageConfirmation) };
      // The old cut proves what the saved frames mean.
      const [resolvedNext, old] = await Promise.all([resolve(latest, replacement).catch(error => {
        if (confirmation && view.footageConfirmation && mediaCode(error) === 3) return undefined;
        throw error;
      }), resolve(pinned)]);
      if (!isDeepStrictEqual(old.binding, use.binding)) return reply(409, { error: "version_conflict" });
      let next = resolvedNext;
      if (!next) {
        await ports.acquireTimedCut!(latest, request.signal);
        next = await resolve(latest, { materialize: true, requireRevision: true });
      }
      const rate = (resolved: typeof next) => resolved.descriptor.sourceFrameMap.decodedPackageFrameRate;
      // A build would refuse the new cut's sound, so the footage that works stays until a person decides.
      if (soundStartsTooEarlyForBuild(next.descriptor)) return reply(422, { error: "timed_version_needs_review" });
      cut = { binding: next.binding, sameFrameRate: isDeepStrictEqual(rate(old), rate(next)) };
    } catch (error) { return mediaRefusal(error); }
    if (!takeUpTimedVersionV2(head.document, occurrenceId, latest, cut)) return reply(422, { error: "timed_version_needs_review" });
    const after = await compare();
    if (after instanceof Response) return after;
    // Acquiring the cut records fresh confirmation in Research. Recheck the
    // reviewed clip and saved script independently of that expected receipt change.
    if (after.revision !== view.revision || after.digest !== view.digest || after.occurrenceId !== view.occurrenceId ||
        !isDeepStrictEqual(after.assessment, assessment)) return reply(409, { error: "version_conflict" });
    try {
      const saved = await ports.saveUndo!(projectId, { clientMutationId: input.clientMutationId, expectedRevision: input.expectedRevision,
        expectedDigest: input.expectedDigest, edit: { kind: "timed", occurrenceId, latest, ...(cut && { cut }) } });
      return reply(200, { projectId, revision: saved.revision, digest: saved.digest });
    } catch (error) { return saveRefusal(error); }
  }
}

interface TimedRequest {
  savedVersion: number; latestVersion: number; expectedRevision: number; expectedDigest: string; clientMutationId: string;
  confirmation?: { researchProjectId: string; clipId: string };
}
interface PreviewRequest {
  side: "saved" | "changed"; revision: number; digest: string; savedVersion: number; changedVersion: number;
}
