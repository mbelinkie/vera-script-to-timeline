// DF-03 (#1111): the committed seed data still says what the S03 r36 design shows
// (DESIGN-FIDELITY-PLAN.md section 8.1). `node scripts/design-seed-extract.mjs --check`
// re-reads the design itself; this test needs no browser.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const seed = JSON.parse(await readFile(new URL("../design/fidelity/seed/harbor-lights.json", import.meta.url), "utf8"));
const media = JSON.parse(await readFile(new URL("../design/fidelity/seed/media.json", import.meta.url), "utf8"));

test("the script matches plan 8.1", () => {
  const { script } = seed;
  assert.equal(script.title, "Harbor Lights Explainer");
  assert.deepEqual(script.sections.map((section) => section.title),
    ["Harbor Arrival", "Working Shore", "Weather and Materials", "Night and Signals", "Short-row controls"]);
  assert.equal(script.rows.length, 28);
  assert.equal(script.rows.reduce((total, row) => total + row.visuals.length, 0), 53);
  assert.equal(script.rendered.cards, 53);
  assert.equal(script.spokenWords, 3117);
  assert.deepEqual(script.footer, [
    "52 picture changes · 0 transitions",
    "Est. 21:44 · excludes 1 untimed row",
    "3,117 spoken words · 150 wpm manual · 0:58 visual-only",
  ]);
  assert.equal(script.rows[0].id, "nrq30");
  assert.deepEqual(script.rows[0].visuals.map((visual) => [visual.kind, visual.frame ?? visual.returnFrame]),
    [["oc", "tight"], ["clip", "tight"]]);
  assert.deepEqual(script.rows.filter((row) => row.visualOnly && row.visuals[0].kind === "clip").map((row) => row.id),
    ["k1", "k2", "fpr1", "fpr2", "fpr3"]);
  assert.deepEqual(script.rows.slice(-6).map((row) => row.id), ["c1", "c2", "c3", "fpr1", "fpr2", "fpr3"]);
});

test("s07 is the row Dana deleted, so it is written and then deleted", () => {
  const { s07 } = seed.script.notShown;
  assert.equal(s07.section, "n2");
  assert.match(s07.why, /Dana/u);
  assert.ok(!seed.script.rows.some((row) => row.id === "s07"));
  assert.ok(seed.contributions.events.some((event) => event.who === "dana" && event.kind === "rowDel"));
});

test("Library, Stash, comments and people match plan 8.1", () => {
  const { footage, quotes } = seed.library;
  assert.equal(footage.length, 10);
  assert.equal(new Set(footage.map((clip) => clip.library?.source ?? clip.source)).size, 9);
  assert.equal(quotes.length, 4);
  assert.equal(seed.stills.length, 26);
  assert.deepEqual(seed.stash.sections.map((section) => section.title), ["Openings", "Ending ideas"]);
  // "8 items: 5 notes and 3 clips": two clip cards, plus the clip attached to note sn2.
  assert.equal(seed.stash.items.filter((item) => item.clip || item.foot).length, 3);
  assert.equal(seed.stash.items.filter((item) => !item.clip).length, 5);
  assert.equal(seed.stash.items.filter((item) => item.done).length, 1);
  assert.equal(seed.stash.items.filter((item) => item.clip?.unavail).length, 1);
  const threads = seed.comments.threads;
  assert.equal(threads.filter((thread) => !thread.resolved).length, 8);
  assert.equal(threads.filter((thread) => thread.resolved).length, 2);
  assert.deepEqual(Object.values(seed.people.members).sort(), ["Dana Pell", "Jonah Reyes", "Mira Okafor", "Wren Alvarez"]);
  assert.equal(seed.script.presenter, "Wren Alvarez");
});

test("every fixture file is cut from the locked design", () => {
  assert.equal(media.design.sha256, seed.design.sha256);
  const names = Object.keys(media.files);
  assert.equal(names.filter((name) => name.startsWith("stills/tile-")).length, 24);
  assert.equal(names.filter((name) => name.startsWith("footage/")).length, 7);
  assert.ok(names.includes("stills/atlas.jpg") && names.includes("quotes/q30art.png"));
  for (const still of seed.stills) assert.ok(names.includes(`stills/tile-${String(still.tile).padStart(2, "0")}.png`), still.title);
});
