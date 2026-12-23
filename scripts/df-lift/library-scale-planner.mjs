import { performance } from "node:perf_hooks";
import assert from "node:assert/strict";
import { planLibrary } from "../../packages/project-service-host/browser/next/z40-library-filter.js";
import { expectedLibrary, libraryFixture, percentiles, sizes } from "./library-scale-fixture.mjs";

for (const size of sizes) {
  const fixture = libraryFixture(size);
  const cases = [
    { kind: "all", use: "all", query: "", sort: "new" },
    { kind: "all", use: "used", query: "Harbor testimony", sort: "new" },
    { kind: "all", use: "all", query: "", sort: "title" },
    { kind: "quotes", use: "unused", query: "speaker 2", sort: "old" },
  ];
  for (const filters of cases) {
    const expected = expectedLibrary(fixture, filters), samples = [];
    for (let i = 0; i < 25; i++) {
      const start = performance.now();
      const plan = planLibrary(filters, fixture.footage, fixture.quotes);
      const elapsed = performance.now() - start;
      assert.deepEqual([plan.footageOrder, [...plan.footageShown], [...plan.quotesShown], plan.count],
        [expected.order, expected.footage, expected.quotes, expected.count]);
      if (i >= 5) samples.push(elapsed);
    }
    console.log(JSON.stringify({ size, filters, ms: percentiles(samples) }));
  }
}
