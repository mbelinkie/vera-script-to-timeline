import assert from "node:assert/strict";
import test from "node:test";
import { debt, condition, markUnavailable, identifyUnavailable, controlDescriptor } from "../../packages/project-service-host/browser/next/unavailable-control.js";
import { cardMenu, typeMenu, addMenu, selectionMenu } from "../../packages/project-service-host/browser/next/z51-visual-menus.js";

const element = () => ({
  attrs: new Map(),
  setAttribute(name, value) { this.attrs.set(name, value); },
  hasAttribute(name) { return this.attrs.has(name); },
});

test("stable debt identity preserves legacy marker and conditional identity stays distinct", () => {
  const button = element();
  markUnavailable(button, "data-z51-unwired", debt("script.menu.card.rename"));
  assert.deepEqual([...button.attrs], [["data-unavailable-control", "script.menu.card.rename"], ["data-z51-unwired", ""]]);
  const other = element();
  markUnavailable(other, "data-authoring-unavailable", condition("header.authoring.rollout"), "1");
  assert.deepEqual([...other.attrs], [["data-unavailable-condition", "header.authoring.rollout"], ["data-authoring-unavailable", "1"]]);
  assert.throws(() => debt("unscoped"), /Invalid unavailable control id/);
  assert.throws(() => identifyUnavailable(other, undefined), /Missing or invalid/);
});

test("finite semantic marker matching rejects unrecognized and ambiguous controls", () => {
  const button = element();
  const descriptors = { "data-vmore": debt("script.card.menu"), "data-holdin": debt("script.card.hold-duration") };
  assert.throws(() => controlDescriptor(button, descriptors), /exactly one/);
  button.setAttribute("data-vmore", "saved-row-id");
  assert.equal(controlDescriptor(button, descriptors).id, "script.card.menu");
  button.setAttribute("data-vmore", "another-row-id");
  assert.equal(controlDescriptor(button, descriptors).id, "script.card.menu");
  button.setAttribute("data-holdin", "1");
  assert.throws(() => controlDescriptor(button, descriptors), /exactly one/);
});

test("script menus offer only actions that work, or say why not, so none needs an unavailable identity", () => {
  const menus = [
    ...[{}, {pinned:true}, {words:true}, {placement:"standalone"}, {placement:"waiting"}, {cutaway:true}].flatMap(state =>
      ["clip", "still", "oc", "graphic", "capture", "undefined"].flatMap(kind => {
        const visual = {kind, placement:"placed", pinned:false, ...state};
        return [cardMenu(visual), typeMenu(visual)];
      })),
    addMenu({wordless:false}), addMenu({wordless:true}), selectionMenu({text:"hello"}, "Alt+F"),
  ];
  for (const menu of menus) for (const item of menu.items) assert.ok(item.action, menu.label + ": " + item.label);
  const refused = cardMenu({kind:"capture", placement:"placed", stashRefused:true}).items.find(item => item.label === "Stash");
  assert.equal(refused.action, null);
  assert.match(refused.meta, /Stash the whole row/);
});
