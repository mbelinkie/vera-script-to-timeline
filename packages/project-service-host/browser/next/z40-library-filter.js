// DF-40 (#1151): the Library's filters and search, as S03 r30 defines them
// (carried in r36: r12Match, r30Vals and the r12/r13 footage panel).
// Pure rules over the real catalog's cards; z40-library.js applies them.

export const KINDS = Object.freeze(["all", "footage", "quotes"]);
export const USES = Object.freeze(["all", "unused", "used"]);
export const SORTS = Object.freeze([["new", "Newest logged first"], ["old", "Oldest logged first"], ["title", "Title A–Z"]]);

// Only personal presentation settings persist, never catalog metadata or filters.
export function preferenceKey(actorId) {
  return typeof actorId === "string" && actorId.trim() ? "vera.library.display." + encodeURIComponent(actorId) : null;
}
export function initialFilters(stored = {}) {
  return { kind: "all", query: "", use: "all", logger: "", label: "", from: "",
    sort: SORTS.some(([key]) => key === stored?.sort) ? stored.sort : "new",
    short: stored?.short === true, thumb: Number.isInteger(stored?.thumb) && stored.thumb >= 0 &&
      stored.thumb <= 100 && stored.thumb % 5 === 0 ? stored.thumb : 40 };
}
export function displayPreferences({ sort, short, thumb }) { return { sort, short, thumb }; }
export function libraryFilterOptions(cards) {
  const people = new Map(), labels = new Set();
  for (const card of cards) {
    if (card.loggerId && card.loggerName) people.set(card.loggerId, card.loggerName);
    for (const label of card.labels ?? []) labels.add(label);
  }
  const order = (a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]);
  return { logger: [...people].sort(order), label: [...labels].map(label => [label, label]).sort(order) };
}
const metadataAllows = (card, filters) => (!filters.logger || card.loggerId === filters.logger) &&
  (!filters.label || card.labels?.includes(filters.label));

// r36 uses a query-centred snippet, retaining the full transcript for search.
export function transcriptSnippet(transcript, query, thumb) {
  const limit = thumb >= 60 ? 160 : 96;
  const points = Array.from(transcript);
  if (points.length <= limit) return transcript;
  const tokens = String(query ?? "").toLowerCase().split(/\s+/u).filter(Boolean);
  const hit = tokens.map(token => transcript.toLowerCase().indexOf(token)).find(index => index >= 0);
  const at = hit === undefined ? 0 : Array.from(transcript.slice(0, hit)).length;
  const start = Math.max(0, at - 40);
  let snippet = points.slice(start, start + limit).join("");
  if (start) snippet = snippet.replace(/^\S*\s/u, "");
  if (start + limit < points.length) snippet = snippet.replace(/\s+\S*$/u, "");
  return (start ? "…" : "") + snippet + (start + limit < points.length ? "…" : "");
}

// r12Match: every word of the query appears somewhere in the haystack.
export function matchesQuery(fields, query) {
  const words = String(query ?? "").toLowerCase().split(/\s+/u).filter(Boolean);
  if (!words.length) return true;
  const hay = fields.filter(field => typeof field === "string").join(" ").toLowerCase();
  return words.every(word => hay.includes(word));
}

// Where the imported cards came from, by the project name stored at import.
// `origins` keeps the ones already seen while a list reloads.
export function importOrigins(cards, origins = new Map()) {
  for (const { importMark: mark } of cards) if (mark) origins.set(mark.originProjectId, "From: " + mark.originProjectName);
  return [...origins].sort((a, b) => a[1].localeCompare(b[1]));
}

export function originAllows(mark, filters) {
  return !filters.from || (filters.from === "this" ? !mark : mark?.originProjectId === filters.from);
}

function facetsAllow(card, filters) {
  return metadataAllows(card, filters) && originAllows(card.importMark, filters);
}

const usageAllows = (use, count) => use === "all" || (use === "used") === count > 0;

// Footage: title and transcript (r12Hay). Quotes: text, speaker, citation and
// source title (r30Vals). Usage counts only uses in the script, as r36 does.
export function footageShown(card, filters) {
  return filters.kind !== "quotes" && matchesQuery([card.title, card.transcript], filters.query) &&
    usageAllows(filters.use, card.scriptCount) && facetsAllow(card, filters);
}

export function quoteShown(quote, filters) {
  return filters.kind !== "footage" && matchesQuery([quote.text, quote.speaker, quote.citation, quote.title], filters.query) &&
    usageAllows(filters.use, quote.useCount) && facetsAllow(quote, filters);
}

// The options never change; reuse the comparator instead of constructing a
// locale-aware comparison for every pair in every sort.
const titleCollator = new Intl.Collator("en", { sensitivity: "base" });
const byTitle = (a, b) => titleCollator.compare(a.title, b.title) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const byDate = (a, b) => (a.loggedAt ?? "") < (b.loggedAt ?? "") ? -1 : (a.loggedAt ?? "") > (b.loggedAt ?? "") ? 1 : 0;

export function sortFootage(cards, sort) {
  const compare = sort === "old" ? (a, b) => byDate(a, b) || byTitle(a, b)
    : sort === "title" ? (a, b) => byTitle(a, b) || -byDate(a, b)
      : (a, b) => -byDate(a, b) || byTitle(a, b);
  return [...cards].sort(compare);
}

const plural = (count, one, many) => count + " " + (count === 1 ? one : many);

// fpSummary and r30Vals' count line, from what is listed and what is shown.
export function countLine(filters, footage, quotes) {
  return formatCountLine(filters, footage, quotes,
    footage.filter(card => footageShown(card, filters)).length,
    filters.kind === "footage" ? 0 : quotes.filter(quote => quoteShown(quote, filters)).length);
}

function formatCountLine(filters, footage, quotes, shownClips, shownQuotes, used = { footage, quotes }) {
  const clipLine = (shownClips === footage.length ? footage.length + " clips" : shownClips + " of " + footage.length + " clips") +
    " · " + used.footage.filter(card => card.scriptCount > 0).length + " used in the script. Click a clip to preview it.";
  if (filters.kind === "footage") return clipLine;
  const usedQuotes = used.quotes.filter(quote => quote.useCount > 0).length;
  const quoteLine = plural(shownQuotes, "quote", "quotes") + (usedQuotes ? " · " + usedQuotes + " used" : "");
  if (filters.kind === "quotes") {
    return quoteLine + ". Drag a quote to a sentence boundary or the line between rows to insert it, or onto selected words to attach it.";
  }
  return quoteLine + " · " + clipLine;
}

// One pass over what is listed. quotes is null while the quote catalog is not
// (yet) readable: the count then never claims a number of quotes.
// r36 counts every used item; r3's Library (`imports`) counts only the listed ones.
export function planLibrary(filters, footage, quotes, { imports = false } = {}) {
  const clips = sortFootage(footage, filters.sort);
  const shownClips = clips.filter(card => footageShown(card, filters));
  const shownQuotes = (quotes ?? []).filter(quote => quoteShown(quote, filters));
  const used = imports ? { footage: shownClips, quotes: shownQuotes } : undefined;
  return {
    footageOrder: clips.map(card => card.id),
    footageShown: new Set(shownClips.map(card => card.id)),
    quotesShown: new Set(shownQuotes.map(quote => quote.id)),
    quotesListOn: filters.kind !== "footage" && shownQuotes.length > 0,
    count: quotes ? formatCountLine(filters, footage, quotes, shownClips.length, shownQuotes.length, used)
      : filters.kind === "quotes" ? "Quotes unavailable"
        : formatCountLine({ ...filters, kind: "footage" }, footage, [], shownClips.length, 0, used),
  };
}

// fpNone: the Library has items but nothing passes the filters.
export function noneText(filters) {
  const query = String(filters.query ?? "").trim();
  return query ? "Nothing in the Library matches “" + query + "”. Search looks at clip titles and transcripts, quote text, speakers and source titles."
    : "Nothing matches these filters.";
}

// Only show a no-match state for a known catalog scope. A failed/pending
// read is not evidence of no results, nor is a wholly empty Library.
export function noMatch(filters, plan, footage, quotes) {
  if (plan.footageShown.size || plan.quotesShown.size) return false;
  if (filters.kind !== "quotes" && footage === null) return false;
  if (filters.kind !== "footage" && quotes === null) return false;
  return Boolean(footage?.length || quotes?.length);
}

// r30 clears search and usage, keeping Show and the stored sort. If Show
// itself excludes every item, return to All so Clear can restore the list.
export function clearMatchFilters(filters, footage, quotes) {
  const emptyKind = (filters.kind === "footage" && footage?.length === 0) ||
    (filters.kind === "quotes" && quotes?.length === 0);
  return { query: "", use: "all", logger: "", label: "", from: "", kind: emptyKind ? "all" : filters.kind };
}

// Roving radio keys (q30KindKey, fpUseKey).
export function radioKey(values, current, key) {
  const index = values.indexOf(current), count = values.length;
  if (key === "ArrowRight" || key === "ArrowDown") return values[(index + 1) % count];
  if (key === "ArrowLeft" || key === "ArrowUp") return values[(index + count - 1) % count];
  if (key === "Home") return values[0];
  if (key === "End") return values[count - 1];
  return null;
}
