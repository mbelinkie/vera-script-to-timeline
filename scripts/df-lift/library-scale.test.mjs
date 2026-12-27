import assert from "node:assert/strict";
import { test } from "node:test";
import { initialFilters, planLibrary, sortFootage } from "../../packages/project-service-host/browser/next/z40-library-filter.js";
import { expectedLibrary, libraryFixture, medianGap, percentiles, sizes } from "./library-scale-fixture.mjs";

for (const size of sizes) {
  test(`mixed ${size} catalog keeps exact identity, order and usage/count semantics`, () => {
    const fixture = libraryFixture(size);
    assert.equal(fixture.footage.length + fixture.quotes.length, size);
    assert.equal(new Set([...fixture.footage, ...fixture.quotes].map(c => c.id)).size, size);
    for (const kind of ["all", "footage", "quotes"]) {
      for (const sort of ["new", "old", "title"]) {
        for (const use of ["all", "used", "unused"]) {
          for (const query of ["", "HARBOR testimony", "Speaker 2", "never matching"]) {
            const filters = { kind, sort, use, query };
            const expected = expectedLibrary(fixture, filters);
            const actual = planLibrary(filters, fixture.footage, fixture.quotes);
            assert.deepEqual(actual.footageOrder, expected.order);
            assert.deepEqual([...actual.footageShown], expected.footage);
            assert.deepEqual([...actual.quotesShown], expected.quotes);
            assert.equal(actual.quotesListOn, expected.quotes.length > 0);
            assert.equal(actual.count, expected.count);
          }
        }
      }
    }
  });
  test(`mixed ${size} catalog evaluates each search field only once per plan`, () => {
    const { footage, quotes } = libraryFixture(size);
    let searches = 0;
    for (const [cards, field] of [[footage, "transcript"], [quotes, "text"]]) {
      for (const card of cards) {
        const value = card[field];
        Object.defineProperty(card, field, { get() { searches++; return value; } });
      }
    }
    planLibrary({ ...initialFilters(), query: "harbor testimony" }, footage, quotes);
    assert.equal(searches, size, "visibility and count must reuse the same matches");
  });
}

test("percentile measurements reject invalid or absent samples", () => {
  assert.deepEqual(percentiles([3, 1, 2, 10]), { count: 4, p50: 2, p95: 10, max: 10 });
  for (const samples of [[], [NaN], [-1], [Infinity]]) assert.throws(() => percentiles(samples));
});

test("the before/after range spans zero for equal samples and excludes it for a real gap", () => {
  const samples = Array.from({ length: 60 }, (_, i) => 20 + i % 7);
  const [low, high] = medianGap(samples, samples, 20);
  assert.ok(low <= 0 && high >= 0);
  const slower = medianGap(samples, samples.map(n => n + 30), 20);
  assert.ok(slower[0] > 0, "a slower version must show as slower");
});

test("reused title comparator preserves legacy locale ordering and identity ties", () => {
  const cards = ["Éclair", "eclair", "Zulu", "Ångström", "alpha", "Source 10", "Source 2", "Álpha"]
    .map((title, i) => ({ id: String(9 - i), title, loggedAt: null }));
  const expected = [...cards].sort((a, b) => a.title.localeCompare(b.title, "en", { sensitivity: "base" }) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const sort of ["new", "old", "title"]) assert.deepEqual(sortFootage(cards, sort), expected);
});
