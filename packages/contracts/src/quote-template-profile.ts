import { createHash } from "node:crypto";

import type { AuthoringProjectSettingsV1, QuoteBoxV2 } from "./generated/contracts-v2.js";

export const QUOTE_TEMPLATE_VALIDATOR = "quote-template";
export const EV24_QUOTE_REVISION = "sha256:b089282e6ccab68426eb5f0b39168cb11c051e6798cbe08230b41bf640ff3754";

type FieldName = "quote" | "citation" | "italicStart" | "italicEnd" | "speaker" | "speakerName" | "speakerTitle";
export type QuoteTemplateFieldMap = Readonly<Partial<Record<FieldName, string>>>;
export type QuoteBoxWords = Pick<QuoteBoxV2, "displayText" | "speakerName" | "speakerTitle" | "citationText" | "italicSpan">;

export interface QuoteTemplateProfile {
  version: 1;
  settingSha256: string;
  fields: QuoteTemplateFieldMap;
  graph: { root: string; controls: string; output: string; outputType: string; controlsType: string };
  fit: { size: string; width: string; opacity: string; height: string; sizeCandidates: number[]; widthValue: number; opacityValue: number; holdFrame: number };
}

export const EV24_QUOTE_PROFILE: QuoteTemplateProfile = {
  version: 1,
  settingSha256: EV24_QUOTE_REVISION,
  fields: { quote: "Quote", speaker: "Speaker", citation: "Citation", italicStart: "ItalicStart", italicEnd: "ItalicEnd" },
  graph: { root: "EV24QuoteBox", controls: "Controls", output: "CitationOver", outputType: "Merge", controlsType: "Background" },
  fit: { size: "QuoteSize", width: "BoxWidth", opacity: "PanelOpacity", height: "PanelH", sizeCandidates: [70, 58, 50], widthValue: 1600, opacityValue: 82, holdFrame: 18 },
};

const allowed = ["quote", "citation", "italicStart", "italicEnd", "speaker", "speakerName", "speakerTitle"];
const nativeId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(value);
const exactKeys = (value: object, keys: string[]): boolean =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const positiveInt = (value: number): boolean => Number.isSafeInteger(value) && value > 0;

export function validateQuoteTemplateFields(fields: QuoteTemplateFieldMap): "combined" | "separate" {
  if (!fields || typeof fields !== "object" || Array.isArray(fields) || Object.keys(fields).some((key) => !allowed.includes(key))) {
    throw new Error("Unknown quote control");
  }
  for (const key of ["quote", "citation", "italicStart", "italicEnd"] as const) {
    if (!Object.hasOwn(fields, key) || !nativeId(fields[key])) throw new Error("Missing or invalid mandatory quote control: " + key);
  }
  const combined = Object.hasOwn(fields, "speaker");
  const separate = Object.hasOwn(fields, "speakerName") || Object.hasOwn(fields, "speakerTitle");
  if (combined === separate) throw new Error("Quote template requires either combined speaker or separate speakerName/speakerTitle");
  for (const key of combined ? (["speaker"] as const) : (["speakerName", "speakerTitle"] as const)) {
    if (!Object.hasOwn(fields, key) || !nativeId(fields[key])) throw new Error("Missing or invalid mandatory quote control: " + key);
  }
  const names = Object.values(fields);
  if (new Set(names).size !== names.length) throw new Error("Quote control IDs must be unique");
  return combined ? "combined" : "separate";
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, child]) => [key, canonical(child)]));
  }
  return value;
}

export function quoteProfileDigest(profile: QuoteTemplateProfile): string {
  return "sha256:" + createHash("sha256").update(JSON.stringify(canonical(profile))).digest("hex");
}

const EV24_PROFILE_DIGEST = quoteProfileDigest(EV24_QUOTE_PROFILE);

export function validateQuoteTemplateProfile(profile: QuoteTemplateProfile): void {
  if (!profile || typeof profile !== "object" || !exactKeys(profile, ["version", "settingSha256", "fields", "graph", "fit"]) ||
      profile.version !== 1 || typeof profile.settingSha256 !== "string" || !/^sha256:[a-f0-9]{64}$/.test(profile.settingSha256)) throw new Error("Invalid quote profile version or setting SHA");
  validateQuoteTemplateFields(profile.fields);
  const { graph, fit } = profile;
  if (!graph || !exactKeys(graph, ["root", "controls", "output", "outputType", "controlsType"]) || !Object.values(graph).every(nativeId) ||
      new Set([graph.root, graph.controls, graph.output]).size !== 3) throw new Error("Invalid quote graph identities");
  if (!fit || !exactKeys(fit, ["size", "width", "opacity", "height", "sizeCandidates", "widthValue", "opacityValue", "holdFrame"]) ||
      ![fit.size, fit.width, fit.opacity, fit.height].every(nativeId) ||
      !Array.isArray(fit.sizeCandidates) || !fit.sizeCandidates.length || !fit.sizeCandidates.every(positiveInt) ||
      new Set(fit.sizeCandidates).size !== fit.sizeCandidates.length || !positiveInt(fit.widthValue) ||
      !Number.isSafeInteger(fit.opacityValue) || fit.opacityValue < 0 || fit.opacityValue > 100 ||
      !Number.isSafeInteger(fit.holdFrame) || fit.holdFrame < 0) throw new Error("Invalid quote fit protocol");
  const names = [...Object.values(profile.fields), fit.size, fit.width, fit.opacity];
  if (new Set(names).size !== names.length) throw new Error("Quote control IDs must be unique");
  if (profile.settingSha256 === EV24_QUOTE_REVISION && quoteProfileDigest(profile) !== EV24_PROFILE_DIGEST) {
    throw new Error("EV24 profile must preserve its pinned controls");
  }
}

export function projectQuoteBoxControls(use: QuoteBoxWords, fields: QuoteTemplateFieldMap): Readonly<Record<string, string | number>> {
  const mode = validateQuoteTemplateFields(fields);
  for (const word of [use.displayText, use.speakerName, use.speakerTitle, use.citationText]) {
    if (typeof word !== "string" || Buffer.from(word, "utf8").toString("utf8") !== word) throw new Error("Quote text must be well-formed Unicode");
  }
  const citation = use.citationText.trim();
  const span = use.italicSpan;
  if (span !== null && (!span || !Number.isSafeInteger(span.start) || !Number.isSafeInteger(span.end) ||
      span.start < 0 || span.start >= span.end || span.end > Array.from(citation).length)) throw new Error("Quote italic span exceeds trimmed citation");
  const name = use.speakerName.trim();
  const title = use.speakerTitle.trim();
  return Object.fromEntries<string | number>([
    [fields.quote!, use.displayText], [fields.citation!, citation],
    [fields.italicStart!, span === null ? 0 : span.start + 1], [fields.italicEnd!, span === null ? 0 : span.end],
    ...(mode === "combined" ? [[fields.speaker!, name && title ? name + ", " + title : name || title] as const] :
      [[fields.speakerName!, name] as const, [fields.speakerTitle!, title] as const]),
  ]);
}

/** Trusted workstation probe receipt; never accept a caller-supplied receipt as authority. */
export interface QuoteInstallProof {
  projectId: string;
  projectRevisionId: string;
  packageDigest: string;
  settingSha256: string;
  profileDigest: string;
  verifiedControls: readonly string[];
  graph: QuoteTemplateProfile["graph"];
  studioVersion: string;
  panelHeight: number;
  timelineHeight: number;
}

export function verifyQuoteInstallProof(profile: QuoteTemplateProfile, projectId: string, projectRevisionId: string, packageDigest: string, proof: QuoteInstallProof | undefined): void {
  validateQuoteTemplateProfile(profile);
  if (!proof || proof.projectId !== projectId || proof.projectRevisionId !== projectRevisionId || proof.packageDigest !== packageDigest ||
      proof.settingSha256 !== profile.settingSha256 || proof.profileDigest !== quoteProfileDigest(profile)) {
    throw new Error("Missing or mismatched validated quote installation proof");
  }
  if (!Array.isArray(proof.verifiedControls) || !proof.verifiedControls.every(nativeId)) throw new Error("Invalid native quote control evidence");
  for (const control of [...Object.values(profile.fields), profile.fit.size, profile.fit.width, profile.fit.opacity]) {
    if (!proof.verifiedControls.includes(control)) throw new Error("Native quote control missing or not writable: " + control);
  }
  if (JSON.stringify(canonical(proof.graph)) !== JSON.stringify(canonical(profile.graph)) ||
      typeof proof.studioVersion !== "string" || !proof.studioVersion.trim() ||
      !Number.isFinite(proof.panelHeight) || proof.panelHeight <= 0 || !positiveInt(proof.timelineHeight) ||
      proof.panelHeight > proof.timelineHeight) throw new Error("Native quote graph or measured fit is unverified");
}

/** Public metadata only, from a host-owned, project-authorized validated registry. */
export interface SelectableQuoteTemplate {
  projectId: string;
  projectRevisionId: string;
  displayName: string;
  revisionLabel: string;
  settingSha256: string;
  attribution: "combined" | "separate";
}

export type QuoteTemplatePin = Pick<QuoteBoxV2, "templateRevision" | "templateProjectRevisionId">;

/** Select only for a NEW quote. Never call this to refresh an existing occurrence. */
export function selectNewQuoteTemplatePin(
  projectId: string,
  settings: Pick<AuthoringProjectSettingsV1, "projectId" | "quoteTemplateProjectRevisionId"> | undefined,
  choices: readonly SelectableQuoteTemplate[],
): QuoteTemplatePin {
  if (settings && settings.projectId.toLowerCase() !== projectId.toLowerCase()) throw new Error("Quote template settings belong to another project");
  const selected = settings?.quoteTemplateProjectRevisionId;
  if (selected === undefined) return { templateRevision: EV24_QUOTE_REVISION };
  const matches = choices.filter((choice) => choice.projectId === projectId && choice.projectRevisionId === selected);
  if (matches.length !== 1 || !/^revision_[a-f0-9]{24}$/.test(selected) ||
      !/^sha256:[a-f0-9]{64}$/.test(matches[0]!.settingSha256)) {
    throw new Error("Selected quote template is unavailable for this project");
  }
  return { templateRevision: matches[0]!.settingSha256, templateProjectRevisionId: selected };
}
