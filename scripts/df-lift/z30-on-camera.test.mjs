import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";
import { fullCameraCards } from "../../packages/project-service-host/browser/next/z30-on-camera-data.js";
import { mountCamera, cameraViewer } from "../../packages/project-service-host/browser/next/z30-on-camera.js";
import { cameraState, prepareCameraCapture, stateHook } from "./z30-on-camera.measure-state.mjs";

test("Z30 measurement settles the named screen then reveals both exact whole-card roots", async () => {
  const calls = [];
  const bounds = { left: 0, top: 50, right: 400, bottom: 350 };
  const fake = (side, selector, scrollerSelector) => {
    let top = 3000;
    const el = {
      closest: value => { assert.equal(value, scrollerSelector); return { getBoundingClientRect: () => bounds }; },
      scrollIntoView: options => { assert.deepEqual(options, { block: "center", inline: "nearest", behavior: "instant" });
        calls.push(side); top = 100; },
      getBoundingClientRect: () => ({ left: 20, top, right: 220, bottom: top + 100, width: 200, height: 100 }),
      ownerDocument: { defaultView: { innerWidth: 500, innerHeight: 400 } },
    };
    return { move: value => { top = value; }, locator: value => {
      assert.equal(value, selector);
      return { count: async () => 1, evaluate: async (fn, args) => fn(el, args) };
    } };
  };
  const region = { id: "s03.dfz-z30-oc-wide.default", state: "s03.default",
    design: { selector: "#locked-card" }, app: { selector: "#saved-card" } };
  const designPage = fake("design", "#locked-card", "[data-scroller]");
  const appPage = fake("app", "#saved-card", "#next-page-scroller");
  const args = { designPage, appPage, region, stateFrame: "[data-frame]" };
  assert.equal(stateHook.plan(region).prepareCapture, prepareCameraCapture);
  const verify = await prepareCameraCapture(args, async (page, selector) => {
    assert.equal(page, designPage); assert.equal(selector, args.stateFrame);
    calls.push("settle"); return { stable: true };
  });
  assert.deepEqual(calls, ["settle", "design", "app"]);
  await verify();
  assert.deepEqual(calls, ["settle", "design", "app"], "verification must not reposition a captured card");
  designPage.move(300);
  await assert.rejects(verify, /design Z30 whole card must be inside/);
  await assert.rejects(prepareCameraCapture(args, async () => ({ stable: false })), /must settle/);
});

test("Z30 standalone Wide Viewer replays locked state controls and retains all four seeded measurements", async () => {
  const { regions, states } = await loadFidelityInputs();
  const camera = regions.regions.filter(stateHook.matches);
  assert.equal(camera.length, 4);
  const viewer = states.states.find(state => state.id === "s03.role-viewer");
  const standalone = camera.find(region => region.id === "s03.dfz-z30-oc-wide.role-viewer");
  assert.equal(standalone.state, undefined);
  assert.equal(standalone.authority, viewer.governing);
  assert.equal(standalone.reference.design, viewer.design);
  assert.deepEqual(standalone.design.window, viewer.window);
  assert.deepEqual(standalone.design.setup, [
    ...viewer.viewportSetup["1024x768"].map(step => ({ ...step, viewport: "1024x768" })),
    ...viewer.setup,
    { action: "focus", target: { selector: standalone.design.selector } },
  ]);
  for (const state of ["s03.default", "s03.role-viewer"]) {
    const matching = camera.filter(region => cameraState(region) === state);
    assert.equal(matching.length, 2);
    for (const region of matching) {
      const plan = stateHook.plan(region);
      assert.deepEqual(plan.query, state === viewer.id ? { "z30-state": "role-viewer" } : {});
      assert.equal(plan.prepareCapture, prepareCameraCapture);
      if (state === viewer.id) assert.equal(region.authority, viewer.governing);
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
  constructor(tag, attrs = {}) { this.tag = tag; this.attrs = attrs; this.children = []; this.ownerDocument = dom; }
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
  const sibling = new Node("div",{"data-next-card-start":"4"});
  f.second.right.append(sibling);
  const m = mountCamera(f.root,f.saved,"1280x800",false);
  const a = f.first.right.children[1], b = f.second.right.children[1];
  assert.equal(a.getAttribute("data-z30-card"),"oc-a:0");
  assert.equal(b.getAttribute("data-z30-card"),"oc-b:2");
  assert.equal(f.second.right.children[2],sibling);
  assert.deepEqual(a.querySelectorAll("button").filter(n => n.hasAttribute("data-frame")).map(n => n.getAttribute("aria-pressed")),["false","true"]);
  assert.ok([a,...a.querySelectorAll("button")].every(n => n.getAttribute("aria-disabled")==="true" && n.getAttribute("tabindex")==="-1"));
  m.resize("1024x768"); assert.equal(f.first.right.children[1],a);
  assert.equal(a.getAttribute("data-df-variant"),"1024x768");
  assert.throws(() => mountCamera(f.root,f.saved,"1280x800",false),/populated/);
  m.dispose(); m.dispose();
  assert.deepEqual(f.second.right.children,[f.second.strip,sibling]);
  assert.deepEqual(f.first.right.children,[f.first.strip]);
  const v = mountCamera(f.root,f.saved,"1280x800",true);
  assert.equal(f.first.right.children[1].querySelectorAll("button").length,0);
  assert.match(f.first.right.children[1].textContent,/Tight/);
  v.dispose();
  assert.equal(cameraViewer({headerContext:{role:"viewer"}},new URLSearchParams()),true);
  assert.equal(cameraViewer({},new URLSearchParams("z30-state=role-viewer")),true);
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
