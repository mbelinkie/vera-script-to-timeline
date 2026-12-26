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

test("all unavailable menu choices carry distinct explicit identities across menu families", () => {
  const menus = [
    cardMenu({kind:"clip", words:true, placement:"placed"}),
    typeMenu({kind:"still", placement:"placed"}),
    addMenu({wordless:false}),
    selectionMenu({text:"hello"}, "Alt+F"),
  ];
  const ids = new Set();
  for (const menu of menus) for (const item of menu.items) {
    if (item.action) assert.equal(item.unavailable, undefined);
    else {
      assert.ok(item.unavailable?.id, item.label);
      assert.ok(!ids.has(item.unavailable.id), item.unavailable.id);
      ids.add(item.unavailable.id);
    }
  }
});

test("card and change-menu contextual identities correspond to actual model restrictions", () => {
  const get = (menu, label) => {
    const item = menu.items.find(choice => choice.label === label);
    assert.ok(item, label);
    return item;
  };
  const expectCondition = (menu, label, id) => {
    const item = get(menu, label);
    assert.equal(item.action, null);
    assert.deepEqual(item.unavailable, { kind: "condition", id });
  };
  const open = { kind: "clip", words: true, placement: "placed", pinned: false, reselect: true, trim: true };
  for (const [label, action] of [["Reselect range", "reselect"], ["Trim", "trim"], ["Change type…", "type"], ["Delete", "delete"]]) {
    assert.equal(get(cardMenu(open), label).action, action);
    assert.equal(get(cardMenu(open), label).unavailable, undefined);
  }
  expectCondition(cardMenu({ ...open, reselect: false }), "Reselect range", "script.menu.card.reselect.no-controller");
  expectCondition(cardMenu({ ...open, trim: false }), "Trim", "script.menu.card.trim.no-selector");
  expectCondition(cardMenu({ ...open, pinned: true }), "Change type…", "script.menu.card.change.restricted");
  expectCondition(cardMenu({ ...open, kind: "oc" }), "Delete", "script.menu.card.delete.restricted");
  for (const [label, type] of [["Still Image", "still"], ["Onscreen Placeholder", "placeholder"], ["Need to Find", "needfind"], ["Visual Undefined", "undefined"]]) {
    assert.equal(get(typeMenu(open), label).action, "change:" + type);
    expectCondition(typeMenu({ ...open, pinned: true }), label, "script.menu.change.restricted");
  }
  expectCondition(typeMenu({ ...open, placement: "waiting" }), "Visual Undefined", "script.menu.change.restricted");
  assert.equal(get(typeMenu(open), "Graphic").unavailable.kind, "debt");
  assert.equal(get(cardMenu({ ...open, placement: "standalone" }), "Change type…").unavailable.kind, "debt");
});

test("merged Web Capture actions no longer masquerade as unavailable debt", () => {
  const choice = (menu) => menu.items.find(item => item.label === "Web Capture");
  const open = { kind: "still", placement: "placed", pinned: false };
  for (const item of [choice(typeMenu(open)), choice(typeMenu({ ...open, placement: "waiting" })),
    choice(addMenu({ wordless: true })), choice(selectionMenu({ text: "hello" }, "Alt+F"))]) {
    assert.ok(item?.action);
    assert.equal(item.unavailable, undefined);
  }
  assert.deepEqual(choice(typeMenu({ ...open, pinned: true })).unavailable,
    { kind: "condition", id: "script.menu.change.restricted" });
  assert.deepEqual(choice(addMenu({ wordless: false })).unavailable,
    { kind: "debt", id: "script.menu.add.capture" });
});
