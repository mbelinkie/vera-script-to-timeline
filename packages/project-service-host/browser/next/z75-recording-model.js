// TL#1929: what the Recording list shows for each entry of the saved status (r6.3 part 2).
// The server decides what is recorded; this only chooses words, order and filters.
export const KINDS = Object.freeze({
  changed: "Rewritten", never_recorded: "Not recorded", video_missing: "Presenter video needed", pickup: "Marked for pickup",
});
const PICTURES = Object.freeze({ on_camera: "On camera", voice_only: "Voice only", undecided: "Visual not chosen" });
const pictureOf = entry => entry.picture ?? "undecided";
export const pictureName = entry => PICTURES[pictureOf(entry)];

export const FILTERS = Object.freeze([
  { key: "picture", name: "Picture", any: "Any picture", options: Object.entries(PICTURES)
    .map(([value, label]) => ({ value, label, test: entry => pictureOf(entry) === value })) },
  { key: "needs", name: "Needs", any: "Any need", options: ["changed", "never_recorded", "video_missing"]
    .map(value => ({ value, label: KINDS[value], test: entry => entry.kind === value })) },
  { key: "more", name: "More", any: "No other filter", options: [
    { value: "pickup", label: KINDS.pickup, test: entry => entry.pickups.length > 0 },
    { value: "takes", label: "Has takes", test: entry => entry.hasTakes },
    { value: "offline", label: "Recording offline", test: entry => entry.availability === "offline",
      // Until something can say where a recording is, this would only ever answer "none".
      offered: entries => entries.some(({ availability }) => availability === "offline" || availability === "available") },
  ] },
]);
export const chosenOption = (filter, chosen) => filter.options.find(({ value }) => value === chosen[filter.key]);
/** The options worth showing for this list. One already chosen stays, so it can be seen and changed. */
export const offeredOptions = (filter, chosen, entries) =>
  filter.options.filter(option => option === chosenOption(filter, chosen) || (option.offered?.(entries) ?? true));
export const filtering = chosen => FILTERS.some(filter => chosenOption(filter, chosen));
export const filterEntries = (entries, chosen) => {
  const tests = FILTERS.flatMap(filter => chosenOption(filter, chosen)?.test ?? []);
  return entries.filter(entry => tests.every(test => test(entry)));
};

/** Entries by section, in script order. A section with none is left out. */
export function bySection(status, entries) {
  const titles = new Map(status.sections.map(({ sectionId, title }) => [sectionId, title]));
  const sections = [];
  for (const entry of entries) {
    if (sections.at(-1)?.id !== entry.sectionId || !sections.length) {
      sections.push({ id: entry.sectionId, entries: [],
        title: entry.sectionId === null ? "Before the first section" : titles.get(entry.sectionId)?.trim() || "Untitled section" });
    }
    sections.at(-1).entries.push(entry);
  }
  return sections;
}

export const entryKey = entry => entry.kind + ":" + entry.startTokenId + ":" + (entry.kind === "pickup" ? entry.pickups[0]?.id ?? "" : "");
export const recordingRangeKey = ({ kind, startTokenId, endTokenId }) => [kind, startTokenId, endTokenId].join(":");
export const plural = (count, one) => count + " " + one + (count === 1 ? "" : "s");

const pad = value => String(value).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "9 Dec", in the reader's own time zone, with the year when it is not this one. */
export function dayName(at, now = new Date()) {
  const date = new Date(at);
  return date.getDate() + " " + MONTHS[date.getMonth()] + (date.getFullYear() === now.getFullYear() ? "" : " " + date.getFullYear());
}

export function recordedLabel(shotOn, now) {
  if (!shotOn) return "Recorded";
  // A shoot day has no time zone of its own.
  const [year, month, day] = shotOn.split("-").map(Number);
  return "Recorded " + dayName(new Date(year, month - 1, day), now);
}

export const pickupNote = entry => entry.pickups.map(({ note }) => note.trim()).find(Boolean);
const localDay = at => { const date = new Date(at); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`; };

/** The one short line under a quote. */
export function entryNote(entry, lastShotOn, now) {
  if (entry.kind === "changed") {
    return (entry.changedAt ? "Changed " + dayName(entry.changedAt, now) : "Changed since it was recorded") +
      (entry.availability === "offline" ? " · original recording offline" : "");
  }
  if (entry.kind === "video_missing") {
    return "Voice recorded" + (entry.cutaway ? entry.cutaway.side === "before" ? " · cutaway ends earlier" : " · cutaway starts later" : "");
  }
  if (entry.kind === "pickup") return pickupNote(entry) ?? "Recorded";
  if (entry.hasTakes) return "No usable take";
  if (entry.addedAt && lastShotOn && localDay(entry.addedAt) > lastShotOn) return "Added " + dayName(entry.addedAt, now) + ", after the shoot";
  return plural(entry.sentences, "sentence");
}

// Small words that lean on the next one, so a shortened passage neither stops nor starts at one.
const SMALL = new Set(("a an and are as at be but by for from if in into is it its nor of on or our so than that the their then this to " +
  "was we were when where which while who with").split(" "));
const small = word => SMALL.has(word.toLowerCase().replace(/[^\p{L}']/gu, ""));
const CLOSING_WORDS = 6;
const ELLIPSIS = "…";

/** Does the text take at most two lines? `measure` is a text's width on one line. */
function fitsTwoLines(words, width, measure) {
  const space = measure(" ");
  let line = 0, lines = 1;
  for (const word of words) {
    const size = measure(word);
    if (line && line + space + size > width) {
      if (++lines > 2) return false;
      line = size;
    } else line += (line ? space : 0) + size;
  }
  return true;
}

/** A passage as its first words, "…" and its last words, or whole where it fits. */
export function firstAndLast(text, width, measure) {
  const words = text.split(" ");
  const quoted = list => [...list.slice(0, -1).map((word, index) => index ? word : "“" + word), (list.length > 1 ? "" : "“") + list.at(-1) + "”"];
  if (fitsTwoLines(quoted(words), width, measure)) return text;
  let best = null;
  for (let last = 1; last <= Math.min(12, words.length - 2); last++) {
    const start = words.length - last;
    const phrase = small(words[start - 1]) || /[,;:.?!—–]”?$/u.test(words[start - 1]);
    const cost = Math.abs(last - CLOSING_WORDS) + (phrase ? 0 : 1.2) + (small(words[start]) ? 20 : 0);
    if (best && cost > best.cost) continue;
    const closing = words.slice(start);
    for (let first = Math.min(24, start - 1); first > 0; first--) {
      if (small(words[first - 1]) && first > 1) continue;
      const opening = words.slice(0, first);
      opening.push(opening.pop().replace(/[,;:.]+$/u, ""), ELLIPSIS);
      if (!fitsTwoLines(quoted([...opening, ...closing]), width, measure)) continue;
      best = { cost, text: [...opening, ...closing].join(" ") };
      break;
    }
  }
  // Two words too long for the panel: the page wraps them where it can.
  return best?.text ?? words[0] + " " + ELLIPSIS + " " + words.at(-1);
}

/**
 * Up to two lines of a changed or silent passage: [text, changed] parts. It ends
 * in "…" when there is more, and starts later when its changed words would be cut off.
 */
export function quoteParts(entry, width, measure) {
  const { quote, changed } = entry;
  if (entry.kind === "never_recorded") return [[firstAndLast(quote, width, measure), false]];
  const starts = [0, ...[...quote.matchAll(/ /gu)].map(({ index }) => index + 1)];
  const ends = [...starts.slice(1).map(start => start - 1), quote.length];
  const fits = (from, to) => {
    const words = quote.slice(starts[from], ends[to]).split(" ");
    if (from > 0) words.unshift(ELLIPSIS);
    if (to < ends.length - 1) words.push(ELLIPSIS);
    words[0] = "“" + words[0];
    words[words.length - 1] += "”";
    return fitsTwoLines(words, width, measure);
  };
  const lastFrom = from => {
    let to = from;
    while (to + 1 < ends.length && fits(from, to + 1)) to++;
    return to;
  };
  let from = 0, to = lastFrom(0);
  const first = changed[0]?.[0] ?? 0, last = changed.at(-1)?.[1] ?? 0;
  // As little as possible is left out in front, and never the first changed word.
  while (ends[to] < last && starts[from + 1] <= first) to = lastFrom(++from);
  const parts = [];
  const add = (text, on) => { if (text) parts.push([text, on]); };
  let at = starts[from];
  const stop = ends[to];
  add(from > 0 ? ELLIPSIS + " " : "", false);
  for (const [start, end] of changed) {
    if (start >= stop || end <= at) continue;
    add(quote.slice(at, Math.max(at, start)), false);
    add(quote.slice(Math.max(at, start), Math.min(end, stop)), true);
    at = Math.min(end, stop);
  }
  add(quote.slice(at, stop), false);
  add(to < ends.length - 1 ? " " + ELLIPSIS : "", false);
  return parts;
}
