import { markUnavailable, condition } from "./unavailable-control.js";
import { instantiate } from "./dfz-footer.generated.js";

import { localVideoId, localVideoSeconds, selectedRange, selectedSeconds } from "./z31-footage-model.js";
import { localFileStore } from "./z46-local-files-store.js";

const nf = (n) => n.toLocaleString("en-US");
const plural = (n, word) => n + " " + word + (n === 1 ? "" : "s");

// Match spokenTokensV2 for active narration only. Excluded rows, directions,
// headings, supporting items and Stash never contribute to this count.
export function spokenWordCount(document) {
  return document.activeDraft.blocks.reduce((count, block) => {
    if (block.type !== "narration" || block.state !== "active" ||
        block.plainDirection === true) return count;
    return count + block.tokens.filter((token) => token.spoken !== false).length;
  }, 0);
}

// The rows in the cut: active narration and visual-only rows (sections are dividers).
export function cutRows(document) {
  return document.activeDraft.blocks.filter((block) =>
    block.type === "visual_only" || (block.type === "narration" && block.state === "active"));
}

// A row's main-level pictures, as r36's trSeq(): a cutaway sits above the main
// level and its return resumes the parent, so neither starts a main-level picture.
function mainPictures(row) {
  if (row.type === "visual_only") return 1 + (row.additionalVisuals?.length ?? 0);
  return (row.primaryVisualSequence?.slots ?? []).filter((slot) =>
    slot.kind === "content" && slot.relation?.kind !== "cutaway").length;
}

// r36 trBounds(): a cut between consecutive pictures in a row, one between each
// pair of rows, and the start and end of the cut.
export function pictureChangeCount(document) {
  const rows = cutRows(document);
  if (!rows.length) return 0;
  const inRows = rows.reduce((count, row) => count + Math.max(mainPictures(row) - 1, 0), 0);
  return inRows + (rows.length - 1) + 2;
}

// Saved row transitions that apply; one still waiting for review does not.
export function transitionCount(document) {
  return (document.rowTransitions ?? []).filter((item) => item.state === "active").length;
}

const positive = n => Number.isSafeInteger(n) && n > 0;
const validWpm = n => positive(n) && n >= 60 && n <= 260;
const object = v => v !== null && typeof v === "object" && !Array.isArray(v);

export async function readRuntimePace(get, projectId) {
  try {
    const response = await get(`/authoring/projects/${projectId}/settings`);
    if (!response.ok) return null;
    const v = await response.json();
    if (v?.projectId !== projectId || !Number.isSafeInteger(v.settingsRevision) || v.settingsRevision < 0 ||
        (v.settingsRevision === 0 ? v.digest !== null || v.settings !== null :
          typeof v.digest !== "string" || !/^sha256:[0-9a-f]{64}$/u.test(v.digest) || !object(v.settings))) return null;
    const pace = v.effective?.narrationPace;
    if (!object(pace) || !validWpm(pace.manualWordsPerMinute)) return null;
    const measured = pace.measured;
    if (measured !== undefined && (!object(measured) ||
        typeof measured.sampleMediaReferenceId !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(measured.sampleMediaReferenceId) ||
        !positive(measured.spokenWords) || !positive(measured.durationMs) ||
        !validWpm(measured.wordsPerMinute) ||
        measured.wordsPerMinute !== Math.round(measured.spokenWords / (measured.durationMs / 60000)))) return null;
    if (pace.source === "manual") return { source: "manual", wpm: pace.manualWordsPerMinute };
    if (pace.source === "measured" && measured) return { source: "measured", wpm: measured.wordsPerMinute };
  } catch { /* Optional authorized read: no estimate on failure. */ }
  return null;
}

export function visualSeconds(visual, localFiles) {
  const timing = visual.visualOnlyTiming;
  if (!timing || !visual.payload || timing.matchAudioDuration || visual.payload.pictureKind === "unresolved_visual") return null;
  if (timing.placementDuration) {
    const { numerator, denominator } = timing.placementDuration;
    return positive(numerator) && positive(denominator) ? numerator / denominator : null;
  }
  if (timing.selectedSourceRange) {
    const pin = visual.researchClip, binding = visual.frameBinding;
    const fileId = localVideoId(visual);
    if (fileId) return localVideoSeconds(localFiles?.file(fileId), timing.selectedSourceRange);
    if (!pin || !binding || !Number.isSafeInteger(pin.loggedSelection?.exportStartMs) ||
        !Number.isSafeInteger(pin.loggedSelection?.exportEndMs) || pin.loggedSelection.exportStartMs < 0) return null;
    return selectedSeconds(selectedRange(visual.payload, pin, binding, timing.selectedSourceRange), pin, binding);
  }
  return positive(timing.durationOverrideMs) ? timing.durationOverrideMs / 1000 : null;
}

/** The script's spoken words, timed visual-only seconds and rows with no length yet. */
export function runtimeParts(document, localFiles) {
  const words = spokenWordCount(document);
  let seconds = 0, untimed = 0;
  for (const row of cutRows(document)) {
    if (row.type !== "visual_only") {
      // Older wordless rows can still be saved as empty narration with a placed
      // main picture (D146). They carry no visual-only hold; do not invent one
      // or silently drop the row. Empty On Camera defaults and waiting/overlay
      // pictures do not count as placed main pictures.
      if ((row.plainDirection === true || !row.tokens.some(token => token.spoken !== false)) &&
          (row.primaryVisualSequence?.slots ?? []).some(slot => slot.kind === "content" &&
            slot.relation?.kind !== "cutaway" && (slot.payload?.kind === "visual" ||
              (slot.payload?.kind === "on_camera" && slot.payload.presenterChoiceId != null)))) untimed++;
      continue;
    }
    const durations = [row, ...(row.additionalVisuals ?? [])].map(visual => visualSeconds(visual, localFiles));
    if (durations.some(n => !Number.isFinite(n) || n <= 0)) untimed++;
    else seconds += durations.reduce((a, b) => a + b, 0);
  }
  return { words, seconds, untimed };
}

/** The estimated runtime of runtimeParts in seconds, null without a narration pace. */
export function runtimeSeconds({ words, seconds }, pace) {
  const usable = validWpm(pace?.wpm) && ["manual", "measured"].includes(pace.source);
  return usable ? words * 60 / pace.wpm + seconds : null;
}

export function runtimeText(document, pace, localFiles) {
  const parts = runtimeParts(document, localFiles), { words, seconds, untimed } = parts;
  const total = runtimeSeconds(parts, pace);
  const fmt = n => {
    const s = Math.round(n);
    return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  };
  const usable = total !== null;
  const main = usable ? "Est. " + fmt(total) +
    (untimed ? " · excludes " + plural(untimed, "untimed row") : "") :
    "Runtime not estimated · no narration pace set";
  const sub = nf(words) + " spoken words · " + (usable ? pace.wpm + " wpm " + pace.source : "no pace set") +
    (seconds ? " · " + fmt(seconds) + " visual-only" : "");
  return { main, sub, aria: main + ". " + sub + ". Opens Project settings, Narration pace." };
}

export function footerBindings(document, pace, localFiles) {
  const { main, sub, aria } = runtimeText(document, pace, localFiles);
  return {
    "0:data-product-footer": "1",
    "0.0:data-zone": "1",
    "0.1:data-zone": "2",
    "0.1.0:aria-live": "polite",
    "0.1.0:aria-atomic": "true",
    "0.2:data-zone": "3",
    "0.2:aria-label": "Bulk selection",
    "0.3:data-zone": "4",
    "0.3.0:id": "next-picture-count",
    "0.3.0.0.0.0:text": plural(pictureChangeCount(document), "picture change") + " · " +
      plural(transitionCount(document), "transition"),
    "0.3.1:data-r34rt": "1",
    // r36's label. Without a verified role there are no settings to open: the button
    // then does nothing and says "Not available yet" on hover or focus.
    "0.3.1:aria-label": aria,
    "0.3.1:title": "",
    "0.3.1.0:data-r34rt-main": "1",
    "0.3.1.0.0.0:text": main,
    "0.3.1.1:data-r34rt-sub": "1",
    "0.3.1.1.0.0:text": sub,
    "0.4:data-zone": "5",
    "0.4.0:data-preview-toggle": "1",
    "0.4.0.0:text": "▶ Preview",
  };
}

export function createFooter(document, viewport, savedProject, settings = () => savedProject.projectSettings) {
  const footer = instantiate(document, viewport,
    footerBindings(savedProject.head.document, savedProject.runtimePace, localFileStore(savedProject)));
  footer.id = "next-footer";
  const button = footer.querySelector("[data-r34rt]");
  // Read at the click: a failed page load clears the settings.
  const hasSettings = !!settings();
  button.setAttribute("data-audit-controller", String(hasSettings));
  if (hasSettings) button.addEventListener("click", () => settings()?.show("script", "pace"));
  else markUnavailable(button, "data-next-unwired", condition("footer.pace.no-settings"));
  return footer;
}
