import assert from "node:assert/strict";
import { test } from "node:test";
import { labelFor } from "./95-z35-visual-chrome.seed-check.mjs";

const unresolved = { kind: "visual", pictureKind: "unresolved_visual" };
const wanted = wantedPictureKind => ({ kind: "unresolved_visual", wantedPictureKind });
const pin = { researchProjectId: "project", clipId: "clip" };
const blockFor = payload => ({ primaryVisualSequence: { slots: [
  { id: "other", payload: { kind: "visual", pictureKind: "graphic" } },
  { id: "base", payload },
] } });

// Literal saved-data expectations, independent of the browser renderer/card owner.
const cases = [
  ["pinned unresolved", { ...unresolved, researchClip: pin }, "↩ Footage 2 resumes"],
  ["pin takes precedence over wanted image", { ...unresolved, researchClip: pin, source: wanted("image") }, "↩ Footage 2 resumes"],
  ["missing clip id", { ...unresolved, researchClip: { researchProjectId: "project" }, source: wanted("image") }, "↩ Still Image 2 resumes"],
  ["empty clip id", { ...unresolved, researchClip: { ...pin, clipId: "" } }, "↩ Need to Find 2 resumes"],
  ["missing project id", { ...unresolved, researchClip: { clipId: "clip" } }, "↩ Need to Find 2 resumes"],
  ["non-string pin id", { ...unresolved, researchClip: { ...pin, researchProjectId: 7 } }, "↩ Need to Find 2 resumes"],
  ["wanted image", { ...unresolved, source: wanted("image") }, "↩ Still Image 2 resumes"],
  ["wanted capture", { ...unresolved, source: wanted("capture") }, "↩ Web Capture 2 resumes"],
  ["unsupported wanted clip", { ...unresolved, source: wanted("clip") }, "↩ Visual 2 resumes"],
  ["unknown wanted kind", { ...unresolved, source: wanted("constructor") }, "↩ Visual 2 resumes"],
  ["ordinary unresolved", unresolved, "↩ Need to Find 2 resumes"],
  ["clip", { kind: "visual", pictureKind: "clip" }, "↩ Footage 2 resumes"],
  ["image", { kind: "visual", pictureKind: "image" }, "↩ Still Image 2 resumes"],
  ["capture", { kind: "visual", pictureKind: "capture" }, "↩ Web Capture 2 resumes"],
  ["graphic", { kind: "visual", pictureKind: "graphic" }, "↩ Graphic 2 resumes"],
  ["placeholder", { kind: "visual", pictureKind: "intentional_placeholder" }, "↩ Placeholder 2 resumes"],
  ["wall of text", { kind: "visual", pictureKind: "wall_of_text" }, "↩ Visual 2 resumes"],
  ["quote picture", { kind: "visual", pictureKind: "image", researchQuotePicture: {} }, "↩ Visual 2 resumes"],
  ["unknown picture kind", { kind: "visual", pictureKind: "constructor" }, "↩ Visual 2 resumes"],
];
for (const [name, payload, expected] of cases) {
  test("saved return label: " + name, () => {
    assert.equal(labelFor(blockFor(payload), { slot: "base", kind: "visual", ordinal: 2 }), expected);
  });
}
test("camera, undefined and missing ordinal retain exact wording and spacing", () => {
  assert.equal(labelFor({}, { kind: "on_camera" }), "↩ OC resumes");
  assert.equal(labelFor(blockFor({ kind: "undefined" }), { slot: "base", kind: "undefined", ordinal: null }), "↩ Undefined  resumes");
  assert.equal(labelFor(blockFor({ kind: "visual", pictureKind: "clip" }), { slot: "base", kind: "visual", ordinal: null }), "↩ Footage  resumes");
});
