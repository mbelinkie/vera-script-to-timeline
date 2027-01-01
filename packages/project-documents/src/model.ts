import { createHash } from "node:crypto";

import { Ajv2020 } from "ajv/dist/2020.js";
import * as formatsModule from "ajv-formats";
import {
  deserializeAuthoringDocumentV2,
  serializeAuthoringDocumentV2,
} from "@vera/contracts/authoring-v2";
import { DEFAULT_GRAPHIC_BACKGROUND_APPEARANCE } from "@vera/contracts/graphic-background-effect";
import { DEFAULT_HIGHLIGHT_APPEARANCE, resolveHighlightAppearance } from "@vera/contracts/highlight-appearance";
import { TRANSITION_DEFAULT_LABELS } from "@vera/contracts/transition-menu-v2";
import type { QuoteTemplatePin } from "@vera/contracts/quote-template-profile";
import type { AuthoringProjectSettingsV1, AuthoringProjectSettingsV2, ScriptDocumentV2, YouTubePresentationV2 } from "@vera/contracts/v2";
import settingsSchema from "../../../contracts/authoring-project-settings-v1.schema.json" with { type: "json" };

import settingsV2Schema from "../../../contracts/authoring-project-settings-v2.schema.json" with { type: "json" };

export type ErrorCode = "invalid_request" | "not_found" | "version_conflict" |
  "setting_conflict" | "idempotency_conflict" | "already_exists" | "service_unavailable" |
  "content_mismatch" | "dictionary_limit_reached";

export class ProjectDocumentError extends Error {
  override readonly name = "ProjectDocumentError";
  constructor(
    readonly code: ErrorCode,
    readonly status: 400 | 404 | 409 | 503,
    readonly metadata?: Readonly<Record<string, ProjectSettingValue | string | number>>,
  ) { super(code); }
}

export class ProjectDocumentInputError extends ProjectDocumentError {
  constructor(message = "Invalid project document request.") {
    super("invalid_request", 400);
    this.message = message;
  }
}

const UUID = /^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$/u;
export function requireUuid(value: unknown): string {
  if (typeof value !== "string" || !UUID.test(value)) throw new ProjectDocumentInputError("Expected a UUID.");
  return value.toLowerCase();
}

export function requireTitle(value: unknown): string {
  if (typeof value !== "string" || value.trim() !== value || value.length < 1 ||
      value.length > 300 || !value.trim()) {
    throw new ProjectDocumentInputError("Expected a nonblank title of at most 300 characters.");
  }
  return value;
}

export function requireRevision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new ProjectDocumentInputError("Expected a non-negative safe integer revision.");
  }
  return value;
}

/** Bound history pages before querying or returning untrusted stored snapshots. */
export function requireHistoryLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > 100) {
    throw new ProjectDocumentInputError("History page limit must be an integer from 1 to 100.");
  }
  return value;
}

/** Checkpoint names are case-folded by the database for project-local uniqueness. */
export function requireCheckpointName(value: unknown): string {
  if (typeof value !== "string" || value.length < 1 || value.length > 120 ||
      value.trim() !== value || !value.trim() || /\p{Cc}/u.test(value)) {
    throw new ProjectDocumentInputError("Checkpoint name must be 1–120 non-control characters without surrounding whitespace.");
  }
  return value;
}

export function requireObject(value: unknown): Record<string, unknown> {
  if (!value || Array.isArray(value) || typeof value !== "object") {
    throw new ProjectDocumentInputError();
  }
  return value as Record<string, unknown>;
}

/** The stored SHA-256 covers the exact UTF-8 text kept in the head/revision. */
export function sha256(text: string): string {
  return "sha256:" + createHash("sha256").update(text).digest("hex");
}

/** Fingerprint request semantics independent of JSON object insertion order. */
export function fingerprint(value: unknown): string {
  const canonical = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(canonical);
    if (v && typeof v === "object") {
      // Code-unit order is locale independent across API hosts and restarts.
      return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
        .map(([key, item]) => [key, canonical(item)]));
    }
    return v;
  };
  return sha256(JSON.stringify(canonical(value)));
}

export function checkedDocument(
  input: unknown, projectId: string, expectedDocumentId?: string,
): { document: ScriptDocumentV2; documentJson: string; digest: string } {
  const id = requireUuid(projectId);
  let documentJson: string;
  try {
    documentJson = serializeAuthoringDocumentV2(input as ScriptDocumentV2);
  } catch {
    throw new ProjectDocumentInputError("Invalid typed authoring document.");
  }
  const decoded = deserializeAuthoringDocumentV2(documentJson);
  if (!decoded.ok || requireUuid(decoded.document.projectId) !== id ||
      (expectedDocumentId !== undefined && requireUuid(decoded.document.id) !== requireUuid(expectedDocumentId))) {
    throw new ProjectDocumentInputError("Document identity or saved structure does not match the project.");
  }
  return { document: decoded.document, documentJson, digest: sha256(documentJson) };
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
formatsModule.default.default(ajv);
const validSettings = ajv.compile<AuthoringProjectSettingsV1>(settingsSchema);
const validSettingsV2 = ajv.compile<AuthoringProjectSettingsV2>(settingsV2Schema);

export type ProjectSettings = AuthoringProjectSettingsV1 | AuthoringProjectSettingsV2;
export const PROJECT_SETTING_KEYS = [
  "narrationPace", "narratorVoice", "videoFormat", "imageBackground", "presenterImage",
  "visualOnlyStillDurationMs", "imageMotionDefault", "hideEncodedBars", "highlightAppearance", "graphicBackgroundAppearance", "wallOfTextCountdown",
  "allowJumpCuts", "transitions", "rowAudioLowAttenuationDb", "quoteTemplateProjectRevisionId", "renderPresets",
] as const;
export type ProjectSettingKey = typeof PROJECT_SETTING_KEYS[number];
type V2 = AuthoringProjectSettingsV2;
export type PresenterImage = {
  presenterStill: NonNullable<V2["presenterStill"]>;
  framingProfile?: NonNullable<V2["framingProfile"]>;
};
export type ProjectSettingValue = NonNullable<V2[Exclude<ProjectSettingKey, "presenterImage">]> |
  PresenterImage | null;

export const HOST_VOICE_PROFILE_IDS: readonly string[] = Object.freeze(["inworld-arthur-tts-2-en-us-v1"]);
type VideoFormat = NonNullable<V2["videoFormat"]>;
const DEFAULT_VIDEO_FORMAT = Object.freeze({
  frameRate: "23.976", resolution: "1920x1080", audioSampleRateHz: 48000,
} as const satisfies VideoFormat);
export const QUALIFIED_VIDEO_FORMATS: readonly VideoFormat[] = Object.freeze([
  DEFAULT_VIDEO_FORMAT,
]);

const VIDEO_RATES = {
  "23.976": { numerator: 24000, denominator: 1001 },
  "25": { numerator: 25, denominator: 1 },
  "29.97": { numerator: 30000, denominator: 1001 },
  "30": { numerator: 30, denominator: 1 },
} as const satisfies Record<VideoFormat["frameRate"], { numerator: number; denominator: number }>;
const VIDEO_SIZES = {
  "1920x1080": { width: 1920, height: 1080 },
  "3840x2160": { width: 3840, height: 2160 },
} as const satisfies Record<VideoFormat["resolution"], { width: number; height: number }>;

/** Exact timeline metadata, independently of whether the format is qualified. */
export function videoFormatTimeline(format: VideoFormat) {
  return {
    frameRate: { ...VIDEO_RATES[format.frameRate] },
    ...VIDEO_SIZES[format.resolution],
    audioSampleRate: format.audioSampleRateHz,
  };
}
export const PROJECT_SETTINGS_DEFAULTS = Object.freeze({
  narrationPace: Object.freeze({ source: "manual", manualWordsPerMinute: 150 } as const),
  narratorVoice: Object.freeze({ profileId: "inworld-arthur-tts-2-en-us-v1" }),
  videoFormat: DEFAULT_VIDEO_FORMAT,
  imageBackground: Object.freeze({ mode: "black" } as const),
  highlightAppearance: DEFAULT_HIGHLIGHT_APPEARANCE,
  graphicBackgroundAppearance: DEFAULT_GRAPHIC_BACKGROUND_APPEARANCE,
  wallOfTextCountdown: null,
  allowJumpCuts: false,
  rowAudioLowAttenuationDb: -15,
  framingProfile: Object.freeze({
    wide: Object.freeze({ zoomPercent: 100, centerX: 0.5, centerY: 0.5 }),
    tight: Object.freeze({ zoomPercent: 240, centerX: 0.48, centerY: 0.27 }),
  }),
});

export type EffectiveProjectSettings = Required<Pick<V2,
  "narrationPace" | "narratorVoice" | "videoFormat" | "imageBackground" | "highlightAppearance" | "graphicBackgroundAppearance" | "allowJumpCuts" | "rowAudioLowAttenuationDb">> & {
  wallOfTextCountdown: NonNullable<V2["wallOfTextCountdown"]> | null;
  framingProfile: Omit<NonNullable<V2["framingProfile"]>, "stillContentHash"> & { stillContentHash?: string };
};

export function requireSettingKey(value: unknown): ProjectSettingKey {
  if (!PROJECT_SETTING_KEYS.some(key => key === value)) {
    throw new ProjectDocumentInputError("Unknown project setting.");
  }
  return value as ProjectSettingKey;
}

/** Upgrade the read representation without rewriting historical bytes or filling stored fields. */
export function upgradeSettingsV1(doc: ProjectSettings): V2 {
  return { ...structuredClone(doc), schemaVersion: "authoring-project-settings/v2" };
}

/** Effective defaults are distinct from stored values used for conflicts. */
export function effectiveSettings(doc: ProjectSettings | null): EffectiveProjectSettings {
  const v2 = doc && upgradeSettingsV1(doc);
  return structuredClone({
    narrationPace: v2?.narrationPace ?? PROJECT_SETTINGS_DEFAULTS.narrationPace,
    narratorVoice: v2?.narratorVoice ?? PROJECT_SETTINGS_DEFAULTS.narratorVoice,
    videoFormat: v2?.videoFormat ?? PROJECT_SETTINGS_DEFAULTS.videoFormat,
    imageBackground: v2?.imageBackground ?? PROJECT_SETTINGS_DEFAULTS.imageBackground,
    highlightAppearance: resolveHighlightAppearance(v2?.highlightAppearance),
    graphicBackgroundAppearance: v2?.graphicBackgroundAppearance ?? PROJECT_SETTINGS_DEFAULTS.graphicBackgroundAppearance,
    wallOfTextCountdown: v2?.wallOfTextCountdown ?? null,
    allowJumpCuts: v2?.allowJumpCuts ?? PROJECT_SETTINGS_DEFAULTS.allowJumpCuts,
    rowAudioLowAttenuationDb: v2?.rowAudioLowAttenuationDb ?? PROJECT_SETTINGS_DEFAULTS.rowAudioLowAttenuationDb,
    framingProfile: v2?.framingProfile ?? {
      ...PROJECT_SETTINGS_DEFAULTS.framingProfile,
      ...(v2?.presenterStill ? { stillContentHash: v2.presenterStill.contentHash } : {}),
    },
  });
}

export function settingValue(doc: ProjectSettings | null, key: ProjectSettingKey): ProjectSettingValue {
  requireSettingKey(key);
  if (!doc) return null;
  if (key === "presenterImage") {
    return doc.presenterStill === undefined ? null : structuredClone({
      presenterStill: doc.presenterStill,
      ...(doc.schemaVersion === "authoring-project-settings/v2" && doc.framingProfile !== undefined
        ? { framingProfile: doc.framingProfile } : {}),
    });
  }
  if (doc.schemaVersion === "authoring-project-settings/v1") {
    return key === "visualOnlyStillDurationMs" || key === "imageMotionDefault" || key === "hideEncodedBars" ||
      key === "quoteTemplateProjectRevisionId"
      ? structuredClone(doc[key] ?? null) : null;
  }
  return structuredClone(doc[key] ?? null);
}

export function sameSettingValue(a: ProjectSettings | null, b: ProjectSettings | null, key: ProjectSettingKey): boolean {
  return fingerprint(settingValue(a, key)) === fingerprint(settingValue(b, key));
}

export class SettingConflictError extends ProjectDocumentError {
  constructor(setting: ProjectSettingKey, currentValue: ProjectSettingValue, currentSettingsRevision: number,
    attribution?: { currentChangedBy: string | null; currentChangedAt: string }) {
    super("setting_conflict", 409, { setting, currentValue, currentSettingsRevision, ...attribution });
  }
}

/** AJV treats optional undefined as absent; reject non-JSON direct-call values before hashing. */
export function requireJsonValue(value: unknown, ancestors = new Set<object>()): void {
  if (value === null || typeof value === "string" || typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))) return;
  const array = Array.isArray(value);
  if (typeof value !== "object" || ancestors.has(value) ||
      Object.getPrototypeOf(value) !== (array ? Array.prototype : Object.prototype)) {
    throw new ProjectDocumentInputError("Invalid settings JSON value.");
  }
  const keys = Reflect.ownKeys(value).filter(key => !array || key !== "length");
  if (array && keys.length !== value.length) {
    throw new ProjectDocumentInputError("Invalid settings JSON array.");
  }
  ancestors.add(value);
  for (const [index, key] of keys.entries()) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    if (typeof key !== "string" || (array && key !== String(index)) ||
        !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new ProjectDocumentInputError("Invalid settings JSON property.");
    }
    requireJsonValue(descriptor.value, ancestors);
  }
  ancestors.delete(value);
}

export function assertTransitionDefaultsRetained(previous: ProjectSettings | null, next: ProjectSettings): void {
  const before = previous?.schemaVersion === "authoring-project-settings/v2" ? previous.transitions : undefined;
  const after = next.schemaVersion === "authoring-project-settings/v2" ? next.transitions : undefined;
  if (!before) return;
  const ids = new Set(after?.entries.map(entry => entry.id));
  refuseMissingTransitionDefaults(before.defaults, ids);
}

function refuseMissingTransitionDefaults(defaults: NonNullable<V2["transitions"]>["defaults"], ids: ReadonlySet<string>): void {
  const missing = (Object.keys(TRANSITION_DEFAULT_LABELS) as Array<keyof typeof defaults>)
    .filter(key => defaults[key] !== null && !ids.has(defaults[key]));
  if (missing.length) {
    throw new ProjectDocumentError("version_conflict", 409, {
      operationCode: "TRANSITION_IS_DEFAULT",
      defaults: missing.map(key => TRANSITION_DEFAULT_LABELS[key]).join(", "),
    });
  }
}

function checkSettingsSemantics(settings: V2, qualify: boolean): void {
  if (settings.transitions) {
    const ids = new Set(settings.transitions.entries.map(entry => entry.id));
    if (ids.size !== settings.transitions.entries.length) throw new ProjectDocumentInputError("Transition entries must be unique.");
    refuseMissingTransitionDefaults(settings.transitions.defaults, ids);
  }
  if (settings.renderPresets) {
    const { entries, defaultId } = settings.renderPresets;
    const ids = new Set(entries.map(entry => entry.id));
    if (ids.size !== entries.length) throw new ProjectDocumentInputError("Render preset entries must be unique.");
    if (defaultId !== null && !ids.has(defaultId)) {
      throw new ProjectDocumentInputError("The default render preset must be in the project list.");
    }
  }
  const measured = settings.narrationPace?.measured;
  if (measured && measured.wordsPerMinute !== Math.round(measured.spokenWords / (measured.durationMs / 60000))) {
    throw new ProjectDocumentInputError("Measured pace does not match the sample.");
  }
  if (settings.framingProfile && settings.framingProfile.stillContentHash !== settings.presenterStill?.contentHash) {
    throw new ProjectDocumentInputError("Framing profile does not match the presenter image.");
  }
  const countdown = settings.wallOfTextCountdown;
  if (countdown) {
    if (countdown.thumbnailFrame !== undefined && countdown.thumbnailFrame > countdown.frameCount) {
      throw new ProjectDocumentInputError("Countdown thumbnail is outside the sequence.");
    }
    const format = videoFormatTimeline(settings.videoFormat ?? DEFAULT_VIDEO_FORMAT);
    if (BigInt(countdown.width) * BigInt(format.height) !== BigInt(countdown.height) * BigInt(format.width)) {
      throw new ProjectDocumentInputError("Countdown has a different shape from the project format.");
    }
  }
  if (qualify && settings.narratorVoice && !HOST_VOICE_PROFILE_IDS.includes(settings.narratorVoice.profileId)) {
    throw new ProjectDocumentInputError("Voice is not configured.");
  }
  if (qualify && settings.videoFormat &&
      !QUALIFIED_VIDEO_FORMATS.some(format => fingerprint(format) === fingerprint(settings.videoFormat))) {
    throw new ProjectDocumentInputError("Video format is not qualified.");
  }
}

type CheckedSettings<T extends ProjectSettings = ProjectSettings> = {
  settings: T; settingsJson: string; digest: string;
};

function checkSettings(
  input: unknown, projectId: string, expectedSettingsId: string | undefined, qualify: boolean,
): CheckedSettings {
  let settings: ProjectSettings;
  if (validSettings(input)) {
    // Legacy PUT/create retain their original serialization and caller hash.
    settings = input;
  } else {
    requireJsonValue(input);
    if (!validSettingsV2(input)) throw new ProjectDocumentInputError("Invalid authoring project settings.");
    checkSettingsSemantics(input, qualify);
    settings = input;
  }
  if (requireUuid(settings.projectId) !== requireUuid(projectId) ||
      (expectedSettingsId !== undefined && requireUuid(settings.id) !== requireUuid(expectedSettingsId))) {
    throw new ProjectDocumentInputError("Settings identity does not match the project.");
  }
  const settingsJson = JSON.stringify(settings);
  return { settings, settingsJson, digest: sha256(settingsJson) };
}

/** settingsHash is caller-supplied contract data, NOT a server storage digest or permission proof. */
export function checkedSettings(input: unknown, projectId: string, expectedSettingsId?: string): CheckedSettings {
  return checkSettings(input, projectId, expectedSettingsId, true);
}

/** Historic reads retain structural/relational validation but not today's write qualification. */
export function checkedStoredSettings(input: unknown, projectId: string, expectedSettingsId?: string): CheckedSettings {
  return checkSettings(input, projectId, expectedSettingsId, false);
}

/** Settings with nothing chosen: every unset key already has a default on read, so
 * storing today's defaults here would only freeze them. */
export function defaultSettings(projectId: string, settingsId: string): CheckedSettings {
  const settings = { schemaVersion: "authoring-project-settings/v2", id: settingsId, projectId, version: 1 };
  return checkedSettings({ ...settings, settingsHash: fingerprint(settings) }, projectId, settingsId);
}

/** Merge one setting into the current head; never mutate the head or the caller's value. */
export function mergedSettings(
  current: ProjectSettings | null, projectId: string, settingsId: string,
  revision: number, key: ProjectSettingKey, value: unknown,
): CheckedSettings<V2> {
  requireSettingKey(key);
  requireRevision(revision);
  requireJsonValue(value);
  const next: Record<string, unknown> = current ? { ...upgradeSettingsV1(current) } : {
    schemaVersion: "authoring-project-settings/v2", id: settingsId, projectId,
  };
  if (key === "presenterImage") {
    delete next.presenterStill;
    delete next.framingProfile;
    if (value !== null) {
      const group = requireObject(value);
      if (!Object.hasOwn(group, "presenterStill") ||
          Object.keys(group).some(k => k !== "presenterStill" && k !== "framingProfile")) {
        throw new ProjectDocumentInputError("Invalid presenter image group.");
      }
      next.presenterStill = structuredClone(group.presenterStill);
      if (Object.hasOwn(group, "framingProfile")) next.framingProfile = structuredClone(group.framingProfile);
    }
  } else if (value === null) {
    delete next[key];
  } else {
    next[key] = structuredClone(value);
  }
  next.version = revision;
  delete next.settingsHash;
  next.settingsHash = fingerprint(next);
  const checked = checkedSettings(next, projectId, settingsId);
  if (checked.settings.schemaVersion !== "authoring-project-settings/v2") {
    throw new ProjectDocumentInputError("Expected merged v2 settings.");
  }
  return { ...checked, settings: checked.settings };
}

/** A retained overlay/stash occurrence can be edited, not retargeted to a new
 * template. Historical restoration has its own verified snapshot path. */
export function assertFrozenQuotePinsOnPut(previous: ScriptDocumentV2, next: ScriptDocumentV2): void {
  function pins(document: ScriptDocumentV2): Map<string, QuoteTemplatePin | null> {
    const result = new Map<string, QuoteTemplatePin | null>();
    const pin = (quote: QuoteTemplatePin): QuoteTemplatePin => ({
      templateRevision: quote.templateRevision,
      ...(quote.templateProjectRevisionId === undefined ? {} : { templateProjectRevisionId: quote.templateProjectRevisionId }),
    });
    for (const row of [...document.activeDraft.blocks, ...(document.stash ?? []).flatMap((bundle) => bundle.rows)]) {
      if (row.type !== "narration") continue;
      for (const overlay of row.overlayEvents) {
        result.set("overlay:" + overlay.id, overlay.quoteBox ? pin(overlay.quoteBox) : null);
      }
    }
    for (const item of document.stashResearchItems ?? []) {
      result.set("stash:" + item.id, item.kind === "quote" ? pin(item.quote) : null);
    }
    return result;
  }
  const after = pins(next);
  for (const [id, before] of pins(previous)) {
    if (before && after.has(id) && fingerprint(before) !== fingerprint(after.get(id))) {
      throw new ProjectDocumentError("version_conflict", 409, { operationCode: "QUOTE_TEMPLATE_PIN_IMMUTABLE" });
    }
  }
}

/** Include active, parked and cleared visual payloads. */
function presentationOwners(document: ScriptDocumentV2) {
  const owners = new Map<string, { state?: YouTubePresentationV2; source: unknown }>();
  const walk = (value: unknown, parent?: Record<string, unknown>): void => {
    if (Array.isArray(value)) { for (const item of value) walk(item, parent); return; }
    if (!value || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (typeof node.payloadId === "string" && typeof node.pictureKind === "string") {
      const state = node.youtubePresentation as YouTubePresentationV2 | undefined;
      const source = node.researchClip ?? parent?.researchClip ?? null;
      const id = node.payloadId.toLowerCase();
      const owner = { ...(state ? { state } : {}), source };
      const existing = owners.get(id);
      if (existing && (existing.state || state) && fingerprint(existing) !== fingerprint(owner)) {
        throw new ProjectDocumentError("version_conflict", 409, { operationCode: "YOUTUBE_PRESENTATION_PIN_IMMUTABLE" });
      }
      owners.set(id, owner);
    }
    for (const child of Object.values(node)) walk(child, node);
  };
  walk(document.activeDraft.blocks);
  walk(document.stash ?? []);
  return owners;
}

/** Copying verified state may rekey authored IDs but cannot invent content. */
function presentationCopyFingerprint(state: YouTubePresentationV2, source: unknown): string {
  const { frames, groups, ...rest } = state;
  const withoutId = <T extends { id: string }>({ id, ...content }: T) => {
    void id; // Only authored identity is excluded; all content remains fingerprinted.
    return content;
  };
  return fingerprint({ source, ...rest,
    frames: frames.map(withoutId),
    groups: groups.map(group => ({
      ...withoutId(group), boxes: group.boxes.map(withoutId),
    })),
  });
}

export function assertNoNewYouTubePresentations(document: ScriptDocumentV2): void {
  if ([...presentationOwners(document).values()].some(owner => owner.state)) {
    throw new ProjectDocumentError("version_conflict", 409, { operationCode: "YOUTUBE_PRESENTATION_EVIDENCE_REQUIRED" });
  }
}

/** Fingerprint the exact owner, including its Research source. A present owner
 * without a presentation is distinct from an absent owner. */
export function youtubePresentationOwnerFingerprint(document: ScriptDocumentV2, payloadId: string): string | undefined {
  const owner = presentationOwners(document).get(payloadId.toLowerCase());
  return owner === undefined ? undefined : fingerprint(owner);
}

/** Ordinary PUT/live ingress can move, trim and copy verified presentation state.
 * An absent owner may also return exactly as last saved (ordinary deletion Undo).
 * Neither ingress is a trusted source of new authored data. The history reader
 * must be server-owned and scoped to this document's verified saved revisions. */
export async function assertFrozenYouTubePresentationsOnPut(
  previous: ScriptDocumentV2, next: ScriptDocumentV2,
  lastSavedOwner: (payloadId: string) => Promise<string | undefined>,
  // Only the server's duplicate operation may supply the IDs it just allocated.
  // Its canonical result is the proposed document; raw PUT/live callers have no such proof.
  serverGeneratedCopyIds?: ReadonlySet<string>,
): Promise<void> {
  const before = presentationOwners(previous);
  const after = presentationOwners(next);
  const copies = new Set([...before.values()].flatMap(owner => owner.state ?
    [presentationCopyFingerprint(owner.state, owner.source)] : []));
  const refuse = (operationCode: string): never => {
    throw new ProjectDocumentError("version_conflict", 409, { operationCode });
  };
  for (const [id, owner] of after) {
    const old = before.get(id);
    if (old?.state) {
      if (!owner.state) throw new ProjectDocumentError("version_conflict", 409, { operationCode: "YOUTUBE_PRESENTATION_PIN_IMMUTABLE" });
      if (fingerprint(old.state.capture) !== fingerprint(owner.state.capture) ||
          fingerprint(old.state.template) !== fingerprint(owner.state.template) ||
          fingerprint(old.source) !== fingerprint(owner.source)) refuse("YOUTUBE_PRESENTATION_PIN_IMMUTABLE");
      if (fingerprint(old.state) !== fingerprint(owner.state)) refuse("YOUTUBE_PRESENTATION_EVIDENCE_REQUIRED");
    } else if (owner.state) {
      if (old) refuse("YOUTUBE_PRESENTATION_EVIDENCE_REQUIRED");
      const historical = await lastSavedOwner(id);
      // A previously used identity is not a new copy. Never let a different
      // placement's copy fingerprint authorize replacing its historical state.
      if (historical !== undefined) {
        if (historical !== fingerprint(owner)) refuse("YOUTUBE_PRESENTATION_EVIDENCE_REQUIRED");
      } else if (!serverGeneratedCopyIds?.has(id) &&
          !copies.has(presentationCopyFingerprint(owner.state, owner.source))) {
        refuse("YOUTUBE_PRESENTATION_EVIDENCE_REQUIRED");
      }
    }
  }
}
