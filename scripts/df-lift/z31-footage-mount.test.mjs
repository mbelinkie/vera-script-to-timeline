import assert from "node:assert/strict";
import { test } from "node:test";
import { footageOccurrences } from "../../packages/project-service-host/browser/next/z31-footage-model.js";
import { createFootageCard, footageTemplate, mountFootage } from "../../packages/project-service-host/browser/next/z31-footage.js";
import region from "../../packages/project-service-host/browser/next/81-z31-footage.region.js";
import { cardCommentCount } from "../../packages/project-service-host/browser/comments-panel.js";

class Node {
  constructor(tag, attrs = {}) { this.tag = tag; this.attrs = attrs; this.children = []; this.ownerDocument = dom; }
  setAttribute(key, value) { this.attrs[key] = value; }
  getAttribute(key) { return this.attrs[key] ?? null; }
  hasAttribute(key) { return Object.hasOwn(this.attrs, key); }
  append(...nodes) { for (const node of nodes) { node.remove(); node.parent = this; this.children.push(node); } }
  remove() { if (this.parent) { this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = undefined; } }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [
      ...(selector.startsWith("[") ? child.hasAttribute(selector.slice(1,-1)) : child.tag === selector ? true : false) ? [child] : [],
      ...child.querySelectorAll(selector),
    ]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  get textContent() { return this.text ?? this.children.map(c => c.textContent).join(""); }
}
const dom = { createElementNS: (_, tag) => new Node(tag),
  createTextNode: text => Object.assign(new Node("#text"), { text }) };
const p = id => ({ kind: "visual", pictureKind: "clip", payloadId: id, displayName: "<saved> & literal",
  source: { kind: "media_reference", mediaReferenceId: "m" }, audioPolicy: "mute",
  selectedSourceRange: { startFrame: 5, durationFrames: 9 } });
const rows = [
  { id: "a", type: "narration", text: "", tokens: [], primaryVisualSequence: { slots: [
    { kind: "content", id: "slot", boundaryBefore: { kind: "row_start" }, payload: p("p-a") }] } },
  { id: "b", type: "visual_only", payload: p("p-b"), visualOnlyTiming: { selectedSourceRange: { startFrame: 0, durationFrames: 5 } } },
];
function fixture() {
  const saved = { activeDraft: { blocks: globalThis.structuredClone(rows) } };
  const root = Object.assign(new Node("div"), { id: "z20-script" });
  const mounts = rows.map(row => {
    const block = new Node("div", { "data-z20-block": row.id, "data-z20-kind": "row",
      "data-z20-row-kind": row.type, "data-rowband": row.id });
    const left = new Node("div", { "data-z20-mount": "left", "data-leftcell": row.id });
    const right = new Node("div", { "data-z20-mount": "right", "data-rowid": row.id });
    const strip = new Node("div", { "data-rowstrip": row.id });
    const sibling = new Node("div", { "data-sibling": row.id });
    right.append(strip, sibling); block.append(left, right);
    return { block, left, right, strip, sibling };
  });
  root.append(mounts[1].block, mounts[0].block);
  return { root, saved, mounts };
}

test("all six lifted templates bind real text and inert chrome at both sizes", () => {
  const cards = footageOccurrences(fixture().saved);
  for (const size of ["1280x800", "1024x768"]) {
    for (const role of ["producer", "viewer"]) {
      for (const card of [cards[0], { ...cards[0], commentCount: 2 }, cards[1],
        ...[1, 2, 3].map(commentCount => ({ ...cards[1], commentCount }))]) {
        const node = createFootageCard(dom, card, size, role);
        assert.equal(node.getAttribute("data-df-lift"), footageTemplate(card, role).name);
        assert.equal(node.getAttribute("data-slot"), card.placementId);
        assert.equal(node.getAttribute("data-z31-media"), "unavailable");
        assert.equal(node.hasAttribute("aria-disabled"), false);
        assert.equal(node.hasAttribute("data-z31-unwired"), true);
        assert.match(node.textContent, /<saved> & literal/u);
        assert.match(node.textContent, /Selected range unavailable/u);
        const hasMarker = card.kind === "visual_only" && card.commentCount > 0;
        assert.equal(node.querySelectorAll("button").length, Number(role !== "viewer") + Number(hasMarker));
        assert.ok(node.querySelectorAll("button").every(b => b.hasAttribute("data-z31-unwired") && !b.hasAttribute("aria-disabled") && b.getAttribute("type") === "button"));
        const marker = node.querySelector("[data-cmt-marker]");
        if (hasMarker) {
          assert.equal(marker.textContent, `❝ ${card.commentCount}`);
          assert.equal(marker.getAttribute("aria-label"), card.commentCount === 1
            ? "Visual · <saved> & literal. 1 comment. Opens in the Comments sidebar."
            : "Visual · <saved> & literal. " + card.commentCount + " comments. Opens in the Comments sidebar.");
        } else assert.equal(marker, null);
        assert.equal(node.querySelector("[src]"), null);
        assert.equal(node.querySelector("[href]"), null);
      }
    }
  }
  assert.deepEqual(region.styleStates({ savedProject: { head: { document: fixture().saved }, headerContext: { role: "viewer" } } })
    .map(t => t.name), ["z31-footage-viewer-narrated", "z31-footage-viewer-wordless"]);
});

test("identity joins reversed rows; resize preserves roots and disposal preserves sibling nodes", () => {
  const { root, saved, mounts } = fixture();
  const mounted = mountFootage(root, saved, "1280x800", "producer");
  for (const [i, m] of mounts.entries()) {
    const card = m.right.children[2];
    assert.equal(card.getAttribute("data-z31-row"), rows[i].id);
    assert.deepEqual(m.left.children, []);
    assert.equal(m.right.children[0], m.strip);
    assert.equal(m.right.children[1], m.sibling);
    mounted.resize("1024x768");
    assert.equal(m.right.children[2], card);
    assert.equal(card.getAttribute("data-df-variant"), "1024x768");
  }
  assert.throws(() => mountFootage(root, saved, "1280x800"), /already populated/);
  mounted.dispose(); mounted.dispose();
  for (const m of mounts) assert.deepEqual(m.right.children, [m.strip, m.sibling]);
});

test("bad joins fail before publication and partial publication rolls back", () => {
  for (const corrupt of [
    f => f.mounts[1].block.remove(),
    f => f.mounts[1].block.setAttribute("data-z20-block", "a"),
    f => f.mounts[1].right.setAttribute("data-rowid", "a"),
    f => f.mounts[1].strip.setAttribute("data-rowstrip", "a"),
    f => f.mounts[1].left.setAttribute("data-z20-mount", "right"),
    f => f.mounts[1].right.append(new Node("div", { "data-rowstrip": "b" })),
    f => { f.mounts[1].right.append = () => { throw Error("append failed"); }; },
  ]) {
    const f = fixture(); corrupt(f);
    assert.throws(() => mountFootage(f.root, f.saved, "1280x800"), /identity|slot|strip|append failed/);
    assert.equal(f.root.querySelector("[data-z31-footage]"), null);
  }
  const f = fixture();
  f.saved.activeDraft.blocks = [];
  const empty = mountFootage(f.root, f.saved, "1280x800");
  empty.resize("1024x768"); empty.dispose();
  assert.equal(f.root.querySelector("[data-z31-footage]"), null);
});

test("region reads only authorized exact-head card thread counts and loads the matching template", async () => {
  const { root, saved, mounts } = fixture();
  const head = { projectId: "project", revision: 4, document: saved };
  const thread = (id, cardId = "p-b", options = {}) => ({ id, resolved: false,
    attachment: { status: "attached", anchor: { kind: "card", blockId: "b", cardId }, tokens: [] }, ...options });
  const raw = { projectId: "project", documentRevision: 4, commentRevision: 7,
    threads: [thread("one"), thread("two"), thread("resolved", "p-b", { resolved: true }),
      thread("wrong", "b"), thread("stale", "p-b", { attachment: { status: "stale", anchor: { kind: "card", blockId: "b", cardId: "p-b" }, tokens: [] } }),
      thread("other-row", "p-b", { attachment: { status: "attached", anchor: { kind: "card", blockId: "a", cardId: "p-b" }, tokens: [] } }),
      thread("narrated", "slot", { attachment: { status: "attached", anchor: { kind: "card", blockId: "a", cardId: "slot" }, tokens: [] } })] };
  const context = { savedProject: { head, headerContext: { role: "producer", mode: "account" } } };
  let reads = 0;
  const get = async path => { assert.equal(path, "/authoring/projects/project/comments"); reads++; return { ok: true, json: async () => raw }; };
  const scope = new Map();
  await region.read(context, get, scope);
  await region.read(context, get, scope);
  assert.equal(reads, 1);
  assert.deepEqual(region.styleStates(context).map(t => t.name), ["z31-footage-narrated", "z31-footage-wordless-comment"]);
  const disposals = [];
  Object.assign(dom, { addEventListener() {}, removeEventListener() {} });
  region.mount({ ...context, requireSlot: () => root, viewport: () => "1280x800", defer: f => disposals.push(f), onResize() {} });
  const marker = mounts[1].right.querySelector("[data-cmt-marker]");
  assert.equal(marker.textContent, "❝ 2");
  assert.equal(marker.textContent, "❝ " + cardCommentCount(raw, "b", "p-b"));
  assert.match(marker.getAttribute("aria-label"), /^Visual · .*\. 2 comments\. Opens in the Comments sidebar\.$/);
  assert.equal(mounts[0].right.querySelector("[data-cmt-marker]"), null);
  disposals.reverse().forEach(f => f());
  context.savedProject.headerContext.role = "viewer";
  assert.equal(region.styleStates(context)[1].name, "z31-footage-viewer-wordless-comment");
  context.savedProject.headerContext.role = "producer";
  head.revision++;
  assert.equal(region.styleStates(context)[1].name, "z31-footage-wordless");
  head.revision--;
  head.projectId = "different";
  assert.equal(region.styleStates(context)[1].name, "z31-footage-wordless");
  head.projectId = "project";
  context.savedProject.headerContext.mode = "local";
  assert.equal(region.styleStates(context)[1].name, "z31-footage-wordless");
  context.savedProject.headerContext.mode = "account";
  for (const reply of [null, {...raw, projectId: "other"}, {...raw, documentRevision: 3}, {...raw, threads: [raw.threads[0], raw.threads[0]]}]) {
    await region.read(context, async () => ({ok: true, json: async () => reply}), new Map());
    assert.equal(region.styleStates(context)[1].name, "z31-footage-wordless");
  }
  await region.read(context, async () => ({ok: false}), new Map());
  assert.equal(region.styleStates(context)[1].name, "z31-footage-wordless");
  context.savedProject.headerContext.mode = "local";
  await region.read(context, () => { reads++; throw Error("local mode must not request comments"); }, new Map());
  assert.equal(reads, 1);
  assert.equal(region.styleStates(context)[1].name, "z31-footage-wordless");
});

test("authorized receipt marker matrix excludes narrated threads at every count", async () => {
  Object.assign(dom, { addEventListener() {}, removeEventListener() {} });
  for (const count of [0, 1, 2, 3]) {
    for (const role of ["producer", "viewer"]) {
      const { root, saved, mounts } = fixture();
      const head = { projectId: "project", revision: 4, document: saved };
      const thread = (id, blockId, cardId) => ({
        id, resolved: false,
        attachment: { status: "attached", anchor: { kind: "card", blockId, cardId }, tokens: [] },
      });
      const raw = {
        projectId: head.projectId, documentRevision: head.revision, commentRevision: 7,
        threads: [
          thread("narrated", "a", "slot"),
          ...Array.from({ length: count }, (_, i) => thread("standalone-" + i, "b", "p-b")),
        ],
      };
      const ctx = { savedProject: { head, headerContext: { role, mode: "account" } } };
      await region.read(ctx, async path => {
        assert.equal(path, "/authoring/projects/project/comments");
        return { ok: true, json: async () => raw };
      }, new Map());

      const prefix = role === "viewer" ? "z31-footage-viewer-" : "z31-footage-";
      assert.deepEqual(region.styleStates(ctx).map(t => t.name), [
        prefix + "narrated", prefix + (count ? "wordless-comment" : "wordless"),
      ]);

      const disposals = [];
      try {
        region.mount({ ...ctx, requireSlot: () => root, viewport: () => "1280x800",
          defer: f => disposals.push(f), onResize() {} });
        assert.equal(mounts[0].right.querySelector("[data-cmt-marker]"), null);
        const marker = mounts[1].right.querySelector("[data-cmt-marker]");
        if (!count) {
          assert.equal(marker, null);
        } else {
          assert.equal(marker.textContent, "❝ " + count);
          assert.equal(marker.getAttribute("aria-label"),
            "Visual · <saved> & literal. " + count +
            (count === 1 ? " comment." : " comments.") + " Opens in the Comments sidebar.");
        }
      } finally {
        disposals.reverse().forEach(f => f());
      }
    }
  }
});

test("exact saved receipt projects supported anchors independently of repeated Research pins", async () => {
  const { saved } = fixture();
  const [a, b] = saved.activeDraft.blocks;
  const pin = { researchProjectId: "research", clipId: "repeat", clipVersion: 1 };
  a.primaryVisualSequence.slots[0].payload.researchClip = pin;
  a.unattachedVisuals = [{ slotId: "waiting", payload: { ...p("p-wait"), researchClip: pin } }];
  a.overlayEvents = [{ id: "overlay", payload: { ...p("p-overlay"), researchClip: pin } }];
  b.researchClip = pin;
  b.additionalVisuals = [{ payload: p("p-extra"), researchClip: pin }];
  saved.activeDraft.blocks.push({ id: "c", type: "visual_only", payload: p("p-c"), researchClip: pin });
  saved.activeDraft.blocks.push({ id: "d", type: "visual_only", payload: p("p-d") });
  const head = { projectId: "project", revision: 4, document: saved };
  const thread = (id, blockId, cardId, status = "attached", resolved = false) => ({
    id, resolved, attachment: { status, anchor: { kind: "card", blockId, cardId }, tokens: [] },
  });
  const raw = { projectId: "project", documentRevision: 4, commentRevision: 7, threads: [
    thread("primary", "a", "slot"),
    thread("wait-one", "a", "waiting"), thread("wait-two", "a", "waiting"),
    thread("main-one", "b", "p-b"), thread("main-two", "b", "p-b"), thread("main-three", "b", "p-b"),
    thread("extra", "b", "p-extra"),
    thread("local-source", "d", "p-d"),
    thread("wrong-primary-payload", "a", "p-a"), thread("wrong-wait-payload", "a", "p-wait"),
    thread("overlay-event", "a", "overlay"), thread("overlay-payload", "a", "p-overlay"),
    thread("wrong-main-placement", "b", "b"), thread("wrong-row", "c", "slot"),
    thread("stale", "a", "waiting", "stale"), thread("resolved", "a", "slot", "attached", true),
    { id: "block", resolved: false, attachment: { status: "attached", anchor: { kind: "block", blockId: "a" }, tokens: [] } },
  ] };
  const expected = new Map([
    [JSON.stringify(["a", "slot"]), 1], [JSON.stringify(["a", "waiting"]), 2],
    [JSON.stringify(["b", "b"]), 3], [JSON.stringify(["b", "p-extra"]), 1],
    [JSON.stringify(["d", "d"]), 1],
  ]);
  const ctx = { savedProject: { head, headerContext: { role: "producer", mode: "account" } } };
  const read = async reply => region.read(ctx, async () => ({ ok: true, json: async () => reply }), new Map());
  await read(raw);
  assert.deepEqual(ctx.savedProject.footageCommentCounts, {
    projectId: "project", documentRevision: 4, counts: expected,
  });
  const projected = footageOccurrences(saved, ctx.savedProject.footageCommentCounts.counts);
  const anchors = new Map([["slot", "slot"], ["waiting", "waiting"], ["b", "p-b"],
    ["p-extra", "p-extra"], ["c", "p-c"], ["d", "p-d"]]);
  for (const card of projected) {
    const anchor = anchors.get(card.placementId);
    // Same three-argument call used by legacy paint. A pin alone grants no bonus.
    assert.equal(card.commentCount, anchor ? cardCommentCount(raw, card.rowId, anchor) : 0, card.placementId);
    if (anchor) {
      assert.equal(cardCommentCount(raw, card.rowId, anchor, false), card.commentCount);
      assert.equal(cardCommentCount(raw, card.rowId, anchor, true), card.commentCount + 1);
    }
  }
  assert.equal(projected.find(c => c.placementId === "c").commentCount, 0);
  assert.equal(projected.find(c => c.placementId === "overlay").commentCount, 0);
  assert.equal(cardCommentCount({ threads: [raw.threads[0], raw.threads[0]] }, "a", "slot", true), 2);

  // Re-prime before each bad receipt, so failures cannot retain a previous map.
  for (const bad of [null, { ...raw, projectId: "other" }, { ...raw, documentRevision: 3 },
    { ...raw, commentRevision: -1 }, { ...raw, threads: [raw.threads[0], raw.threads[0]] },
    { ...raw, threads: [{ ...raw.threads[0], resolved: "false" }] },
    { ...raw, threads: [thread("bad", "a", "")] }]) {
    await read(raw);
    await read(bad);
    assert.equal(ctx.savedProject.footageCommentCounts, null);
  }
  for (const get of [async () => ({ ok: false }), async () => { throw Error("offline"); },
    async () => ({ ok: true, json: async () => { throw Error("invalid JSON"); } })]) {
    await read(raw);
    await region.read(ctx, get, new Map());
    assert.equal(ctx.savedProject.footageCommentCounts, null);
  }
  await read(raw);
  ctx.savedProject.headerContext.mode = "local";
  let localReads = 0;
  await region.read(ctx, () => { localReads++; }, new Map());
  assert.equal(localReads, 0);
  assert.equal(ctx.savedProject.footageCommentCounts, null);
});
