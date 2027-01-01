/* global globalThis */
// Test-only S18 r2 scene: the design's own six rows, shots and three saved transitions, in a separate
// synthetic project. The seeded host has no Resolve target or timing evidence, so `answer` adds to its real
// projection what a host with both would say, using the handles the design states. Nothing here ships.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { narration, provision } from "./z68-extras-fixture.mjs";

const entity = n => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
export const cross = "resolve/native/simple/cross-dissolve", wipe = "resolve/native/simple/13";
const rows = [["In Malmö, twenty-five acts made the final.", "Arena wide, opening flags"],
  ["Then the twelfth act walked out.", "Nemo, stage entrance"],
  ["The jury votes came in country by country.", "Jury spokespeople montage"],
  ["The scoreboard flipped twice before midnight.", "Scoreboard, jury round"],
  ["By the last televote, the margin was nine points.", "Televote tally, final count"],
  ["Switzerland’s first win since 1988.", "Winner reprise"]];
export const rowId = number => entity(1800 + number);
const use = (from, effect, durationFrames, angle) => ({ id: entity(1900 + from), fromRowId: rowId(from), toRowId: rowId(from + 1),
  effect, state: "active", settings: { durationFrames, alignment: "center", ...(angle ? { angle } : {}) } });
// Footage before the incoming shot and after the outgoing one, by the row before the cut.
const handles = { 1: [48, 48], 2: [36, 40], 4: [8, 30] };

const uses = { 2: use(2, "Cross Dissolve", 12), 3: use(3, "Edge Wipe", 24, 180), 4: use(4, "Cross Dissolve", 24) };

// The design draws three cuts in a row with transitions. A row can belong to only one saved transition,
// so each state saves the ones it is about.
export function z74FixtureDocument(cuts = []) {
  const section = (n, title) => ({ type: "section", id: entity(n), orderKey: `section-${n}`, title, version: 1 });
  const blocks = rows.map(([text, shot], index) => {
    const row = narration(1801 + index, text);
    row.primaryVisualSequence.slots[0].payload = { kind: "visual", payloadId: entity(1850 + index), pictureKind: "clip",
      displayName: shot, audioPolicy: "mute", framingPolicy: "contain",
      source: { kind: "media_reference", mediaReferenceId: entity(1870 + index) }, sourceUsage: { sourceInFrame: 48 } };
    return row;
  });
  return { schemaVersion: "script-document/v2", id: randomUUID(), projectId: randomUUID(), title: "Eurovision 2024: The Final",
    activeDraft: { blocks: [section(1891, "The jury vote"), ...blocks.slice(0, 5), section(1892, "Afterwards"), blocks[5]], supportingItems: [] },
    ...(cuts.length ? { rowTransitions: cuts.map(from => uses[from]) } : {}),
    ideaOutline: [], extras: [], liveHeadSequence: 0, liveStateVector: "", liveContentHash: `sha256:${"0".repeat(64)}`,
    stash: [], stashOutline: [], stashGroups: [] };
}

/** The project's own list: both effects, through the ordinary settings route. */
const provisioner = cuts => async (page, options) => {
  const project = await provision(page, options, z74FixtureDocument(cuts));
  const status = await page.evaluate(async ({ projectId, value, clientMutationId }) => {
    const headers = { "X-VERA-Authoring": "1", "Content-Type": "application/json",
      "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? "" };
    return (await globalThis.fetch(`/authoring/projects/${projectId}/settings`, { method: "PATCH", headers,
      body: JSON.stringify({ setting: "transitions", baseSettingsRevision: 0, clientMutationId, value }) })).status;
  }, { projectId: project.projectId, clientMutationId: randomUUID(), value: {
    entries: [{ id: cross, startingDurationFrames: 12 }, { id: wipe, startingDurationFrames: 24 }],
    defaults: { presenterToBroll: null, brollToPresenter: null, brollToBroll: null } } });
  assert.equal(status, 200, "the fixture's transition list was saved");
  return project;
};
// One stable provisioner for each scene, as the capture's fixture cache expects.
export const provisionZ74 = { none: provisioner([]), 2: provisioner([2]), 3: provisioner([3]), 4: provisioner([4]), both: provisioner([2, 4]) };

const sides = (frames, alignment) => alignment === "left" ? [frames, 0] : alignment === "right" ? [0, frames] : [frames / 2, frames / 2];

/** What a host with a Resolve target and current timing adds for this divider. */
export function answer(projection, body, { edgeWipe = true } = {}) {
  const document = body.document, divider = body.transitionDivider;
  if (!divider) return projection;
  const saved = document.rowTransitions?.find(item => item.id === divider.transitionId);
  const [lead, tail] = handles[rows.findIndex((_, index) => rowId(index + 1) === divider.fromRowId) + 1] ?? [48, 48];
  const fits = ({ durationFrames, alignment }) => {
    const [left, right] = sides(durationFrames, alignment);
    return left <= lead && right <= tail;
  };
  const legal = ["center", "left", "right"].flatMap(alignment => Array.from({ length: 12 }, (_, index) => ({ durationFrames: 24 - index * 2, alignment })))
    .filter(value => fits(value) && (value.durationFrames !== saved?.settings.durationFrames || value.alignment !== saved.settings.alignment));
  const entry = item => {
    const isWipe = item.id === wipe, offered = !isWipe || edgeWipe;
    const availability = offered ? { available: true } : { available: false,
      reason: "Edge Wipe requires Studio 21.2.0 build 6 and a qualified picture-and-narration OTIO Build without black-bar removal." };
    return { ...item, availability, recoveries: isWipe ? [] : legal, choices: [{ placement: "adjacent", availability,
      settings: { durationFrames: isWipe ? 24 : 12, alignment: "center", ...(isWipe ? { angle: 180 } : {}) } }] };
  };
  const dissolve = saved?.effect === "Cross Dissolve" ? saved.settings : undefined;
  const [left, right] = dissolve ? sides(dissolve.durationFrames, dissolve.alignment) : [];
  return { ...projection, transitionMenu: { inMenu: projection.transitionMenu.inMenu.map(entry), outsideMenu: projection.transitionMenu.outsideMenu.map(entry) },
    ...(dissolve ? { transitionEditSettings: dissolve } : {}),
    ...(dissolve && !fits(dissolve) ? { transitionEditProblem: `Insufficient source handles or adjacent clip duration: incoming lead-in needs ${left} frames (available ${lead}); outgoing tail needs ${right} frames (available ${tail}). Shorten, change alignment, or choose Cut where qualified.` } : {}) };
}
