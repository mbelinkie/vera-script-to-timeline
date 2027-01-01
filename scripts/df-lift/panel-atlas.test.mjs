import assert from "node:assert/strict";
import { test } from "node:test";
import { assertPanelComposition } from "./panel-atlas.mjs";

const sample = () => ({
  viewport: { width: 1024, height: 768 },
  panel: { left: 704, right: 1024, top: 100, bottom: 738, width: 320, height: 638, scrollWidth: 320, clientWidth: 320 },
  content: [{ left: 710, right: 1018, width: 308, height: 80 }],
  expectedCount: 1, actualCount: 1,
});
test("panel atlas permits vertical scrolling but rejects horizontal escape, overflow and count drift", () => {
  assert.doesNotThrow(() => assertPanelComposition(sample(), "fixture"));
  const escaped = sample(); escaped.panel.right += 12;
  assert.throws(() => assertPanelComposition(escaped, "fixture"), /panel escapes viewport/u);
  const overflow = sample(); overflow.panel.scrollWidth += 12;
  assert.throws(() => assertPanelComposition(overflow, "fixture"), /horizontal panel overflow/u);
  const item = sample(); item.content[0].right += 12;
  assert.throws(() => assertPanelComposition(item, "fixture"), /item escapes panel/u);
  const missing = sample(); missing.actualCount = 0;
  assert.throws(() => assertPanelComposition(missing, "fixture"), /item count/u);
});

test("a tall inner body is accepted only within a contained shell with reachable scrolling", () => {
  const tall = sample();
  tall.scrollContainer = { ...tall.panel, scrollHeight: 760, clientHeight: 638, overflowY: "auto", scrollTop: 0 };
  tall.panel.bottom += 100;
  tall.panel.height += 100;
  tall.scrollReach = { top: 100, bottom: 716 };
  assert.doesNotThrow(() => assertPanelComposition(tall, "scrollable"));
  assert.throws(() => assertPanelComposition({ ...tall, scrollReach: { top: 100, bottom: 780 } }, "clipped"), /not reachable/u);
  assert.throws(() => assertPanelComposition({ ...tall, scrollContainer: { ...tall.scrollContainer, overflowY: "hidden" } }, "hidden"), /not reachable/u);
  assert.throws(() => assertPanelComposition({ ...tall, scrollContainer: { ...tall.scrollContainer, right: 1036 } }, "escaped"), /escapes viewport/u);
});

import { atlasDocument } from "./panel-atlas-fixture.mjs";
import { projectZ44 } from "../../packages/project-service-host/browser/next/z44-stash-model.js";
import { projectZ68 } from "../../packages/project-service-host/browser/next/z68-extras-model.js";
import { assertSeedOwners, loadSeedChecks } from "./seed-dispatch.mjs";

test("private stress fixture has independent saved counts, valid token offsets and long text", () => {
  const doc = atlasDocument(), another = atlasDocument();
  assert.notEqual(doc.projectId, another.projectId);
  const stash = projectZ44(doc), extras = projectZ68(doc);
  assert.equal(stash.count, 3);
  assert.equal(extras.extras.length, 2);
  assert.deepEqual(extras.counts, { notes: 1, script: 2, all: 3 });
  assert.ok(doc.stash[0].rows[0].text.length > 150);
  for (const row of doc.stash.flatMap(bundle => bundle.rows)) {
    for (const token of row.tokens) assert.equal(row.text.slice(token.startOffset, token.endOffset), token.value);
  }
});
test("panel atlas is an independent seed supplement, not an unowned region", async () => {
  const seed = "99-panel-atlas.seed-check.mjs", owner = "98-z44-stash.seed-check.mjs", region = "98-z44-stash.region.js";
  const unavailable = "99-unavailable-controls.seed-check.mjs";
  assertSeedOwners([seed, unavailable, owner], [region]);
  assert.throws(() => assertSeedOwners([unavailable, owner], [region]), /Supplemental seed check and primary owner must coexist: 99-panel-atlas/u);
  assert.throws(() => assertSeedOwners([seed, owner], [region]), /Supplemental seed check and primary owner must coexist: 99-unavailable-controls/u);
  assert.throws(() => assertSeedOwners([seed, unavailable, "10-first.seed-check.mjs"], ["10-first.region.js"]), /Supplemental seed check and primary owner must coexist: 99-panel-atlas/u);
  const selected = await loadSeedChecks(new URL(".", import.meta.url),
    new URL("../../packages/project-service-host/browser/next/", import.meta.url), { only: ["panel-atlas"] });
  assert.deepEqual(selected.map(check => check.id), ["panel-atlas"]);
  assert.equal(typeof selected[0].afterStates, "function");
  assert.equal(typeof selected[0].empty, "function");
});
