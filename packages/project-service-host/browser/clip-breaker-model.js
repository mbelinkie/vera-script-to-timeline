// Pure browser-local game state. Neither the clock nor the game can advance a build.
export const WAIT_MS = 3000;
export const CORE = Object.freeze([
  "generating_speech", "resolving_media", "compiling",
  "writing_interchange", "verifying_import_package",
]);
export const STUDIO = Object.freeze([...CORE, "building_resolve_timeline", "verifying_timeline"]);
const EXTRA = new Set(["rendering_mp4", "verifying_mp4", "uploading"]);
const modes = new Set(["free", "studio"]);
const nonempty = (value) => typeof value === "string" && value.trim().length > 0;

export function matchingBuild(build, head) {
  return Boolean(build && head && !build.superseded && nonempty(build.projectId) && build.projectId === head.projectId &&
    nonempty(build.jobId) && Number.isSafeInteger(build.leaseEpoch) && build.leaseEpoch >= 0 &&
    Number.isSafeInteger(head.revision) && head.revision >= 0 && build.revision === head.revision &&
    nonempty(head.digest) && build.documentDigest === head.digest && modes.has(build.mode));
}

export function verifiedReady(build) {
  return Boolean(build && ((build.mode === "studio" && build.status === "verified_native") ||
    (build.mode === "free" && build.status === "verified_package")));
}

// Server submission-to-verification duration, never the game or polling clock.
export function formatBuildElapsed(ms) {
  if (!Number.isSafeInteger(ms) || ms < 0) return null;
  const seconds = Math.floor(ms / 1000);
  if (seconds === 0 && ms > 0) return "less than 1 s";
  const minutes = Math.floor(seconds / 60);
  return minutes ? `${minutes} min ${seconds % 60} s` : `${seconds} s`;
}

// The saved script's rows and the footer's estimated runtime. The runtime is
// left out when there is no pace or nothing timed; it is never guessed.
export function formatScriptLength({ rows, total, untimed }) {
  const count = (n, word) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
  const seconds = Number.isFinite(total) ? Math.round(total) : 0;
  if (seconds <= 0) return `${count(rows, "row")}.`;
  return `${count(rows, "row")}, est. ${formatBuildElapsed(seconds * 1000)} runtime` +
    `${untimed ? `, excludes ${count(untimed, "untimed row")}` : ""}.`;
}

export function stageDisplay(build) {
  if (!build || !modes.has(build.mode)) return null;
  if (verifiedReady(build)) return { ready: true, percent: 100 };
  if (build.status !== "running") return null;
  const stages = build.mode === "studio" ? STUDIO : CORE;
  const index = stages.indexOf(build.stageKey);
  if (index < 0) return { ready: false, stageKey: EXTRA.has(build.stageKey) ? build.stageKey : null, percent: null };
  return { ready: false, stageKey: build.stageKey, ordinal: index + 1, total: stages.length,
    percent: Math.floor(100 * index / stages.length) };
}

// Invoke only with fresh authorized observations. A timer alone cannot supply
// running evidence; an interrupted observation resets the three-second delay.
export function advanceOffer(previous, build, head, now) {
  if (!matchingBuild(build, head) || build.status !== "running" || !nonempty(build.stageKey) ||
    !Number.isFinite(now)) return { jobId: null, since: null, offered: false };
  const identity = JSON.stringify([build.projectId, build.jobId, build.leaseEpoch,
    build.revision, build.documentDigest, build.mode]);
  const same = previous?.identity === identity && Number.isFinite(previous.since) && now >= previous.since;
  const since = same ? previous.since : now;
  return { identity, jobId: build.jobId, leaseEpoch: build.leaseEpoch, since, offered: now - since >= WAIT_MS };
}

// The exact approved fallback, not synthetic script content.
const fallback = [
  [["vera", "V"], ["vera", "E"], ["vera", "R"], ["vera", "A"]],
  [["gfx", "Write"], ["vo", "a"], ["vo", "script"], ["gfx", "and"], ["vo", "this"], ["vo", "wall"]],
  [["vo", "becomes"], ["quote", "your"], ["vo", "words"]],
];
const kinds = new Set(["vo", "quote", "gfx"]);
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const characters = (text) => Array.from(graphemes.segment(text), ({ segment }) => segment);
const normalized = (segments) => segments.flatMap(({ kind, text }, index) =>
  kinds.has(kind) && typeof text === "string"
    ? (text.match(/\S+/gu) ?? []).map(word => ({ kind, text: word, segment: index })) : []);
const defaultFits = (labels) => labels.reduce((sum, label) => sum + label.length + 4, 0) <= 110;

function rowFits(fits, row) {
  return fits(row.map(b => b.text), row.map(b => b.kind));
}

// Keep entire grapheme clusters. If a single glyph exceeds the supplied width
// it is indivisible; the renderer must provide room rather than truncate it.
function splitWord(word, fits) {
  if (rowFits(fits, [word])) return [word];
  const pieces = [];
  let text = "";
  for (const character of characters(word.text)) {
    if (text && !rowFits(fits, [{ ...word, text: text + character }])) {
      pieces.push({ ...word, text });
      text = "";
    }
    text += character;
  }
  if (text) pieces.push({ ...word, text });
  return pieces;
}

function makeRows(rows, level) {
  return rows.map((row, r) => row.map(({ kind, text }, c) => ({
    id: `${level}:${r}:${c}`, kind, text, grow: Math.max(2, text.length),
  })));
}

function phrases(words, fits) {
  const result = [];
  for (let i = 0; i < words.length;) {
    const word = words[i++];
    if (!rowFits(fits, [word])) {
      result.push(...splitWord(word, fits));
      continue;
    }
    let phrase = word;
    for (let n = 1; n < 5 && i < words.length; n++) {
      const next = words[i];
      const text = phrase.text + " " + next.text;
      if (next.segment !== word.segment || /[.!?;:,]["'”’]?$/u.test(phrase.text) ||
        characters(text).length > 36 || !rowFits(fits, [{ ...phrase, text }])) break;
      phrase = { ...phrase, text };
      i++;
    }
    result.push(phrase);
  }
  return result;
}

// fits(labels, kinds) is supplied by the renderer using its real font and
// board width. The deterministic default is suitable for headless model tests.
export function makeWall(segments, level = 0, fits = defaultFits) {
  const words = normalized(segments);
  const wallLevel = Number.isSafeInteger(level) && level >= 0 ? level : 0;
  if (words.length < 3) {
    return { kind: "empty", rows: makeRows(fallback.map(row => row.map(([kind, text]) => ({ kind, text }))), wallLevel), levels: 1 };
  }
  if (words.length < 54) {
    const bricks = words.flatMap(word => splitWord(word, fits));
    let cursor = 0;
    const rows = [];
    for (let r = 0; r < 6; r++) {
      const row = [];
      while (row.length < 9) {
        const next = bricks[cursor % bricks.length];
        if (row.length && !rowFits(fits, [...row, next])) break;
        row.push(next);
        cursor++;
      }
      rows.push(row);
    }
    // A nominally short script whose actual widths cannot fit a full pass
    // must use passages rather than permanently hide its tail.
    if (cursor >= bricks.length) return { kind: "short", rows: makeRows(rows, wallLevel), levels: 1 };
  }
  const packed = [];
  let row = [];
  for (const phrase of phrases(words, fits)) {
    if (row.length && (row.length >= 6 || !rowFits(fits, [...row, phrase]))) {
      packed.push(row);
      row = [];
    }
    row.push(phrase);
  }
  if (row.length) packed.push(row);
  const levels = Math.ceil(packed.length / 6);
  const start = (wallLevel % levels) * 6;
  return { kind: "long", rows: makeRows(packed.slice(start, start + 6), wallLevel), levels };
}

const BEST_KEY = "vera.clipBreaker.best";
const validScore = (score) => Number.isSafeInteger(score) && score >= 0 ? score : 0;
export function readBest(storage) {
  try {
    const raw = storage.getItem(BEST_KEY);
    return typeof raw === "string" && /^\d+$/u.test(raw) ? validScore(Number(raw)) : 0;
  } catch { return 0; }
}
export function saveBest(storage, score, prior = 0) {
  const best = Math.max(validScore(prior), readBest(storage), validScore(score));
  try { storage.setItem(BEST_KEY, String(best)); } catch { /* storage is optional */ }
  return best;
}
export function scoreHit(state) {
  return { score: Math.min(Number.MAX_SAFE_INTEGER, validScore(state.score) + 10),
    streak: Math.min(Number.MAX_SAFE_INTEGER, validScore(state.streak) + 1) };
}
export function scoreMiss(state) {
  return { score: validScore(state.score), streak: 0 };
}
