import assert from "node:assert/strict";
import { test } from "node:test";
import { checkedPrompterPair, defaultPrompterOptions, missingCameraWarnings,
  prompterRequest, samePrompterHead, savedPrompterHead } from "../../packages/project-service-host/browser/next/z77-prompter-model.js";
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

test("both states have pending body and action regions at both viewports", async () => {
  const { readFile } = await import("node:fs/promises");
  const { stateHook } = await import("./z77-prompter.measure-state.mjs");
  const { regions } = JSON.parse(await readFile(new URL("../../design/fidelity/regions/z77.json", import.meta.url)));
  assert.equal(regions.length, 4);
  for (const region of regions) {
    assert.equal(region.status, "pending");
    assert.deepEqual(region.viewports, ["1280x800", "1024x768"]);
    assert.equal(stateHook.matches(region), true);
    assert.deepEqual(stateHook.plan(region).query, { float: "prompter" });
  }
  assert.notEqual(stateHook.plan(regions[0]).provisionFixture, stateHook.plan(regions[2]).provisionFixture);
});
