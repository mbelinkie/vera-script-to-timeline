import { createHash } from "node:crypto";
import { buildPickupScriptV2, type PickupPassage, type PickupPassageChoice, type PickupScript } from "@vera/contracts/pickup-script";
import { checkedDocument, type PresenterStatusView } from "@vera/project-documents";
import type { PrompterExpectedSnapshot } from "./prompter-authoring.js";

// #2012: the pickup script of a saved script and what its recordings still need.
// The preview and Create both use the exact saved version the page asked about.

export interface PickupSettings {
  includeSectionNavigation: boolean;
  includeNonSpokenAnnotations: boolean;
  includeContext: boolean;
  choices: Record<string, PickupPassageChoice>;
}

type Entry = PresenterStatusView["entries"][number];
export type PreparedPickupScript =
  | { status: 200; body: PrompterExpectedSnapshot & {
      text: string;
      textSha256: string;
      canCreate: boolean;
      warnings: { code: string; message: string; blockId: string }[];
      /** Rows whose recording status can't be worked out, so they are in no passage. The warnings name them. */
      unlisted: number;
      lastShotOn: string | null;
      /** The Recording panel's entries this was made from, as its own read gives them, so the page can tell when a later read differs. */
      needed: Entry[];
      /** False only for a script with no spoken words yet. */
      hasWords: boolean;
      passages: (Omit<PickupPassage, "reasons"> & {
        /** The Recording panel's own entries for this passage, and the day a passage marked for pickup was recorded. */
        entries: (Pick<Entry, "kind" | "startTokenId" | "endTokenId" | "picture" | "sentences" | "hasTakes" | "cutaway" | "availability" | "changedAt" | "addedAt"> &
          { recordedOn: string | null })[];
      })[];
    } }
  | { status: 409; body: { error: "saved_script_changed" } }
  | { status: 503; body: { error: "saved_script_unavailable" | "saved_script_invalid" } };

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const WORD = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const MAX_CHOICES = 5000, MAX_ADDED = 200;

function firstWords(text: string): string {
  const words = text.trim().split(/\s+/u);
  return words.length > 5 ? words.slice(0, 5).join(" ") + " …" : words.join(" ");
}

/** What the browser may choose, or null. It never sends words, only which saved ones to read. */
export function pickupSettings(settings: unknown, pickups: unknown): PickupSettings | null {
  const keys = (value: Record<string, unknown>, allowed: string[]) => Object.keys(value).every((key) => allowed.includes(key));
  if (!isRecord(settings) || !keys(settings, ["includeSectionNavigation", "includeBeatNumbers", "includeNonSpokenAnnotations"]) ||
      typeof settings.includeSectionNavigation !== "boolean" || typeof settings.includeNonSpokenAnnotations !== "boolean" ||
      settings.includeBeatNumbers !== false ||
      !isRecord(pickups) || !keys(pickups, ["includeContext", "choices"]) || typeof pickups.includeContext !== "boolean" ||
      !isRecord(pickups.choices)) return null;
  const choices = Object.entries(pickups.choices);
  const count = (value: unknown) => value === undefined || Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= MAX_ADDED;
  if (choices.length > MAX_CHOICES || choices.some(([id, choice]) => !WORD.test(id) || !isRecord(choice) ||
      !keys(choice, ["excluded", "before", "after"]) || !["undefined", "boolean"].includes(typeof choice.excluded) ||
      !count(choice.before) || !count(choice.after))) return null;
  return { includeSectionNavigation: settings.includeSectionNavigation, includeNonSpokenAnnotations: settings.includeNonSpokenAnnotations,
    includeContext: pickups.includeContext, choices: pickups.choices as Record<string, PickupPassageChoice> };
}

/** `view` and `status` must come from the project API, after its own session and view_document checks. */
export function prepareSavedPickups(
  view: unknown, status: unknown, expected: PrompterExpectedSnapshot, settings: PickupSettings,
): PreparedPickupScript {
  if (!isRecord(view) || view.projectId !== expected.projectId || !isRecord(status) || status.projectId !== expected.projectId ||
      !isRecord(status.script) || !Array.isArray(status.entries) || !Array.isArray(status.sentences)) {
    return { status: 503, body: { error: "saved_script_unavailable" } };
  }
  let saved: ReturnType<typeof checkedDocument>;
  try { saved = checkedDocument(view.document, expected.projectId); } catch { return { status: 503, body: { error: "saved_script_invalid" } }; }
  if (saved.digest !== view.digest) return { status: 503, body: { error: "saved_script_invalid" } };
  // Both reads must be of the version on the page: a save can land between them.
  for (const { revision, digest } of [view, status.script]) {
    if (revision !== expected.revision || digest !== expected.digest) return { status: 409, body: { error: "saved_script_changed" } };
  }
  const recording = status as unknown as PresenterStatusView, unreadable = new Set(recording.unreadableRowIds), { choices, ...options } = settings;
  let script: PickupScript;
  try { script = buildPickupScriptV2(saved.document, recording, { ...options, choices }); } catch {
    return { status: 503, body: { error: "saved_script_unavailable" } };
  }
  const key = ({ kind, startTokenId, endTokenId }: Pick<Entry, "kind" | "startTokenId" | "endTokenId">) => [kind, startTokenId, endTokenId].join(" ");
  const entries = new Map(recording.entries.map((entry) => [key(entry), entry]));
  const shot = new Map(recording.sentences.map(({ startTokenId, shotOn }) => [startTokenId, shotOn]));
  // Never left out silently: the presenter would find it missing only at the shoot.
  const unlisted = saved.document.activeDraft.blocks.flatMap((block) => block.type === "narration" && block.state === "active" && unreadable.has(block.id)
    ? [{ code: "PICKUP_ROW_UNREADABLE", blockId: block.id,
      message: `“${firstWords(block.text)}” isn’t in this list, because one of its stage directions has a missing bracket. The full script includes it.` }] : []);
  return { status: 200, body: {
    ...expected, text: script.text, textSha256: "sha256:" + createHash("sha256").update(script.text).digest("hex"),
    canCreate: script.canCreate, warnings: [...unlisted, ...script.warnings.filter(({ blockId }) => !unreadable.has(blockId))], unlisted: unlisted.length, lastShotOn: recording.lastShotOn,
    needed: recording.entries, hasWords: recording.sentences.length > 0,
    passages: script.passages.map(({ reasons, ...passage }) => ({ ...passage, entries: reasons.map((reason) => {
      const { kind, picture, sentences, hasTakes, cutaway, availability, changedAt, addedAt, startTokenId, endTokenId } = entries.get(key(reason))!;
      return { kind, picture, sentences, hasTakes, cutaway, availability, changedAt, addedAt,
        startTokenId, endTokenId, recordedOn: shot.get(startTokenId) ?? null };
    }) })),
  } };
}
