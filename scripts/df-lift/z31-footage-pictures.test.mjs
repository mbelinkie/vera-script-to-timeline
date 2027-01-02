import assert from "node:assert/strict";
import { test } from "node:test";
import { footageFrameRequest, footageOccurrences } from "../../packages/project-service-host/browser/next/z31-footage-model.js";
import { createFootageCard, footageTemplate, mountFootage, paintFootageFrame } from "../../packages/project-service-host/browser/next/z31-footage.js";
import region from "../../packages/project-service-host/browser/next/81-z31-footage.region.js";

class Node {
  constructor(tag, attrs = {}) { this.tag = tag; this.attrs = attrs; this.children = []; this.ownerDocument = dom; this.style = {}; }
  setAttribute(key, value) { this.attrs[key] = value; }
  getAttribute(key) { return this.attrs[key] ?? null; }
  hasAttribute(key) { return Object.hasOwn(this.attrs, key); }
  append(...nodes) { for (const node of nodes) { node.remove(); node.parent = this; this.children.push(node); } }
  insertBefore(node, reference) { assert.ok(this.children.includes(reference)); node.remove(); node.parent = this; this.children.splice(this.children.indexOf(reference), 0, node); }
  remove() { if (this.parent) { this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = undefined; } }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [
      ...(selector.startsWith("[") ? child.hasAttribute(selector.slice(1, -1)) : child.tag === selector) ? [child] : [],
      ...child.querySelectorAll(selector),
    ]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  get textContent() { return this.text ?? this.children.map(c => c.textContent).join(""); }
}
const dom = { addEventListener() {}, removeEventListener() {}, createElementNS: (_, tag) => new Node(tag), createTextNode: text => Object.assign(new Node("#text"), { text }) };
const all = node => [node, ...node.children.flatMap(all)];
const shape = node => all(node).map(n => [n.tag, n.getAttribute("data-df-node")]);

const pin = clipId => ({ researchProjectId: "rp", clipId, clipVersion: 2 });
const binding = clipId => ({ clipId, clipVersion: 2, mediaReferenceId: "m", loggedStartFrame: 0, loggedEndFrame: 100 });
const visual = (id, clipId) => ({ kind: "visual", pictureKind: "clip", payloadId: id, displayName: "Channel light",
  source: { kind: "media_reference", mediaReferenceId: "m" }, audioPolicy: "mute",
  researchClip: pin(clipId), frameBinding: binding(clipId), selectedSourceRange: { startFrame: 12, durationFrames: 9 } });
const rows = [
  { id: "a", type: "narration", text: "", tokens: [], primaryVisualSequence: { slots: [
    { kind: "content", id: "slot", boundaryBefore: { kind: "row_start" }, payload: visual("p-a", "c-a") }] } },
  { id: "b", type: "visual_only", payload: visual("p-b", "c-b"), researchClip: pin("c-b"), frameBinding: binding("c-b"),
    visualOnlyTiming: { selectedSourceRange: { startFrame: 30, durationFrames: 5 } },
    additionalVisuals: [{ payload: visual("p-extra", "c-x"), researchClip: pin("c-x"), frameBinding: binding("c-x"),
      visualOnlyTiming: { selectedSourceRange: { startFrame: 3, durationFrames: 5 } } }] },
];
const head = { revision: 7, digest: "sha256:" + "d".repeat(64), document: { rowEditRevision: 4, activeDraft: { blocks: rows } } };

function fixture() {
  const saved = { activeDraft: { blocks: structuredClone(rows) } };
  const root = Object.assign(new Node("div"), { id: "z20-script" });
  for (const row of rows) {
    const block = new Node("div", { "data-z20-block": row.id, "data-z20-kind": "row",
      "data-z20-row-kind": row.type, "data-rowband": row.id });
    const left = new Node("div", { "data-z20-mount": "left", "data-leftcell": row.id });
    const right = new Node("div", { "data-z20-mount": "right", "data-rowid": row.id });
    right.append(new Node("div", { "data-rowstrip": row.id }));
    block.append(left, right);
    root.append(block);
  }
  return { root, saved };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test("the frame request comes only from the saved occurrence", () => {
  const [narrated, standalone, extra] = footageOccurrences(head.document);
  const envelope = { timelineProjectId: "proj", expectedRevision: 7, expectedDigest: head.digest,
    expectedRowEditRevision: 4, action: "frame" };
  assert.deepEqual(footageFrameRequest(narrated, "proj", head),
    { timelineProjectId: "proj", payloadId: "p-a", ...envelope, frame: 12 });
  assert.deepEqual(footageFrameRequest(standalone, "proj", head),
    { timelineProjectId: "proj", clipRowId: "b", ...envelope, frame: 30 });
  // The host resolves only the row itself and primary/waiting narrated payloads.
  assert.equal(footageFrameRequest(extra, "proj", head), null);
  assert.equal(footageFrameRequest({ ...narrated, kind: "overlay" }, "proj", head), null);
  assert.equal(footageFrameRequest({ ...narrated, selected: null }, "proj", head), null);
  assert.equal(footageFrameRequest({ ...narrated, clipId: null }, "proj", head), null);
  assert.deepEqual(footageFrameRequest(narrated, "proj", { ...head, document: { activeDraft: head.document.activeDraft } }),
    { timelineProjectId: "proj", payloadId: "p-a", ...envelope, expectedRowEditRevision: 0, frame: 12 });
  assert.equal(footageFrameRequest(narrated, "proj", { ...head, revision: -1 }), null);
});

test("a loaded frame is painted only into the captured media slot, as r36 does", async () => {
  for (const size of ["1280x800", "1024x768"]) {
    const { root, saved } = fixture();
    const asked = [];
    const mounted = mountFootage(root, saved, size, "producer", undefined,
      card => { asked.push(card.placementId); return Promise.resolve("data:image/png;base64," + card.placementId); });
    await tick();
    assert.deepEqual(asked.sort(), ["b", "p-extra", "slot"]);
    const cards = root.querySelectorAll("[data-z31-footage]");
    assert.equal(cards.length, 3);
    for (const node of cards) {
      const id = node.getAttribute("data-z31-placement");
      const card = footageOccurrences(saved).find(c => c.placementId === id);
      const plain = createFootageCard(dom, card, size, "producer");
      assert.deepEqual(shape(node), shape(plain), "template structure is unchanged");
      assert.equal(node.getAttribute("data-df-lift"), footageTemplate(card, "producer").name);
      const painted = all(node).filter(n => Object.keys(n.style).length);
      assert.deepEqual(painted.map(n => n.getAttribute("data-df-node")), ["0.1.0"]);
      assert.deepEqual(painted[0].style, { backgroundColor: "#0f1116", backgroundImage: `url("data:image/png;base64,${id}")`,
        backgroundSize: "cover", backgroundPosition: "center" });
      assert.equal(painted[0].getAttribute("role"), "img");
      // r36 thumbAria: a shown picture is named by its clip's quoted words.
      assert.equal(painted[0].getAttribute("aria-label"), "“" + card.transcript + "”");
      assert.equal(node.getAttribute("data-z31-media"), "frame");
      assert.equal(painted[0].getAttribute("data-view-thumbnail"), "frame");
      assert.equal(plain.querySelector("[data-view-thumbnail]").getAttribute("data-view-thumbnail"), "unavailable");
      assert.equal(all(node).some(n => n.tag === "img"), false);
      assert.equal(node.textContent, plain.textContent);
    }
    mounted.dispose();
  }
});

test("paints through browser-style child collections (no array methods)", () => {
  const card = footageOccurrences(head.document)[0];
  const node = createFootageCard(dom, card, "1280x800", "producer");
  const collections = n => { const kids = n.children; for (const kid of kids) collections(kid);
    Object.defineProperty(n, "children", { get: () => ({ length: kids.length, [Symbol.iterator]: () => kids[Symbol.iterator]() }) }); };
  collections(node);
  assert.equal(paintFootageFrame(node, card, "data:image/png;base64,x"), true);
  assert.equal(node.getAttribute("data-z31-media"), "frame");
});

test("a missing picture keeps the design's empty look with no error text", async () => {
  const { root, saved } = fixture();
  mountFootage(root, saved, "1280x800", "producer", undefined, () => Promise.resolve(null));
  const rejecting = fixture();
  mountFootage(rejecting.root, rejecting.saved, "1280x800", "producer", undefined, () => Promise.reject(new Error("x")));
  await tick();
  for (const container of [root, rejecting.root]) {
    for (const node of container.querySelectorAll("[data-z31-footage]")) {
      const card = footageOccurrences(saved).find(c => c.placementId === node.getAttribute("data-z31-placement"));
      const plain = createFootageCard(dom, card, "1280x800", "producer");
      assert.deepEqual(all(node).map(n => n.style), all(plain).map(n => n.style));
      const own = n => Object.fromEntries(Object.entries(n.attrs).filter(([key]) => !key.startsWith("data-next-card-")));
      assert.deepEqual(all(node).map(own), all(plain).map(own));
      assert.equal(node.textContent, plain.textContent);
    }
  }
});

test("no loader means no request; a frame arriving after dispose is never painted", async () => {
  const { root, saved } = fixture();
  mountFootage(root, saved, "1280x800", "producer");
  for (const node of root.querySelectorAll("[data-z31-footage]")) {
    assert.equal(node.getAttribute("data-z31-media"), "unavailable");
  }
  const late = fixture();
  let release;
  const mounted = mountFootage(late.root, late.saved, "1280x800", "producer", undefined,
    () => new Promise(resolve => { release = resolve; }));
  const nodes = late.root.querySelectorAll("[data-z31-footage]");
  await tick();
  mounted.dispose();
  release("data:image/png;base64,late");
  await tick();
  for (const node of nodes) {
    assert.equal(all(node).some(n => Object.keys(n.style).length), false);
    assert.equal(node.querySelector("[data-view-thumbnail]").getAttribute("data-view-thumbnail"), "unavailable");
  }
});

test("the region asks the shared loader for the research-media frame of each saved occurrence", async () => {
  const { root } = fixture();
  const loads = [];
  const deferred = [];
  const ctx = {
    savedProject: { project: { projectId: "proj" }, head: { ...head, document: { ...head.document,
      activeDraft: { blocks: structuredClone(rows) } } }, headerContext: { role: "producer" },
    pictures: { load: (path, body) => { loads.push([path, body]); return Promise.resolve(null); } } },
    requireSlot: () => root, viewport: () => "1280x800", defer: fn => deferred.push(fn), onResize() {},
  };
  region.mount(ctx);
  await tick();
  assert.deepEqual(loads.map(([path, body]) => [path, body.payloadId ?? body.clipRowId, body.frame]).sort(),
    [["/authoring/research-media", "b", 30], ["/authoring/research-media", "p-a", 12]]);
  for (const fn of deferred) fn();
  // Without a loader the region stays exactly as before.
  const bare = fixture();
  region.mount({ ...ctx, requireSlot: () => bare.root, savedProject: { ...ctx.savedProject, pictures: undefined } });
  assert.equal(bare.root.querySelectorAll("[data-z31-footage]").length, 3);
});

test("a bound card shows its YouTube thumbnail when the saved frame is refused", async () => {
  const { root } = fixture();
  const blocks = structuredClone(rows);
  blocks[1].researchClip.video = { youtubeVideoId: "aaaaaaaaaaa", title: "Pier" };
  const asked = [];
  const deferred = [];
  region.mount({ savedProject: { project: { projectId: "proj" },
    head: { ...head, document: { ...head.document, activeDraft: { blocks } } }, headerContext: { role: "producer" },
    pictures: { load: () => Promise.resolve(null),
      loadThumbnail: id => { asked.push(id); return Promise.resolve(id ? "https://i.ytimg.com/vi/" + id + "/mqdefault.jpg" : null); } } },
    requireSlot: () => root, viewport: () => "1280x800", defer: fn => deferred.push(fn), onResize() {} });
  await tick();
  const card = root.querySelectorAll("[data-z31-footage]").find(node => node.getAttribute("data-z31-placement") === "b");
  assert.equal(card.getAttribute("data-z31-media"), "frame");
  assert.equal(card.querySelector("[data-view-thumbnail]").style.backgroundImage,
    'url("https://i.ytimg.com/vi/aaaaaaaaaaa/mqdefault.jpg")');
  assert.ok(asked.includes("aaaaaaaaaaa"));
  for (const fn of deferred) fn();
});
