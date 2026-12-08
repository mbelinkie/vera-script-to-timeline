import assert from "node:assert/strict";
import { test } from "node:test";
import { row2Bindings, row2Selected, row2State, row2States, savedStashCount } from "../../packages/project-service-host/browser/next/z11-row2-data.js";
import { mountRow2, renderRow2 } from "../../packages/project-service-host/browser/next/z11-row2.js";

const base = { schemaVersion: "script-document/v2" };
const saved = {
  ...base,
  stash: [{ rows: [{ id: "note", attachedFootage: { clip: {} } }, { id: "clip" }, { id: "row" }] }],
  stashOutline: [{ rowId: "note", kind: "note" }, { rowId: "clip", kind: "clip" }, { rowId: "row", kind: "row" }],
  stashResearchItems: [{ id: "research" }],
};
const viewports = ["1280x800", "1024x768"];
const walk = (node) => [node, ...(node.children ?? []).flatMap(walk)];
const content = (node) => node.text ?? (node.children ?? []).map(content).join("");
const marker = (node, name) => walk(node).find((item) => item.attrs?.[name] === "1");
const fakeDocument = {
  createTextNode: (text) => ({ text }),
  createElementNS: (_namespace, tag) => ({
    tag, attrs: {}, children: [],
    setAttribute(name, value) { this.attrs[name] = value; },
    removeAttribute(name) { delete this.attrs[name]; },
    append(child) { this.children.push(child); },
    querySelectorAll(selector) { return walk(this).filter((node) => node.tag === selector); },
  }),
};

test("Z11 Stash derives totals from saved items including attached footage and legacy rows", () => {
  assert.equal(savedStashCount(saved), 5);
  assert.equal(savedStashCount(base), 0);
  assert.equal(savedStashCount({ ...base, stash: [{ rows: [{ id: "legacy" }] }] }), 1);
  assert.equal(savedStashCount(undefined), null);
  assert.equal(savedStashCount({ ...saved, schemaVersion: "script-document/v1" }), null);
  assert.equal(savedStashCount({ ...saved, stash: [{ rows: [...saved.stash[0].rows, { id: "row" }] }] }), null);
  assert.equal(savedStashCount({ ...saved, stashOutline: [] }), null);
  assert.equal(savedStashCount({ ...saved, stashOutline: [...saved.stashOutline, saved.stashOutline[0]] }), null);
  assert.equal(savedStashCount({ ...saved, stashOutline: saved.stashOutline.map((entry, index) =>
    index === 0 ? { ...entry, rowId: "missing" } : entry) }), null);
  assert.equal(savedStashCount({ ...saved, stashOutline: saved.stashOutline.map((entry, index) =>
    index === 0 ? saved.stashOutline[1] : entry) }), null);
  const original = structuredClone(saved);
  row2Bindings("default", saved);
  assert.deepEqual(saved, original);
});

test("Z11 every generated slot is explicitly bound in all five states and both sizes", async () => {
  for (const state of row2States) {
    const template = await import("../../packages/project-service-host/browser/next/z11-row2-" + state + ".generated.js");
    for (const viewport of viewports) {
      const values = row2Bindings(state, saved);
      const keys = template.variants[viewport].slots.map(({ key }) => key);
      assert.deepEqual(Object.keys(values).sort(), keys.sort());
      const missing = { ...values };
      delete missing[keys[0]];
      assert.throws(() => template.instantiate(fakeDocument, viewport, missing), /Missing/);
      const root = renderRow2(fakeDocument, viewport, state, saved);
      assert.equal(root.attrs["data-df-variant"], viewport);
      assert.equal(root.attrs["data-df-lift"], "z11-row2-" + state);
      assert.equal(content(marker(root, "data-stash-btn")), "Stash5");
      assert.equal(content(marker(root, "data-foot-btn")), "Library—");
      assert.equal(content(marker(root, "data-cmt-view-btn")), "Comments—");
      assert.equal(content(marker(root, "data-cxpend")), "—");
      assert.match(marker(root, "data-stash-btn").attrs["aria-label"], /5 items/);
      assert.equal(content(marker(root, "data-r32build-btn")), state === "role-viewer" ? "Build results" : "Build");
      assert.equal(Boolean(marker(root, "data-otosort")), state !== "role-viewer");
      assert.equal(Boolean(marker(root, "data-undo")), state !== "role-viewer");
      const selected = state === "stash" ? "data-stash-btn" : state === "comments" ? "data-cmt-view-btn" : "data-foot-btn";
      for (const key of ["data-foot-btn", "data-stash-btn", "data-cmt-view-btn"]) {
        assert.equal(marker(root, key).attrs["aria-pressed"], String(key === selected));
      }
      for (const button of root.querySelectorAll("button")) {
        assert.equal(button.attrs.type, "button");
        assert.equal(button.attrs["aria-disabled"], "true");
        assert.equal(button.attrs.tabindex, "-1");
        assert.ok(!Object.hasOwn(button.attrs, "aria-controls"));
        assert.ok(!Object.hasOwn(button.attrs, "aria-haspopup"));
      }
      for (const node of walk(root)) {
        assert.ok(!["form", "a", "script", "input"].includes(node.tag));
        assert.ok(Object.keys(node.attrs ?? {}).every((name) => !/^on|^href$|^formaction$/u.test(name)));
      }
    }
  }
  assert.equal(row2State("administrator"), "default");
  assert.equal(content(marker(renderRow2(fakeDocument, viewports[0], "stash", base), "data-stash-btn")), "Stash0");
  assert.equal(content(marker(renderRow2(fakeDocument, viewports[0], "stash", undefined), "data-stash-btn")), "Stash—");
});

test("Z11 mount replaces only its own row on breakpoint changes and releases the listener", () => {
  const listeners = new Set();
  const media = {
    matches: false,
    addEventListener(type, fn) { assert.equal(type, "change"); listeners.add(fn); },
    removeEventListener(type, fn) { assert.equal(type, "change"); listeners.delete(fn); },
  };
  const host = {
    ownerDocument: fakeDocument, children: [],
    replaceChildren(...children) { this.children = children; },
  };
  const original = structuredClone(saved);
  const stop = mountRow2(host, saved, "comments", media);
  const first = host.children[0];
  assert.equal(first.attrs["data-df-variant"], viewports[0]);
  assert.equal(listeners.size, 1);
  for (const fn of listeners) fn();
  assert.equal(host.children[0], first);
  media.matches = true;
  for (const fn of listeners) fn();
  assert.equal(host.children.length, 1);
  assert.notEqual(host.children[0], first);
  assert.equal(host.children[0].attrs["data-df-variant"], viewports[1]);
  assert.equal(marker(host.children[0], "data-cmt-view-btn").attrs["aria-pressed"], "true");
  assert.deepEqual(saved, original);
  stop();
  assert.equal(host.children.length, 0);
  assert.equal(listeners.size, 0);
});

test("Z11 viewer chrome follows only the real role", () => {
  assert.equal(row2Selected("producer", "role-viewer"), "default");
  assert.equal(row2Selected(undefined, "role-viewer"), "default");
  assert.equal(row2Selected("viewer", null), "role-viewer");
  assert.equal(row2Selected("viewer", "stash"), "role-viewer");
  assert.equal(row2Selected("producer", "stash"), "stash");
  assert.equal(row2Selected("producer", "bogus"), "default");
});
