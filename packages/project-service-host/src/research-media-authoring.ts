import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { isDeepStrictEqual } from "node:util";

import {
  findPrimaryResearchOwnerV2, findYouTubePresentationOwnerV2, parkAttachedFootageForSortingV2, presentAttachedFootageForSortingV2,
  snapshotResearchCandidateV2, validateScriptDocumentV2, youtubePresentationModeV2, spokenTokensV2,
  hasPendingResearchGapAudioDefaultV2, verifiedResearchGapAudioPolicyV2, hasSavedRowTransitionV2,
} from "@vera/contracts/authoring-v2";
import { standaloneClipSoundOwnerV2 } from "@vera/contracts/authoring-v2-rows";
import { isPlainResearchClipV2 } from "@vera/contracts/research-plain-clip";
import { ResearchReadError, type ResearchCutTranscript, type ResearchCutTranscriptClock } from "@vera/contracts/research-clip-client";
import { isSavedOrTimedVersionV2 } from "@vera/contracts/research-timed-version";
import { presentationTimeBase, type PresentationTime, type ResearchPresentationTiming } from "@vera/contracts/research-presentation-timing";
import type {
  OccurrenceMediaResolutionV2, PixelSizeV1, ResearchClipSnapshotV2, ResearchFrameBindingV2, ResearchPlainClipSnapshotV2,
  RowAudioSourceV2, ScriptDocumentV2, SourceFrameMapV1,
} from "@vera/contracts/v2";

import { ProjectAuthError } from "@vera/project-authorization";
import { videoFormatTimeline, type SettingsView } from "@vera/project-documents";

import { presentationPreviewPlan } from "./preview-authoring.js";
import type { PreviewNarration } from "./preview-narration.js";
import type { AuthoringResearchAccess } from "./authoring.js";
import { presentationOwner, projectYouTubePresentation,
  type PresentationEvidence, type PresentationReadPort } from "./youtube-presentation-projection.js";
import { sharedResearchOrigin } from "./shared-research.js";

export interface ResearchMediaConfig {
  projectId: string;
  mediaRoot: string;
  exportRoot?: string;
  python: string;
  cwd: string;
  preparedInputs?: string;
  /** One bounded evidence budget for the whole overlap read (default 60 seconds). */
  overlapEvidenceBudgetMs?: number;
}

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const digest = /^sha256:[a-f0-9]{64}$/u;
const maximumPreviewBytes = 64 * 1024 * 1024;
// Match the verified worker limit with exact rational arithmetic.
const librarySegmentSeconds = 3n;

const response = (status: number, body: unknown) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export function runResearchMediaWorker(
  config: ResearchMediaConfig, command: object, bytes?: Uint8Array, signal?: AbortSignal,
  currentBearer?: () => Promise<string>,
) {
  return new Promise<Buffer>((resolve, reject) => {
    signal?.throwIfAborted();
    const env: NodeJS.ProcessEnv = { ...process.env, PYTHONPATH: join(config.cwd, "python") };
    if (currentBearer) delete env.VERA_RESEARCH_BEARER;
    const child = execFile(config.python,
      ["-m", "vera_timeline_agent.research_authoring_media", config.mediaRoot,
        ...(config.exportRoot ? [config.exportRoot] : [])],
      { cwd: config.cwd, env, timeout: "action" in command && command.action === "prepare_clip_audio" ? 2_250_000 : 120_000, maxBuffer: maximumPreviewBytes, encoding: "buffer", signal },
      (error, stdout) => {
        if (error instanceof Error) reject(error);
        else if (error) reject(new Error("Verified Research media worker failed"));
        else resolve(stdout);
      });
    child.stdin?.on("error", reject);
    child.stdin?.write(JSON.stringify(command) + "\n");
    if (!currentBearer) {
      child.stdin?.end(bytes);
      return;
    }
    // The worker requests one credential immediately before each HTTP call.
    // Only this child's pipes carry credentials; the browser and worker argv never do.
    createInterface({ input: child.stderr! }).on("line", (line: string) => {
      if (line !== "request-research-credential") return;
      void currentBearer().then(
        bearer => { child.stdin?.write(JSON.stringify({ bearer }) + "\n"); },
        (error: unknown) => {
          const denied = error instanceof ResearchReadError && [401, 403].includes(error.status);
          child.stdin?.write(JSON.stringify({ denied }) + "\n");
        },
      );
    });
  });
}

/** Metadata-only check, shared by preparation and final placement. */
export async function readAuthorizedClipAudioPin(
  research: AuthoringResearchAccess, projectId: string, researchProjectId: string, clipId: string, clipVersion: number,
): Promise<ResearchClipSnapshotV2> {
  await research.authorizeTimelineProject(projectId, "edit_document");
  if (!(await research.catalog.projects()).some(item => item.id.toLowerCase() === researchProjectId)) {
    throw new ResearchReadError(403, "Research project access was refused.");
  }
  const pin = snapshotResearchCandidateV2(await research.catalog.clip(researchProjectId, clipId));
  if (pin.researchProjectId !== researchProjectId || pin.clipId !== clipId || pin.clipVersion !== clipVersion) {
    throw new ResearchReadError(409, "The logged clip changed. Choose it again.");
  }
  return pin;
}

/** The client supplies only a logged clip identity, never media or source pins. */
export async function resolveResearchClipAudioSource(
  research: AuthoringResearchAccess, config: ResearchMediaConfig,
  projectId: string, researchProjectId: string, clipId: string, clipVersion: number, signal?: AbortSignal,
): Promise<{ source: RowAudioSourceV2; durationSamples: number }> {
  if (config.projectId !== projectId || !config.exportRoot) {
    throw new ResearchReadError(503, "Verified logged clip audio is unavailable for this project.");
  }
  const readCurrent = () => readAuthorizedClipAudioPin(research, projectId, researchProjectId, clipId, clipVersion);
  const pin = await readCurrent();
  const credentials = research.catalog.clipAudioCredentials;
  let prepared: { source: RowAudioSourceV2; durationSamples: number };
  try {
    prepared = JSON.parse((await runResearchMediaWorker(config, {
      action: "prepare_clip_audio", projectId, pin, ...(credentials && { privateResearchOrigin: credentials.origin }),
    }, undefined, signal, credentials?.currentBearer)).toString()) as typeof prepared;
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof Error && "code" in error) {
      if (error.code === 5) throw new ResearchReadError(403, "Research cut authorization was refused.");
      if (error.code === 7) throw new ResearchReadError(503, "Research is busy. Try again shortly.");
    }
    throw new ResearchReadError(422, "Logged clip audio is unavailable or the saved source window could not be verified.");
  }
  const current = await readCurrent();
  if (!isDeepStrictEqual(pin, current)) throw new ResearchReadError(409, "The logged clip changed during preparation.");
  const evidence = prepared.source?.researchClipAudio;
  if (!evidence || !isDeepStrictEqual(pin, evidence.snapshot) ||
      prepared.durationSamples !== (pin.loggedSelection.exportEndMs - pin.loggedSelection.exportStartMs) * 48 ||
      prepared.durationSamples !== evidence.endSample - evidence.firstSample) {
    throw new ResearchReadError(422, "Prepared audio did not match the exact logged clip.");
  }
  return prepared;
}

/** Called only after an editor confirms this exact version in the range dialog. */
export async function acquireConfirmedTimedFootage(
  credentials: NonNullable<AuthoringResearchAccess["catalog"]["clipAudioCredentials"]>,
  pin: ResearchClipSnapshotV2,
  signal: AbortSignal,
): Promise<void> {
  const origin = sharedResearchOrigin(credentials.origin);
  const project = encodeURIComponent(pin.researchProjectId);
  const reply = await fetch(`${origin}/api/projects/${project}/clips/cut`, {
    method: "POST", redirect: "error", signal,
    headers: { authorization: `Bearer ${await credentials.currentBearer()}`, "content-type": "application/json" },
    body: JSON.stringify({ clipIds: [pin.clipId], expectedClipVersion: pin.clipVersion, authorizationConfirmed: true }),
  });
  await reply.body?.cancel().catch(() => undefined);
  if (!reply.ok) throw new ResearchReadError(reply.status, "Research could not prepare the confirmed cut.");
}

export async function resolveResearchMedia(
  config: ResearchMediaConfig, pin: ResearchClipSnapshotV2, rowId: string, payloadId: string,
  materialize: boolean, includeTranscriptClock = false, signal?: AbortSignal, reuse?: { receipt?: unknown; requireRevision?: boolean },
  includeDisplaySize = false,
) {
  return JSON.parse((await runResearchMediaWorker(config, {
    action: "resolve", pin, rowId, payloadId, materialize, includeTranscriptClock,
    ...(reuse ? { includeReceipt: true, ...(reuse.receipt ? { receipt: reuse.receipt } : {}) } : {}),
    ...(reuse?.requireRevision && { requireRevision: true }),
    ...(includeDisplaySize && { includeDisplaySize: true }),
  }, undefined, signal)).toString()) as {
    binding: ResearchFrameBindingV2;
    sourceFrameMap: SourceFrameMapV1;
    descriptor: OccurrenceMediaResolutionV2;
    displaySize?: PixelSizeV1;
    transcriptClock?: ResearchCutTranscriptClock | null;
    audioStartOffset?: PresentationTime | null;
    /** Opaque worker evidence, returned only when reuse is requested. */
    receipt?: unknown;
    /** The offered receipt still describes the re-verified package; nothing else is returned. */
    receiptCurrent?: true;
  };
}

/** Reuse the protected resolver's evidence for a single saved occurrence, without materializing media. */
export async function verifyStandaloneClipSound(
  config: ResearchMediaConfig, research: AuthoringResearchAccess, projectId: string,
  row: import("@vera/contracts/v2").VisualOnlyBlockV2, signal?: AbortSignal,
): Promise<"audible" | "silent" | undefined> {
  const pin = row.researchClip, binding = row.frameBinding;
  if (config.projectId !== projectId || !pin || isPlainResearchClipV2(pin) || !binding ||
      row.payload.source.kind !== "media_reference" || binding.mediaReferenceId !== row.payload.source.mediaReferenceId) return undefined;
  const authorize = async () => {
    signal?.throwIfAborted();
    await research.authorizeTimelineProject(projectId, "edit_document");
    if (!(await research.catalog.projects()).some(({ id }) => id.toLowerCase() === pin.researchProjectId.toLowerCase()))
      throw new ResearchReadError(403, "Research project access was refused.");
    const latest = snapshotResearchCandidateV2(await research.catalog.clip(pin.researchProjectId, pin.clipId));
    if (!isSavedOrTimedVersionV2(pin, latest)) throw new ResearchReadError(409, "The saved clip changed.");
  };
  await authorize();
  const verified = await resolveResearchMedia(config, pin, row.id, row.payload.payloadId, false, false, signal);
  const { descriptor, sourceFrameMap } = verified;
  if (!isDeepStrictEqual(binding, verified.binding) || !descriptor ||
      descriptor.owner?.kind !== "visual_only_block" || descriptor.owner.blockId !== row.id ||
      descriptor.payloadId !== row.payload.payloadId || descriptor.mediaReferenceId !== binding.mediaReferenceId ||
      descriptor.sourceSnapshot?.system !== "research" || descriptor.sourceSnapshot.snapshotId !== pin.clipId ||
      descriptor.sourceSnapshot.version !== pin.clipVersion ||
      descriptor.sourceSnapshot.probeHash !== sourceFrameMap?.probeHash ||
      !isDeepStrictEqual(descriptor.sourceFrameMap, sourceFrameMap) ||
      sourceFrameMap?.decodedPackageFrameCount !== binding.loggedEndFrame) return undefined;
  const policy = verifiedResearchGapAudioPolicyV2(sourceFrameMap);
  // The compiler requires exactly one verified source stream for audible clips.
  if (policy === undefined || policy === "full" && sourceFrameMap.sourceAudioStreamMappings.length !== 1) return undefined;
  await authorize();
  return policy === "full" ? "audible" : "silent";
}

type VerifiedLibraryCut = Awaited<ReturnType<typeof resolveResearchMedia>>;
// Fully inspecting a long cut takes many seconds. Remember what that proof said
// about its exact bytes, never authority: every read still authorizes, re-reads
// the catalog pin and has the worker re-hash the whole package before use.
// Receipts stay in this process and are not accepted from or shown to a browser.
const maximumLibraryCuts = 32;
const libraryCuts = new WeakMap<ResearchMediaConfig, Map<string, { pin: ResearchClipSnapshotV2; cut: VerifiedLibraryCut }>>();
const staleReceipt = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && error.code === 6;

function libraryCutMemory(config: ResearchMediaConfig, pin: ResearchClipSnapshotV2) {
  const held = libraryCuts.get(config) ?? new Map<string, { pin: ResearchClipSnapshotV2; cut: VerifiedLibraryCut }>();
  libraryCuts.set(config, held);
  const key = pin.researchProjectId + "/" + pin.clipId;
  return {
    recall() {
      const entry = held.get(key);
      return entry && isDeepStrictEqual(entry.pin, pin) ? entry.cut : undefined;
    },
    remember(cut: VerifiedLibraryCut) {
      held.delete(key);
      if (!cut.receipt) return;
      held.set(key, { pin, cut });
      for (const oldest of held.keys()) {
        if (held.size <= maximumLibraryCuts) break;
        held.delete(oldest);
      }
    },
  };
}

async function readCurrentLibraryPin(
  research: AuthoringResearchAccess, config: ResearchMediaConfig | undefined,
  timelineProjectId: string, researchProjectId: string, clipId: string, version: number, signal: AbortSignal,
  unavailable: () => ResearchReadError,
): Promise<ResearchClipSnapshotV2> {
  signal.throwIfAborted();
  await research.authorizeTimelineProject(timelineProjectId, "view_document");
  if (!(await research.catalog.projects()).some(({ id }) => id.toLowerCase() === researchProjectId)) {
    throw new ResearchReadError(403, "Research project access was refused.");
  }
  if (!config || config.projectId !== timelineProjectId) throw unavailable();
  const candidate = await research.catalog.clip(researchProjectId, clipId);
  let pin: ResearchClipSnapshotV2;
  try {
    pin = snapshotResearchCandidateV2(candidate);
  } catch {
    throw unavailable();
  }
  if (pin.researchProjectId.toLowerCase() !== researchProjectId || pin.clipId.toLowerCase() !== clipId) {
    throw unavailable();
  }
  if (pin.clipVersion !== version) throw new ResearchReadError(409, "The logged clip changed.");
  signal.throwIfAborted();
  return pin;
}

/** Read the first frame of a current logged cut without a saved script occurrence. */
export async function readResearchClipPicture(
  research: AuthoringResearchAccess, config: ResearchMediaConfig | undefined,
  timelineProjectId: string, researchProjectId: string, clipId: string, version: number, signal: AbortSignal,
): Promise<Buffer> {
  const unavailable = () => new ResearchReadError(404, "Research clip picture unavailable.");
  const changed = () => new ResearchReadError(409, "The logged clip changed.");
  const readCurrent = () => readCurrentLibraryPin(research, config, timelineProjectId,
    researchProjectId, clipId, version, signal, unavailable);
  const pin = await readCurrent();
  if (!config) throw unavailable();
  // The worker builds an ephemeral binding; neither identifier belongs to a saved row.
  const rowId = randomUUID();
  const payloadId = randomUUID();
  let png: Buffer;
  try {
    const { binding } = await resolveResearchMedia(config, pin, rowId, payloadId, false, false, signal);
    if (!binding || binding.clipId !== pin.clipId || binding.clipVersion !== pin.clipVersion ||
        typeof binding.mediaReferenceId !== "string" || !uuid.test(binding.mediaReferenceId) ||
        binding.loggedStartFrame !== 0 || !Number.isSafeInteger(binding.loggedEndFrame) ||
        binding.loggedEndFrame < 1) throw unavailable();
    signal.throwIfAborted();
    png = await runResearchMediaWorker(config, {
      action: "frame", pin, rowId, payloadId, binding, startFrame: 0, endFrame: 1,
    }, undefined, signal);
    const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    if (png.length <= signature.length || !png.subarray(0, signature.length).equals(signature)) throw unavailable();
  } catch {
    signal.throwIfAborted();
    throw unavailable();
  }
  // Do not release bytes if either authority or the exact frozen catalog pin changed.
  if (!isDeepStrictEqual(pin, await readCurrent())) throw changed();
  signal.throwIfAborted();
  return png;
}

/** Unplaced Library playback: media identity and bounds come from the current catalog and verified cut. */
export async function handleResearchLibraryMedia(
  request: Request, research: AuthoringResearchAccess, config: ResearchMediaConfig | undefined,
): Promise<Response> {
  const input: unknown = await request.json().catch(() => null);
  const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin" };
  const reply = (status: number, body: unknown) => Response.json(body, { status, headers });
  if (!input || typeof input !== "object" || Array.isArray(input)) return reply(400, { error: "invalid_request" });
  const value = input as Record<string, unknown>;
  const { timelineProjectId, researchProjectId, clipId, clipVersion, action } = value;
  const keys = ["timelineProjectId", "researchProjectId", "clipId", "clipVersion", "action",
    ...(action === "frame" ? ["frame"] : action === "preview" ? ["startFrame", "endFrame"] :
      action === "segment" ? ["startFrame", "endFrame", "mediaReferenceId"] : [])];
  if (Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key)) ||
      typeof timelineProjectId !== "string" || !uuid.test(timelineProjectId) ||
      typeof researchProjectId !== "string" || !uuid.test(researchProjectId) ||
      typeof clipId !== "string" || !uuid.test(clipId) ||
      typeof clipVersion !== "number" || !Number.isSafeInteger(clipVersion) || clipVersion < 1 ||
      (action !== "describe" && action !== "frame" && action !== "preview" && action !== "segment") ||
      (action === "frame" && !Number.isSafeInteger(value.frame)) ||
      ((action === "preview" || action === "segment") &&
        (!Number.isSafeInteger(value.startFrame) || !Number.isSafeInteger(value.endFrame))) ||
      (action === "segment" && (typeof value.mediaReferenceId !== "string" || !uuid.test(value.mediaReferenceId)))) {
    return reply(400, { error: "invalid_request" });
  }
  const signal = request.signal;
  const unavailable = () => new ResearchReadError(404, "Research Library media unavailable.");
  const readCurrent = () => readCurrentLibraryPin(research, config, timelineProjectId,
    researchProjectId, clipId, clipVersion, signal, unavailable);
  try {
    const pin = await readCurrent();
    if (!config) throw unavailable();
    const rowId = randomUUID();
    const payloadId = randomUUID();
    const memory = libraryCutMemory(config, pin);
    const unverified = () => new Error("Research Library media could not be verified.");
    const checked = (cut: VerifiedLibraryCut) => {
      const { binding, sourceFrameMap } = cut;
      const rate = sourceFrameMap?.decodedPackageFrameRate;
      if (!binding || binding.clipId !== pin.clipId || binding.clipVersion !== pin.clipVersion ||
          typeof binding.mediaReferenceId !== "string" || !uuid.test(binding.mediaReferenceId) ||
          binding.loggedStartFrame !== 0 || !Number.isSafeInteger(binding.loggedEndFrame) ||
          binding.loggedEndFrame < 1 || sourceFrameMap?.decodedPackageFrameCount !== binding.loggedEndFrame ||
          !rate || !Number.isSafeInteger(rate.numerator) || rate.numerator <= 0 ||
          !Number.isSafeInteger(rate.denominator) || rate.denominator <= 0) throw unverified();
      return { binding, rate };
    };
    const inspect = async (receipt?: unknown) => {
      const resolved = await resolveResearchMedia(config, pin, rowId, payloadId, false, true, signal, { receipt });
      if (resolved.receiptCurrent) return resolved;
      checked(resolved);
      memory.remember(resolved);
      return resolved;
    };
    const readBytes = async (cut: VerifiedLibraryCut) => {
      const { binding, rate } = checked(cut);
      signal.throwIfAborted();
      // The caller's ID is a precondition, never a binding or geometry receipt.
      if (action === "segment" && value.mediaReferenceId !== binding.mediaReferenceId) {
        throw new ResearchReadError(409, "The logged clip changed.");
      }
      const startFrame = Number(action === "frame" ? value.frame : value.startFrame);
      const endFrame = action === "frame" ? startFrame + 1 : Number(value.endFrame);
      const denominator = BigInt(rate.denominator);
      const maximumFrames = (librarySegmentSeconds * BigInt(rate.numerator) + denominator - 1n) / denominator;
      if (startFrame < 0 || endFrame <= startFrame || endFrame > binding.loggedEndFrame ||
          (action === "segment" && BigInt(endFrame - startFrame) > maximumFrames)) return null;
      return await runResearchMediaWorker(config, {
        action: action === "frame" ? "library_frame" : action === "segment" ? "library_segment" : "library_preview",
        pin, rowId, payloadId, binding, startFrame, endFrame, ...(cut.receipt ? { receipt: cut.receipt } : {}),
      }, undefined, signal);
    };
    const held = memory.recall();
    let verified: VerifiedLibraryCut;
    let bytes: Buffer | null | undefined;
    let transcriptTiming: ResearchCutTranscript | null | undefined = null;
    if (action === "describe") {
      const resolved = await inspect(held?.receipt);
      verified = resolved.receiptCurrent && held ? held : resolved;
      checked(verified);
      signal.throwIfAborted();
      if (verified.transcriptClock) {
        transcriptTiming = await research.catalog.matchedCutTranscript?.(pin, verified.transcriptClock, signal).catch(() => null);
      }
    } else {
      verified = held ?? await inspect();
      try {
        bytes = await readBytes(verified);
      } catch (error) {
        // Only a remembered proof can be stale. Prove the current package once.
        if (!staleReceipt(error)) throw error;
        verified = await inspect();
        bytes = await readBytes(verified);
      }
      if (!bytes) return reply(422, { error: "research_library_media_range_invalid" });
      const valid = action === "frame"
        ? bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : bytes.length > 12 && bytes.toString("ascii", 4, 8) === "ftyp";
      if (!valid) throw unverified();
    }
    const { binding, rate } = checked(verified);
    if (!isDeepStrictEqual(pin, await readCurrent())) throw new ResearchReadError(409, "The logged clip changed.");
    signal.throwIfAborted();
    if (bytes) return new Response(new Uint8Array(bytes), { headers: { ...headers,
      "X-VERA-Library-Cut": binding.mediaReferenceId,
      "Content-Type": action === "frame" ? "image/png" : "video/mp4" } });
    return reply(200, {
      clipId, clipVersion, mediaReferenceId: binding.mediaReferenceId, totalFrames: binding.loggedEndFrame,
      frameRate: { numerator: rate.numerator, denominator: rate.denominator },
      transcriptTiming: transcriptTiming ? { precision: transcriptTiming.precision, entries: transcriptTiming.entries } : null,
    });
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ProjectAuthError || error instanceof ResearchReadError) {
      const status = [401, 403].includes(error.status) ? 403 : [404, 409].includes(error.status) ? error.status : 503;
      return reply(status, { error: status === 403 ? "research_project_forbidden" :
        status === 409 ? "research_clip_changed" : "research_library_media_unavailable" });
    }
    const code = typeof error === "object" && error && "code" in error ? error.code : undefined;
    return reply(code === 3 ? 404 : code === 5 ? 403 : 422, { error: "research_library_media_unavailable" });
  }
}

function target(document: ScriptDocumentV2, selector: string, id: string, stashPreview: boolean) {
  const grouped = (rowId: string) => document.stashGroups?.some(group => group.rowIds.includes(rowId)) ?? false;
  if (selector === "additionalPayloadId") {
    // A dedicated read selector cannot accidentally address the row's first
    // clip or reuse the narrated bind/trim command. Only active additional
    // placements participate, even when several share a Research clip pin.
    const owners = document.activeDraft.blocks.flatMap(row => row.type === "visual_only"
      ? (row.additionalVisuals ?? []).filter(visual => visual.payload.payloadId === id).map(visual => ({ row, visual }))
      : []);
    if (owners.length !== 1) return undefined;
    const { row, visual } = owners[0]!;
    const pin = visual.researchClip;
    if (!pin) return undefined;
    return {
      rowId: row.id, payloadId: visual.payload.payloadId, pin, bindable: false, defaultGapAudio: false,
      binding: visual.frameBinding, range: visual.visualOnlyTiming.selectedSourceRange,
      narrated: false, audioPolicy: visual.payload.audioPolicy,
      independentDuration: !!(visual.visualOnlyTiming.placementDuration || visual.visualOnlyTiming.matchAudioDuration),
      attach: () => false,
    };
  }
  if (selector === "payloadId") {
    const owner = findPrimaryResearchOwnerV2(document, id);
    if (!owner?.payload.researchClip || !document.activeDraft.blocks.includes(owner.row)) return undefined;
    const { row, item, payload } = owner;
    const pin = payload.researchClip;
    if (!pin) return undefined;
    const sequence = row.primaryVisualSequence;
    return {
      rowId: row.id, payloadId: payload.payloadId, pin, bindable: !grouped(row.id), defaultGapAudio: false,
      binding: payload.frameBinding, range: payload.selectedSourceRange,
      narrated: true, audioPolicy: payload.audioPolicy, independentDuration: false,
      attach(binding: ResearchFrameBindingV2) {
        if (!sequence || ![row.version, item.version, sequence.version].every(version =>
          Number.isSafeInteger(version + 1))) return false;
        payload.frameBinding = binding;
        payload.pictureKind = "clip";
        payload.source = { kind: "media_reference", mediaReferenceId: binding.mediaReferenceId };
        payload.selectedSourceRange = { startFrame: 0, durationFrames: binding.loggedEndFrame };
        payload.sourceUsage = { sourceInFrame: 0 };
        item.version++;
        sequence.version++;
        row.version++;
        return true;
      },
    };
  }
  const stashed = selector === "stashClipRowId";
  const rows = stashed ? (document.stash ?? []).flatMap(bundle => bundle.rows) : document.activeDraft.blocks;
  const direct = rows.find(block => block.id === id);
  const note = stashed && !stashPreview ? undefined : rows.find(block =>
    block.type === "narration" && block.attachedFootage?.clip.id === id);
  if (direct && note) return undefined;
  const attachment = note?.type === "narration" ? note : undefined;
  const row = direct ?? attachment?.attachedFootage?.clip;
  const pin = row?.type === "visual_only" ? row.researchClip : undefined;
  if (row?.type !== "visual_only" || !pin) return undefined;
  if (stashPreview && (!isPlainResearchClipV2(pin) || !pin.source.localFile)) return undefined;
  if (stashed && !stashPreview && (isPlainResearchClipV2(pin) || grouped(row.id) || row.frameBinding || row.visualOnlyTiming.selectedSourceRange ||
      row.payload.pictureKind !== "unresolved_visual" || row.payload.source.kind !== "unresolved_visual" ||
      row.payload.youtubePresentation || !/^[A-Za-z0-9_-]{11}$/u.test(pin.video.youtubeVideoId) ||
      pin.loggedSelection.exportEndMs > 86_400_000)) return undefined;
  const sequence = attachment?.primaryVisualSequence;
  const slot = sequence?.slots[0];
  const bindable = !grouped(attachment?.id ?? row.id) &&
    (!attachment || parkAttachedFootageForSortingV2(structuredClone(attachment)));
  return {
    rowId: row.id, payloadId: row.payload.payloadId, pin,
    bindable,
    defaultGapAudio: !stashed && !attachment && hasPendingResearchGapAudioDefaultV2(row),
    binding: row.frameBinding, range: row.visualOnlyTiming.selectedSourceRange,
    narrated: !!attachment, audioPolicy: row.payload.audioPolicy,
    independentDuration: !!(row.visualOnlyTiming.placementDuration || row.visualOnlyTiming.matchAudioDuration),
    attach(binding: ResearchFrameBindingV2, defaultAudio?: "full" | "mute") {
      if (!Number.isSafeInteger(row.version + 1) || (attachment &&
        (!sequence || !slot || ![attachment.version, sequence.version, slot.version].every(version =>
          Number.isSafeInteger(version + 1)) || !parkAttachedFootageForSortingV2(attachment)))) return false;
      row.frameBinding = binding;
      if (defaultAudio !== undefined) row.payload.audioPolicy = defaultAudio;
      delete row.researchGapAudioDefaultPending;
      row.payload.pictureKind = "clip";
      row.payload.source = { kind: "media_reference", mediaReferenceId: binding.mediaReferenceId };
      // A system-frozen placeholder hold is superseded by the verified clip range.
      if (row.visualOnlyTiming.systemPreservedDefaultHold === true) {
        delete row.visualOnlyTiming.systemPreservedDefaultHold;
        delete row.visualOnlyTiming.durationOverrideMs;
      }
      row.visualOnlyTiming.selectedSourceRange = { startFrame: 0, durationFrames: binding.loggedEndFrame };
      row.version++;
      if (attachment && sequence && slot) {
        if (!presentAttachedFootageForSortingV2(attachment)) return false;
        attachment.version++;
        sequence.version++;
        slot.version++;
      }
      return true;
    },
  };
}

function describePresentationTiming(
  owner: Pick<NonNullable<ReturnType<typeof target>>, "binding" | "range" | "narrated" | "audioPolicy" | "independentDuration">,
  verified: Awaited<ReturnType<typeof resolveResearchMedia>>,
  transcript: ResearchCutTranscript | null | undefined,
  retainedSourceIntent = false,
): ResearchPresentationTiming {
  if (!owner.binding || !owner.range) return { status: "unavailable", reason: "unbound_range" };
  const clock = verified.transcriptClock;
  if (!clock || owner.binding.loggedStartFrame !== 0 ||
      clock.frameCount !== owner.binding.loggedEndFrame) return { status: "unavailable", reason: "missing_clock" };
  if (!transcript) return { status: "unavailable", reason: "unmatched_transcript" };
  if (transcript.precision === "cue") return { status: "cue_only" };
  if (!verified.audioStartOffset) return { status: "unavailable", reason: "missing_offset" };
  try {
    const sourceBasis = presentationTimeBase(transcript.wordEvidence, verified.audioStartOffset, owner.range);
    const sourceTrackRole = transcript.sourceTrackRole;
    const evidence = { sourceBasis, sourceTrackRole };
    // Evidence describes the pinned source, not project narration or an alternative
    // spoken track. Never automatically use it when the playback context is ambiguous.
    // Existing populated source cues already express the choice. Their exact
    // versioned track and word witnesses still have to pass the source resolver.
    if (retainedSourceIntent) return { ...evidence, status: "word" };
    if (owner.narrated) return { ...evidence, status: "needs_choice", reason: "narrated_placement" };
    if (owner.audioPolicy !== "full") return { ...evidence, status: "needs_choice", reason: "source_audio_not_full" };
    if (owner.independentDuration) return { ...evidence, status: "needs_choice", reason: "independent_playout_duration" };
    if (sourceTrackRole === "english_with_distinct_original") return { ...evidence, status: "needs_choice", reason: "distinct_original_track" };
    return { ...evidence, status: "word" };
  } catch {
    return { status: "unavailable", reason: "invalid_range" };
  }
}

async function authorizePresentationPin(research: AuthoringResearchAccess,
  projectId: string, pin: ResearchClipSnapshotV2): Promise<void> {
  await research.authorizeTimelineProject(projectId, "work_beside_script");
  if (!(await research.catalog.projects()).some(project => project.id.toLowerCase() === pin.researchProjectId.toLowerCase())) {
    throw new ResearchReadError(403, "Research project access was refused.");
  }
  if (!isSavedOrTimedVersionV2(pin, snapshotResearchCandidateV2(await research.catalog.clip(pin.researchProjectId, pin.clipId)))) {
    throw new ResearchReadError(409, "The logged clip changed.");
  }
}

/** Resolve source-clock evidence from the exact saved owner; never accept
 * browser-supplied timing, materialize media, or select another spoken track. */
export async function readYouTubePresentationEvidence(
  research: AuthoringResearchAccess, config: ResearchMediaConfig,
  document: ScriptDocumentV2, rowId: string, payloadId: string, signal: AbortSignal,
  build?: { includeTiming: boolean },
): Promise<PresentationEvidence & { clip?: { size: PixelSizeV1; frameRate: SourceFrameMapV1["decodedPackageFrameRate"] } }> {
  const owner = findYouTubePresentationOwnerV2(document, rowId, payloadId);
  if (!owner?.frameBinding || !owner.selectedSourceRange || config.projectId !== document.projectId) {
    return { timing: { status: "unavailable", reason: "unbound_range" }, footage: null };
  }
  const { researchClip: pin, frameBinding: binding, selectedSourceRange: range } = owner;
  const authorize = () => authorizePresentationPin(research, document.projectId, pin);
  await authorize();
  const includeTiming = build?.includeTiming ?? true;
  const saved = owner.payload.youtubePresentation;
  const retainedSourceIntent = !!(saved?.frames.length || saved?.groups.length);
  const narrated = youtubePresentationModeV2(saved,
    owner.row.type === "narration" && spokenTokensV2(owner.row).length > 0) === "narration";
  // The clip and its binding are still verified even when its transcript is irrelevant.
  const includeSourceTiming = includeTiming && !narrated;
  const verified = await resolveResearchMedia(config, pin, rowId, payloadId, false, includeSourceTiming, signal, undefined, !!build);
  if (!isDeepStrictEqual(binding, verified.binding)) throw new ResearchReadError(409, "The verified binding changed.");
  const transcript = includeSourceTiming && verified.transcriptClock ?
    await research.catalog.matchedCutTranscript?.(pin, verified.transcriptClock, signal) : null;
  await authorize();
  signal.throwIfAborted();
  const rate = verified.sourceFrameMap.decodedPackageFrameRate;
  const clip = verified.displaySize && { size: verified.displaySize, frameRate: rate };
  if (!includeTiming) return { ...(clip && { clip }), timing: { status: "unavailable", reason: "unbound_range" }, footage: null };
  const wordless = owner.row.type === "visual_only" ?
    [owner.row, ...(owner.row.additionalVisuals ?? [])].find(visual => visual.payload.payloadId === payloadId) : undefined;
  const timing = describePresentationTiming({
    binding, range, narrated: owner.row.type === "narration", audioPolicy: owner.payload.audioPolicy,
    independentDuration: !!(wordless?.visualOnlyTiming.placementDuration || wordless?.visualOnlyTiming.matchAudioDuration),
  }, verified, transcript, retainedSourceIntent);
  // Derive the full logged span from the same rational evidence, not the
  // first spoken word or the current trim. Preserve leading silence.
  let footage: PresentationEvidence["footage"] = null;
  if ((timing.status === "word" || timing.status === "needs_choice") &&
      transcript?.precision === "word" && verified.audioStartOffset) {
    try {
      const full = presentationTimeBase(transcript.wordEvidence, verified.audioStartOffset, {
        startFrame: 0, durationFrames: binding.loggedEndFrame,
      }).playerRange;
      footage = { startSeconds: full.start.numerator / full.start.denominator,
        endSeconds: full.end.numerator / full.end.denominator };
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      // An unrepresentable full-cut clock cannot support a timeline, even if
      // the selected range alone is representable. Preserve the old edit API.
    }
  }
  const durationSeconds = rate && rate.numerator > 0 && rate.denominator > 0 ?
    range.durationFrames * rate.denominator / rate.numerator : NaN;
  return { ...(clip && { clip }), timing, footage, ...(Number.isFinite(durationSeconds) && durationSeconds > 0 ? { durationSeconds } : {}) };
}

export async function readYouTubePresentationTiming(
  research: AuthoringResearchAccess, config: ResearchMediaConfig,
  document: ScriptDocumentV2, rowId: string, payloadId: string, signal: AbortSignal,
): Promise<ResearchPresentationTiming> {
  return (await readYouTubePresentationEvidence(research, config, document, rowId, payloadId, signal)).timing;
}

type SavedHead = { revision: number; digest: string; document: ScriptDocumentV2 };

/** Read-only action of the existing authenticated occurrence media route.
 * No client-supplied pin, path, timing, or provider identity is accepted. */
async function handlePresentationRead(request: Request, value: Record<string, unknown>,
  config: ResearchMediaConfig, research: AuthoringResearchAccess,
  projects: (request: Request) => Promise<Response>, authorization: string, port: PresentationReadPort, narration?: PreviewNarration) {
  const keys = ["timelineProjectId", "rowId", "payloadId", "expectedRevision", "expectedDigest",
    "expectedRowEditRevision", "action"];
  if (Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key)) ||
      typeof value.rowId !== "string" || !uuid.test(value.rowId) ||
      typeof value.payloadId !== "string" || !uuid.test(value.payloadId) ||
      typeof value.timelineProjectId !== "string" || !uuid.test(value.timelineProjectId) ||
      !Number.isSafeInteger(value.expectedRevision) || Number(value.expectedRevision) < 0 ||
      !Number.isSafeInteger(value.expectedRowEditRevision) || Number(value.expectedRowEditRevision) < 0 ||
      typeof value.expectedDigest !== "string" || !digest.test(value.expectedDigest)) {
    return response(400, { error: "invalid_request" });
  }
  if (value.timelineProjectId !== config.projectId) return response(404, { error: "research_media_unconfigured" });
  const url = new URL(`/v1/projects/${config.projectId}/document`, request.url);
  const read = () => projects(new Request(url, { headers: { authorization }, signal: request.signal }));
  const matches = (head: SavedHead) => head.document?.projectId === config.projectId &&
    head.revision === value.expectedRevision && head.digest === value.expectedDigest &&
    (head.document.rowEditRevision ?? 0) === value.expectedRowEditRevision;
  const stale = () => response(409, { error: "research_media_stale" });
  try {
    // Reading the page, for someone who may edit. A lock (#2046) refuses the saves, which check for themselves.
    await research.authorizeTimelineProject(config.projectId, "work_beside_script");
    const result = await read();
    if (!result.ok) return result;
    const head = await result.json() as SavedHead;
    if (!matches(head) || !validateScriptDocumentV2(head.document).valid) return stale();
    const owner = presentationOwner(head.document, value.rowId, value.payloadId);
    if (!owner) return response(404, { error: "research_occurrence_unavailable" });
    await authorizePresentationPin(research, config.projectId, owner.researchClip);
    const evidence = await readYouTubePresentationEvidence(research, config, head.document,
      value.rowId, value.payloadId, request.signal);
    const pins = owner.payload.youtubePresentation ??
      (owner.frameBinding && owner.selectedSourceRange ? await port.selectedPins?.(head.document, value.rowId, value.payloadId) : undefined);
    const raster = pins && owner.payload.youtubePresentation?.enabled ?
      await port.readCapture?.(head.document, value.rowId, value.payloadId, pins.capture, request.signal) : undefined;
    // Read the same effective settings as script preview, after authorizing the
    // exact head. Do not start speech generation just to open an editor.
    const narrated = youtubePresentationModeV2(owner.payload.youtubePresentation,
      owner.row.type === "narration" && spokenTokensV2(owner.row).length > 0) === "narration";
    let settings: SettingsView | undefined;
    if (narrated || raster) {
      const settingsUrl = new URL(`/v1/projects/${config.projectId}/settings`, request.url);
      try {
        const result = await projects(new Request(settingsUrl, { headers: { authorization }, signal: request.signal }));
        if (result.ok) {
          const view = await result.json() as SettingsView;
          if (view.projectId === config.projectId && view.effective?.videoFormat) settings = view;
        }
      } catch {
        request.signal.throwIfAborted();
        // Advisory raster sizing and preview timing do not authorize the media.
      }
    }
    const preview = narrated && settings ? await presentationPreviewPlan(head.document, settings.settings, settings.effective, narration) : undefined;
    const projection = projectYouTubePresentation(head, value.rowId, value.payloadId, evidence, pins, raster, preview, port.watchCaptureEnabled === true);
    if (projection?.capture && settings) {
      const { width, height } = videoFormatTimeline(settings.effective.videoFormat);
      projection.outputRaster = { width, height };
    }
    // Provider reads can be slow. Recheck BOTH authorities and saved basis
    // before releasing any projection or capture bytes.
    await authorizePresentationPin(research, config.projectId, owner.researchClip);
    const latest = await read();
    if (!latest.ok) return latest;
    if (!matches(await latest.json() as SavedHead)) return stale();
    request.signal.throwIfAborted();
    return response(200, projection);
  } catch (error) {
    request.signal.throwIfAborted();
    if (error instanceof ProjectAuthError) throw error;
    if (error instanceof ResearchReadError) {
      return response(error.status === 401 ? 403 : error.status, { error: "youtube_presentation_evidence_unavailable" });
    }
    return response(422, { error: "youtube_presentation_evidence_unavailable" });
  }
}

async function previewPlainClip(
  pin: ResearchPlainClipSnapshotV2, catalog: AuthoringResearchAccess["catalog"], signal: AbortSignal,
): Promise<Response> {
  if (!catalog.plainClip) return response(503, { error: "research_unavailable" });
  const read = catalog.plainClip;
  const changed = () => response(409, { error: "research_pin_changed" });
  const check = async () => {
    const current = await read(pin.researchProjectId, pin.clipId, pin.clipVersion, pin.form, signal, { allowHidden: true });
    return current.researchProjectId.toLowerCase() === pin.researchProjectId.toLowerCase() &&
      current.clipId.toLowerCase() === pin.clipId.toLowerCase() && current.clipVersion === pin.clipVersion &&
      current.form === pin.form && current.sourceId.toLowerCase() === pin.sourceId.toLowerCase() &&
      current.startMs === pin.startMs && current.endMs === pin.endMs &&
      isDeepStrictEqual(current.source.localFile, pin.source.localFile);
  };
  try {
    if (!await check()) return changed();
    if (!pin.source.localFile || !catalog.localClipPreview) return response(404, { error: "research_media_unavailable" });
    let bytes: Uint8Array;
    try {
      bytes = await catalog.localClipPreview(pin.researchProjectId, pin.sourceId, signal);
    } catch (error) {
      if (error instanceof ResearchReadError && error.status === 404) return response(404, { error: "relink_required" });
      throw error;
    }
    if (!await check()) return changed();
    return new Response(new Uint8Array(bytes), { headers: {
      "Content-Type": "video/mp4", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    } });
  } catch (error) {
    if (error instanceof ResearchReadError && error.status === 409) return changed();
    throw error;
  }
}

export async function handleResearchMedia(
  request: Request, config: ResearchMediaConfig | undefined, research: AuthoringResearchAccess,
  projects: (request: Request) => Promise<Response>, authorization: string, presentation?: PresentationReadPort, narration?: PreviewNarration,
) {
  const input: unknown = await request.json().catch(() => null);
  if (!input || typeof input !== "object" || Array.isArray(input)) return response(400, { error: "invalid_request" });
  const value = input as Record<string, unknown>;
  if (value.action === "presentation") {
    if (!presentation || !config) return response(503, { error: "youtube_presentation_unavailable" });
    return handlePresentationRead(request, value, config, research, projects, authorization, presentation, narration);
  }
  const selector = Object.hasOwn(value, "stashClipRowId") ? "stashClipRowId" :
    Object.hasOwn(value, "additionalPayloadId") ? "additionalPayloadId" :
    Object.hasOwn(value, "payloadId") ? "payloadId" : "clipRowId";
  const id = value[selector];
  const action = value.action;
  const stashed = selector === "stashClipRowId";
  const stashPreview = stashed && action === "saved";
  const stashTrim = stashed && action === "describe";
  const preview = action === "saved" || action === "logged" || action === "frame";
  const keys = ["timelineProjectId", selector, "expectedRevision", "expectedDigest", "expectedRowEditRevision", "action",
    ...(action === "frame" ? ["frame"] : [])];
  if (Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key)) ||
      typeof id !== "string" || !uuid.test(id) ||
      typeof value.timelineProjectId !== "string" || !uuid.test(value.timelineProjectId) ||
      !Number.isSafeInteger(value.expectedRevision) || Number(value.expectedRevision) < 0 ||
      !Number.isSafeInteger(value.expectedRowEditRevision) || Number(value.expectedRowEditRevision) < 0 ||
      typeof value.expectedDigest !== "string" || !digest.test(value.expectedDigest) ||
      (action !== "bind" && action !== "describe" && action !== "sound" && !preview) ||
      (action === "sound" && selector !== "clipRowId") ||
      (stashed && !stashTrim && !stashPreview) ||
      (action === "frame" && !Number.isSafeInteger(value.frame))) {
    return response(400, { error: "invalid_request" });
  }
  if (config && value.timelineProjectId !== config.projectId) return response(404, { error: "research_media_unconfigured" });
  const url = new URL(`/v1/projects/${value.timelineProjectId}/document`, request.url);
  const read = () => projects(new Request(url, { headers: { authorization } }));
  const matches = (head: SavedHead) => head.revision === value.expectedRevision && head.digest === value.expectedDigest &&
    (head.document.rowEditRevision ?? 0) === value.expectedRowEditRevision;
  const stale = () => response(409, { error: "research_media_stale" });
  await research.authorizeTimelineProject(value.timelineProjectId,
    action === "bind" || action === "sound" || stashTrim ? "edit_document" : "view_document");
  const saved = await read();
  if (!saved.ok) return saved;
  const head = await saved.json() as SavedHead;
  if (head.document.projectId !== value.timelineProjectId || !matches(head)) return stale();
  if (action === "sound") {
    const candidate = head.document.activeDraft.blocks.find(row => row.id === id);
    const row = candidate?.type === "visual_only" && standaloneClipSoundOwnerV2(head.document, id, candidate.payload.payloadId);
    if (!config || !row || hasSavedRowTransitionV2(head.document, id) ||
        (head.document.stashGroups ?? []).some(group => group.rowIds.includes(id))) return response(422, { error: "research_media_unavailable" });
    const audio = await verifyStandaloneClipSound(config, research, head.document.projectId, row, request.signal);
    const latest = await read();
    if (!latest.ok) return latest;
    const latestHead = await latest.json() as SavedHead;
    if (!matches(latestHead) || !isDeepStrictEqual(latestHead.document, head.document)) return stale();
    request.signal.throwIfAborted();
    return audio ? response(200, { audio, revision: head.revision, digest: head.digest }) :
      response(422, { error: "research_media_unavailable" });
  }
  const owner = target(head.document, selector, id, stashPreview);
  if (!owner) return response(404, { error: "research_occurrence_unavailable" });
  const pin = owner.pin;
  if (isPlainResearchClipV2(pin)) {
    if (action !== "saved") return response(404, { error: "research_occurrence_unavailable" });
    const result = await previewPlainClip(pin, research.catalog, request.signal);
    const latest = await read();
    if (!latest.ok) return latest;
    if (!matches(await latest.json() as SavedHead)) return stale();
    request.signal.throwIfAborted();
    return result;
  }
  if (!config) return response(404, { error: "research_media_unconfigured" });
  const authorizeResearch = async () => {
    const current = await research.catalog.clip(pin.researchProjectId, pin.clipId);
    // The cut package verifies the logged artifact identity. The catalog independently
    // authorizes the source and establishes an exact match for the current revision.
    // A saved cut stays usable while the clip's timed version is prepared; a new one is only made for the current clip.
    const latest = snapshotResearchCandidateV2(current);
    return owner.binding ? isSavedOrTimedVersionV2(pin, latest) : isDeepStrictEqual(latest, pin);
  };
  if (!(await authorizeResearch())) return response(409, { error: "research_pin_changed" });
  if (action === "bind" && (selector === "additionalPayloadId" || !owner.binding && !owner.bindable))
    return response(422, { error: "research_binding_unsupported" });
  const descriptorInput = { pin, rowId: owner.rowId, payloadId: owner.payloadId };
  try {
    const verified = await resolveResearchMedia(config, pin, owner.rowId, owner.payloadId,
      action === "bind" && !owner.binding, action === "describe" && !stashTrim, request.signal);
    request.signal.throwIfAborted();
    if (owner.binding && !isDeepStrictEqual(owner.binding, verified.binding)) {
      return response(409, { error: "research_media_changed" });
    }
    if (preview && (!owner.binding || !owner.range)) return response(409, { error: "research_media_unbound" });
    const startFrame = action === "frame" ? Number(value.frame) : action === "saved" ? owner.range!.startFrame : 0;
    const endFrame = action === "frame" ? startFrame + 1 : action === "saved" ?
      startFrame + owner.range!.durationFrames : verified.binding.loggedEndFrame;
    if (startFrame < 0 || endFrame > verified.binding.loggedEndFrame || endFrame <= startFrame) {
      return response(422, { error: "research_media_range_invalid" });
    }
    const bytes = preview ? await runResearchMediaWorker(config, {
      action: action === "frame" ? "frame" : "preview", ...descriptorInput, binding: verified.binding, startFrame, endFrame,
    }) : undefined;
    const transcriptTiming = verified.transcriptClock && action === "describe"
      ? await research.catalog.matchedCutTranscript?.(pin, verified.transcriptClock, request.signal).catch(() => null)
      : null;
    if (!(await authorizeResearch())) return response(409, { error: "research_pin_changed" });
    const latest = await read();
    if (!latest.ok) return latest;
    if (!matches(await latest.json() as SavedHead)) return stale();
    request.signal.throwIfAborted();
    if (stashTrim) return response(200, { binding: verified.binding, revision: head.revision, digest: head.digest });
    if (bytes) return new Response(new Uint8Array(bytes), { headers: {
      "Content-Type": action === "frame" ? "image/png" : "video/mp4", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    } });
    if (action === "describe" || owner.binding) {
      return response(200, { binding: verified.binding, sourceFrameMap: verified.sourceFrameMap,
        bound: !!owner.binding, bindable: owner.bindable, savedRange: owner.range ?? null,
        transcriptTiming: transcriptTiming ? { precision: transcriptTiming.precision, entries: transcriptTiming.entries } : null,
        ...(action === "describe" ? { presentationTiming: describePresentationTiming(owner, verified, transcriptTiming) } : {}),
        revision: head.revision, digest: head.digest });
    }
    let defaultAudio: "full" | "mute" | undefined;
    if (owner.defaultGapAudio) {
      // The protected worker, not a browser preference, establishes source audio.
      // Check the exact descriptor/occurrence and verified cut before consuming the intent.
      const { descriptor, sourceFrameMap, binding } = verified;
      if (!descriptor || descriptor.owner?.kind !== "visual_only_block" || descriptor.owner.blockId !== owner.rowId ||
          descriptor.payloadId !== owner.payloadId || descriptor.mediaReferenceId !== binding.mediaReferenceId ||
          descriptor.sourceSnapshot?.system !== "research" || descriptor.sourceSnapshot.snapshotId !== pin.clipId ||
          descriptor.sourceSnapshot.version !== pin.clipVersion ||
          descriptor.sourceSnapshot.probeHash !== sourceFrameMap?.probeHash ||
          binding.clipId !== pin.clipId || binding.clipVersion !== pin.clipVersion ||
          binding.loggedStartFrame !== 0 || sourceFrameMap?.decodedPackageFrameCount !== binding.loggedEndFrame ||
          !isDeepStrictEqual(descriptor.sourceFrameMap, sourceFrameMap)) {
        return response(422, { error: "research_media_unavailable" });
      }
      defaultAudio = verifiedResearchGapAudioPolicyV2(sourceFrameMap);
      if (defaultAudio === undefined) return response(422, { error: "research_media_unavailable" });
      if (hasSavedRowTransitionV2(head.document, owner.rowId)) defaultAudio = "mute";
    }
    const revision = (head.document.rowEditRevision ?? 0) + 1;
    if (!Number.isSafeInteger(revision) || !owner.attach(verified.binding, defaultAudio)) return stale();
    head.document.rowEditRevision = revision;
    if (!validateScriptDocumentV2(head.document).valid) return response(409, { error: "research_binding_invalid" });
    return await projects(new Request(url, {
      method: "PUT", headers: { authorization, "Content-Type": "application/json" },
      body: JSON.stringify({ expectedRevision: head.revision, clientMutationId: randomUUID(), document: head.document }),
    }));
  } catch (error) {
    request.signal.throwIfAborted();
    if (error instanceof ResearchReadError || error instanceof ProjectAuthError) throw error;
    if (typeof error === "object" && error && "code" in error && error.code === 3) {
      return response(404, { error: "research_media_missing", bindable: owner.bindable });
    }
    return response(422, { error: "research_media_unavailable" });
  }
}
