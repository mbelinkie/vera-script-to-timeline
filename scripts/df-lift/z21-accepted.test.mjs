// #1657: Producer approved only saved whitespace and estimated-start/inert
// brackets (#1591; proposal #1142). Latest successful main CI confirms
// the exact compact size for default and thumbs-off; text-small now differs.
// Final phase must independently prove every lock on the candidate.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareRgba, exceptionsFor, loadFidelityInputs } from "../visual-fidelity.mjs";

const prefix = "s03.dfz-z21-prose.";
const states = ["default", "role-viewer", "text-small", "thumbs-off"];
const compactAllowed = ["default", "thumbs-off"];
const inputs = await loadFidelityInputs();

test("Z21 prose remains pending until exact evidence supports each lock", () => {
  const regions = inputs.regions.regions.filter(region => region.id.startsWith(prefix));
  assert.deepEqual(regions.map(region => region.id).sort(), states.map(state => prefix + state).sort());
  for (const region of regions) {
    assert.equal(region.status, "pending", region.id);
    assert.deepEqual(region.viewports, ["1280x800", "1024x768"]);
    assert.equal(region.design.selector, '[data-occ][data-logical="nrq30"] [data-prose]');
    assert.equal(region.app.selector, '#next-narration [data-prose="6935a008-6127-5892-81f6-f49e614efb86"]');
  }
});


const APPROVAL = "https://github.com/mbelinkie/vera-script-to-timeline/issues/1143#issuecomment-7573106879";
const SIZE = { design: [387, 183], app: [387, 209] };
test("Z21 permits only the two measured exact compact geometry pairs, with no mask or structure ignore", () => {
  const entries = inputs.exceptions.exceptions.filter(exception =>
    exception.region.startsWith(prefix) || exception.id.startsWith("z21-"));
  assert.deepEqual(entries.map(entry => entry.id).sort(),
    compactAllowed.map(state => "z21-prose-bracket-wrap-size-" + state + "-1024").sort());
  for (const state of compactAllowed) {
    const region = prefix + state;
    const id = "z21-prose-bracket-wrap-size-" + state + "-1024";
    const entry = entries.find(item => item.id === id);
    assert.deepEqual(Object.keys(entry).sort(), ["approval", "difference", "id", "reason", "region", "size", "viewport"]);
    assert.equal(entry.region, region);
    assert.equal(entry.viewport, "1024x768");
    assert.deepEqual(entry.approval, { by: "Producer", link: APPROVAL });
    assert.match(entry.reason, /#1591 and #1657/);
    assert.match(entry.reason, /#1142 comment 7708694382/);
    assert.deepEqual(entry.size, SIZE);
    assert.deepEqual(exceptionsFor(inputs.exceptions, region, "1024x768"),
      { rectangles: [], ignoreProperties: [], sizes: [SIZE], ids: [id], limits: [] });
    assert.deepEqual(exceptionsFor(inputs.exceptions, region, "1280x800"),
      { rectangles: [], ignoreProperties: [], sizes: [], ids: [], limits: [] });
  }
  for (const state of ["text-small", "role-viewer"]) {
    for (const viewport of ["1280x800", "1024x768"]) {
      assert.deepEqual(exceptionsFor(inputs.exceptions, prefix + state, viewport),
        { rectangles: [], ignoreProperties: [], sizes: [], ids: [], limits: [] });
    }
  }
});

test("the compact size allowance is directional and does not mask the extra line or changed pixels", () => {
  const selected = exceptionsFor(inputs.exceptions, prefix + "default", "1024x768");
  const flat = (width, height) => ({ width, height, data: new Uint8Array(width * height * 4).fill(255) });
  const design = flat(387, 183), app = flat(387, 209);
  const comparison = compareRgba(design, app, selected);
  assert.equal(comparison.geometryMatch, true);
  assert.equal(comparison.changedPixels, 387 * 26);
  assert.equal(comparison.pixelIdentical, false);
  assert.equal(compareRgba(app, design, selected).geometryMatch, false);
  assert.equal(compareRgba(design, flat(387, 210), selected).geometryMatch, false);
  assert.equal(compareRgba(flat(388, 183), flat(388, 209), selected).geometryMatch, false);
  app.data[0] = 0;
  assert.equal(compareRgba(design, app, selected).changedPixels, 387 * 26 + 1);
});
