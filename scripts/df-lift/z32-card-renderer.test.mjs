import assert from "node:assert/strict";
import { test } from "node:test";
import { z32CardData, z32Rows } from "../../packages/project-service-host/browser/next/z32-card-model.js";
import { createZ32Card, z32Bindings, z32Template } from "../../packages/project-service-host/browser/next/z32-card-renderer.js";
import { thumbnailArtAvailable } from "../../packages/project-service-host/browser/next/view-thumbnails.js";
import { cardMenu, visualOf } from "../../packages/project-service-host/browser/next/z51-visual-menus.js";

const baseURI = "http://localhost:4312/next/";
// Non-enumerable, so a root still serializes.
const adopt = (node, parent) => Object.defineProperty(node, "parent", { value: parent, configurable: true });
const mockDocument = {
  baseURI,
  createTextNode: text => ({ text }),
  createElement: tag => mockDocument.createElementNS(null, tag),
  createElementNS: (_, tag) => ({
    tag, localName: tag, attrs: {}, children: [],
    querySelectorAll(selector) { return elements(this).filter(node => selector.split(", ").includes(node.tag)); },
    setAttribute(key, value) { this.attrs[key] = value; },
    hasAttribute(key) { return Object.hasOwn(this.attrs, key); },
    removeAttribute(key) { delete this.attrs[key]; },
    addEventListener(type, listener) {
      if (!this.events) Object.defineProperty(this, "events", { value: {} });
      this.events[type] = listener;
    },
    append(...children) { for (const child of children) { adopt(child, this); this.children.push(child); } },
    replaceWith(node) {
      adopt(node, this.parent);
      this.parent.children.splice(this.parent.children.indexOf(this), 1, node);
    },
    remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); },
    querySelector(selector) {
      return elements(this).find(node => selector === '[data-df-node="' + node.attrs["data-df-node"] + '"]') ?? null;
    },
  }),
};
const elements = node => node.children ? [node, ...node.children.flatMap(elements)] : [];
const creditInput = node => node.tag === "input" && node.type === "checkbox";
const holdInput = node => node.tag === "input" && !creditInput(node);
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
    displayOrdinal: 2, placement: "content", holdSeconds: null,
    rowName: "When the harbor… Its painted doors", rowWords: true, swappable: false, ...extra };
}

test("#2519 credit change keeps its own refresh hold until the exact receipt is resolved", async () => {
  const basis = { credit: "Saved credit", show: false };
  const mounted = {}, model = card(picked, { stillCredit: { show: false, basis } });
  let finishBasis, held = false, writes = 0;
  const edits = {
    writable: true,
    holdBlurRefresh(options) {
      assert.deepEqual(options, { stillCredit: true });
      held = true;
      return async () => { held = false; };
    },
    stillCreditBasis(document, captured, choice) {
      assert.equal(document, mounted);
      assert.equal(captured, basis);
      assert.equal(choice, true);
      assert.equal(held, true);
      return new Promise(resolve => { finishBasis = resolve; });
    },
    async visual(rowId, intent) {
      assert.equal(held, true);
      assert.equal(rowId, model.rowId);
      assert.deepEqual(intent, { kind: "still_credit_intent", basis, show: true });
      writes++;
      return { ok: true };
    },
  };
  const root = createZ32Card(mockDocument, model, "1280x800", "editor", edits, mounted);
  root.isConnected = true;
  const input = elements(root).find(creditInput);
  assert.equal(input.disabled, false);
  input.checked = true;
  const change = input.events.change();
  assert.equal(held, true);
  assert.equal(input.disabled, true);
  assert.equal(writes, 0);
  finishBasis(basis);
  await change;
  assert.equal(writes, 1);
  assert.equal(held, false);
  assert.equal(input.checked, true);
});

test("every captured template binds every slot at both viewports; literal text and inert controls", () => {
  const cases = [
    [card(picked), "producer", "still-default"],
    [card(picked), "viewer", "still-viewer"],
    [card(unpicked), "editor", "still-default"],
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
      const media = elements(root).filter(n => Object.hasOwn(n.attrs, "data-view-thumbnail"));
      assert.equal(media.length, suffix === "undefined" ? 0 : 1);
      if (media.length) {
        assert.equal(media[0].attrs["data-view-thumbnail"], "design");
        assert.equal(media[0].attrs["data-df-node"], suffix === "still-standalone" ? "0.2.0" : "0.1.0");
        assert.equal(media[0].parent.attrs["data-view-thumbnail-body"], "");
      }
      // Not wired yet: r36's focus order and semantics stay; CSS says "Not available yet".
      assert.equal(root.attrs["aria-disabled"], undefined);
      assert.equal(root.attrs.tabindex, "0");
      assert.ok(textOf(root).includes(literal));

      assert.ok(root.attrs["aria-label"].includes(literal));
      assert.ok(!elements(root).some(n => n.tag === "img"));
      const credits = elements(root).filter(creditInput);
      assert.equal(credits.length, model.stillCredit && suffix !== "still-viewer" ? 1 : 0);
      for (const input of credits) {
        assert.equal(input.attrs["data-still-credit"], "");
        assert.equal(input.checked, model.stillCredit.show);
        assert.equal(input.disabled, true);
        assert.equal(textOf(input.parent), "Show credit on screen");
      }
      for (const element of elements(root)) {
        assert.ok(Object.keys(element.attrs).every(key => !/^(?:on|src|href|style|contenteditable|poster|formaction)/iu.test(key)));
        if (creditInput(element)) continue;
        if (["select", "input", "button"].includes(element.tag)) {
          assert.equal(element.attrs.disabled, undefined);
          assert.equal(element.attrs["data-z32-unwired"], "");
        }
        if (element.tag === "input") assert.equal(element.attrs.readonly, "");
        if (element.tag === "button") assert.equal(element.attrs.type, "button");
      }
      assert.equal(elements(root).filter(n => n.tag === "button").length, suffix === "still-viewer" ? 0 : 1);
      if (suffix === "still-standalone") assert.equal(elements(root).find(holdInput).attrs.value, "2.5");
      if (suffix === "undefined") assert.deepEqual(elements(root).filter(n => n.tag === "option").map(n => n.attrs.value),
        ["undefined", "oc", "clip", "still", "capture", "graphic", "placeholder", "needfind"]);
      if (model.pending) assert.equal(root.attrs["data-z32-media"], "none");
    }
  }
});

test("viewer role is derived by caller, not query; waiting and missing media remain truthful", () => {
  for (const role of [null, "viewer", "role-producer", undefined]) assert.equal(z32Template(card(picked), role).name, "z32-still-viewer");
  const waiting = createZ32Card(mockDocument, card(unpicked, { placement: "waiting", displayOrdinal: null }), "1280x800", "editor");
  assert.equal(waiting.attrs["aria-label"], "Still Image, " + literal + ". Waiting to attach to words. — activate for details");
  assert.equal(createZ32Card(mockDocument, card(picked), "1280x800", "producer").attrs["data-z32-media"], "unavailable");
  assert.equal(createZ32Card(mockDocument, card(unpicked), "1280x800", "producer").attrs["data-z32-media"], "none");
});

test("#2248 the standalone Hold input saves only its exact placement; invalid, cancelled and duplicate edits do not write", async () => {
  const calls = [];
  const edits = { writable: true, async visual(...args) { calls.push(args); return { ok: true }; } };
  const model = card(picked, { occurrenceId: "saved-payload", placement: "standalone", rowWords: false,
    holdSeconds: "2.5", canEditHold: true });
  const root = createZ32Card(mockDocument, model, "1280x800", "editor", edits);
  root.isConnected = true;
  const input = elements(root).find(holdInput);
  assert.equal(input.attrs["data-z32-unwired"], undefined);
  assert.equal(input.attrs.readonly, undefined);
  let message;
  input.setCustomValidity = value => { message = value; };
  input.reportValidity = () => assert.match(message, /positive/);
  const key = key => input.events.keydown({ key, preventDefault() {}, stopPropagation() {} });
  input.value = "1.0009";
  await input.events.change();
  assert.equal(input.value, "2.5");
  input.value = "7";
  await key("Escape");
  assert.equal(input.value, "2.5");
  input.value = "2.500";
  await input.events.change();
  assert.equal(input.value, "2.5");
  assert.deepEqual(calls, []);
  input.value = "1.001";
  await key("Enter");
  await input.events.change();
  assert.deepEqual(calls, [["saved-row", {
    kind: "set_visual_only_hold", rowId: "saved-row", payloadId: "saved-payload", holdSeconds: 1.001,
  }, "Set visual hold"]]);
  assert.equal(input.value, "1.001");
  edits.writable = false;
  input.value = "5";
  await input.events.change();
  assert.equal(input.value, "1.001");
  assert.equal(calls.length, 1);
  for (const role of ["editor", "producer", "viewer"]) {
    const denied = createZ32Card(mockDocument, { ...model, canEditHold: false }, "1024x768", role, edits);
    const field = elements(denied).find(holdInput);
    if (role === "viewer") assert.equal(field, undefined);
    else assert.equal(field.attrs.readonly, "");
  }
  assert.equal(elements(createZ32Card(mockDocument, model, "1024x768", "editor", edits))
    .find(holdInput).attrs.readonly, "");
  edits.writable = true;
  assert.equal(elements(createZ32Card(mockDocument, model, "1024x768", "viewer", edits))
    .find(holdInput), undefined);
});

test("#2248 a pending or refused hold cannot create a second write, and the default remains unset until edited", async () => {
  const calls = [];
  let resolve;
  const edits = { writable: true, visual(...args) {
    calls.push(args);
    return new Promise(done => { resolve = done; });
  } };
  const model = card(picked, { occurrenceId: "saved-payload", placement: "standalone", rowWords: false,
    holdSeconds: null, canEditHold: true });
  const root = createZ32Card(mockDocument, model, "1024x768", "producer", edits);
  root.isConnected = true;
  const input = elements(root).find(holdInput);
  assert.equal(input.attrs.value, "");
  assert.equal(input.attrs.readonly, undefined);
  input.value = "4";
  const commit = input.events.change();
  assert.equal(input.readOnly, true);
  const duplicate = input.events.change();
  assert.equal(calls.length, 1);
  await duplicate;
  resolve({ ok: false });
  await commit;
  assert.equal(input.value, "");
  assert.equal(input.readOnly, false);
  root.isConnected = false;
  input.value = "7";
  const detached = input.events.change();
  assert.equal(calls.length, 1);
  await detached;
});

const named = node => elements(node).find(n => n.attrs.role === "img");
const kinds = new Map([["still", picked], ["capture", capture], ["placeholder", placeholder], ["need", need], ["undefined", undefinedPayload]]);
const one = (payload, extra) => card({ ...payload, ...(payload.researchStill ? { researchStill: { title: "Harbor entrance overview" } } : {}),
  ...(payload.displayName ? { displayName: "Harbor entrance overview" } : {}),
  ...(payload.description ? { description: "Harbor entrance overview" } : {}),
  ...(payload.source?.description ? { source: { ...payload.source, description: "Harbor entrance overview" } } : {}),
}, extra);

test("r36's own card labels, from the saved row's words and the saved visual (cardAria, defaultNote, stripAria)", () => {
  const row = { rowName: "When the harbor… Its painted doors had swollen…", displayOrdinal: 1, swappable: true };
  const label = (payload, extra = {}, role = "editor") =>
    createZ32Card(mockDocument, one(payload, { ...row, ...extra }), "1280x800", role).attrs["aria-label"];
  // Exactly the labels r36 draws for s01's first visual, after Change type… (S03 r36, s03.default).
  assert.equal(label(picked), "“When the harbor… Its painted doors had swollen…”, visual 1, Still Image, Harbor entrance overview. " +
    "Full-frame still image. Narration is VO over this range. — activate for details.");
  assert.equal(label(picked, {}, "viewer"), label(picked));
  assert.equal(label(capture), "“When the harbor… Its painted doors had swollen…”, visual 1, Web Capture, Harbor entrance overview. " +
    "Full-frame web capture. Narration is VO over this range. — activate for details.");
  assert.equal(label(need), "“When the harbor… Its painted doors had swollen…”, visual 1, Need to Find, Harbor entrance overview. " +
    "Full-frame visual request. Narration is VO over this range; found footage replaces the request without changing its row-local ordinal or exact anchors. — activate for details.");
  // A placeholder never swaps (the model's swappable), so r36 leaves no trailing full stop.
  assert.equal(label({ ...placeholder, source: { kind: "intentional_placeholder", text: "Harbor entrance overview" } }, { swappable: false }),
    "“When the harbor… Its painted doors had swollen…”, visual 1, Onscreen Placeholder, Harbor entrance overview. " +
    "Full-frame placeholder. Narration is VO over this range until the future visual is designed; replacing it keeps the same ordinal and anchors. — activate for details");
  assert.equal(label(undefinedPayload, { displayOrdinal: null }), "Visual Undefined, Harbor entrance overview.");
  // A single visual cannot swap; a row with no spoken words has no row name or ordinal in the label.
  assert.equal(label(picked, { swappable: false }), "“When the harbor… Its painted doors had swollen…”, visual 1, Still Image, Harbor entrance overview. " +
    "Full-frame still image. Narration is VO over this range. — activate for details");
  assert.equal(label(picked, { rowWords: false, swappable: false }),
    "Still Image, Harbor entrance overview. Visual-only row timed by duration; there are no narration anchors. — activate for details");
  assert.equal(label(picked, { placement: "standalone", rowWords: false, displayOrdinal: null, swappable: false }),
    "Still Image, Harbor entrance overview. Visual-only row timed by duration; there are no narration anchors. — activate for details");
});

test("r36's thumbnail words, hold and type labels, and the selected type", () => {
  const make = (payload, extra = {}) => createZ32Card(mockDocument, one(payload, extra), "1280x800", "editor");
  for (const payload of [picked, capture, need]) assert.equal(named(make(payload)).attrs["aria-label"], "Harbor entrance overview");
  assert.equal(textOf(named(make(picked))), "Harbor entrance overview");
  assert.equal(textOf(named(make(capture))), "Harbor entrance overview");
  assert.equal(textOf(named(make(need))), "NEED TO FIND");
  // r36 bigText: the placeholder's text up to its first dash or sentence end, at most 42 characters.
  const text = "Map of the harbor — drawn later. Second sentence here";
  const ph = make({ ...placeholder, source: { kind: "intentional_placeholder", text } });
  assert.equal(textOf(named(ph)), "Map of the harbor");
  assert.equal(named(ph).attrs["aria-label"], text);
  assert.equal(textOf(named(make({ ...placeholder, source: { kind: "intentional_placeholder", text: "First. Second." } }))), "First.");
  assert.equal(textOf(named(make({ ...placeholder, source: { kind: "intentional_placeholder", text: "x".repeat(60) } }))), "x".repeat(42));
  const hold = make(picked, { placement: "standalone", displayOrdinal: null, rowWords: false, holdSeconds: "4" });
  const input = elements(hold).find(holdInput);
  assert.equal(input.attrs["aria-label"], "Hold Harbor entrance overview for this many seconds");
  assert.equal(input.attrs.value, "4.0");
  assert.equal(elements(make(picked, { placement: "standalone", holdSeconds: "2.5" })).find(holdInput).attrs.value, "2.5");
  const undef = make(undefinedPayload);
  const select = elements(undef).find(n => n.tag === "select");
  assert.equal(select.attrs["aria-label"], "Visual type for this new visual in “When the harbor… Its painted doors”");
  // The saved type, Visual Undefined, is the first option, so the closed select shows it as r36 does.
  assert.equal(elements(select).find(n => n.tag === "option").attrs.value, "undefined");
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

test("a Viewer gets no editing control on any card shape; a saved hold and type stay readable", () => {
  const standalone = extra => card(picked, { placement: "standalone", displayOrdinal: null, rowWords: false, ...extra });
  const shapes = [card(picked), standalone({ holdSeconds: "2.5" }), standalone(), card(capture), card(pendingCapture),
    card(placeholder), card(need), card(undefinedPayload)];
  for (const model of shapes) {
    for (const role of ["viewer", null]) {
      for (const size of ["1280x800", "1024x768"]) {
        const root = createZ32Card(mockDocument, model, size, role);
        const all = elements(root);
        const where = model.kind + " " + model.placement;
        assert.deepEqual(all.filter(n => ["button", "input", "select"].includes(n.tag)).map(n => n.tag), [], where);
        assert.ok(!all.some(n => (n.attrs["aria-label"] ?? "").startsWith("Visual actions")), where);
        if (model.kind === "undefined") assert.ok(textOf(root).includes("Visual Undefined"), where);
        if (model.placement === "standalone") {
          assert.equal(textOf(root).includes("Hold"), model.holdSeconds !== null, where);
          if (model.holdSeconds !== null) assert.ok(textOf(root).includes("Hold2.5s"), textOf(root));
        }
      }
    }
  }
});

test("#1591: a Still Image's inert ⋯ keeps the approved design label before the menu owner binds capabilities", () => {
  const still = (id, extra = {}) => ({ ...picked, payloadId: id, ...extra });
  const row = (id, text, tokens, slots, unattachedVisuals = []) => ({ type: "narration", id, text, tokens,
    primaryVisualSequence: { slots: slots.map(([slotId, payload, relation]) =>
      ({ kind: "content", id: slotId, payload, relation: relation ?? { kind: "base" } })) }, unattachedVisuals });
  const saved = { activeDraft: { blocks: [
    row("words", "Fog rolls in.", [{ value: "Fog" }], [["picked", still("p1")], ["unpicked", { ...unpicked, payloadId: "p2" }],
      ["cutaway", still("p3"), { kind: "cutaway" }],
      ["pinned", still("p4", { researchClip: { researchProjectId: "rp", clipId: "c" } })]],
      [{ slotId: "waiting", payload: still("p5") }]),
    row("blank", "", [], [["no-words", still("p6")]]),
    row("directions", "[pause]", [{ value: "[pause]", spoken: false }], [["unspoken", still("p7")]]),
    { type: "visual_only", id: "hold", payload: still("p8") },
  ] } };
  const reselect = "Visual actions: Rename, Reselect range, Change type, Comment, Delete";
  const plain = "Visual actions: Rename, Change type, Comment, Delete";
  const expected = { picked: reselect, unpicked: reselect, cutaway: reselect, pinned: reselect,
    waiting: plain, "no-words": plain, unspoken: plain };
  const seen = [];
  for (const model of z32Rows(saved).flatMap(item => item.cards)) {
    const menu = cardMenu(visualOf(saved, model.rowId, model.occurrenceId));
    for (const role of ["producer", "editor"]) {
      for (const size of ["1280x800", "1024x768"]) {
        const name = elements(createZ32Card(mockDocument, model, size, role))
          .find(node => node.attrs["aria-haspopup"] === "menu").attrs["aria-label"];
        if (model.placement === "standalone") {
          // Nothing in its menu works yet, so the ⋯ is disabled and opens no menu (mountVisualMenus).
          assert.ok(menu.items.every(item => !item.action));
          assert.equal(name, "Visual actions: Trim, Change type, Stash, Comment, Delete");
          continue;
        }
        assert.ok(menu.items.every(item => item.action), "only supported entries may be mounted");
        assert.equal(name, expected[model.occurrenceId], model.occurrenceId);
      }
    }
    if (model.placement !== "standalone") seen.push(model.occurrenceId);
  }
  assert.deepEqual(seen.sort(), Object.keys(expected).sort());
});

test("#2228: selected still and capture tiles remain previewable without authorizing a saved URL", () => {
  const url = "https://unverified.invalid/still.png";
  for (const payload of [picked, capture, visual("image", { kind: "url", url }, { displayName: "Chosen picture" })]) {
    for (const role of ["producer", "viewer"]) {
      const root = createZ32Card(mockDocument, card(payload), "1280x800", role);
      const tile = elements(root).find(n => Object.hasOwn(n.attrs, "data-view-thumbnail"));
      assert.equal(root.attrs["data-z32-selected"], "true");
      assert.equal(root.attrs["data-z32-media"], "unavailable");
      assert.equal(tile.attrs["data-view-thumbnail"], "design");
      assert.equal(thumbnailArtAvailable(tile.attrs["data-view-thumbnail"]), true);
      assert.ok(textOf(tile).length > 0);
      assert.ok(!JSON.stringify(root).includes(url));
      assert.ok(!elements(root).some(n => Object.keys(n.attrs).some(key => /^(?:src|href|style)$/u.test(key))));
    }
  }
});
