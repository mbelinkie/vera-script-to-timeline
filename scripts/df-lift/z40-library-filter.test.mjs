import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clearMatchFilters, countLine, footageShown, initialFilters, matchesQuery, noMatch, noneText, planLibrary, quoteShown, radioKey, sortFootage, KINDS, USES, preferenceKey, displayPreferences, libraryFilterOptions, transcriptSnippet,
} from "../../packages/project-service-host/browser/next/z40-library-filter.js";

const clip = (id, title, transcript, loggedAt, scriptCount) => ({ id, title, transcript, loggedAt, scriptCount });
const quote = (id, text, speaker, citation, title, useCount) => ({ id, text, speaker, citation, title, useCount });
const footage = [
  clip("a", "Harbor mouth, tide running out", "Running out through the mouth", "2026-08-12T00:00:00.000Z", 2),
  clip("b", "Fog over the breakwater", "Fog rolls in", "2026-08-14T00:00:00.000Z", 0),
  clip("c", "Ferry lights at dusk", "The ferry turns", null, 1),
];
const quotes = [
  quote("q1", "The west gauge is reporting values that do not match the water.", "Harbour office", "Harbor Lights Gazette, 3 Sept. 2026", "West Gauge Readings", 1),
  quote("q2", "We rang the bell by hand.", "Ines Duarte · Keeper", "Interview, 2026", "Keeper interview", 0),
];
const filters = patch => ({ ...initialFilters(), ...patch });

test("defaults: All, no query, All usage, newest first; a stored sort is kept", () => {
  assert.deepEqual(initialFilters(), { kind: "all", query: "", use: "all", logger: "", label: "", from: "", sort: "new", short: false, thumb: 40 });
  assert.deepEqual(initialFilters({ sort: "title" }), { kind: "all", query: "", use: "all", logger: "", label: "", from: "", sort: "title", short: false, thumb: 40 });
  assert.equal(initialFilters({ sort: "sideways" }).sort, "new");
  assert.deepEqual([KINDS, USES], [["all", "footage", "quotes"], ["all", "unused", "used"]]);
});

test("search needs every word somewhere in the fields, case-insensitively", () => {
  assert.ok(matchesQuery(["Harbor mouth", "tide running"], ""));
  assert.ok(matchesQuery(["Harbor mouth", "tide running"], "  TIDE   harbor "));
  assert.ok(!matchesQuery(["Harbor mouth", "tide running"], "tide fog"));
  assert.ok(matchesQuery(["a", undefined, "b"], "b"));
});

test("Show, Usage and search pick footage and quotes as r30 does", () => {
  assert.deepEqual(footage.filter(c => footageShown(c, filters())).map(c => c.id), ["a", "b", "c"]);
  assert.deepEqual(footage.filter(c => footageShown(c, filters({ kind: "quotes" }))).map(c => c.id), []);
  assert.deepEqual(quotes.filter(q => quoteShown(q, filters({ kind: "footage" }))).map(q => q.id), []);
  assert.deepEqual(footage.filter(c => footageShown(c, filters({ use: "used" }))).map(c => c.id), ["a", "c"]);
  assert.deepEqual(footage.filter(c => footageShown(c, filters({ use: "unused" }))).map(c => c.id), ["b"]);
  assert.deepEqual(quotes.filter(q => quoteShown(q, filters({ use: "unused" }))).map(q => q.id), ["q2"]);
  // Footage: title and transcript. Quotes: text, speaker, citation and source title.
  assert.deepEqual(footage.filter(c => footageShown(c, filters({ query: "rolls" }))).map(c => c.id), ["b"]);
  assert.deepEqual(quotes.filter(q => quoteShown(q, filters({ query: "gazette" }))).map(q => q.id), ["q1"]);
  assert.deepEqual(quotes.filter(q => quoteShown(q, filters({ query: "duarte" }))).map(q => q.id), ["q2"]);
  assert.deepEqual(quotes.filter(q => quoteShown(q, filters({ query: "readings" }))).map(q => q.id), ["q1"]);
});

test("sort: newest or oldest logged first (title breaks ties), or title A–Z", () => {
  assert.deepEqual(sortFootage(footage, "new").map(c => c.id), ["b", "a", "c"]);
  assert.deepEqual(sortFootage(footage, "old").map(c => c.id), ["c", "a", "b"]);
  assert.deepEqual(sortFootage(footage, "title").map(c => c.id), ["c", "b", "a"]);
  const twins = [clip("y", "Same", "", "2026-01-01", 0), clip("x", "same", "", "2026-01-01", 0)];
  assert.deepEqual(sortFootage(twins, "new").map(c => c.id), ["x", "y"]);
  assert.deepEqual(footage.map(c => c.id), ["a", "b", "c"], "the input is not reordered");
});

test("count line: r30's wording for All, Footage and Quotes", () => {
  assert.equal(countLine(filters(), footage, quotes),
    "2 quotes · 1 used · 3 clips · 2 used in the script. Click a clip to preview it.");
  assert.equal(countLine(filters({ kind: "footage" }), footage, quotes),
    "3 clips · 2 used in the script. Click a clip to preview it.");
  assert.equal(countLine(filters({ kind: "quotes" }), footage, quotes),
    "2 quotes · 1 used. Drag a quote to a sentence boundary or the line between rows to insert it, or onto selected words to attach it.");
  assert.equal(countLine(filters({ use: "unused" }), footage, quotes),
    "1 quote · 1 used · 1 of 3 clips · 2 used in the script. Click a clip to preview it.");
  assert.equal(countLine(filters(), footage, []), "0 quotes · 3 clips · 2 used in the script. Click a clip to preview it.");
});

test("no-match text names the search, or the filters", () => {
  assert.equal(noneText(filters({ query: "  zebra " })),
    "Nothing in the Library matches “zebra”. Search looks at clip titles and transcripts, quote text, speakers and source titles.");
  assert.equal(noneText(filters({ use: "used" })), "Nothing matches these filters.");
});

test("radio keys wrap and jump like q30KindKey and fpUseKey", () => {
  assert.equal(radioKey(KINDS, "all", "ArrowRight"), "footage");
  assert.equal(radioKey(KINDS, "quotes", "ArrowDown"), "all");
  assert.equal(radioKey(KINDS, "all", "ArrowLeft"), "quotes");
  assert.equal(radioKey(USES, "used", "ArrowUp"), "unused");
  assert.equal(radioKey(USES, "unused", "Home"), "all");
  assert.equal(radioKey(USES, "all", "End"), "used");
  assert.equal(radioKey(USES, "all", "Enter"), null);
});

test("plan: order, shown cards, quote list visibility and count in one pass", () => {
  const plan = planLibrary(filters({ use: "used", sort: "title" }), footage, quotes);
  assert.deepEqual(plan.footageOrder, ["c", "b", "a"]);
  assert.deepEqual([...plan.footageShown], ["c", "a"]);
  assert.deepEqual([...plan.quotesShown], ["q1"]);
  assert.equal(plan.quotesListOn, true);
  assert.equal(plan.count, "1 quote · 1 used · 2 of 3 clips · 2 used in the script. Click a clip to preview it.");
  const onlyFootage = planLibrary(filters({ kind: "footage" }), footage, quotes);
  assert.equal(onlyFootage.quotesListOn, false);
  assert.deepEqual([...onlyFootage.quotesShown], []);
  assert.deepEqual([...planLibrary(filters({ kind: "quotes" }), footage, quotes).footageShown], []);
  assert.equal(planLibrary(filters({ query: "bell" }), footage, quotes).quotesListOn, true);
  assert.equal(planLibrary(filters({ query: "zebra" }), footage, quotes).quotesListOn, false);
});

test("plan: an unreadable quote catalog never yields a quote count", () => {
  assert.equal(planLibrary(filters(), footage, null).count, "3 clips · 2 used in the script. Click a clip to preview it.");
  assert.equal(planLibrary(filters({ kind: "quotes" }), footage, null).count, "Quotes unavailable");
  assert.equal(planLibrary(filters(), footage, null).quotesListOn, false);
});


test("unreadable quotes never fabricate results, even with filtered or empty footage", () => {
  for (const use of USES) {
    for (const sort of ["new", "old", "title"]) {
      for (const query of ["", "fog", "no matching data"]) {
        for (const cards of [footage, []]) {
          const patch = { use, sort, query };
          const all = planLibrary(filters(patch), cards, null);
          const onlyFootage = planLibrary(filters({ ...patch, kind: "footage" }), cards, null);
          const onlyQuotes = planLibrary(filters({ ...patch, kind: "quotes" }), cards, null);
          assert.deepEqual(all, onlyFootage);
          assert.equal(all.count, countLine(filters({ ...patch, kind: "footage" }), cards, []));
          assert.equal(onlyQuotes.count, "Quotes unavailable");
          for (const plan of [all, onlyFootage, onlyQuotes]) {
            assert.equal(plan.quotesListOn, false);
            assert.equal(plan.quotesShown.size, 0);
          }
          assert.equal(onlyQuotes.footageShown.size, 0);
          // An authorized, known-empty catalog is different from unreadable.
          assert.match(planLibrary(filters(patch), cards, []).count, /^0 quotes · /);
          assert.match(planLibrary(filters({ ...patch, kind: "quotes" }), cards, []).count, /^0 quotes\. /);
        }
      }
    }
  }
});

test("search and sort retain the oldest unique footage in a 502-card catalog", () => {
  const oldest = clip("oldest", "Archive source", "Unique oldest testimony", "2025-01-01", 0);
  const cards = [...Array.from({length: 501}, (_, i) => clip("new-" + i, "Recent source", "New transcript", "2026-01-01", 0)), oldest];
  const plan = planLibrary(filters({ query: "ARCHIVE testimony", kind: "footage" }), cards, quotes);
  assert.deepEqual([...plan.footageShown], ["oldest"]);
  assert.equal(plan.footageOrder.length, 502);
  assert.equal(plan.footageOrder.at(-1), "oldest");
  assert.match(plan.count, /^1 of 502 clips/u);
  assert.equal(planLibrary(filters({ sort: "old" }), cards, quotes).footageOrder[0], "oldest");
});


test("no matches require a settled catalog scope, distinguish empty and retain real matches", () => {
  const none = (patch, clips, qs) => {
    const f = filters(patch);
    return noMatch(f, planLibrary(f, clips ?? [], qs), clips, qs);
  };
  assert.equal(none({ query: "zzzz" }, footage, quotes), true);
  assert.equal(none({ query: "bell" }, footage, quotes), false);
  assert.equal(none({ kind: "quotes", use: "used" }, footage, [quotes[1]]), true);
  assert.equal(none({ kind: "quotes" }, footage, []), true);
  assert.equal(none({ query: "zzzz" }, [], []), false);
  assert.equal(none({ query: "zzzz" }, footage, null), false);
  assert.equal(none({ query: "zzzz" }, null, quotes), false);
  assert.equal(none({ kind: "quotes", query: "zzzz" }, footage, null), false);
  assert.equal(none({ kind: "footage", query: "zzzz" }, footage, null), true);
  assert.equal(none({ kind: "quotes", query: "zzzz" }, null, quotes), true);
});

test("clear resets the search and usage, preserves sort and viable Show, and recovers an empty Show kind", () => {
  const f = filters({ kind: "quotes", query: "zzzz", use: "used", sort: "old" });
  assert.deepEqual({ ...f, ...clearMatchFilters(f, footage, quotes) }, filters({ kind: "quotes", sort: "old" }));
  assert.deepEqual({ ...f, ...clearMatchFilters(f, footage, []) }, filters({ sort: "old" }));
  const g = filters({ kind: "footage", sort: "title" });
  assert.deepEqual({ ...g, ...clearMatchFilters(g, [], quotes) }, filters({ sort: "title" }));
});

test("r3 From filter lists stored origin names and separates native from imported items", async () => {
  const { importOrigins } = await import("../../packages/project-service-host/browser/next/z40-library-filter.js");
  const mark = { originProjectId: "origin", originProjectName: "Stored project" };
  const native = { ...footage[0], loggerId: "ada", loggerName: "Ada", labels: ["Tide"] };
  const imported = { ...footage[1], importMark: mark, labels: ["Fog"] };
  const importedQuote = { ...quotes[0], importMark: mark, loggerId: "ada", loggerName: "Ada" };
  const inventory = [native, imported], qs = [importedQuote, quotes[1]];
  assert.deepEqual(importOrigins([...inventory, ...qs]), [["origin", "From: Stored project"]]);
  assert.deepEqual(importOrigins([native]), []);
  const used = [{ ...native, scriptCount: 1 }, { ...imported, scriptCount: 0 }], unused = [{ ...importedQuote, useCount: 0 }];
  assert.match(planLibrary(filters({ from: "origin" }), used, unused, { imports: true }).count, /^1 quote · 1 of 2 clips · 0 used in the script/);
  assert.match(planLibrary(filters({ from: "" }), used, unused, { imports: true }).count, /1 used in the script/);
  let plan = planLibrary(filters({ from: "origin" }), inventory, qs);
  assert.deepEqual([...plan.footageShown], [imported.id]);
  assert.deepEqual([...plan.quotesShown], [importedQuote.id]);
  plan = planLibrary(filters({ from: "this", logger: "ada", label: "Tide" }), inventory, qs);
  assert.deepEqual([...plan.footageShown], [native.id]);
  assert.equal(plan.quotesShown.size, 0);
  assert.deepEqual(clearMatchFilters(filters({ logger: "ada", label: "Tide", from: "origin" }), inventory, qs),
    { query: "", use: "all", kind: "all", logger: "", label: "", from: "" });
});

test("real metadata filters combine by ID and label across authorized cards, not display name", () => {
  const clips = [{ ...footage[0], loggerId: "a", loggerName: "Same", labels: ["Harbor"] },
    { ...footage[1], loggerId: "b", loggerName: "Same", labels: ["Fog"] }];
  const q = [{ ...quotes[0], loggerId: "a", loggerName: "Same", labels: ["Harbor"] },
    { ...quotes[1], loggerId: "unknown", loggerName: null, labels: [] }];
  assert.deepEqual(libraryFilterOptions([...clips, ...q]), { logger: [["a", "Same"], ["b", "Same"]],
    label: [["Fog", "Fog"], ["Harbor", "Harbor"]] });
  const plan = planLibrary(filters({ logger: "a", label: "Harbor", use: "used" }), clips, q);
  assert.deepEqual([...plan.footageShown], ["a"]);
  assert.deepEqual([...plan.quotesShown], ["q1"]);
  assert.equal(footageShown(clips[1], filters({ logger: "a" })), false);
  assert.equal(quoteShown(q[1], filters({ label: "Harbor" })), false);
  assert.deepEqual(clearMatchFilters(filters({ logger: "a", label: "Harbor" }), clips, q),
    { query: "", use: "all", logger: "", label: "", from: "", kind: "all" });
});

test("presentation preferences are actor-scoped, validated and do not save filters", () => {
  assert.notEqual(preferenceKey("actor-A"), preferenceKey("actor-B"));
  assert.equal(preferenceKey(undefined), null);
  assert.deepEqual(displayPreferences(filters({ short: true, thumb: 0, sort: "old", logger: "a", query: "secret" })),
    { short: true, thumb: 0, sort: "old" });
  assert.equal(initialFilters({ short: "true", thumb: 103 }).short, false);
  assert.equal(initialFilters({ thumb: 103 }).thumb, 40);
  assert.equal(initialFilters({ short: true, thumb: 0 }).thumb, 0);
  const full = "first words ".repeat(20) + "unique needle " + "remaining words ".repeat(20);
  const snippet = transcriptSnippet(full, "needle", 40);
  assert.ok(snippet.includes("needle") && snippet.startsWith("…") && snippet.endsWith("…"));
  assert.ok(transcriptSnippet(full, "", 80).length > transcriptSnippet(full, "", 40).length);
  assert.equal(footageShown({ ...footage[0], transcript: full }, filters({ short: true, query: "needle" })), true);
});
