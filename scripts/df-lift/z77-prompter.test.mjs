import assert from "node:assert/strict";
import { test } from "node:test";
import { checkedPrompterPair, createdAt, defaultPrompterOptions, missingCameraWarnings, passageName,
  prompterRequest, prompterRows, samePrompterHead, savedPrompterHead } from "../../packages/project-service-host/browser/next/z77-prompter-model.js";
const digest = "sha256:" + "a".repeat(64);
const head = { projectId: "synthetic", revision: 7, digest };
const saved = { project: { projectId: head.projectId }, head };
test("export pins the saved head, not pending or refused input", () => {
  assert.deepEqual(savedPrompterHead(saved), head);
  for (const state of [{ save: "saving" }, { restoreLocked: true }, { refused: true }, { sorting: true }]) {
    assert.equal(savedPrompterHead(saved, { state: () => ({ ...head, ...state }) }), null);
  }
  assert.equal(savedPrompterHead(saved, { hasRetainedInput: () => true }), null);
  assert.equal(samePrompterHead(head, { ...head, revision: 8 }), false);
  assert.equal(samePrompterHead(head, { ...head, projectId: "other" }), false);
});
test("settings map to the existing export contract", () => {
  assert.deepEqual(prompterRequest(head, defaultPrompterOptions()), {
    expectedRevision: 7, expectedDigest: digest, settings: {
      includeSectionNavigation: false, includeBeatNumbers: false, includeNonSpokenAnnotations: true,
    },
  });
  assert.equal(prompterRequest(head, { includeSectionNavigation: true, includeNonSpokenAnnotations: false }).settings.includeNonSpokenAnnotations, false);
});
test("a missing camera warning retains the real exported text and exact passage", () => {
  const warning = { code: "PROMPTER_HOST_VISIBILITY_UNRESOLVED", message: "Use OC", blockId: "row",
    passage: { startTokenId: "start", endTokenId: "end", text: "Read these words" } };
  const pair = { ...head, text: "[OC] Read these words", sidecarJson: "{}", textSha256: digest,
    sidecarSha256: digest, warnings: [warning] };
  assert.equal(checkedPrompterPair(pair, head), pair);
  assert.deepEqual(missingCameraWarnings(pair), [warning]);
  assert.deepEqual(missingCameraWarnings({ ...pair, warnings: [] }), []);
  assert.throws(() => checkedPrompterPair({ ...pair, revision: 8 }, head));
  assert.throws(() => checkedPrompterPair({ ...pair, warnings: [{ ...warning, passage: {} }] }, head));
});

test("isolated state fixtures contain real narration, direction and exactly one missing passage", async () => {
  const { z77FixtureDocument } = await import("./z77-prompter-fixture.mjs");
  for (const missing of [false, true]) {
    const fixture = z77FixtureDocument({ missing });
    const rows = fixture.activeDraft.blocks.filter(block => block.type === "narration");
    assert.equal(rows.length, 2);
    assert.equal(rows.filter(row => !row.primaryVisualSequence.slots.length).length, Number(missing));
    assert.equal(fixture.activeDraft.blocks.filter(block => block.type === "direction").length, 1);
  }
});

test("the page draws the exported text's own words and cues, in order", () => {
  const text = "[SECTION: The harbor]\n[OC] We start [turns (slowly)] here.\n\n[PAUSE]\n\n[VO] The tide, [OC] then [SAY: a\\]b = c] this.\n";
  const rows = prompterRows(text);
  assert.equal(rows.map(parts => parts.map(part => part.text).join("")).join("\n\n") + "\n", text);
  assert.deepEqual(rows.map(parts => parts.filter(part => part.kind !== "spoken").map(part => [part.kind, part.text])), [
    [["section", "[SECTION: The harbor]"], ["camera", "[OC]"], ["direction", "[turns (slowly)]"]], [["direction", "[PAUSE]"]],
    [["camera", "[VO]"], ["camera", "[OC]"], ["direction", "[SAY: a\\]b = c]"]]]);
  assert.deepEqual(prompterRows(""), []);
});

test("only the passages with no OC or VO are marked", () => {
  const mark = (text, ...missing) => prompterRows(text, missing.map(words => ({ passage: { text: words } })))
    .map(parts => parts.filter(part => part.unresolved).length);
  // The same opening on camera, a direction inside or before punctuation, and one that can't be found.
  assert.deepEqual(mark("[OC] So let’s look at the harbor.\n\n[OC] So let’s look [quietly] at the report.\n\n[OC] The tide [beat]. Then we left. [VO] More.\n",
    "Gone from this text", "So let’s look at the report.", "The tide. Then we left."), [0, 1, 1]);
  // The same words twice: both when both are open, neither when one was chosen.
  assert.deepEqual(mark("[OC] Again.\n\n[OC] Again.\n", "Again.", "Again."), [1, 1]);
  assert.deepEqual(mark("[OC] Again.\n\n[OC] Again.\n", "Again."), [0, 0]);
  assert.deepEqual(mark("[OC] Again.\n"), [0]);
});

test("a label may hold an opening bracket", () => {
  const text = "[SECTION: Act [1\\]]\n[OC] Words.\n";
  assert.deepEqual(prompterRows(text)[0].map(part => [part.kind, part.text]),
    [["section", "[SECTION: Act [1\\]]"], ["spoken", "\n"], ["camera", "[OC]"], ["spoken", " Words."]]);
});

test("names and times read as the approved pictures write them", () => {
  assert.equal(passageName("The final maintenance report arrived two weeks after"), "The final maintenance report arrived …");
  assert.equal(passageName("The next tide turned."), "The next tide turned.");
  assert.equal(createdAt(new Date(2026, 11, 13, 9, 40)), "13 Dec, 9:40 am");
  assert.equal(createdAt(new Date(2026, 0, 2, 0, 5)), "2 Jan, 12:05 am");
  assert.equal(createdAt(new Date(2026, 0, 2, 12, 5)), "2 Jan, 12:05 pm");
});

const load = async name => JSON.parse(await (await import("node:fs/promises")).readFile(new URL("../../design/fidelity/" + name, import.meta.url)));

test("both states and every measured part are compared at both viewports", async () => {
  const { stateHook } = await import("./z77-prompter.measure-state.mjs");
  const { regions } = await load("regions/z77.json");
  for (const region of regions) {
    assert.deepEqual(region.viewports, ["1280x800", "1024x768"]);
    assert.equal(stateHook.matches(region), true);
    assert.deepEqual(stateHook.plan(region).query, { float: "prompter" });
    if (region.status === "pending") assert.match(region.note, /(?:Pending|Approved difference): /u, region.id);
  }
  assert.deepEqual(regions.filter(region => region.status === "locked").map(region => region.id),
    ["intro", "annotations-name", "sections-name", "paper-heading", "note"].map(name => "s04.dfz-z77.base." + name));
  for (const state of ["base", "missing-camera"]) for (const part of ["column", "actions"])
    assert.ok(regions.some(region => region.id === "s04.dfz-z77." + state + "." + part && region.state === "s04." + state));
  const plan = id => stateHook.plan(regions.find(region => region.id === id));
  assert.notEqual(plan("s04.dfz-z77.base.column").provisionFixture, plan("s04.dfz-z77.missing-camera.column").provisionFixture);
});

test("the capture may POST only the prompter read, and only for this page", async () => {
  const { stateHook } = await import("./z77-prompter.measure-state.mjs");
  const { unexpectedCaptureRequests } = await import("./measure-seed.mjs");
  const [region] = (await load("regions/z77.json")).regions, plan = stateHook.plan(region);
  const origin = "http://127.0.0.1:1", at = path => origin + "/authoring/projects/00000000-0000-4000-8000-000000000001" + path;
  const read = { method: "POST", url: at("/prompter-export") };
  assert.deepEqual(unexpectedCaptureRequests([{ method: "GET", url: at("/document") }, read], origin, plan), []);
  assert.deepEqual(unexpectedCaptureRequests([read], origin, {}), [read]);
  for (const refused of [{ method: "PUT", url: at("/document") }, { method: "POST", url: at("/document") }, { method: "POST", url: at("/prompter-export/x") },
    { method: "POST", url: at("/prompter-export?x=1") }, { method: "POST", url: read.url.replace(":1/", ":2/") }])
    assert.deepEqual(unexpectedCaptureRequests([refused], origin, plan), [refused]);
});

test("S04 is drawn with the shared stylesheet it links, byte for byte", async () => {
  const { designs } = await load("references.json");
  const css = "issue32-shared-system-v1.0.0.css", supplied = designs.find(design => design.id === "s04-s05-prompter").supplements;
  const original = designs.find(design => design.id === "s01-s03-v3").source;
  assert.equal(supplied.root, original.root);
  assert.deepEqual(supplied.files, { [css]: { ...original.files[css], stageAs: css } });
  // The staged copy holds S04's own files unchanged, with the stylesheet beside them.
  const { mkdtemp, readFile, readdir, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { stageDesign, REPOSITORY_ROOT } = await import("../visual-fidelity.mjs");
  const s04 = designs.find(design => design.id === "s04-s05-prompter"), stagingRoot = await mkdtemp(join(tmpdir(), "vera-s04-"));
  try {
    const staged = await stageDesign(s04, { stagingRoot });
    assert.deepEqual((await readdir(staged)).sort(), [...Object.keys(s04.source.files), css].sort());
    for (const name of await readdir(staged)) {
      const root = name === css ? supplied.root : s04.source.root;
      assert.deepEqual(await readFile(join(staged, name)), await readFile(join(REPOSITORY_ROOT, root, name)), name);
    }
  } finally { await rm(stagingRoot, { recursive: true, force: true }); }
});
