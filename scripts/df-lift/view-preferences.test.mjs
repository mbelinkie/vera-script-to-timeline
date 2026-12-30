import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createViewPreferences, viewDefaults } from "../../packages/project-service-host/browser/next/view-preferences.js";

function storageFixture() {
  const data = new Map(), writes = [];
  return { data, writes, storage: () => ({
    getItem: key => data.get(key),
    setItem(key, value) { data.set(key, value); writes.push([key, value]); },
  }) };
}

test("verified actors have isolated, browser-local display preferences", () => {
  const store = storageFixture();
  const first = createViewPreferences(store);
  assert.deepEqual(first.get(), viewDefaults);
  const received = [];
  const unsubscribe = first.subscribe(values => received.push(values));
  first.set("size", 80);
  assert.equal(store.writes.length, 0, "unverified runtime memory is not persisted");
  first.setActor("alice");
  assert.deepEqual(first.get(), viewDefaults, "anonymous size cannot leak into an account");
  first.set("size", 150);
  first.set("thumbs", 0);
  first.set("stash", 160);
  const alice = { ...viewDefaults, size: 150, thumbs: 0, stash: 160 };
  assert.deepEqual(first.get(), alice);
  assert.equal(store.writes.length, 3);
  first.setActor("alice");
  assert.deepEqual(first.get(), alice, "same actor can change project without resetting view");
  first.setActor("bob");
  assert.deepEqual(first.get(), viewDefaults);
  first.set("size", 85);
  first.setActor("alice");
  assert.deepEqual(first.get(), alice);
  assert.ok(Object.isFrozen(first.get()));
  unsubscribe();
  const count = received.length;
  first.clear();
  assert.deepEqual(first.get(), viewDefaults);
  assert.equal(received.length, count);
  const reloaded = createViewPreferences(store);
  reloaded.setActor("alice");
  assert.deepEqual(reloaded.get(), alice);
  reloaded.setActor("bob");
  assert.deepEqual(reloaded.get(), { ...viewDefaults, size: 85 });
  reloaded.setActor(null);
  assert.deepEqual(reloaded.get(), viewDefaults);
  reloaded.set("stash", 200);
  assert.equal(store.writes.length, 4);
});

test("ranges reject invalid values and persistence failure stays local", () => {
  const store = storageFixture();
  const preferences = createViewPreferences(store);
  preferences.setActor("actor");
  for (const [key, value] of [["size", 79], ["size", 151], ["size", 81], ["size", "125"],
    ["thumbs", -1], ["thumbs", 101], ["thumbs", NaN], ["stash", 201], ["stash", 82],
    ["constructor", 100], ["__proto__", 100], ["size", Infinity]]) {
    assert.equal(preferences.set(key, value), false);
  }
  assert.equal(store.writes.length, 0);
  assert.equal(preferences.set("size", 100), false);
  assert.equal(preferences.set("thumbs", 22), false);
  assert.equal(preferences.set("thumbs", 23), true);
  assert.equal(preferences.reset("thumbs"), true);
  const key = store.writes[0][0];
  store.data.set(key, JSON.stringify({ size: 155, thumbs: 0, stash: "150", extra: true }));
  const restored = createViewPreferences(store);
  restored.setActor("actor");
  assert.deepEqual(restored.get(), { ...viewDefaults, thumbs: 0 });
  store.data.set(key, "not-json");
  const malformed = createViewPreferences(store);
  malformed.setActor("actor");
  assert.deepEqual(malformed.get(), viewDefaults);
  const unavailable = createViewPreferences({ storage() { throw Error("denied"); } });
  unavailable.setActor("actor");
  assert.equal(unavailable.set("size", 125), true);
  assert.equal(unavailable.get().size, 125);
  unavailable.clear();
  assert.deepEqual(unavailable.get(), viewDefaults);
});

test("explicit locked fidelity endpoints cannot read or overwrite personal settings", () => {
  const store = storageFixture();
  const regular = createViewPreferences(store);
  regular.setActor("alice");
  regular.set("size", 145);
  const fixture = createViewPreferences({ ...store, params: new URLSearchParams("text=small&thumbs=0") });
  fixture.setActor("alice");
  assert.equal(fixture.fixture, true);
  assert.deepEqual(fixture.get(), { ...viewDefaults, size: 80, thumbs: 0, stash: 100 });
  fixture.set("size", 95);
  fixture.set("thumbs", 55);
  assert.equal(store.writes.length, 1);
  const reload = createViewPreferences(store);
  reload.setActor("alice");
  assert.deepEqual(reload.get(), { ...viewDefaults, size: 145 });
  assert.equal(reload.fixture, false);
});

test("#2228: the docked preview reserves physical height even when the sidebar is zoomed", () => {
  const css = readFileSync(new URL("../../packages/project-service-host/browser/next/script-preview.css", import.meta.url), "utf8");
  const dock = css.match(/#next-frame\[data-preview="docked"\] > #next-body-row > #next-side-panel\s*\{([^}]+)\}/u);
  assert.ok(dock);
  assert.match(dock[1], /margin-bottom: calc\(var\(--preview-height\) \/ var\(--view-authoring-scale, 1\)\);/u);
});

test("#2269 Hide completed is a validated, actor-local preference", () => {
  const store = storageFixture(), first = createViewPreferences(store);
  first.setActor("alice");
  assert.equal(first.get().hideCompleted, false);
  assert.equal(first.set("hideCompleted", "true"), false);
  assert.equal(first.set("hideCompleted", true), true);
  const reloaded = createViewPreferences(store);
  reloaded.setActor("alice");
  assert.equal(reloaded.get().hideCompleted, true);
  reloaded.setActor("bob");
  assert.equal(reloaded.get().hideCompleted, false);
  reloaded.setActor("alice");
  assert.equal(reloaded.reset("hideCompleted"), true);
  assert.equal(reloaded.get().hideCompleted, false);
});
