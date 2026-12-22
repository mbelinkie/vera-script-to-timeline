import assert from "node:assert/strict";
import { test } from "node:test";
import { assertFocusRoute, assertNamedFocus } from "./z81-focus-order.mjs";

// Model only the Playwright seam, not the browser's accessibility tree. The
// native seeded browser check remains the authority for actual focus order.
function harness(change = {}, order = ["one", "two"]) {
  const doc = { activeElement: null, defaultView: {
    innerWidth: 1280, innerHeight: 800, getComputedStyle: node => node.style,
  } };
  const node = (id, role, name, disabled) => ({
    id, role, name, disabled, visible: true, ownerDocument: doc,
    matches: selector => selector === ":focus-visible",
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 }),
    style: { opacity: "1", outlineStyle: "solid", outlineWidth: "2px" },
  });
  const one = node("one", "button", "First action", false);
  const two = Object.assign(node("two", "button", "Later action", true), change);
  const nodes = { one, two };
  const keys = [], focused = [];
  const locator = id => ({
    count: async () => 1,
    and: match => ({ count: async () => Number(nodes[id].name === match.name && nodes[id].role === match.role) }),
    isVisible: async () => nodes[id].visible,
    isDisabled: async () => nodes[id].disabled,
    evaluate: async fn => fn(nodes[id]),
    focus: async () => { focused.push(id); doc.activeElement = nodes[id]; },
  });
  const page = {
    getByRole: (role, { name, exact }) => { assert.equal(exact, true); return { role, name }; },
    keyboard: { press: async key => {
      keys.push(key);
      const at = order.indexOf(doc.activeElement.id);
      doc.activeElement = nodes[order[at + (key === "Tab" ? 1 : -1)]] ?? null;
    } },
  };
  const stops = [
    { locator: locator("one"), role: "button", name: "First action", disabled: false, outline: true },
    { locator: locator("two"), role: "button", name: "Later action", disabled: true, outline: true },
  ];
  return { page, stops, keys, focused };
}

test("DF-81 route anchors once, traverses forward and reverse with native keys, includes disabled focus stop", async () => {
  const { page, stops, keys, focused } = harness();
  await assertFocusRoute(page, stops, "fixture");
  assert.deepEqual(focused, ["one"]);
  assert.deepEqual(keys, ["Tab", "Shift+Tab"]);
});

test("DF-81 route rejects skipped or misordered focus, wrong computed name and role, and invisible focus", async () => {
  for (const [change, order, reason] of [
    [{}, ["two", "one"], /active element/],
    [{ name: "Different" }, undefined, /computed accessible name/],
    [{ name: "" }, undefined, /computed accessible name/],
    [{ role: "link" }, undefined, /computed accessible name/],
    [{ visible: false }, undefined, /visible target/],
    [{ matches: () => false }, undefined, /keyboard focus/],
    [{ style: { opacity: "0", outlineStyle: "solid", outlineWidth: "2px" } }, undefined, /on-screen focus/],
    [{ style: { opacity: "1", outlineStyle: "none", outlineWidth: "0px" } }, undefined, /focus outline/],
    [{ disabled: false }, undefined, /disabled/],
  ]) {
    const { page, stops } = harness(change, order);
    await assert.rejects(assertFocusRoute(page, stops, "fixture"), reason);
  }
});

test("DF-81 rejects an empty name or a forward Tab out of an editable textbox before traversal", async () => {
  const { page, stops, keys, focused } = harness();
  await assert.rejects(assertNamedFocus(page, { ...stops[0], name: "" }, "fixture"), /empty expected name/);
  await assert.rejects(assertFocusRoute(page, [{ ...stops[0], role: "textbox" }, stops[1]], "fixture"), /never Tab out/);
  assert.deepEqual(keys, []);
  assert.deepEqual(focused, []);
});
