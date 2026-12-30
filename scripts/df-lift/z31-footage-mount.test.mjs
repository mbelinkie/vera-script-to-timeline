import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { footageOccurrences } from "../../packages/project-service-host/browser/next/z31-footage-model.js";
import { createFootageCard, footageTemplate, mountFootage, jumpToFootageUse } from "../../packages/project-service-host/browser/next/z31-footage.js";
import region from "../../packages/project-service-host/browser/next/81-z31-footage.region.js";
import { cardCommentCount } from "../../packages/project-service-host/browser/comments-panel.js";

class Node {
  constructor(tag, attrs = {}) { this.tag = tag; this.attrs = attrs; this.children = []; this.ownerDocument = dom; }
  setAttribute(key, value) { this.attrs[key] = value; }
  getAttribute(key) { return this.attrs[key] ?? null; }
  hasAttribute(key) { return Object.hasOwn(this.attrs, key); }
  append(...nodes) { for (const node of nodes) { node.remove(); node.parent = this; this.children.push(node); } }
  insertBefore(node, reference) {
    assert.ok(this.children.includes(reference));
    node.remove(); node.parent = this;
    this.children.splice(this.children.indexOf(reference), 0, node);
  }
  remove() { if (this.parent) { this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = undefined; } }
  closest(selector) { return this.hasAttribute(selector.slice(1,-1)) ? this : this.parent?.closest(selector) ?? null; }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [
      ...(selector.startsWith("[") ? child.hasAttribute(selector.slice(1,-1)) : child.tag === selector ? true : false) ? [child] : [],
      ...child.querySelectorAll(selector),
    ]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  get textContent() { return this.text ?? this.children.map(c => c.textContent).join(""); }
}
const listeners = new Map();
const dom = { addEventListener(name, fn) { listeners.set(name, fn); }, removeEventListener(name) { listeners.delete(name); }, createElementNS: (_, tag) => new Node(tag),
  createTextNode: text => Object.assign(new Node("#text"), { text }) };
const p = id => ({ kind: "visual", pictureKind: "clip", payloadId: id, displayName: "<saved> & literal",
  source: { kind: "media_reference", mediaReferenceId: "m" }, audioPolicy: "mute",
  selectedSourceRange: { startFrame: 5, durationFrames: 9 } });
const rows = [
  { id: "a", type: "narration", text: "", tokens: [], primaryVisualSequence: { slots: [
    { kind: "content", id: "slot", boundaryBefore: { kind: "row_start" }, payload: p("p-a") }] } },
  { id: "b", type: "visual_only", payload: p("p-b"), visualOnlyTiming: { selectedSourceRange: { startFrame: 0, durationFrames: 5 } } },
];
function fixture(extraNarrated = false) {
  const saved = { activeDraft: { blocks: globalThis.structuredClone(rows) } };
  if (extraNarrated) {
    const row = saved.activeDraft.blocks[0];
    row.unattachedVisuals = [{ slotId: "waiting", payload: p("p-wait") }];
    row.overlayEvents = [{ id: "overlay", payload: p("p-overlay") }];
  }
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

function assertChrome(node, placement, kind, count, role) {
  const standalone = kind === "visual_only";
  const hasMarker = kind !== "overlay" && count > 0;
  const markers = node.querySelectorAll("[data-cmt-marker]");
  assert.equal(markers.length, Number(hasMarker), placement + " marker count");
  const marker = markers[0];
  const header = node.children.find(child => child.getAttribute("data-df-node") === "0.0");
  const more = node.querySelector("[data-vmore]");
  if (hasMarker) {
    assert.equal(marker.tag, "button");
    assert.equal(marker.getAttribute("data-cmt-marker"), standalone ? node.getAttribute("data-z31-payload") : placement);
    assert.equal(marker.textContent, "❝ " + count);
    assert.equal(marker.getAttribute("aria-label"), "Visual · <saved> & literal. " + count +
      (count === 1 ? " comment." : " comments.") + " Opens in the Comments sidebar.");
    assert.equal(marker.hasAttribute("data-z31-narrated-comment"), !standalone);
    assert.equal(header.children[standalone ? 1 : 2], marker);
  }
  const paths = header.children.map(child => child === marker ? "marker" : child.getAttribute("data-df-node"));
  assert.deepEqual(paths, [
    "0.0.0", ...(!standalone ? ["0.0.1"] : []),
    ...(hasMarker ? ["marker"] : []),
    standalone && !hasMarker ? "0.0.1" : "0.0.2",
    ...(!["producer", "editor"].includes(role) ? [] : [standalone && !hasMarker ? "0.0.2" : "0.0.3"]),
  ]);
  if (!["producer", "editor"].includes(role)) assert.equal(more, null);
  else {
    assert.equal(header.children.at(-1), more);
    assert.equal(more.getAttribute("data-vmore"), placement);
    assert.equal(more.getAttribute("aria-label"), "Visual actions: Trim, Change type, Stash, Comment, Delete");
    assert.equal(more.getAttribute("aria-haspopup"), "menu");
    assert.equal(more.textContent, "⋯");
  }
  const buttons = node.querySelectorAll("button");
  assert.equal(buttons.length, Number(["producer", "editor"].includes(role)) + Number(hasMarker));
  assert.ok(buttons.every(b => b.hasAttribute("data-z31-unwired") &&
    !b.hasAttribute("aria-disabled") && b.getAttribute("type") === "button"));
}

test("all six lifted templates bind real text and inert chrome at both sizes", () => {
  const cards = footageOccurrences(fixture(true).saved);
  assert.deepEqual(cards.map(card => card.kind), ["primary", "overlay", "unattached", "visual_only"]);
  for (const size of ["1280x800", "1024x768"]) {
    for (const role of ["producer", "editor", "viewer", "researcher", "unknown", undefined]) {
      for (const original of cards) {
        for (const commentCount of [0, 1, 2, 3]) {
          const card = { ...original, commentCount };
          const node = createFootageCard(dom, card, size, role);
          assert.equal(node.getAttribute("data-df-lift"), footageTemplate(card, role).name);
          assert.equal(node.getAttribute("data-slot"), card.placementId);
          assert.equal(node.getAttribute("data-z31-media"), "unavailable");
          assert.equal(node.hasAttribute("aria-disabled"), false);
          assert.equal(node.hasAttribute("data-z31-unwired"), true);
          assert.match(node.textContent, /<saved> & literal/u);
          assert.match(node.textContent, /Selected range unavailable/u);
          assertChrome(node, card.placementId, card.kind, commentCount, role);
          assert.equal(node.querySelector("[src]"), null);
          assert.equal(node.querySelector("[href]"), null);
        }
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
  region.mount({ ...context, requireSlot: () => root, viewport: () => "1280x800", defer: f => disposals.push(f), onResize() {} });
  const marker = mounts[1].right.querySelector("[data-cmt-marker]");
  assert.equal(marker.textContent, "❝ 2");
  assert.equal(marker.textContent, "❝ " + cardCommentCount(raw, "b", "p-b"));
  assert.match(marker.getAttribute("aria-label"), /^Visual · .*\. 2 comments\. Opens in the Comments sidebar\.$/);
  assertChrome(mounts[0].right.querySelector("[data-z31-footage]"), "slot", "primary", 1, "producer");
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

test("authorized receipt mounts exact primary, waiting and standalone markers at both sizes", async () => {
  for (const count of [0, 1, 2, 3]) {
    for (const role of ["producer", "editor", "viewer", "researcher", "unknown", undefined]) {
      for (const size of ["1280x800", "1024x768"]) {
        const { root, saved, mounts } = fixture(true);
        const head = { projectId: "project", revision: 4, document: saved };
        const thread = (id, blockId, cardId, status = "attached", resolved = false) => ({
          id, resolved, attachment: { status, anchor: { kind: "card", blockId, cardId }, tokens: [] },
        });
        const waitingCount = (count + 1) % 4;
        const raw = {
          projectId: head.projectId, documentRevision: head.revision, commentRevision: 7,
          threads: [
            ...Array.from({ length: count }, (_, i) => thread("primary-" + i, "a", "slot")),
            ...Array.from({ length: waitingCount }, (_, i) => thread("waiting-" + i, "a", "waiting")),
            ...Array.from({ length: count }, (_, i) => thread("standalone-" + i, "b", "p-b")),
            thread("wrong-primary", "a", "p-a"), thread("wrong-waiting", "a", "p-wait"),
            thread("overlay", "a", "overlay"), thread("wrong-row", "b", "slot"),
            thread("stale", "a", "slot", "stale"), thread("resolved", "a", "waiting", "attached", true),
          ],
        };
        const ctx = { savedProject: { head, headerContext: { role, mode: "account" } } };
        const read = reply => region.read(ctx, async path => {
          assert.equal(path, "/authoring/projects/project/comments");
          return { ok: true, json: async () => reply };
        }, new Map());
        const prefix = !["producer", "editor"].includes(role) ? "z31-footage-viewer-" : "z31-footage-";
        const mountAndCheck = (primary, waiting, standalone) => {
          assert.deepEqual(region.styleStates(ctx).map(t => t.name), [
            prefix + "narrated", prefix + (standalone ? "wordless-comment" : "wordless"),
          ]);
          const disposals = [], resizes = [];
          let viewport = size;
          try {
            region.mount({ ...ctx, requireSlot: () => root, viewport: () => viewport,
              defer: f => disposals.push(f), onResize: f => resizes.push(f) });
            const cards = root.querySelectorAll("[data-z31-footage]");
            assert.equal(cards.length, 4);
            const expected = new Map([["slot", primary], ["waiting", waiting], ["overlay", 0], ["b", standalone]]);
            for (const node of cards) {
              const placement = node.getAttribute("data-z31-placement");
              assert.ok(expected.has(placement));
              assertChrome(node, placement, node.getAttribute("data-z31-kind"), expected.get(placement), role);
              assert.equal(node.getAttribute("data-df-variant"), size);
              expected.delete(placement);
            }
            assert.equal(expected.size, 0);
            const markers = root.querySelectorAll("[data-cmt-marker]");
            viewport = size === "1280x800" ? "1024x768" : "1280x800";
            resizes.forEach(f => f());
            assert.deepEqual(root.querySelectorAll("[data-z31-footage]"), cards);
            assert.deepEqual(root.querySelectorAll("[data-cmt-marker]"), markers);
            assert.ok(cards.every(node => node.getAttribute("data-df-variant") === viewport));
          } finally {
            disposals.reverse().forEach(f => f());
          }
          for (const m of mounts) assert.deepEqual(m.right.children, [m.strip, m.sibling]);
        };
        await read(raw);
        mountAndCheck(count, waitingCount, count);
        // Mount against previously authorized evidence after context changes.
        head.revision++;
        mountAndCheck(0, 0, 0);
        head.revision--;
        head.projectId = "other";
        mountAndCheck(0, 0, 0);
        head.projectId = "project";
        ctx.savedProject.headerContext.mode = "local";
        mountAndCheck(0, 0, 0);
        ctx.savedProject.headerContext.mode = "account";
        // Re-prime every bad read so a stale marker would be visible.
        for (const reply of [null, { ...raw, projectId: "other" },
          { ...raw, documentRevision: 3 }, { ...raw, threads: [raw.threads[0], raw.threads[0]] }]) {
          await read(raw);
          await read(reply);
          mountAndCheck(0, 0, 0);
        }
        for (const get of [async () => ({ ok: false }), async () => ({ ok: false, json: async () => raw }),
          async () => { throw Error("offline"); },
          async () => ({ ok: true, json: async () => { throw Error("invalid JSON"); } })]) {
          await read(raw);
          await region.read(ctx, get, new Map());
          mountAndCheck(0, 0, 0);
        }
        await read(raw);
        ctx.savedProject.headerContext.mode = "local";
        let localReads = 0;
        await region.read(ctx, () => { localReads++; }, new Map());
        assert.equal(localReads, 0);
        mountAndCheck(0, 0, 0);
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
  for (const get of [async () => ({ ok: false }), async () => ({ ok: false, json: async () => raw }),
    async () => { throw Error("offline"); },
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


test("unresolved primary Research footage has the shared hover/focus control, waiting and Viewer do not", () => {
  const saved = JSON.parse(readFileSync(new URL("../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json", import.meta.url), "utf8")).document;
  const row = saved.activeDraft.blocks[0], [parent] = row.primaryVisualSequence.slots;
  parent.payload = { ...parent.payload, pictureKind: "unresolved_visual", source: { kind: "unresolved_visual" },
    researchClip: { researchProjectId: "research", clipId: "clip" } };
  saved.activeDraft.blocks = [row];
  const root = Object.assign(new Node("div"), { id: "z20-script" });
  const block = new Node("div", { "data-z20-block": row.id, "data-z20-kind": "row", "data-z20-row-kind": "narration", "data-rowband": row.id });
  const left = new Node("div", { "data-z20-mount": "left", "data-leftcell": row.id });
  const right = new Node("div", { "data-z20-mount": "right", "data-rowid": row.id });
  right.append(new Node("div", { "data-rowstrip": row.id })); block.append(left, right); root.append(block);
  const mounted = mountFootage(root, saved, "1280x800", "producer");
  const card = root.querySelectorAll("[data-z31-footage]").find(node => node.getAttribute("data-z31-placement") === parent.id);
  const header = card.children[0], menu = header.querySelector("[data-vmore]");
  listeners.get("pointerover")({ target: header, type: "pointerover" });
  const button = card.querySelector("[data-reselect]");
  assert.equal(button.getAttribute("data-reselect"), parent.id);
  assert.equal(button.getAttribute("aria-label"), "Reselect the words this footage covers in “alpha beta gamma”");
  assert.equal(card.children[0], header);
  assert.equal(header.querySelector("[data-vmore]"), menu);
  assert.equal(card.children[1], button);
  mounted.resize("1024x768");
  assert.equal(button.getAttribute("data-df-variant"), "1024x768");
  mounted.dispose();
  assert.equal(listeners.size, 0);
  const viewer = mountFootage(root, saved, "1280x800", "viewer");
  assert.equal(root.querySelector("[data-reselect]"), null);
  assert.equal(listeners.size, 0);
  viewer.dispose();
});

test("Library jump resolves exact saved occurrence and falls back to the actual audio row", () => {
  const projectId = "aaaaaaaa-bbbb-4ccc-8ddd-000000000001", clipId = "aaaaaaaa-bbbb-4ccc-8ddd-000000000002";
  const pin = { researchProjectId: projectId, clipId, clipVersion: 3 };
  const { root, saved, mounts } = fixture();
  saved.activeDraft.blocks[1].researchClip = pin;
  saved.rowAudioSpans = [{ id: "audio", startRowId: "a", source: { researchClipAudio: { snapshot: pin } } }];
  const scroller = new Node("div", { "data-scroller": "" });
  scroller.scrollTop = 0;
  scroller.getBoundingClientRect = () => ({ top: 10 });
  scroller.append(root);
  const card = new Node("div", { "data-z31-footage": "", "data-z31-placement": "b", "data-z31-clip": clipId, "data-z31-clip-version": "3" });
  mounts[1].right.append(card);
  const flashed = [];
  for (const node of [card, ...mounts.map(m => m.block)]) {
    node.getBoundingClientRect = () => ({ top: 160 });
    node.animate = () => flashed.push(node);
  }
  const timers = { setTimeout: callback => callback() };
  const base = { projectId, clipId, version: 3, surface: "script" };
  assert.equal(jumpToFootageUse(root, saved, { ...base, rowId: "b", placementId: "b" }, timers), card);
  assert.equal(scroller.scrollTop, 60);
  assert.equal(jumpToFootageUse(root, saved, { ...base, rowId: "a", placementId: "audio" }, timers), mounts[0].block);
  assert.equal(jumpToFootageUse(root, saved, { ...base, rowId: "b", placementId: "audio" }, timers), null);
  assert.equal(jumpToFootageUse(root, saved, { ...base, rowId: "b", placementId: "b", version: 2 }, timers), null);
  assert.deepEqual(flashed, [card, mounts[0].block]);
});
