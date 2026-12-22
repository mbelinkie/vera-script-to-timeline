import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const dir = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
const selected = { background: "rgb(46, 39, 23)", border: "rgb(244, 225, 185)" };
const blocks = css => [...css.matchAll(/([^{}]+)\{([^}]*)\}/gu)].map(([, selector, body]) => ({ selector: selector.trim(), body }));

// Capture must not record a tab while the pointer rests on it after its setup click (#1425).
test("Z11 selected Stash and Comments tabs keep the selected Library tab background, not the hover one", async () => {
  for (const name of ["default", "stash", "comments"]) {
    const css = await readFile(new URL(`z11-row2-${name}.generated.css`, dir), "utf8");
    const tabs = blocks(css).filter(({ body }) => body.includes(`border-top-color: ${selected.border}`) && /background-color:/u.test(body));
    assert.ok(tabs.length >= 2, name + " has a selected tab at both sizes");
    for (const { selector, body } of tabs) {
      assert.match(body, /background-color: rgb\(46, 39, 23\);/u, name + " " + selector);
      assert.doesNotMatch(body, /rgb\(35, 40, 51\)/u, name + " " + selector + " holds the hover background");
    }
  }
});

test("keyboard arrival focus is taken once, only at the exact address, and survives blocked storage", async () => {
  const { pressedWithoutPointer, rememberArrival, takeArrival } = await import(new URL("sidebar-navigation.js", dir));
  const store = new Map();
  const view = { location: { href: "http://x/next/?project=p&panel=stash" }, sessionStorage: {
    getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key) } };
  assert.equal(takeArrival(view, "stash"), false);
  rememberArrival(view, "stash", view.location.href);
  assert.equal(takeArrival(view, "history"), false, "another control's focus is left alone");
  assert.equal(takeArrival(view, "stash"), true);
  assert.equal(takeArrival(view, "stash"), false);
  rememberArrival(view, "stash", "http://x/next/?project=other&panel=stash");
  assert.equal(takeArrival(view, "stash"), false);
  assert.equal(store.size, 0, "a stale address is dropped");
  const blocked = { location: view.location, get sessionStorage() { throw Error("denied"); } };
  rememberArrival(blocked, "stash", view.location.href);
  assert.equal(takeArrival(blocked, "stash"), false);
  assert.deepEqual([{ pointerType: "" }, {}, { pointerType: "mouse" }].map(pressedWithoutPointer), [true, true, false]);
});
