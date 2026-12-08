import assert from "node:assert/strict";
import { test } from "node:test";
import { z32CardData } from "../../packages/project-service-host/browser/next/z32-card-model.js";
import { createZ32Card, z32Bindings, z32Template } from "../../packages/project-service-host/browser/next/z32-card-renderer.js";

const baseURI = "http://localhost:4312/next/";
const mockDocument = {
  baseURI,
  createTextNode: text => ({ text }),
  createElementNS: (_, tag) => ({
    tag, attrs: {}, children: [],
    setAttribute(key, value) { this.attrs[key] = value; },
    append(child) { this.children.push(child); },
    querySelector(selector) {
      return elements(this).find(node => selector === '[data-df-node="' + node.attrs["data-df-node"] + '"]') ?? null;
    },
  }),
};
const elements = node => node.children ? [node, ...node.children.flatMap(elements)] : [];
const textOf = node => node.text ?? node.children.map(textOf).join("");
const literal = ' <img src=x onerror=alert(1)> & "quoted" ';
const visual = (pictureKind, source, extra = {}) =>
  ({ kind: "visual", payloadId: "saved-payload", pictureKind, source, ...extra });
const picked = visual("image", { kind: "media_reference", mediaReferenceId: "saved-media" },
  { researchStill: { title: literal, credit: "Saved credit" } });
const unpicked = visual("unresolved_visual", { kind: "unresolved_visual", wantedPictureKind: "image", description: literal });
const capture = visual("capture", { kind: "capture_revision", captureId: "cap", revisionId: "rev" }, { displayName: literal });
const pendingCapture = visual("unresolved_visual", { kind: "unresolved_visual", wantedPictureKind: "capture", description: literal });
const placeholder = visual("intentional_placeholder", { kind: "intentional_placeholder", text: literal });
const need = visual("unresolved_visual", { kind: "unresolved_visual", description: literal });
const undefinedPayload = { kind: "undefined", payloadId: "saved-payload", description: literal };
function card(payload, extra = {}) {
  return { ...z32CardData(payload), rowId: "saved-row", occurrenceId: "saved-slot", ordinal: 4,
    displayOrdinal: 2, placement: "content", holdSeconds: null, ...extra };
}

test("every captured template binds every slot at both viewports; literal text and inert controls", () => {
  const cases = [
    [card(picked), "producer", "still-default"],
    [card(picked), "viewer", "still-viewer"],
    [card(unpicked), "editor", "still-unpicked"],
    [card(picked, { placement: "standalone", displayOrdinal: null, holdSeconds: "2.5" }), "producer", "still-standalone"],
    [card(capture), "editor", "capture"],
    [card(pendingCapture), "editor", "capture"],
    [card(placeholder), "editor", "placeholder"],
    [card(need), "editor", "need-to-find"],
    [card(undefinedPayload), "editor", "undefined"],
  ];
  for (const [model, role, suffix] of cases) {
    const template = z32Template(model, role);
    assert.equal(template.name, "z32-" + suffix);
    for (const size of ["1280x800", "1024x768"]) {
      const values = z32Bindings(model, template, size);
      const expected = template.variants[size].slots.filter(s => s.kind !== "media").map(s => s.key).sort();
      assert.deepEqual(Object.keys(values).sort(), expected);
      const root = createZ32Card(mockDocument, model, size, role);
      assert.equal(root.attrs["data-df-variant"], size);
      assert.equal(root.attrs["data-df-lift"], template.name);
      assert.equal(root.attrs["data-slot"], model.occurrenceId);
      assert.equal(root.attrs["data-z32-row"], model.rowId);
      assert.equal(root.attrs["data-z32-payload"], model.payloadId);
      assert.equal(root.attrs["data-z32-kind"], model.kind);
      assert.equal(root.attrs["data-z32-placement"], model.placement);
      assert.equal(root.attrs["data-z32-order"], "4");
      assert.equal(root.attrs["data-z32-pending"], String(model.pending));
      assert.equal(root.attrs["data-z32-selected"], String(model.selected));
      assert.equal(template.variants[size].slots.filter(s => s.kind === "media").length, suffix === "undefined" ? 0 : 1);
      assert.equal(root.attrs["aria-disabled"], "true");
      assert.ok(textOf(root).includes(literal));
      assert.ok(root.attrs["aria-label"].includes(literal));
      assert.ok(!elements(root).some(n => n.tag === "img"));
      for (const element of elements(root)) {
        assert.ok(Object.keys(element.attrs).every(key => !/^(?:on|src|href|style|contenteditable|poster|formaction)/iu.test(key)));
        if (["select", "input"].includes(element.tag)) assert.equal(element.attrs.disabled, "");
        if (element.tag === "button") assert.equal(element.attrs.type, "button");
      }
      assert.equal(elements(root).filter(n => n.tag === "button").length, suffix === "still-viewer" ? 0 : 1);
      if (suffix === "still-standalone") assert.equal(elements(root).find(n => n.tag === "input").attrs.value, "2.5");
      if (suffix === "undefined") assert.deepEqual(elements(root).filter(n => n.tag === "option").map(n => n.attrs.value),
        ["undefined", "oc", "clip", "still", "capture", "graphic", "placeholder", "needfind"]);
      if (model.pending) assert.equal(root.attrs["data-z32-media"], "none");
    }
  }
});

test("viewer role is derived by caller, not query; waiting and missing media remain truthful", () => {
  for (const role of [null, "viewer", "role-producer", undefined]) assert.equal(z32Template(card(picked), role).name, "z32-still-viewer");
  const waiting = createZ32Card(mockDocument, card(unpicked, { placement: "waiting", displayOrdinal: null }), "1280x800", "editor");
  assert.match(waiting.attrs["aria-label"], /Waiting to attach to words/);
  assert.match(waiting.attrs["aria-label"], /Media not selected/);
  assert.doesNotMatch(waiting.attrs["aria-label"], /^Visual [0-9]/);
  assert.equal(createZ32Card(mockDocument, card(picked), "1280x800", "producer").attrs["data-z32-media"], "unavailable");
});

test("no active URLs or dynamic styling, including safe-but-unresolved same-origin URLs", () => {
  for (const [url, expected] of [["/asset/a", "safe-url-unresolved"], ["https://evil.invalid/a", "unavailable"],
    ["javascript:alert(1)", "unavailable"], ["data:image/png;base64,AAAA", "unavailable"]]) {
    const root = createZ32Card(mockDocument, card(visual("image", { kind: "url", url })), "1024x768", "editor");
    assert.equal(root.attrs["data-z32-media"], expected);
    assert.ok(!JSON.stringify(root).includes(url));
  }
  assert.throws(() => createZ32Card(mockDocument, card(picked), "unknown", "editor"), /viewport/);
  assert.throws(() => z32Template({ kind: "unknown" }, "editor"), /kind/);
  const template = z32Template(card(picked), "editor");
  // Reversible, synchronous descriptor mutations exercise the slot guards.
  const slots = template.variants["1280x800"].slots;
  slots.push({ key: "new-slot", kind: "text" });
  try { assert.throws(() => z32Bindings(card(picked), template, "1280x800"), /binding mismatch/); }
  finally { slots.pop(); }
  const mediaIndex = slots.findIndex(s => s.kind === "media");
  const [media] = slots.splice(mediaIndex, 1);
  try { assert.throws(() => z32Bindings(card(picked), template, "1280x800"), /media slot mismatch/); }
  finally { slots.splice(mediaIndex, 0, media); }
});
