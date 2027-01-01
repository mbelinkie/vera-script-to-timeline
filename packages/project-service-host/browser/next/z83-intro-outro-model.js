// #2558: what the Intro and Outro cards say, worked out from the saved script. Times are
// estimates from the project's narration pace, as the footer's running time is. The host
// saves the edit (packages/contracts/src/authoring-v2-intro-outro.ts); nothing here does.
import { visualSeconds } from "./footer.js";

const spokenRow = row => row?.type === "narration" && row.state === "active" && row.plainDirection !== true;
const spoken = row => row.tokens.filter(token => token.spoken !== false);

export function introOutroItem(document, kind) {
  const item = document.introOutro?.find(entry => entry.kind === kind);
  return item && document.activeDraft.blocks.some(row => row.id === item.rowId) ? item : null;
}

/** A row with no picture of its own. An untouched row's On Camera default is not a choice. */
export function introOutroRow(row) {
  if (!spokenRow(row) || row.overlayEvents.length || row.attachedFootage || row.unattachedVisuals?.length) return false;
  const slots = row.primaryVisualSequence?.slots ?? [];
  return slots.length === 0 || slots.length === 1 && slots[0].kind === "content" && slots[0].relation.kind === "base" &&
    slots[0].payload.kind === "on_camera" && slots[0].payload.presenterChoiceId === null;
}

/** The row's text with its silent stage directions blanked, every other character where it was. */
const saidText = row => row.tokens.filter(token => token.spoken === false).reduce((text, { startOffset, endOffset }) =>
  text.slice(0, startOffset) + " ".repeat(endOffset - startOffset) + text.slice(endOffset), row.text);
// Closing marks, and the brackets left by a silent direction, can follow the end of a sentence in any order.
const ENDING = /[.?!…][\s"'”’)[\]]*$/u;

/** Every spoken word with its estimated second, and where each row starts. */
export function wordTimes(document, version, wordsPerMinute = 150) {
  const intro = introOutroItem(document, "intro");
  const words = [], starts = new Map();
  let clock = 0, ended = true;
  for (const row of document.activeDraft.blocks) {
    if (row.type === "section") continue;
    starts.set(row.id, clock);
    if (row.type === "visual_only") {
      clock += [row, ...row.additionalVisuals ?? []].reduce((sum, visual) => sum + (visualSeconds(visual) ?? 3), 0);
      continue;
    }
    if (!spokenRow(row)) continue;
    const said = saidText(row);
    let before = null;
    for (const token of spoken(row)) {
      // A sentence starts the script, or follows the end of another one, in this row or the one before.
      const sentence = before === null ? ended : ENDING.test(said.slice(before, token.startOffset));
      words.push({ rowId: row.id, tokenId: token.id, start: clock, sentence,
        text: row.text.slice(token.startOffset, token.endOffset) });
      before = token.startOffset;
      clock += 60 / wordsPerMinute;
    }
    if (before !== null) ended = ENDING.test(said);
    if (intro?.rowId === row.id) clock = Math.max(clock, starts.get(row.id) + (version?.intro.seconds ?? 0));
  }
  return { words, starts, wordSeconds: 60 / wordsPerMinute };
}

const beforeRow = (document, timing, rowId) => {
  const order = document.activeDraft.blocks.map(row => row.id), at = order.indexOf(rowId);
  const earlier = new Set(order.slice(0, Math.max(0, at)));
  return timing.words.filter(word => earlier.has(word.rowId));
};

/** The same rule as outroMusicStartV2: the chosen word, or the one that followed it once it is gone. */
function savedStart(words, start) {
  const chosen = words.find(word => word.tokenId === start.tokenId);
  if (chosen) return { word: chosen, moved: false };
  const byId = new Map(words.map(word => [word.tokenId, word]));
  const following = start.followingTokenIds.find(id => byId.has(id));
  const word = (following === undefined ? words.filter(item => item.rowId === start.blockId)[start.wordsBefore] : byId.get(following)) ??
    words.find(item => item.rowId === start.nextBlockId) ?? words.at(-1);
  return word ? { word, moved: true } : null;
}

const nearest = (words, second) => words.reduce((best, word) =>
  Math.abs(word.start - second) < Math.abs(best.start - second) ? word : best);

/** The word a new Outro's music starts on: the sentence nearest the version's own lead. */
export function defaultOutroStart(document, version, rowId, pace) {
  const timing = wordTimes(document, version, pace), words = beforeRow(document, timing, rowId);
  if (!words.length) return null;
  const sentences = words.filter(word => word.sentence);
  return nearest(sentences.length ? sentences : words, timing.starts.get(rowId) - version.outro.startSeconds).tokenId;
}

/** Where the Outro's music starts, what it covers, and what to do if it starts too early. `at` previews a drag. */
export function outroMusic(document, outro, version, pace, at = null) {
  const timing = wordTimes(document, version, pace), words = beforeRow(document, timing, outro.rowId);
  const saved = savedStart(words, outro.musicStart);
  if (!saved) return null;
  const word = at ? words.find(item => item.tokenId === at) ?? saved.word : saved.word;
  const hit = timing.starts.get(outro.rowId), index = words.indexOf(word);
  const fits = words.findIndex(item => item.start >= hit - version.outro.hitSeconds);
  const first = fits < 0 ? words.length - 1 : fits;
  const fix = words.slice(first).find(item => item.sentence) ?? words[first];
  const next = words.indexOf(fix);
  return { words, index, word, lead: hit - word.start, short: index < first,
    silent: words.slice(index, first), covered: words.slice(Math.max(index, first)),
    moved: !at && saved.moved ? outro.musicStart.quotedWord : null,
    end: timing.words.filter(item => item.rowId === outro.rowId).at(-1) ?? null,
    fix: { tokenId: fix.tokenId, text: words.slice(next, next + 3).map(item => item.text).join(" ") } };
}

/** The first and last words the Intro's music plays under. Its start can't be moved. */
export function introMusic(document, intro, version, pace) {
  const timing = wordTimes(document, version, pace), cut = timing.starts.get(intro.rowId);
  const starts = cut - version.intro.musicLeadSeconds, ends = starts + version.intro.musicSeconds;
  const before = beforeRow(document, timing, intro.rowId);
  const after = timing.words.slice(before.length);
  return { start: before.find(word => word.start + timing.wordSeconds > starts) ?? null,
    end: after.filter(word => word.start < ends).at(-1) ?? null };
}

export const plainWord = text => text.replace(/^["'“‘(\[]+|["'”’)\].,?!:;…]+$/gu, "");
export function lengthText(value) {
  const total = Math.max(0, Math.round(value));
  return total < 60 ? total + (total === 1 ? " second" : " seconds")
    : Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");
}

/** The picture's place in the bubble, as CSS in percent of the frame. */
export function pictureStyle(placement, bubble) {
  const { size, x, y, rotation, photoBoost } = placement;
  return { left: bubble.left + x + "%", top: bubble.top + y + "%", width: bubble.width * size / 100 + "%",
    transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
    filter: `contrast(${1 + photoBoost * 0.0025}) saturate(${1 + photoBoost * 0.003})` };
}
