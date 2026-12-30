/* global Buffer, URL, fetch */
// DF-03 (#1111): the committed seed data still says what the S03 r36 design shows
// (DESIGN-FIDELITY-PLAN.md section 8.1). `node scripts/design-seed-extract.mjs --check`
// re-reads the design itself; this test needs no browser.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { ResearchStandin } from "./design-research-standin.mjs";

test("Research design stand-in serves the compact authoring catalog without changing legacy detail", async () => {
  const service = new ResearchStandin();
  const userId = "00000000-0000-4000-8000-000000000001";
  const request = { method: "GET", headers: { authorization: `Bearer ${userId}|seed` } };
  const projectId = "00000000-0000-4000-8000-000000000002";
  const clips = Array.from({ length: 51 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    projectId, createdAt: "2026-01-01T00:00:00.000Z", languageEvidence: { retained: true },
  }));
  service.projects.set(projectId, { id: projectId, members: new Map([[userId, {}]]),
    clips: new Map(clips.map(clip => [clip.id, clip])) });
  const base = `http://127.0.0.1/api/authoring/projects/${projectId}/clip-catalog?limit=50`;
  const first = await service.route(request, new URL(base), "");
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.clips.map(clip => clip.id), clips.slice(1).reverse().map(clip => clip.id));
  assert.ok(first.body.clips.every(clip => !Object.hasOwn(clip, "languageEvidence")));
  assert.match(first.body.nextCursor, /^[A-Za-z0-9_-]{10,1024}$/u);
  const second = await service.route(request, new URL(`${base}&cursor=${first.body.nextCursor}`), "");
  assert.deepEqual(second.body, { projectId, clips: [{ id: clips[0].id, projectId, createdAt: clips[0].createdAt }],
    nextCursor: null, syncCursor: first.body.syncCursor });
  const detail = await service.route(request, new URL(`http://127.0.0.1/api/projects/${projectId}/clips/${clips[0].id}`), "");
  assert.deepEqual(detail.body, clips[0]);
  const legacy = await service.route(request, new URL(`http://127.0.0.1/api/projects/${projectId}/clips`), "");
  assert.deepEqual(legacy.body, [...clips].reverse());
  await assert.rejects(service.route(request, new URL(base.replace("limit=50", "limit=51")), ""), /Invalid catalog query/u);
  await assert.rejects(service.route({ ...request, headers: { authorization: "Bearer 00000000-0000-4000-8000-000000000003|outsider" } }, new URL(base), ""), /Project not found/u);
  const extra = { ...clips[0], id: "00000000-0000-4000-8000-000000000052" };
  service.projects.get(projectId).clips.set(extra.id, extra);
  await assert.rejects(service.route(request, new URL(`${base}&cursor=${first.body.nextCursor}`), ""), /Invalid catalog cursor/u);
});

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

test("Library fixture logging order keeps the locked card parts' positions and preserves first-logged label colour", async () => {
  const { footageEntries } = await import("./seed-design-research.mjs");
  const { sortFootage } = await import("../packages/project-service-host/browser/next/z40-library-filter.js");
  const { labelColors } = await import("../packages/project-service-host/browser/next/z41-library-data.js");
  const originalOrder = seed.library.footage.map(clip => clip.key);
  const entries = footageEntries(seed);
  assert.deepEqual(entries.map(entry => entry.key),
    ["horizon", "harbor", "sensor", "blink", "fog", "ferry", "gulls", "k1", "ctk", "k2"]);
  // Research assigns creation times as the seed posts each clip, not the
  // prototype's historical dates. Simulate distinct server-assigned times.
  const cards = entries.map((entry, index) => ({ id: entry.key, clipId: entry.key, title: entry.title,
    labels: (seed.library.clipLabels[entry.key] ?? []).map(key => seed.library.labels.find(label => label.key === key).name),
    loggedAt: new Date(Date.UTC(2026, 11, 14, 0, 0, index)).toISOString() }));
  const newestFirst = sortFootage(cards, "new").map(card => card.id);
  assert.deepEqual(newestFirst.slice(-3), ["sensor", "harbor", "horizon"]);
  assert.deepEqual(cards.filter(card => card.labels.length === 0).map(card => card.id), ["horizon", "ctk"]);
  assert.equal(labelColors(cards).get("Tide change"), "oklch(0.56 0.12 235)");
  assert.deepEqual(seed.library.footage.map(clip => clip.key), originalOrder, "the locked seed is not mutated");
});

test("clips logged in the same millisecond keep the order they were logged in (#1984)", async (context) => {
  // The Library lists newest first. Tied times would fall back to the title, and move every card below.
  context.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-04T20:00:00.000Z") });
  const { ResearchApi, footageEntries, seedResearch } = await import("./seed-design-research.mjs");
  const { footageCatalogCards } = await import("../packages/project-service-host/browser/next/z41-library-data.js");
  const standin = new ResearchStandin();
  const user = "00000000-0000-4000-8000-000000000001";
  const headers = { authorization: `Bearer ${user}|dev` };
  const post = async (path, body) => (await standin.route({ method: "POST", headers },
    new URL(`http://127.0.0.1${path}`), Buffer.from(JSON.stringify(body)))).body;
  const project = await post("/api/projects", { name: "Tied" });
  // seedResearch sends each clip with ResearchApi.call; keep only its clip requests.
  class ClipsOnly extends ResearchApi {
    async call(person, path, { body } = {}) {
      if (path.endsWith("/clips")) return post(`/api/projects/${project.id}/clips`, body);
      if (path === "/api/projects") return { id: project.id };
      if (/\/(register|members)$/u.test(path)) return null;
      throw new Error("clips are logged");
    }
  }
  await assert.rejects(seedResearch(new ClipsOnly("http://127.0.0.1:1"), seed, ""), /clips are logged/u);
  const { body } = await standin.route({ method: "GET", headers },
    new URL(`http://127.0.0.1/api/authoring/projects/${project.id}/clip-catalog`), Buffer.alloc(0));
  assert.deepEqual(footageCatalogCards(project.id, body.clips).map(card => card.title),
    footageEntries(seed).map(entry => entry.title).reverse());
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

test("Z23 isolated second bed imports a distinct track and sends revisioned commands without altering default", async () => {
  const { musicStandins } = await import("./design-seed-standins.mjs");
  const { musicBedSpecs, writeMusicLayer, seedId, main } = await import("./seed-design-script.mjs");
  const original = JSON.stringify(seed);
  const options = { audioVisualOnly: true };
  assert.deepEqual(musicStandins(seed, options).map(track => [track.title, track.seconds]),
    [["Harbor Tide Bed", 160], ["Harbor Lights Theme", 115], ["Pier Morning Strings", 132]]);
  assert.deepEqual(musicStandins(seed, options).slice(0, 2), musicStandins(seed));
  assert.deepEqual(seed.script.rows.slice(2, 5).map(row => row.id), ["s02", "k1", "s03"]);
  assert.deepEqual(musicBedSpecs(seed), [{ key: "M1", title: "Harbor Tide Bed", first: "s16", last: "s18" }]);
  assert.deepEqual(musicBedSpecs(seed, options)[1],
    { key: "Z23-visual-only", title: "Pier Morning Strings", first: "s02", last: "s03" });
  const run = async options => {
    const calls = [], commands = [], items = [];
    const api = { async call(actor, route, { body }) {
      calls.push([actor, route, body]);
      if (route.endsWith("/audio/from-url")) return { id: "source:" + body.title };
      const item = { id: "item:" + body.content.title };
      items.push({ status: "candidate", selection: { itemId: item.id } });
      return item;
    } };
    const writer = {
      projectId: "project", document: { rowEditRevision: 7 },
      session: { async request(route) {
        assert.equal(route, "/authoring/research/project/projects/research/music?offset=0");
        return { music: items };
      } },
      row: id => ({ id, version: 3 }),
      async rowEdit(command) { commands.push(command); this.document.rowEditRevision++; },
    };
    const result = await writeMusicLayer(writer, seed, api, "research",
      { s16: "a", s18: "b", s02: "c", s03: "d" }, options);
    return { calls, commands, result };
  };
  const base = await run(), variant = await run(options);
  assert.deepEqual(base.result, { tracks: 2, beds: 1 });
  assert.deepEqual(variant.result, { tracks: 3, beds: 2 });
  assert.deepEqual(variant.calls.slice(0, 4), base.calls);
  assert.deepEqual(variant.commands.slice(0, 2), base.commands);
  const id = seedId("music-cue", "Z23-visual-only");
  assert.notEqual(id, seedId("music-cue", "M1"));
  assert.deepEqual(variant.commands.slice(2), [
    { kind: "create_row_audio_span", cueId: id, rowId: "c", expectedRowVersion: 3,
      selection: { itemId: "item:Pier Morning Strings" } },
    { kind: "move_music_cue_endpoint", cueId: id, endpoint: "timelineOut",
      point: { kind: "row_edge", blockId: "d", edge: "end" }, expectedRevision: 10 },
  ]);
  assert.equal(JSON.stringify(seed), original);
  await assert.rejects(main(["--z23-audio-visual-only"]), /isolated named/u);
});

test("the fidelity host enrolls a distinct real Viewer only through project membership", async () => {
  const { randomUUID } = await import("node:crypto");
  const { startHost } = await import("./seed-design-script.mjs");
  const { readProject } = await import("../packages/project-service-host/browser/next/read-project.js");
  const host = await startHost({ VERA_FIDELITY_PEOPLE: "mira", VERA_FIDELITY_VIEWER: "1" });
  try {
    const projectId = randomUUID(), title = "Synthetic Viewer fixture";
    const document = { schemaVersion: "script-document/v2", id: randomUUID(), projectId, title,
      activeDraft: { blocks: [], supportingItems: [] }, ideaOutline: [], extras: [],
      liveHeadSequence: 0, liveStateVector: "", liveContentHash: "sha256:" + "0".repeat(64) };
    const headers = { "Sec-Fetch-Site": "same-origin", "X-VERA-Authoring": "1" };
    const enrollment = await fetch(host.origin + "/authoring/session", { method: "POST",
      headers: { ...headers, "X-VERA-Launch": host.launchCode } });
    assert.equal(enrollment.status, 200);
    const { sessionProof } = await enrollment.json();
    const owner = (pathname, init = {}) => fetch(host.origin + pathname, { ...init,
      headers: { ...init.headers, ...headers, "X-VERA-Session": sessionProof } });
    const route = "/authoring/projects/" + projectId;
    const created = await owner("/authoring/projects", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, title, clientRequestId: randomUUID(), document }) });
    assert.ok(created.ok, "the ordinary producer project creation must succeed");
    const before = await readProject(projectId, sessionProof, owner, { includeHeaderContext: true });
    assert.equal(before.headerContext.role, "producer");
    const accountRequest = (account, cookie = account.cookie) => (pathname, init = {}) =>
      fetch(account.origin + pathname, { ...init, headers: { ...init.headers, ...headers, Cookie: "qa_account=" + cookie } });
    assert.notEqual(host.viewer.origin, host.account.origin);
    assert.ok(host.viewer.actorId);
    assert.ok(host.viewer.cookie !== host.account.cookie, "accounts must have distinct session cookies");
    const viewer = accountRequest(host.viewer);
    const identity = await (await viewer("/authoring/account")).json();
    assert.equal(identity.actorId, host.viewer.actorId);
    await assert.rejects(readProject(projectId, "", viewer, { includeHeaderContext: true }), /access unavailable/i);
    const membership = await owner(route + "/members/" + host.viewer.actorId, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role: "viewer" }) });
    assert.equal(membership.status, 200);
    const loaded = await readProject(projectId, "", viewer, { includeHeaderContext: true });
    assert.deepEqual(loaded.headerContext, { mode: "account", role: "viewer", memberCount: null });
    assert.deepEqual(loaded.head, before.head);
    const writeHeaders = { "Content-Type": "application/json", "X-VERA-CSRF": identity.csrfToken,
      Origin: host.viewer.origin };
    // A valid same-origin request reaches project role authorization, rather than
    // failing the origin/CSRF or missing-write-lease checks.
    const leaseDenied = await viewer(route + "/write-session", { method: "POST", headers: writeHeaders, body: "{}" });
    assert.equal(leaseDenied.status, 403);
    assert.equal((await leaseDenied.json()).error, "action_not_allowed");
    const denied = await viewer(route + "/document", { method: "PUT", headers: writeHeaders,
      body: JSON.stringify({ expectedRevision: loaded.head.revision, clientMutationId: randomUUID(), document: loaded.head.document }) });
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).error, "write_session_required");
    await assert.rejects(readProject(projectId, "", accountRequest(host.viewer, host.account.cookie),
      { includeHeaderContext: true }), /access unavailable/i);
    const producer = await readProject(projectId, "", accountRequest(host.account), { includeHeaderContext: true });
    assert.equal(producer.headerContext.role, "producer");
    assert.deepEqual(producer.head, before.head);
  } finally { await host.stop(); }
});
