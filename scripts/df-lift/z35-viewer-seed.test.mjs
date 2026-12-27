import assert from "node:assert/strict";
import { test } from "node:test";
import { assertViewerInventory, assertInertSnapshot, expectedViewerRows } from "./96-z35-viewer.seed-check.mjs";
import { cases } from "./z35-test-fixtures.mjs";

test("Viewer inventory binds saved eligible rows, compact appearances, static framing and both viewports", () => {
  const document = cases().tight;
  const row = document.activeDraft.blocks[0];
  const saved = { document };
  const expected = expectedViewerRows(saved);
  const target = expected.find(item => item.id === row.id);
  assert.equal(target.chips.length, 1);
  assert.equal(target.chips[0].framing, "tight");
  for (const viewport of ["1280x800", "1024x768"]) {
    const rows = expected.map(item => ({
      id: item.id,
      zones: [{ id: item.id, bound: item.id, template: "z35-addzone-viewer", variant: viewport, last: true, visible: true }],
      chips: item.chips.map(chip => ({ ...chip, row: item.id, template: "z35-return-viewer", variant: viewport, visible: true,
        pill: chip.kind === "on_camera" ? "Framing:" + (chip.framing === "tight" ? "Tight" : "Wide") : null })),
    }));
    const count = expected.reduce((n, item) => n + 1 + item.chips.length, 0);
    const verify = (actual = rows, total = count, forbidden = 0) =>
      assertViewerInventory(actual, expected, viewport, total, forbidden);
    verify();
    assert.throws(() => verify(rows, count, 1), /no control/);
    assert.throws(() => verify([], 0), /eligible rows/);
    assert.throws(() => verify(rows, count + 1));
    for (const mutate of [
      data => { data[0].zones = []; },
      data => { data[0].zones[0].template = "z35-addzone-default"; },
      data => { data[0].zones[0].visible = false; },
      data => { data[0].zones[0].variant = "wrong"; },
      data => { data[0].chips = []; },
      data => { data[0].chips[0].pill = "Framing:Wide"; },
      data => { data[0].chips[0].template = "z35-return-default"; },
    ]) {
      const data = structuredClone(rows);
      mutate(data);
      assert.throws(() => verify(data));
    }
  }
});

test("inertness rejects ordinary and frame requests, transient navigation, menu and URL changes independently", () => {
  const before = { url: "http://fixture/next/?project=1", requests: 5, frames: 2, navigations: 0, menus: 0 };
  assertInertSnapshot(before, { ...before });
  for (const [key, value] of Object.entries({ url: before.url + "#changed", requests: 6, frames: 3, navigations: 1, menus: 1 })) {
    assert.throws(() => assertInertSnapshot(before, { ...before, [key]: value }), /must not request, navigate or open a menu/);
  }
});
