import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { EV24_TABLE_DEFAULTS, EV24_TABLE_LIMITS, EV24_TABLE_SETTING_HASH } from "../../packages/contracts/src/ev24-table.ts";
import { tableDocument, fixtureRow, states, tableData, title, range, provisionNew, provisionSaved, provisionUnticked, provisionPlaced } from "./z73-table-fixture.mjs";
import { stateHook } from "./z73-table.measure-state.mjs";
import { rangeTokens, tableCheck } from "../../packages/project-service-host/browser/next/z73-table-model.js";

const schema = {
  revision: EV24_TABLE_SETTING_HASH, defaults: EV24_TABLE_DEFAULTS,
  limits: Object.fromEntries(Object.entries(EV24_TABLE_LIMITS).map(([name, limit]) => [name, {
    minColumns: limit.minColumns, maxColumns: limit.maxColumns, maxRows: limit.maxBodyRows,
  }])),
};

test("capture fixtures have independent project identity and a real pinned Table range", () => {
  const empty = tableDocument(schema);
  const saved = tableDocument(schema, "saved");
  const unticked = tableDocument(schema, "unticked");
  assert.equal(new Set([empty.projectId, saved.projectId, unticked.projectId]).size, 3);
  assert.deepEqual(fixtureRow(empty).overlayEvents, []);
  for (const [doc, rows] of [[saved, [2, 5]], [unticked, []]]) {
    const row = fixtureRow(doc);
    assert.equal(row.overlayEvents.length, 1);
    const event = row.overlayEvents[0];
    assert.equal(event.table.templateRevision, schema.revision);
    const values = event.table.values;
    assert.equal(values.title, title);
    assert.deepEqual(values.tableData, tableData);
    assert.deepEqual(values.highlightRows, rows);
    assert.equal(values.highlightWord.quotedWord, "public");
    assert.equal(rangeTokens(row, event.timing).map(word => word.value).join(" "), range);
    assert.equal(row.tokens.find(word => word.id === values.highlightWord.tokenId).value, "public");
    assert.equal(tableCheck(values, schema).ok, true);
  }
});

test("all nine approved overview states have pending real-app plans and separate saved fixture families", async () => {
  const { regions } = JSON.parse(await readFile(new URL("../../design/fidelity/regions.json", import.meta.url)));
  const actual = regions.filter(region => stateHook.matches(region));
  assert.deepEqual(actual.map(region => region.id.slice("table-card.r3.".length)), states);
  for (const region of actual) {
    assert.equal(region.status, "pending");
    assert.equal(region.app.state, "next-project");
    assert.deepEqual(region.viewports, ["1280x800", "1024x768"]);
    const state = region.id.slice("table-card.r3.".length);
    const plan = stateHook.plan(region);
    assert.equal(plan.provisionFixture, state === "unticked" ? provisionUnticked :
      ["main", "paste", "groups", "refuse"].includes(state) ? provisionNew : state === "saved" ? provisionPlaced : provisionSaved);
    assert.equal(typeof plan.setup, "function");
    assert.equal(typeof plan.verify, "function");
  }
  assert.equal(stateHook.plan({ id: "table-card.r3.nonexistent" }), null);
});
