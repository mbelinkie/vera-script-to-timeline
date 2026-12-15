/* global URL */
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

test("the seed script writes rows in design order, with s07 back in place to delete", async () => {
  const { planScript, typedWords, seedId, blankNarrationRow } = await import("./seed-design-script.mjs");
  const plan = planScript(seed);
  assert.equal(plan.length, 29);
  const k2 = plan.findIndex((entry) => entry.key === "k2");
  assert.deepEqual([plan[k2 + 1].key, plan[k2 + 1].deletedBy], ["s07", "dana"]);
  assert.deepEqual(plan.filter((entry) => entry.opensSection).map((entry) => entry.key).length, 5);
  assert.equal(typedWords("**On camera** line"), "On camera line");
  assert.equal(seedId("row", "s01"), seedId("row", "s01"));
  assert.notEqual(seedId("row", "s01"), seedId("row", "s02"));
  assert.match(seedId("row", "s01"), /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
  assert.equal(blankNarrationRow("s01").id, seedId("row", "s01"));
});

test("Library fixtures use fixed 11-character video ids, one per source file", async () => {
  const { footageEntries, fixtureVideoId } = await import("./seed-design-research.mjs");
  const entries = footageEntries(seed);
  assert.ok(entries.every((entry) => /^[A-Za-z0-9_-]{11}$/u.test(entry.videoId)));
  assert.equal(new Set(entries.map((entry) => entry.videoId)).size, 9);
  assert.equal(fixtureVideoId("a.mov"), fixtureVideoId("a.mov"));
});

test("Library fixture logging order keeps Harbor and Marker buoy off the bottom and preserves first-logged label colour", async () => {
  const { footageEntries } = await import("./seed-design-research.mjs");
  const { sortFootage } = await import("../packages/project-service-host/browser/next/z40-library-filter.js");
  const { labelColors } = await import("../packages/project-service-host/browser/next/z41-library-data.js");
  const originalOrder = seed.library.footage.map(clip => clip.key);
  const entries = footageEntries(seed);
  assert.deepEqual(entries.map(entry => entry.key),
    ["ctk", "horizon", "harbor", "sensor", "blink", "fog", "ferry", "gulls", "k1", "k2"]);
  // Research assigns creation times as the seed posts each clip, not the
  // prototype's historical dates. Simulate distinct server-assigned times.
  const cards = entries.map((entry, index) => ({ id: entry.key, clipId: entry.key, title: entry.title,
    labels: (seed.library.clipLabels[entry.key] ?? []).map(key => seed.library.labels.find(label => label.key === key).name),
    loggedAt: new Date(Date.UTC(2026, 11, 14, 0, 0, index)).toISOString() }));
  const newestFirst = sortFootage(cards, "new").map(card => card.id);
  assert.deepEqual(newestFirst.slice(-3), ["harbor", "horizon", "ctk"]);
  assert.deepEqual(cards.filter(card => card.labels.length === 0).map(card => card.id), ["ctk", "horizon"]);
  assert.equal(labelColors(cards).get("Tide change"), "oklch(0.56 0.12 235)");
  assert.deepEqual(seed.library.footage.map(clip => clip.key), originalOrder, "the locked seed is not mutated");
});

test("the inventory marks a missing layer as missing, not as a match", async () => {
  const { inventory, inventoryMarkdown } = await import("./seed-design-inventory.mjs");
  const lines = await inventory({ seed, document: { title: seed.script.title, activeDraft: { blocks: [] } } });
  assert.equal(lines.find((line) => line.item === "Script title").status, "match");
  assert.equal(lines.find((line) => line.item === "Rows").status, "differs");
  assert.equal(lines.find((line) => line.item === "Comment threads").status, "missing");
  assert.match(inventoryMarkdown(lines), /^\| Item \| Design \| App \| Status \| Note \|/u);
});

test("stand-in media: one footage file per media-list name, and the two music beds", async () => {
  const { footageStandins, musicStandins } = await import("./design-seed-standins.mjs");
  const footage = footageStandins(seed);
  const names = footage.map((item) => item.file);
  assert.equal(new Set(names).size, names.length, "one stand-in per source file");
  assert.ok(names.includes("channel-light-dusk_0809.mov"));
  assert.ok(!names.includes("night-ferry-departure.mov"), "the Night ferry source stays unavailable, as the design shows");
  assert.ok(footage.every((item) => item.seconds > 0 && /^(stills|footage)\/.+\.png$/u.test(item.picture)));
  assert.deepEqual(musicStandins(seed).map((item) => [item.title, item.seconds]), [["Harbor Tide Bed", 160], ["Harbor Lights Theme", 115]]);
});

test("clip occurrences: footage rows by row, narrated clip cards by payload", async () => {
  const { clipOccurrences } = await import("./seed-design-script.mjs");
  const pin = { clipId: "c" };
  const document = { activeDraft: { blocks: [
    { type: "section" },
    { type: "visual_only", id: "row-1", researchClip: pin },
    { type: "visual_only", id: "row-2", payload: {} },
    { type: "narration", primaryVisualSequence: { slots: [
      { kind: "content", payload: { payloadId: "p-1", researchClip: pin, frameBinding: {} } },
      { kind: "content", payload: { payloadId: "p-2" } },
      { kind: "return" },
    ] } },
  ] } };
  assert.deepEqual(clipOccurrences(document), [
    { owner: { clipRowId: "row-1" }, pin, bound: false },
    { owner: { payloadId: "p-1" }, pin, bound: true },
  ]);
});

// #1130: Research Library items, clips included, always carry a sourceId
// (packages/contracts/src/research-library-records.ts); one source per logged video.
test("Library source videos are the distinct sourceIds on Research's clip items, and a clip without one fails", async () => {
  const { sourceVideos } = await import("./seed-design-inventory.mjs");
  const a = "11111111-1111-4111-8111-111111111111";
  const b = "22222222-2222-4222-8222-222222222222";
  assert.equal(sourceVideos([{ id: "c1", sourceId: a }, { id: "c2", sourceId: a.toUpperCase() }, { id: "c3", sourceId: b }]), 2);
  assert.equal(sourceVideos([]), 0);
  assert.throws(() => sourceVideos([{ id: "c1", sourceId: a }, { id: "c2" }]), /clip item c2 has no sourceId/);
});

test("the inventory checks each member by name and role, not only the count", async () => {
  const { inventory, MEMBER_ROLE } = await import("./seed-design-inventory.mjs");
  const document = { title: seed.script.title, activeDraft: { blocks: [] } };
  const names = Object.values(seed.people.members);
  const line = async (members) => (await inventory({ seed, document, members })).find((entry) => entry.item === "People (names and roles)");
  assert.equal(MEMBER_ROLE, "editor");
  assert.equal((await line(names.map((name) => ({ name, role: "editor" })))).status, "match");
  assert.equal((await line(names.map((name, index) => ({ name, role: index ? "editor" : "viewer" })))).status, "differs");
  assert.equal((await line([...names.slice(1), "Someone Else"].map((name) => ({ name, role: "editor" })))).status, "differs");
  assert.equal((await line(null)).status, "missing");
  const count = (await inventory({ seed, document, members: names.map((name) => ({ name, role: "editor" })) })).find((entry) => entry.item === "People (members)");
  assert.equal(count.status, "match");
});

test("--origin with Research fails loudly instead of silently skipping comments and people", async () => {
  const { main } = await import("./seed-design-script.mjs");
  await assert.rejects(main(["--origin", "http://127.0.0.1:9", "--launch-code", "x", "--research-standin", "--media", "/nonexistent"]),
    /--origin cannot seed the comments and people layers.*--start-host/su);
});
