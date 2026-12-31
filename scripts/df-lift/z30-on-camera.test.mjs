import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";
import { captureCameraFraming, cameraFramingFor, cameraTypeFor, fullCameraCards, liveCameraCard } from "../../packages/project-service-host/browser/next/z30-on-camera-data.js";
import { mountCamera, cameraViewer, PRESENTER } from "../../packages/project-service-host/browser/next/z30-on-camera.js";
import { stateHook } from "./z30-on-camera.measure-state.mjs";
import { resolveState, withMeasurementState } from "./measure-region.mjs";

test("Z30 standalone Wide cards replay locked state controls; exact Viewer tuples use the real session", async () => {
  const { regions, states } = await loadFidelityInputs();
  const camera = regions.regions.filter(stateHook.matches);
  assert.equal(camera.length, 4);
  for (const name of ["s03.default", "s03.role-viewer"]) {
    const state = states.states.find(item => item.id === name);
    const standalone = camera.find(region => region.id === "s03.dfz-z30-oc-wide." + name.slice(4));
    assert.equal(standalone.state, undefined);
    assert.equal(standalone.reference.design, state.design);
    assert.deepEqual(standalone.design.window, state.window);
    assert.deepEqual(standalone.design.setup, [
      ...state.viewportSetup["1024x768"].map(step => ({ ...step, viewport: "1024x768" })),
      ...state.setup,
      { action: "focus", target: { selector: standalone.design.selector } },
    ]);
    const matching = camera.filter(region => region.id.endsWith("." + name.slice(4)));
    assert.equal(matching.length, 2);
    for (const region of matching) {
      const plan = stateHook.plan(region);
      // Viewer states are measured only from a real viewer session (shared rule).
      if (name === "s03.role-viewer") {
        assert.equal(plan, null);
        assert.equal(region.authority, state.governing);
        assert.equal(resolveState(region, [stateHook], { role: "producer" }), null);
        const viewer = resolveState(region, [stateHook], { role: "viewer" });
        assert.deepEqual(viewer.query, {});
        assert.deepEqual(Object.keys(viewer).sort(), ["label", "query", "verify"]);
      }
      else assert.deepEqual(Object.keys(plan).sort(), ["label", "query", "verify"]);
    }
  }
});

test("Z30 Viewer plans refuse wrong tuple, account receipt, template, viewport and count around capture", async () => {
  const { regions } = await loadFidelityInputs();
  for (const framing of ["wide", "tight"]) {
    const region = regions.regions.find(r => r.id === "s03.dfz-z30-oc-" + framing + ".role-viewer");
    const session = { role: "viewer" };
    for (const state of [undefined, null, "s03.default", "s03.role-viewer", "s03.unsupported"]) {
      if (state !== region.state) assert.equal(resolveState({ ...region, state }, [stateHook], session), null);
    }
    assert.equal(resolveState({ ...region, id: region.id.replace(".role-viewer", ".other.role-viewer") },
      [stateHook], session), null);
    for (const role of [undefined, null, "producer", "editor"]) {
      assert.equal(stateHook.plan(region, { role }), null);
    }
    const plan = resolveState(region, [stateHook], session);
    for (const viewport of region.viewports) {
      const correct = { role: "viewer", mode: "account", template: "z30-oc-viewer-" + framing, viewport, count: 1 };
      const bad = [
        [{ role: "producer" }, /Viewer/], [{ role: "editor" }, /Viewer/], [{ role: undefined }, /Viewer/],
        [{ mode: "local" }, /account/], [{ mode: undefined }, /account/],
        [{ template: "z30-oc-" + framing }, /wrong seeded state/],
        [{ template: "z30-oc-viewer-" + (framing === "wide" ? "tight" : "wide") }, /wrong seeded state/],
        [{ viewport: viewport === "1280x800" ? "1024x768" : "1280x800" }, /viewport/],
        [{ count: 0 }, /matched 0/], [{ count: 2 }, /matched 2/],
      ];
      let live = correct;
      const page = {
        evaluate: async () => ({ mode: live.mode, role: live.role }),
        locator(selector) {
          assert.equal(selector, region.app.selector);
          return { count: async () => live.count, getAttribute: async key =>
            key === "data-df-lift" ? live.template : live.viewport };
        },
      };
      const args = { page, viewport };
      assert.equal(await withMeasurementState(plan, args, () => "captured"), "captured");
      for (const [patch, message] of bad) {
        live = { ...correct, ...patch };
        await assert.rejects(withMeasurementState(plan, args, () => assert.fail("capture before verification")), message);
        live = correct;
        let captures = 0;
        await assert.rejects(withMeasurementState(plan, args, () => {
          captures++;
          live = { ...correct, ...patch };
          return "untrusted capture";
        }), message);
        assert.equal(captures, 1);
      }
      live = correct;
    }
  }
});

function row(id = "row", words = "a b c d e f") {
  let offset = 0;
  const tokens = words ? words.split(" ").map((value, i) => {
    const startOffset = offset;
    offset += value.length + 1;
    return { id: id + i, value, startOffset, endOffset: offset - 1, spoken: true };
  }) : [];
  return { id, type: "narration", state: "active", text: words, tokens,
    primaryVisualSequence: { slots: [] } };
}
function anchor(r, n) {
  return { blockId: r.id, tokenId: r.tokens[n].id, quotedWord: r.tokens[n].value, affinity: "before" };
}
function slot(r, id, n, kind, framing, parent) {
  return { kind: "content", id, payload: { kind, ...(framing ? { framing } : {}) },
    boundaryBefore: n === 0 ? { kind: "row_start" } : { kind: "spoken_word", anchor: anchor(r, n) },
    relation: parent ? { kind: "cutaway", parentSlotId: parent } : { kind: n === 0 ? "base" : "sequential" } };
}
const expected = (slotId, framing, startTokenIndex, endTokenIndexExclusive) =>
  ({ slotId, framing, startTokenIndex, endTokenIndexExclusive });
test("full camera cards distinguish first after still, real same-shot return, changed framing and adjacent explicit framing", () => {
  const r = row();
  r.primaryVisualSequence.slots = [slot(r,"still",0,"visual"), slot(r,"oc",1,"on_camera","tight"),
    slot(r,"cut",2,"visual","", "oc"), { id:"return",kind:"return",parentSlotId:"oc",inpoint:anchor(r,3) },
    slot(r,"still2",4,"visual"), slot(r,"wide",5,"on_camera","wide")];
  assert.deepEqual(fullCameraCards(r), [expected("oc","tight",1,2), expected("wide","wide",5,6)]);
  r.primaryVisualSequence.slots = [slot(r,"oc1",0,"on_camera"), slot(r,"oc2",2,"on_camera","tight")];
  assert.deepEqual(fullCameraCards(r), [expected("oc1","tight",0,6)]);
});
test("stale anchors and missing returns never imply camera; empty saved base remains a full card", () => {
  const r = row();
  const root = slot(r,"oc",0,"on_camera");
  const cut = slot(r,"cut",2,"visual","", "oc");
  r.primaryVisualSequence.slots = [root, cut];
  assert.deepEqual(fullCameraCards(r), [expected("oc","wide",0,2)]);
  cut.boundaryBefore.anchor.quotedWord = "stale";
  assert.deepEqual(fullCameraCards(r), []);
  // A valid return does not establish coverage across an unresolved cutaway start.
  r.primaryVisualSequence.slots = [root, cut, { id: "return", kind: "return", parentSlotId: "oc", inpoint: anchor(r, 4) }];
  assert.deepEqual(fullCameraCards(r), []);
  r.primaryVisualSequence.slots = [root, root];
  assert.throws(() => fullCameraCards(r), /identity/);
  const empty = row("empty","");
  empty.primaryVisualSequence.slots = [slot(empty,"oc",0,"on_camera")];
  assert.deepEqual(fullCameraCards(empty), [expected("oc","wide",0,0)]);
  empty.plainDirection = true;
  assert.deepEqual(fullCameraCards(empty), []);
});
class Node {
  constructor(tag, attrs = {}) { this.tag = tag; this.attrs = attrs; this.children = []; this.style = {}; this.ownerDocument = dom; }
  addEventListener(name, callback) { (this.listeners ??= {})[name] = callback; }
  setAttribute(name,value) { this.attrs[name] = value; }
  getAttribute(name) { return this.attrs[name] ?? null; }
  hasAttribute(name) { return Object.hasOwn(this.attrs,name); }
  removeAttribute(name) { delete this.attrs[name]; }
  append(...children) { for (const child of children) this.insertBefore(child,null); }
  insertBefore(child, before) {
    child.remove(); child.parent = this;
    this.children.splice(before === null ? this.children.length : this.children.indexOf(before),0,child);
  }
  remove() { if (this.parent) { this.parent.children.splice(this.parent.children.indexOf(this),1); this.parent = null; } }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [
      ...(selector.startsWith("[") ? child.hasAttribute(selector.slice(1,-1)) ? [child] : [] : child.tag === selector ? [child] : []),
      ...child.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  get textContent() { return this.text ?? this.children.map(child => child.textContent).join(""); }
}
const dom = { createElementNS: (_,tag) => new Node(tag), createTextNode: text => Object.assign(new Node("#text"),{ text }) };
function fixture() {
  const a = row("a"), b = row("b");
  a.primaryVisualSequence.slots = [slot(a,"oc-a",0,"on_camera","tight")];
  b.primaryVisualSequence.slots = [slot(b,"still",0,"visual"),slot(b,"oc-b",2,"on_camera")];
  const saved = { activeDraft: { blocks: [a,b] } };
  const root = Object.assign(new Node("div"),{ id:"z20-script" });
  function block(r) {
    const node = new Node("div",{"data-z20-block":r.id,"data-rowband":r.id,"data-z20-kind":"row","data-z20-row-kind":"narration"});
    const right = new Node("div",{"data-z20-mount":"right","data-rowid":r.id});
    const strip = new Node("div",{"data-rowstrip":r.id});
    right.append(strip); node.append(right);
    return {node,right,strip};
  }
  const first = block(a), second = block(b);
  root.append(second.node,first.node);
  return {saved,root,first,second};
}
test("mount uses saved identity, sorted sibling cue order, inert framing, stable resize and owned disposal", () => {
  const f = fixture();
  const sibling = new Node("div",{"data-next-card-order":"99"});
  f.second.right.append(sibling);
  const m = mountCamera(f.root,f.saved,"1280x800",false);
  const a = f.first.right.children[1], b = f.second.right.children[1];
  assert.equal(a.getAttribute("data-z30-card"),"oc-a:0");
  assert.equal(b.getAttribute("data-z30-card"),"oc-b:2");
  assert.equal(f.second.right.children[2],sibling);
  const frames = n => n.querySelectorAll("button").filter(b => b.hasAttribute("data-frame"));
  assert.deepEqual(frames(a).map(n => n.getAttribute("aria-pressed")),["false","true"]);
  // r36's own labels and text, from the saved row's words; only the selected framing carries "✓ ".
  assert.deepEqual(frames(a).map(n => [n.getAttribute("aria-label"), n.textContent]),[["Wide","Wide"],["Tight","✓ Tight"]]);
  assert.deepEqual(frames(b).map(n => n.textContent),["✓ Wide","Tight"]);
  assert.deepEqual(frames(a).map(n => n.getAttribute("data-frame")),["a:oc-a:frame:wide","a:oc-a:frame:tight"]);
  const group = a.querySelectorAll("span").find(n => n.getAttribute("role") === "group");
  assert.equal(group.getAttribute("aria-label"),
    "Camera framing for “a b c d e…” On Camera — picture only, the presenter recording and dialogue continue");
  const menu = a.querySelector("[data-vmore]");
  assert.equal(menu.getAttribute("aria-label"),"Visual actions: Change type, Comment, Delete");
  assert.equal(b.querySelector("[data-vmore]").getAttribute("aria-label"), menu.getAttribute("aria-label"));
  assert.equal(menu.getAttribute("aria-haspopup"),"menu");
  // The presenter silhouette is r36's own picture for the saved framing, not sample media.
  const picture = n => n.querySelectorAll("span").find(s => s.getAttribute("role") === "img");
  assert.equal(picture(a).getAttribute("aria-label"),"On Camera");
  assert.equal(a.getAttribute("data-view-thumbnail-card"), "");
  assert.equal(a.children[1].getAttribute("data-view-thumbnail-body"), "");
  assert.equal(picture(a).getAttribute("data-view-thumbnail"), "design");
  assert.equal(picture(a).style.backgroundImage,'url("' + PRESENTER.tight + '")');
  assert.equal(picture(b).style.backgroundImage,'url("' + PRESENTER.wide + '")');
  assert.match(PRESENTER.tight,/^data:image\/svg\+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%20160%2090%22%3E%3Crect%20width%3D%22160%22/);
  // Unwired controls keep the design's focus order and say "Not available yet" on hover or focus (CSS).
  assert.ok([a,...a.querySelectorAll("button")].every(n => !n.hasAttribute("aria-disabled")));
  assert.equal(a.getAttribute("tabindex"),"0");
  assert.deepEqual(a.querySelectorAll("button").map(n => n.hasAttribute("data-z30-unwired")),[true,true,true]);
  m.resize("1024x768"); assert.equal(f.first.right.children[1],a);
  assert.equal(a.getAttribute("data-df-variant"),"1024x768");
  assert.equal(menu.getAttribute("aria-label"),"Visual actions: Change type, Comment, Delete");
  assert.throws(() => mountCamera(f.root,f.saved,"1280x800",false),/populated/);
  m.dispose(); m.dispose();
  assert.deepEqual(f.second.right.children,[f.second.strip,sibling]);
  assert.deepEqual(f.first.right.children,[f.first.strip]);
  for (const viewport of ["1280x800", "1024x768"]) {
    const v = mountCamera(f.root, f.saved, viewport, true);
    for (const [card, framing, label, key] of [
      [f.first.right.children[1], "tight", "Tight", "oc-a:0"],
      [f.second.right.children[1], "wide", "Wide", "oc-b:2"],
    ]) {
      assert.equal(card.getAttribute("data-z30-card"), key);
      assert.equal(card.getAttribute("data-z30-framing"), framing);
      assert.equal(card.getAttribute("data-df-lift"), "z30-oc-viewer-" + framing);
      assert.equal(card.getAttribute("data-df-variant"), viewport);
      assert.deepEqual(card.querySelectorAll("[data-r32framing]").map(n => n.textContent), ["Framing: " + label]);
      for (const selector of ["button", "[data-frame]", "[data-vmore]", "[data-z30-unwired]", "[tabindex]"]) {
        assert.equal(card.querySelectorAll(selector).length, 0, selector);
      }
      assert.deepEqual([card.getAttribute("role"), card.getAttribute("tabindex"), card.getAttribute("aria-expanded")],
        ["button", "0", "false"]);
      assert.equal(picture(card).style.backgroundImage, 'url("' + PRESENTER[framing] + '")');
      const alternate = viewport === "1280x800" ? "1024x768" : "1280x800";
      v.resize(alternate);
      assert.equal(card.getAttribute("data-df-variant"), alternate);
      v.resize(viewport);
    }
    v.dispose();
    assert.deepEqual(f.second.right.children,[f.second.strip,sibling]);
    assert.deepEqual(f.first.right.children,[f.first.strip]);
  }
  for (const receipt of [{}, {headerContext:{}}, {headerContext:{role:"unknown"}}, {headerContext:{role:"viewer"}}, {headerContext:{role:"researcher"}}]) {
    assert.equal(cameraViewer(receipt), true);
  }
  for (const receipt of [{headerContext:{role:"producer"}}, {headerContext:{role:"editor"}}]) {
    assert.equal(cameraViewer(receipt), false);
  }
});
test("identity failure and mount failure roll back all owned cards", () => {
  for (const corrupt of [
    f => f.second.right.setAttribute("data-rowid","a"),
    f => f.second.strip.setAttribute("data-rowstrip","a"),
    f => f.second.node.remove(),
    f => f.saved.activeDraft.blocks.push(f.saved.activeDraft.blocks[0]),
    f => f.second.right.insertBefore = () => { throw Error("publication failed"); },
  ]) {
    const f = fixture(); corrupt(f);
    assert.throws(() => mountCamera(f.root,f.saved,"1280x800",false),/slot|strip|identity|publication/);
    assert.equal(f.root.querySelector("[data-z30-card]"),null);
  }
});

test("#2226 framing captures the exact drawn passage and refuses a changed row, draft or slot", () => {
  const { saved } = fixture();
  Object.assign(saved, { id: "doc", projectId: "project" });
  saved.activeDraft.id = "draft";
  for (const r of saved.activeDraft.blocks) {
    r.version = 2;
    Object.assign(r.primaryVisualSequence, { id: r.id + "-seq", version: 5 });
  }
  const r = saved.activeDraft.blocks[1], card = fullCameraCards(r)[0];
  const basis = captureCameraFraming(saved, r.id, card);
  assert.ok(basis);
  assert.deepEqual(cameraFramingFor(saved, basis, "tight"), {
    kind: "set_on_camera_framing", blockId: r.id, slotId: "oc-b", framing: "tight",
  });
  assert.equal(captureCameraFraming(saved, r.id, { ...card, startTokenIndex: 0 }), null);
  assert.equal(cameraFramingFor(saved, basis, "bogus"), null);
  for (const mutate of [
    d => d.activeDraft.id = "other",
    d => d.activeDraft.blocks[1].version++,
    d => d.activeDraft.blocks[1].primaryVisualSequence.version++,
    d => d.activeDraft.blocks[1].primaryVisualSequence.slots[1].payload.framing = "tight",
    d => d.activeDraft.blocks[1].state = "excluded",
  ]) {
    const changed = structuredClone(saved);
    mutate(changed);
    assert.equal(cameraFramingFor(changed, basis, "tight"), null);
  }
});

test("#2226 mounted framing controls dispatch the saved occurrence once and never after disposal", async () => {
  const f = fixture();
  Object.assign(f.saved, { id: "doc", projectId: "project" });
  // ActiveDraft does not carry a separate ID in the V2 contract.
  for (const r of f.saved.activeDraft.blocks) {
    r.version = 2;
    Object.assign(r.primaryVisualSequence, { id: r.id + "-seq", version: 5 });
  }
  const calls = [];
  let holds = 0, finish;
  const edits = { writable: true, settled: async () => {}, state: () => ({ document: f.saved }),
    holdBlurRefresh() { holds++; return () => { holds--; }; },
    visual(...args) { calls.push(args); return new Promise(resolve => { finish = resolve; }); } };
  const m = mountCamera(f.root, f.saved, "1280x800", false, edits);
  const button = f.second.right.children[1].querySelectorAll("[data-frame]")[1];
  assert.equal(button.hasAttribute("data-z30-unwired"), false);
  const running = button.listeners.click();
  await button.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(holds, 1);
  assert.equal(calls.length, 1);
  const [id, intent] = calls[0];
  assert.equal(id, "b");
  assert.deepEqual(cameraFramingFor(f.saved, intent.basis, intent.framing),
    { kind: "set_on_camera_framing", blockId: "b", slotId: "oc-b", framing: "tight" });
  finish({ ok: true });
  await running;
  assert.equal(holds, 0);
  m.dispose();
  await button.listeners.click();
  assert.equal(calls.length, 1);
});

test("#2226 selected framing's arrow keys use the guarded save and exact next focus", async () => {
  const f = fixture();
  Object.assign(f.saved, { id: "doc", projectId: "project" });
  for (const r of f.saved.activeDraft.blocks) {
    r.version = 2;
    Object.assign(r.primaryVisualSequence, { id: r.id + "-seq", version: 5 });
  }
  const calls = [];
  const edits = { writable: true, settled: async () => {}, state: () => ({ document: f.saved }),
    holdBlurRefresh() { return () => {}; },
    async visual(...args) { calls.push(args); return { ok: true }; } };
  const mount = mountCamera(f.root, f.saved, "1280x800", false, edits);
  const [wide, tight] = f.second.right.children[1].querySelectorAll("[data-frame]");
  const selected = [wide, tight].find(button => button.getAttribute("aria-pressed") === "true");
  const alternate = selected === wide ? tight : wide;
  const key = selected === wide ? "ArrowRight" : "ArrowLeft";
  let prevented = 0;
  const event = { key, preventDefault() { prevented++; } };
  assert.equal(typeof selected.listeners.keydown, "function");
  await selected.listeners.keydown(event);
  assert.equal(prevented, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].framing, alternate === wide ? "wide" : "tight");
  assert.ok(calls[0][3].selector.includes(alternate.getAttribute("data-frame")));
  await selected.listeners.click();
  assert.equal(calls.length, 2, "the displayed default Wide must reach the saved command");
  assert.deepEqual(cameraFramingFor(f.saved, calls[1][1].basis, calls[1][1].framing),
    { kind: "set_on_camera_framing", blockId: "b", slotId: "oc-b", framing: "wide" });
  edits.writable = false;
  await selected.listeners.keydown(event);
  mount.dispose();
  edits.writable = true;
  await selected.listeners.keydown(event);
  assert.equal(calls.length, 2);
});

test("#2226 typing before the card moves its words, not the card; a changed card is not guessed at", () => {
  const { saved } = fixture();
  Object.assign(saved, { id: "doc", projectId: "project" });
  for (const r of saved.activeDraft.blocks) {
    r.version = 2;
    Object.assign(r.primaryVisualSequence, { id: r.id + "-seq", version: 5 });
  }
  const card = fullCameraCards(saved.activeDraft.blocks[1])[0];
  const typed = structuredClone(saved), row = typed.activeDraft.blocks[1];
  row.version++;
  row.tokens.unshift({ id: "typed", value: "New", startOffset: 0, endOffset: 3, spoken: true });
  assert.equal(captureCameraFraming(typed, "b", card), null, "the drawn card's own words are out of date");
  const live = liveCameraCard(saved, typed, "b", card);
  assert.equal(live.startTokenIndex, card.startTokenIndex + 1);
  assert.deepEqual(cameraFramingFor(typed, captureCameraFraming(typed, "b", live), "tight"),
    { kind: "set_on_camera_framing", blockId: "b", slotId: "oc-b", framing: "tight" });
  for (const mutate of [
    d => { d.activeDraft.blocks[1].primaryVisualSequence.slots[1].payload.framing = "tight"; },
    d => { d.activeDraft.blocks[1].primaryVisualSequence.slots[1].id = "another"; },
    d => { d.activeDraft.blocks.pop(); },
  ]) {
    const changed = structuredClone(saved);
    mutate(changed);
    assert.equal(liveCameraCard(saved, changed, "b", card), null);
  }
});

test("#2226 On Camera changes type by putting a visual on exactly its words", () => {
  const { saved } = fixture();
  Object.assign(saved, { id: "doc", projectId: "project" });
  for (const r of saved.activeDraft.blocks) {
    r.version = 2;
    Object.assign(r.primaryVisualSequence, { id: r.id + "-seq", version: 5 });
  }
  const r = saved.activeDraft.blocks[1], card = fullCameraCards(r)[0], basis = captureCameraFraming(saved, "b", card);
  let next = 0;
  const newId = () => "new-" + ++next;
  assert.deepEqual(cameraTypeFor(saved, basis, "onscreen_placeholder", newId), { kind: "add_visual_on_selection", blockId: "b",
    slotId: "new-1", payloadId: "new-2", startTokenId: r.tokens[2].id, endTokenId: r.tokens.at(-1).id, visualType: "onscreen_placeholder" });
  for (const type of ["on_camera", "still_image", "footage", undefined]) assert.equal(cameraTypeFor(saved, basis, type, newId), null);
  const moved = structuredClone(saved);
  moved.activeDraft.blocks[1].version++;
  assert.equal(cameraTypeFor(moved, basis, "onscreen_placeholder", newId), null);
});
