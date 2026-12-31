// Research #1015 part 4: clips kept only in the Library, and clips marked by hand
// on the player, are cards in the Library panel like any other clip.
import assert from "node:assert/strict";
import test from "node:test";
import { cardText } from "../../packages/project-service-host/browser/next/z41-library-footage.js";
import { footageCatalogCards, readFootageCatalog, selectLibraryProject } from "../../packages/project-service-host/browser/next/z41-library-data.js";
import { selectQuoteProject } from "../../packages/project-service-host/browser/next/z42-quote-model.js";
import { captureLibraryCard, resolveLibraryCard } from "../../packages/project-service-host/browser/next/z53-card-drag-model.js";

const id = n => n.toString(16).padStart(8, "0") + "-0000-4000-8000-000000000001";
const project = id(1), other = id(2), script = id(3);
const logged = { id: id(4), projectId: project, version: 2, notes: "Harbor mouth", createdAt: "2026-12-01T12:00:00Z",
  selection: { exportStartMs: 0, exportEndMs: 4000 } };
const plain = { form: "library_item", transcriptEvidence: "none", researchProjectId: project, clipId: id(5), clipVersion: 3,
  sourceId: id(6), source: { title: "Harbor reel", localFile: { sha256: "a".repeat(64), byteSize: 4000 } },
  startMs: 61_000, endMs: 63_500, text: "Boats leave." };
const marked = { form: "player_range", transcriptEvidence: "none", researchProjectId: project, clipId: id(7), clipVersion: 1,
  sourceId: id(8), source: { youtubeVideoId: "M7lc1UVf-VE", url: "https://www.youtube.com/watch?v=M7lc1UVf-VE", title: "Pier interview" },
  startMs: 1_000, endMs: 2_000 };
const document = { id: id(9), projectId: script, activeDraft: { blocks: [] }, stash: [] };
const cards = plainClips => footageCatalogCards(project, [logged], [], plainClips);
const card = (list, clip) => list.find(({ clipId }) => clipId === clip.clipId);

test("both kinds are cards with their title, times and own words", () => {
  const list = cards([plain, marked]);
  assert.equal(list.length, 3);
  const kept = card(list, plain), byHand = card(list, marked);
  assert.deepEqual([kept.form, kept.title, kept.transcript, kept.startMs, kept.endMs, kept.clipVersion],
    ["library_item", "Harbor reel", "Boats leave.", 61_000, 63_500, 3]);
  assert.equal(cardText(kept).meta, "2.5s · 61.000–63.500 s");
  assert.deepEqual([byHand.form, byHand.title, byHand.transcript], ["player_range", "Pier interview", "No saved transcript"]);
  assert.equal(card(cards([{ ...plain, title: "Ferry at dusk" }]), plain).title, "Ferry at dusk");
  assert.equal(card(cards([{ ...plain, source: {} }]), plain).title, "Untitled clip");
  // A logged clip's card is unchanged.
  assert.deepEqual(list.find(({ clipId }) => clipId === logged.id), footageCatalogCards(project, [logged])[0]);
  assert.equal(Object.hasOwn(footageCatalogCards(project, [logged])[0], "form"), false);
});

test("a wrong project, repeated clip or unusable range refuses the whole list", () => {
  for (const bad of [
    { ...plain, researchProjectId: other }, { ...plain, clipId: logged.id }, { ...plain, clipVersion: 0 },
    { ...plain, form: "transcript" }, { ...plain, endMs: plain.startMs }, { ...plain, source: undefined },
  ]) assert.equal(cards([bad]), null, JSON.stringify(bad));
  assert.equal(cards([plain, plain]), null);
  assert.equal(cards({}), null);
});

test("the form goes with the clip to the placement path, for these clips only", () => {
  const catalog = { status: "available", projectId: project, cards: cards([plain, marked]) };
  for (const clip of [plain, marked]) {
    const source = captureLibraryCard(document, catalog, { projectId: project, clipId: clip.clipId, clipVersion: clip.clipVersion });
    assert.deepEqual(resolveLibraryCard(document, catalog, source),
      { researchProjectId: project, clipId: clip.clipId, clipVersion: clip.clipVersion, form: clip.form });
  }
  const source = captureLibraryCard(document, catalog, { projectId: project, clipId: logged.id, clipVersion: 2 });
  assert.deepEqual(resolveLibraryCard(document, catalog, source), { researchProjectId: project, clipId: logged.id, clipVersion: 2 });
});

const reader = (projects, body) => path => Promise.resolve(Response.json(path.endsWith("/projects") ? { projects } : body(path)));

test("reads both lists from the host, and an older host that sends one", async () => {
  const read = body => readFootageCatalog(reader([{ id: project }], () => body), script, document);
  assert.equal((await read({ clips: [logged], plainClips: [plain, marked] })).cards.length, 3);
  assert.equal((await read({ clips: [logged] })).cards.length, 1);
  assert.equal((await read({ clips: [logged], plainClips: [{ ...plain, researchProjectId: other }] })).status, "unavailable");
});

test("a person in several projects gets this project's Library before the script uses anything", async () => {
  const projects = [{ id: other }, { id: script }];
  assert.equal(selectLibraryProject(projects, [], script), script);
  assert.equal(selectQuoteProject(projects, document, script), script);
  // What a script already uses still decides, and nothing is guessed otherwise.
  assert.equal(selectLibraryProject(projects, [other], script), other);
  assert.equal(selectLibraryProject([{ id: other }, { id: project }], [], script), null);
  assert.equal(selectQuoteProject([{ id: other }, { id: project }], document, script), null);
  const asked = [];
  const catalog = await readFootageCatalog(reader(projects, path => { asked.push(path); return { clips: [] }; }), script, document);
  assert.deepEqual([catalog.status, catalog.projectId], ["available", script]);
  assert.deepEqual(asked, [`/authoring/research/${script}/projects/${script}/clips`]);
});
