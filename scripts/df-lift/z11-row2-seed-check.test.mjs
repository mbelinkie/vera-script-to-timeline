import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSeededViewerComments } from "./40-z11-row2.seed-check.mjs";

const wired = { tag: "button", "data-z11-tab": "comments" };
function rowWith(...markers) {
  return {
    locator(selector) {
      assert.ok(["[data-cmt-view-btn]", "button[data-cmt-view-btn]"].includes(selector));
      const matches = selector.startsWith("button") ? markers.filter(marker => marker.tag === "button") : markers;
      return {
        count: async () => matches.length,
        async getAttribute(name) {
          assert.equal(matches.length, 1, "strict locator");
          return matches[0][name] ?? null;
        },
      };
    },
  };
}

test("seeded Viewer Comments requires one real wired button", async () => {
  await assertSeededViewerComments(rowWith(wired));
  for (const [markers, message] of [
    [[], /one Comments marker/],
    [[wired, wired], /one Comments marker/],
    [[wired, { tag: "span" }], /one Comments marker/],
    [[{ ...wired, tag: "span" }], /one Comments button/],
    [[{ tag: "button", "data-z11-unwired": "" }], /must be wired/],
    [[{ tag: "button" }], /must be wired/],
    [[{ ...wired, "data-z11-tab": "stash" }], /must be wired/],
    [[{ ...wired, "data-z11-unwired": "" }], /must not be unwired/],
  ]) {
    await assert.rejects(assertSeededViewerComments(rowWith(...markers)), message);
  }
});
