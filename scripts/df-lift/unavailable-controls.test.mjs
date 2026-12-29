import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { scanUnavailableSource, compareUnavailableSources, assertUnavailableSources } from "./unavailable-controls.mjs";

const file = "a.js";
const valid = 'function render(button) { markUnavailable(button, "data-z99-unwired", debt("script.test")); }';
const row = {id:"script.test", sites:["a.js#render"], issue:"https://github.com/mbelinkie/vera-script-to-timeline/issues/123"};
const compare = (source, controls=[row], conditions=new Map()) => compareUnavailableSources(controls, scanUnavailableSource({[file]:source}), conditions);

test("independent source scan matches exact debt IDs and sites", () => {
  assert.deepEqual(compare(valid), []);
  assert.match(compare(valid, []).join("\n"), /script.test: missing owner/);
  assert.match(compare(valid, [{...row, sites:["a.js#other"]}]).join("\n"), /missing owner site.*a.js#render/);
  assert.match(compare(valid, [{...row, sites:["a.js#render","a.js#other"]}]).join("\n"), /stale owner site.*a.js#other/);
  assert.match(compare("").join("\n"), /stale owner row/);
});
test("unknown raw marker, attribute binding, dataset and literal title fail", () => {
  const fixtures = [
    'button.setAttribute("data-z99-unwired", "");',
    'button.toggleAttribute("data-next-unwired", true);',
    'button.setAttributeNS(null, "data-ps-na", "");',
    'const attrs = { "0:data-authoring-unavailable": "1" };',
    'button.dataset.z99Unwired = "";',
    'button.dataset["z99Unwired"] = "";',
    'button["setAttribute"]("data-z99-unwired", "");',
    'button.title = "Not available yet";',
    'markUnavailable(button, "data-z99-unwired", undefined);',
    'markUnavailable(button, "data-z99-unwired", debt("unscoped"));',
  ];
  for (const fixture of fixtures) assert.ok(compare(valid + "\n" + fixture).length, fixture);
  assert.deepEqual(compare(valid + '\nbutton.removeAttribute("data-z99-unwired");\nbutton.matches("[data-z99-unwired]");'), []);
});
test("a settings control without an identity and an unknown conditional exception fail", () => {
  for (const file of ["project-settings-sections.js", "catalog-anything.js"]) {
    const scan = scanUnavailableSource({[file]: 'function general(h) { return unwired(h("button")); }'});
    assert.match(scan.problems.join("\n"), /settings control needs an explicit unavailable identity/);
  }
  assert.match(compare(valid + '\nfunction menu() { markUnavailable(button,"data-next-unwired", condition("script.fake")); }').join("\n"), /unknown contextual exception/);
  const conditions = new Map([["script.fake",new Set(["a.js#menu"])]]);
  assert.deepEqual(compare(valid + '\nfunction menu() { markUnavailable(button,"data-next-unwired", condition("script.fake")); }', [row], conditions), []);
  assert.match(compare(valid,[row],conditions).join("\n"), /stale condition exception/);
});
test("computed marker writes and unavailable wording cannot hide from the source scan", () => {
  const fixtures = [
    'button.setAttribute("data-z" + 99 + "-unwired", "");',
    'button.setAttribute(`data-z${region}-unwired`, "");',
    'const marker = "data-z99-unwired"; button.setAttribute(marker, "");',
    'button.setAttributeNS(null, `data-next-${"unwired"}`, "");',
    'button["set" + "Attribute"]("data-z99-unwired", "");',
    'button.dataset["z" + 99 + "Unwired"] = "";',
    'const attrs = { [`data-${region}-unwired`]: "" };',
    'button.title = "Not " + "available yet";',
    'button.title = `Not ${"available"} yet`;',
  ];
  for (const fixture of fixtures) assert.ok(compare(valid + "\n" + fixture).length, fixture);
  assert.deepEqual(compare(valid + '\nconst marker = "data-z99-unwired"; button.removeAttribute(marker); button.matches(`[${marker}]`);'), []);
});
test("actual rebuilt editor source has no unowned or stale controls", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../design/fidelity/composition.json", import.meta.url),"utf8"));
  assertUnavailableSources(manifest);
});
