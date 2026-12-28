/* global URLSearchParams, URL, setImmediate */
import assert from "node:assert/strict";
import { test } from "node:test";
import region, { mountZ62 } from "../../packages/project-service-host/browser/next/97-z62-history.region.js";
import { authorColor, localShortTime } from "../../packages/project-service-host/browser/next/author-presentation.js";
import { presenceModel } from "../../packages/project-service-host/browser/next/z10-presence.js";
import { mountHistory, renderHistory } from "../../packages/project-service-host/browser/next/z62-history.js";

const projectId = "12345678-1234-1234-1234-123456789abc";
const headers = { "X-VERA-Authoring": "1", "X-VERA-Session": "a".repeat(64) };
const saved = { requestHeaders: headers, project: { projectId }, head: { projectId, revision: 4, digest: "sha256:" + "b".repeat(64), document: { projectId, id: projectId } }, headerContext: { mode: "local" } };
const available = { status: "available", revisions: [
  { revision: 4, actorId: "saved-actor", createdAt: "2026-12-01T00:00:00Z", restoreOrigin: { sourceRevision: 2 } },
  { revision: 3, actorId: "other-actor", createdAt: "2026-11-30T00:00:00Z", restoreOrigin: null },
], checkpoints: [{ checkpointId: "real-checkpoint", name: "<Real checkpoint>", sourceRevision: 3,
  createdBy: "real-actor", createdAt: "2026-12-01T00:00:00Z", approval: null }] };
const unavailable = { status: "unavailable", revisions: [], reason: "private diagnostic" };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { resolve, promise }; };

class Element {
  constructor(tag, document) { this.document = document; this.tag = tag; this.attrs = {}; this.style = {}; this.children = []; this.events = []; this.activations = 0; }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  getAttribute(key) { return this.attrs[key] ?? null; }
  hasAttribute(key) { return Object.hasOwn(this.attrs, key); }
  focus() { if (!this.hasAttribute("disabled")) this.document.activeElement = this; }
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
  removeAttribute(key) { delete this.attrs[key]; }
  append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } }
  before(...nodes) {
    for (const node of nodes) node.parent = this.parent;
    this.parent.children.splice(this.parent.children.indexOf(this), 0, ...nodes);
  }
  prepend(...nodes) { for (const node of nodes) node.parent = this; this.children.unshift(...nodes); }
  remove() {
    if (this.document?.activeElement && this.querySelectorAll("button, input, select").includes(this.document.activeElement))
      this.document.activeElement = null;
    if (this.parent) this.parent.children = this.parent.children.filter(node => node !== this);
  }
  get textContent() { return (this.text ?? "") + this.children.map(n => n.textContent).join(""); }
  set textContent(value) { this.text = value; this.children = []; }
  querySelectorAll(selector) {
    const matches = n => selector.split(",").some(s => {
      const rule = s.trim();
      const attr = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(rule);
      return attr ? Object.hasOwn(n.attrs ?? {}, attr[1]) && (attr[2] === undefined || n.attrs[attr[1]] === attr[2]) : n.tag === rule;
    });
    return this.children.flatMap(n => n.tag ? [...(matches(n) ? [n] : []), ...n.querySelectorAll(selector)] : []);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  addEventListener(...args) { this.events.push(args); }
  click() { if (!Object.hasOwn(this.attrs, "disabled")) this.activations++; }
}

function fixture(float = "history") {
  const frame = new Element("frame"), disposals = [], resizes = [], requests = [];
  let viewport = "1280x800";
  const document = {
    createElement: tag => new Element(tag, document), createElementNS: (_, tag) => new Element(tag, document),
    createTextNode: textContent => ({ textContent }),
    defaultView: {
      location: { href: "http://localhost/next/?project=" + projectId + "&float=history" },
      history: { replaceState: (_, __, url) => { document.defaultView.location.href = String(url); } },
      fetch: (...args) => { requests.push(args); throw Error("unexpected request"); },
    },
  };
  const ctx = { frame, document, savedProject: saved, params: new URLSearchParams({ project: projectId }),
    viewport: () => viewport, defer: fn => disposals.push(fn), onResize: fn => resizes.push(fn) };
  if (float !== null) ctx.params.set("float", float);
  return { ctx, requests, resize: v => { viewport = v; resizes.forEach(fn => fn()); },
    dispose: () => { while (disposals.length) disposals.pop()(); }, root: () => frame.querySelector("[data-z62-history]") };
}

test("the region is gated before lazy import; only the exact History selection opens", async () => {
  assert.equal(region.styleOrder, 162);
  assert.equal(region.id, "z62-history");
  for (const value of [null, "", "unknown", "History", "music", "lower-third"]) {
    const f = fixture(value);
    assert.equal(mountZ62(f.ctx, () => assert.fail("unexpected lazy import")), undefined);
    assert.equal(f.root(), null);
    assert.deepEqual(f.requests, []);
  }
  const f = fixture();
  f.ctx.savedProject = undefined;
  assert.equal(mountZ62(f.ctx, () => assert.fail("no saved project")), undefined);
});

test("history presentation uses names, local short times and saved change summaries", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    const f = fixture();
    const result = { ...available, revisions: [
      { ...available.revisions[0], actorDisplayName: "Mira" },
      { ...available.revisions[1], actorDisplayName: "Dana", changeSummary: "Updated script title" },
    ] };
    const root = renderHistory(f.ctx.document, viewport, saved, result);
    const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .format(new Date(result.revisions[0].createdAt));
    assert.ok(root.textContent.includes("Current: revision 4 · Mira · " + time));
    assert.match(root.textContent, /Revision 3 · Dana · \d{2}:\d{2}/);
    assert.match(root.textContent, /Updated script title/);
    assert.doesNotMatch(root.textContent, /saved-actor|other-actor|2026-12-01T/);
    const bars = root.querySelectorAll("[data-z62-revision]").map(node => node.style.borderLeftColor);
    assert.notEqual(bars[0], bars[1]);
    assert.equal(bars[0], authorColor("saved-actor"));
    const presence = presenceModel({ actorId: "self", roster: [{ actorId: "saved-actor" }], presence: [] }, new Map());
    assert.equal(bars[0], presence.color);
  }
});

test("both variants bind only real saved revisions and inert checkpoint controls", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    const f = fixture();
    for (const result of [available, unavailable, { status: "available", revisions: [] }]) {
      const root = renderHistory(f.ctx.document, viewport, saved, result);
      assert.equal(root.attrs["data-df-variant"], viewport);
      assert.equal(root.attrs.id, "r32-history");
      assert.equal(root.attrs.role, "dialog");
      assert.equal(root.attrs["data-z62-history"], result.status);
      assert.deepEqual(root.querySelectorAll("[data-z62-revision]").map(n => n.attrs["data-z62-revision"]),
        result.revisions.map(n => String(n.revision)));
      assert.equal(root.querySelectorAll("[data-r32cp]").length, result.checkpoints?.length ?? 0);
      assert.equal(root.querySelectorAll("form").length, 0);
      if (result === available) assert.match(root.textContent, /<Real checkpoint>/);
      if (result === available) {
        assert.match(root.textContent, /Revision 4 · Unknown author · \d{2}:\d{2}/);
        assert.match(root.textContent, /Restored from revision 2/);
        assert.doesNotMatch(root.textContent, /saved-actor|other-actor|real-actor|2026-12-01T/);
      } else if (result === unavailable) {
        assert.match(root.textContent, /History unavailable in this session/);
        assert.doesNotMatch(root.textContent, /private diagnostic|saved-actor/);
      } else assert.match(root.textContent, /No saved revisions/);
      const controls = root.querySelectorAll("button, input");
      assert.equal(controls.length, result === available ? 5 : 3);
      for (const c of controls) {
        if (Object.hasOwn(c.attrs, "data-r32hist-close")) continue;
        assert.equal(c.attrs.disabled, "");
        assert.equal(c.attrs["aria-disabled"], "true");
        assert.equal(c.attrs.tabindex, "-1");
        assert.deepEqual(c.events, []);
        assert.ok(!Object.keys(c.attrs).some(k => /^on|^href$|^action$/i.test(k)));
        c.click();
        assert.equal(c.activations, 0);
      }
      assert.deepEqual(f.requests, []);
    }
  }
});

test("loading dialog is visible while read gates readiness, resize uses latest viewport and cached data; disposal cleans up", async () => {
  const f = fixture(), pending = deferred();
  let reads = 0, loads = 0, signal;
  const load = async () => {
    loads++;
    return { mountHistory: (...args) => mountHistory(...args, async (receipt, request, proof, abort, current) => {
      reads++; signal = abort; assert.equal(receipt, saved); assert.deepEqual(proof, headers); assert.ok(current());
      return pending.promise;
    }) };
  };
  const ready = mountZ62(f.ctx, load);
  assert.throws(() => mountZ62(f.ctx, load), /Duplicate floating panel/);
  await Promise.resolve();
  assert.equal(reads, 1);
  f.resize("1024x768");
  assert.equal(f.root().attrs["data-z62-history"], "loading");
  assert.match(f.root().textContent, /Loading saved History/);
  pending.resolve(available);
  await ready;
  assert.equal(f.root().attrs["data-df-variant"], "1024x768");
  const first = f.root();
  f.resize("1280x800");
  assert.notEqual(f.root(), first);
  assert.equal(f.root().attrs["data-df-variant"], "1280x800");
  assert.equal(f.ctx.frame.children.length, 1);
  assert.equal(loads, 1);
  assert.equal(reads, 1);
  for (const control of f.root().querySelectorAll("button, input")) control.click();
  assert.deepEqual(f.requests, []);
  f.dispose();
  assert.equal(f.root(), null);
  assert.ok(signal.aborted);
});

test("disposal during lazy import or read and replacement receipt ignore late results", async () => {
  const f = fixture(), imported = deferred();
  const ready = mountZ62(f.ctx, () => imported.promise);
  f.dispose();
  imported.resolve({ mountHistory: () => assert.fail("late import mounted") });
  await ready;
  assert.equal(f.root(), null);
  for (const replace of [false, true]) {
    const f = fixture(), pending = deferred();
    let signal;
    const ready = mountZ62(f.ctx, async () => ({
      mountHistory: (...args) => mountHistory(...args, (_, __, ___, abort) => { signal = abort; return pending.promise; }),
    }));
    await Promise.resolve();
    if (replace) f.ctx.savedProject = { ...saved };
    else f.dispose();
    pending.resolve(available);
    await ready;
    assert.equal(f.root(), null);
    if (!replace) assert.ok(signal.aborted);
    f.dispose();
  }
});

test("unavailable and thrown reads render an explicit status; existing dark float stays exclusive", async () => {
  for (const read of [async () => unavailable, async () => { throw Error("read failed"); }]) {
    const f = fixture();
    await mountZ62(f.ctx, async () => ({ mountHistory: (...args) => mountHistory(...args, read) }));
    assert.equal(f.root().attrs["data-z62-history"], "unavailable");
    assert.match(f.root().textContent, /History unavailable/);
    f.dispose();
  }
  const f = fixture();
  const dark = new Element("section"); dark.setAttribute("data-f", "float"); f.ctx.frame.append(dark);
  assert.throws(() => mountZ62(f.ctx, () => assert.fail("not exclusive")), /Duplicate floating panel/);
});

test("actual lazy owner wires the saved receipt to the two read-only GETs, and control activation adds none", async () => {
  const f = fixture();
  const digest = "sha256:" + "b".repeat(64);
  f.ctx.savedProject = { ...saved, head: { ...saved.head, projectId, digest, document: { projectId, id: projectId } } };
  f.ctx.document.defaultView.fetch = async (path, options) => {
    f.requests.push({ path, options });
    if (path.endsWith("/checkpoints?limit=20")) return { status: 200, ok: true, json: async () => ({ projectId, checkpoints: [], nextBeforeCheckpointId: null }) };
    assert.equal(path, "/authoring/projects/" + projectId + "/history?limit=20");
    return { status: 200, ok: true, json: async () => ({
      projectId, nextBeforeRevision: null, revisions: [{
        revision: 4, expectedRevision: 3, digest, actorId: "saved-actor",
        clientMutationId: "synthetic-mutation", createdAt: "2026-12-01T00:00:00Z", restoreOrigin: null,
      }],
    }) };
  };
  const sibling = new Element("aside");
  f.ctx.frame.append(sibling);
  await mountZ62(f.ctx);
  assert.equal(f.root().attrs["data-z62-history"], "available");
  assert.deepEqual(f.root().querySelectorAll("[data-z62-revision]").map(n => n.attrs["data-z62-revision"]), ["4"]);
  assert.deepEqual(f.requests.map(r => r.path), ["/authoring/projects/" + projectId + "/history?limit=20", "/authoring/projects/" + projectId + "/checkpoints?limit=20"]);
  assert.ok(f.requests.every(r => r.options.method === "GET"));
  assert.equal(f.requests[1].options.headers["X-VERA-Session"], "a".repeat(64));
  assert.equal(f.ctx.frame.children[0].attrs["data-z62-anchor"], "1");
  for (const control of f.root().querySelectorAll("button, input")) control.click();
  f.resize("1024x768");
  assert.equal(f.requests.length, 2);
  f.dispose();
  assert.deepEqual(f.ctx.frame.children, [sibling]);
});

test("close removes only the selected History float without a reload or another read", async () => {
  const f = fixture();
  let drains = 0;
  f.ctx.edits = { state: () => undefined, drainBlur: () => { assert.equal(f.root(), null); drains++; } };
  await mountZ62(f.ctx, async () => ({ mountHistory: (...args) => mountHistory(...args, async () => available) }));
  f.ctx.document.defaultView.location.href += "&panel=stash&stash-view=script#row";
  f.ctx.params.set("panel", "stash");
  f.ctx.params.set("stash-view", "script");
  const close = f.root().querySelector("[data-r32hist-close]");
  close.events.find(([name]) => name === "click")[1]();
  assert.equal(f.root(), null);
  assert.equal(drains, 1);
  assert.equal(f.ctx.params.has("float"), false);
  assert.equal(f.ctx.document.defaultView.location.href, "http://localhost/next/?project=" + projectId + "&panel=stash&stash-view=script#row");
  assert.equal(f.ctx.params.get("panel"), "stash");
  assert.equal(f.ctx.params.get("stash-view"), "script");
  f.resize("1024x768");
  assert.equal(f.root(), null);
  assert.deepEqual(f.requests, []);
  f.dispose();
});

function writerFixture(f) {
  f.ctx.savedProject = { ...saved, headerContext: { mode: "local", role: "editor" } };
  let state = { ...saved.head, writable: true, save: "saved" };
  const listeners = new Set();
  f.ctx.edits = {
    state: () => state,
    subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); },
  };
  return patch => { state = { ...state, ...patch }; for (const fn of listeners) fn(); };
}

const settle = () => new Promise(resolve => setImmediate(resolve));
const activate = (node, event = "click") => node.events.find(([name]) => name === event)[1]();
const newer = revision => ({ ...available, revisions: [{ ...available.revisions[0], revision, actorId: "new-actor-" + revision, actorDisplayName: "Test Author " + revision }] });
const openWith = (f, read) => mountZ62(f.ctx, async () => ({ mountHistory: (...args) => mountHistory(...args, read) }));

test("acknowledged saves preserve visible History and script focus; superseded reads cannot publish", async () => {
  const f = fixture(), change = writerFixture(f), reads = [];
  const ready = openWith(f, (receipt, _, proof, signal, current) => {
    const held = deferred();
    reads.push({ receipt, proof, signal, current, held });
    return held.promise;
  });
  await Promise.resolve();
  assert.equal(f.root().attrs["data-z62-history"], "loading");
  const script = f.ctx.document.createElement("div");
  f.ctx.frame.append(script);
  script.focus();
  reads[0].held.resolve(available);
  await ready;
  assert.equal(f.ctx.document.activeElement, script);
  assert.equal(f.root().attrs["data-z62-history"], "available");
  const oldSave = f.root().querySelector("[data-r32cp-save]");
  f.root().scrollTop = 123;
  change({ save: "saving", document: { ...saved.head.document, title: "Optimistic edit" } });
  assert.equal(f.root().attrs["data-z62-history"], "stale");
  assert.match(f.root().textContent, /Last verified: revision 4/);
  assert.match(f.root().textContent, /Waiting for an acknowledged script save/);
  assert.equal(f.root().querySelector("[data-r32cp-save]").attrs.disabled, "");
  assert.equal(f.root().querySelector("[data-r32cp-compare]").attrs.disabled, "");
  activate(oldSave);
  assert.equal(f.requests.length, 0);
  change({ revision: 5, digest: "sha256:" + "c".repeat(64) });
  assert.equal(reads.length, 1, "writer queue is not settled yet");
  change({ save: "saved" });
  assert.equal(reads.length, 2);
  assert.equal(reads[1].receipt.head.revision, 5);
  assert.equal(reads[1].receipt.head.digest, "sha256:" + "c".repeat(64));
  assert.equal(reads[1].receipt.requestHeaders, headers);
  assert.equal(f.ctx.savedProject.head.revision, 4, "mounted projection never changed");
  assert.equal(f.root().attrs["data-z62-history"], "stale");
  change({ save: "saving" });
  assert.equal(reads[1].signal.aborted, true);
  assert.equal(reads[1].current(), false);
  change({ revision: 6, digest: "sha256:" + "d".repeat(64), save: "saved" });
  assert.equal(reads.length, 3);
  reads[2].held.resolve(newer(6));
  await settle();
  assert.equal(f.root().attrs["data-z62-history"], "available");
  assert.match(f.root().textContent, /Current: revision 6 · Test Author 6/);
  assert.equal(f.root().querySelector("[data-r32cp-save]").attrs.disabled, undefined);
  reads[1].held.resolve(newer(5));
  await settle();
  assert.doesNotMatch(f.root().textContent, /Test Author 5/);
  assert.equal(f.root().scrollTop, 123);
  assert.equal(f.ctx.document.activeElement, script);
  change({ save: "saved" });
  assert.equal(reads.length, 3, "same settled head must not refetch");
  f.dispose();
});

test("a cancelled initial read restarts even at the same acknowledged head; denial clears stale rows", async () => {
  const f = fixture(), change = writerFixture(f), reads = [];
  const ready = openWith(f, (_, __, ___, signal) => {
    const held = deferred(); reads.push({ held, signal }); return held.promise;
  });
  await Promise.resolve();
  change({ save: "saving" });
  assert.ok(reads[0].signal.aborted);
  change({ save: "saved" });
  assert.equal(reads.length, 2);
  reads[1].held.resolve(available);
  await settle();
  reads[0].held.resolve(newer(99));
  await ready;
  assert.doesNotMatch(f.root().textContent, /Test Author 99/);
  change({ revision: 5, digest: "sha256:" + "c".repeat(64), save: "saved" });
  assert.equal(f.root().attrs["data-z62-history"], "stale");
  reads[2].held.resolve(unavailable);
  await settle();
  assert.equal(f.root().attrs["data-z62-history"], "unavailable");
  assert.doesNotMatch(f.root().textContent, /saved-actor|Real checkpoint/);
  assert.equal(f.root().querySelector("[data-r32cp-save]").attrs.disabled, "");
  f.dispose();
});

test("invalid settled head drops protected rows; closing during refresh ignores late result and reopened owner", async () => {
  const f = fixture(), change = writerFixture(f), held = deferred();
  let count = 0;
  await openWith(f, async () => ++count === 1 ? available : held.promise);
  change({ document: { ...saved.head.document, id: "foreign" } });
  assert.equal(f.root().attrs["data-z62-history"], "unavailable");
  assert.doesNotMatch(f.root().textContent, /saved-actor|Real checkpoint/);
  change({ document: saved.head.document, revision: 5, digest: "sha256:" + "c".repeat(64) });
  assert.equal(f.root().attrs["data-z62-history"], "loading");
  activate(f.root().querySelector("[data-r32hist-close]"));
  assert.equal(f.root(), null);
  f.dispose();
  // A new runtime owner can reopen with a new receipt; old results cannot
  // attach a second panel or replace the new owner's verified rows.
  f.ctx.params.set("float", "history");
  await openWith(f, async () => newer(5));
  held.resolve(newer(99));
  await settle();
  assert.match(f.root().textContent, /Test Author 5/);
  assert.doesNotMatch(f.root().textContent, /Test Author 99/);
  assert.equal(f.ctx.frame.querySelectorAll("[data-z62-history]").length, 1);
  f.dispose();
});

test("actual mount binds saved writer controls, retains name on resize, retries and renders exact comparison", async () => {
  const f = fixture();
  const documentId = "12345678-1234-1234-1234-123456789def";
  const digest = "sha256:" + "b".repeat(64);
  const rowId = "12345678-1234-1234-1234-123456789dea";
  const document = { projectId, id: documentId, activeDraft: { blocks: [{id:rowId,type:"narration",text:"Saved narration"}], supportingItems:[] } };
  const head = {projectId,document,revision:4,digest};
  f.ctx.savedProject = {...saved,head,headerContext:{mode:"local",role:"editor"}};
  let state = {...head,writable:true,save:"saved"};
  let onWriterChange;
  f.ctx.edits = {state:()=>state,subscribe:fn=>{onWriterChange=fn; return ()=>{};}};
  const calls = [], checkpoints = [];
  let posts=0, snapshotUnavailable = true;
  const revision = {revision:4,expectedRevision:3,digest,actorId:"saved-actor",clientMutationId:"mutation",
    createdAt:"2026-12-15T00:00:00Z",restoreOrigin:null};
  const reply = (body,status=200) => ({status,ok:status===200,json:async()=>body});
  f.ctx.document.defaultView.fetch = async (path,options) => {
    calls.push({path,options});
    const suffix=path.split("/authoring/projects/"+projectId)[1];
    if (options.method==="POST") {
      posts++;
      const body=JSON.parse(options.body);
      if (posts===1) return reply(null,503);
      const checkpoint={checkpointId:body.checkpointId,sourceRevision:body.sourceRevision,name:body.name,
        sourceDigest:digest,documentId,createdBy:"saved-actor",createdAt:revision.createdAt,approval:null};
      checkpoints.push(checkpoint);
      return reply({...checkpoint,projectId,document,clientMutationId:body.clientMutationId,duplicateDelivery:true});
    }
    if (suffix==="/history?limit=20") return reply({projectId,revisions:[revision],nextBeforeRevision:null});
    if (suffix==="/checkpoints?limit=20") return reply({projectId,checkpoints,nextBeforeCheckpointId:null});
    if (suffix==="/checkpoints/"+checkpoints[0]?.checkpointId) return reply({...checkpoints[0],projectId,document});
    if (suffix==="/history/4") {
      if (snapshotUnavailable) { snapshotUnavailable = false; return reply(null, 503); }
      return reply({...head,attribution:revision});
    }
    if (suffix==="/history/compare?fromRevision=4&toRevision=4&detail=structured") return reply({projectId,from:revision,to:revision,changes:[],totalChanges:0,truncated:false,structured:{changes:[],totalChanges:0,truncated:false}});
    assert.fail("Unexpected path "+path);
  };
  const activate = (node,event) => node.events.find(([name])=>name===event)[1]();
  const settle = () => new Promise(resolve=>setImmediate(resolve));
  await mountZ62(f.ctx);
  let input=f.root().querySelector("input");
  assert.equal(input.attrs.disabled,undefined);
  assert.equal(f.root().querySelector("[data-r32cp-save]").attrs.disabled,undefined);
  input.value="Named cut"; activate(input,"input");
  input.focus(); input.setSelectionRange(1, 4);
  f.resize("1024x768");
  assert.equal(f.root().querySelector("input").value,"Named cut");
  assert.equal(f.ctx.document.activeElement, f.root().querySelector("input"));
  assert.deepEqual([f.ctx.document.activeElement.selectionStart, f.ctx.document.activeElement.selectionEnd], [1, 4]);
  assert.equal(calls.length,2);
  state={...state,save:"saving"}; onWriterChange();
  assert.equal(f.root().querySelector("[data-r32cp-save]").attrs.disabled,"");
  state={...state,save:"saved"}; onWriterChange();
  activate(f.root().querySelector("[data-r32cp-save]"),"click");
  await settle();
  assert.match(f.root().textContent,/delivery is uncertain/);
  assert.match(f.root().textContent,/Retry save/);
  f.resize("1280x800");
  activate(f.root().querySelector("[data-r32cp-save]"),"click");
  await settle();
  const writes=calls.filter(call=>call.options.method==="POST");
  assert.equal(writes.length,2);
  assert.equal(writes[0].options.body,writes[1].options.body);
  assert.equal(f.root().querySelector("input").value,"");
  assert.match(f.root().textContent,/Named cut/);
  assert.equal(f.root().querySelector("[data-r32cp-restore]").attrs.disabled,"");
  await activate(f.root().querySelector("[data-r32cp-compare]"),"click");
  assert.match(f.root().textContent, /Saved comparison unavailable. Try again/);
  assert.equal(f.root().querySelector("[data-z62-visual-host]"), null);
  const retry = f.root().querySelector("[data-z62-compare-retry]");
  assert.equal(retry.textContent, "Retry comparison");
  await activate(retry, "click");
  assert.equal(f.root().querySelector("[data-z62-compare-retry]"), null);
  assert.match(f.root().textContent,/Named cut · Revision 4 · Not approved → Current saved revision 4/);
  assert.match(f.root().textContent,/No supported saved Script changes between these revisions/);
  assert.equal(f.ctx.document.activeElement, f.root().querySelector("[data-z62-compare-picker]"));
  assert.equal(f.root().querySelector("[data-r32cp-restore]"), null);
  activate(f.root().querySelector("[data-z62-compare-back]"), "click");
  assert.equal(f.ctx.document.activeElement, f.root().querySelector("[data-r32cp-compare]"));
  assert.equal(calls.filter(call=>call.options.method==="POST").length,2);
  assert.deepEqual(state,{...head,writable:true,save:"saved"});
  f.dispose();
});

test("mounted Restore asks before posting, locks close/edits across resize and reloads only exact replay", async () => {
  const f = fixture(), { createScriptWriter } = await import("../../packages/project-service-host/browser/next/z50-script-writer.js");
  const documentId = "12345678-1234-1234-1234-123456789def";
  const checkpointId = "12345678-1234-1234-1234-123456789dea";
  const digest = "sha256:" + "b".repeat(64), sourceDigest = "sha256:" + "a".repeat(64);
  const document = { projectId, id: documentId, title:"Later", activeDraft:{blocks:[],supportingItems:[]} };
  const source = {...document,title:"Original"};
  const head = {projectId,document,revision:4,digest};
  f.ctx.savedProject = {...saved,head,headerContext:{mode:"local",role:"editor"}};
  const listeners = new Set(), writes = [], calls = [];
  let reloads = 0;
  const writer = createScriptWriter({projectId,head,headers,
    request:async()=>assert.fail("Restore must not issue an ordinary writer request"),
    onChange:()=>{ for (const listener of listeners) listener(); }});
  f.ctx.edits = { state:writer.read, beginRestore:writer.beginRestore, releaseRestore:writer.releaseRestore,
    completeRestore:writer.completeRestore, subscribe:fn=>{listeners.add(fn);return()=>listeners.delete(fn);} };
  f.ctx.document.defaultView.location.reload = () => { reloads++; };
  const revision = {revision:4,expectedRevision:3,digest,actorId:"saved-actor",clientMutationId:"mutation",
    createdAt:"2026-12-15T00:00:00Z",restoreOrigin:null};
  const checkpoint = {checkpointId,sourceRevision:3,name:"Original cut",sourceDigest,documentId,
    createdBy:"saved-actor",createdAt:revision.createdAt,approval:null};
  const reply = (body,status=200) => ({status,ok:status===200,json:async()=>body});
  const held = deferred();
  let restored;
  f.ctx.document.defaultView.fetch = async (path,options) => {
    calls.push(path);
    const suffix=path.split("/authoring/projects/"+projectId)[1];
    if (suffix==="/history?limit=20") return reply({projectId,revisions:[revision],nextBeforeRevision:null});
    if (suffix==="/checkpoints?limit=20") return reply({projectId,checkpoints:[checkpoint],nextBeforeCheckpointId:null});
    if (suffix==="/checkpoints/"+checkpointId) return reply({...checkpoint,projectId,document:source});
    if (suffix==="/checkpoints/"+checkpointId+"/restore") {
      writes.push(options.body);
      const body=JSON.parse(options.body);
      restored={projectId,revision:5,digest:sourceDigest,clientMutationId:body.clientMutationId,duplicateDelivery:true};
      return writes.length===1 ? held.promise : reply(restored);
    }
    if (suffix==="/document") return reply({projectId,revision:5,digest:sourceDigest,document:source});
    if (suffix==="/history/5") return reply({projectId,revision:5,digest:sourceDigest,document:source,
      attribution:{...revision,revision:5,expectedRevision:4,digest:sourceDigest,clientMutationId:restored.clientMutationId,
        restoreOrigin:{checkpointId,sourceRevision:3,sourceDigest}}});
    assert.fail("Unexpected path "+path);
  };
  const click = selector => f.root().querySelector(selector).events.find(([name])=>name==="click")[1]();
  await mountZ62(f.ctx);
  assert.equal(f.root().querySelector("[data-r32cp-restore]").attrs.disabled,undefined);
  click("[data-r32cp-restore]");
  assert.match(f.root().textContent,/Restore “Original cut”/);
  assert.equal(writes.length,0);
  click("[data-z62-restore-cancel]");
  assert.equal(f.root().querySelector("[data-z62-restore-confirm]"),null);
  const restoreButton = () => f.root().querySelector("[data-r32cp-restore]");
  assert.equal(f.ctx.document.activeElement,restoreButton(),"Cancel returns to that checkpoint's Restore");
  click("[data-r32cp-restore]");
  f.root().events.find(([name])=>name==="keydown")[1]({key:"Escape",preventDefault() {}});
  assert.equal(f.root().querySelector("[data-z62-restore-confirm]"),null,"Escape cancels only the confirmation");
  assert.equal(f.ctx.document.activeElement,restoreButton());
  assert.equal(writes.length,0);
  click("[data-r32cp-restore]");
  const first = click("[data-z62-restore-confirm]");
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(writes.length,1);
  assert.equal(writer.read().restoreLocked,true);
  assert.equal(f.root().querySelector("[data-r32hist-close]").attrs.disabled,"");
  click("[data-r32hist-close]");
  assert.ok(f.root());
  assert.equal((await writer.undo()).ok,false);
  f.resize("1024x768");
  held.resolve(reply(null,503));
  await first;
  assert.match(f.root().textContent,/Retry restore/);
  assert.equal(reloads,0);
  await click("[data-z62-restore-confirm]");
  assert.equal(writes.length,2);
  assert.equal(writes[0],writes[1]);
  assert.equal(reloads,1);
  assert.equal(writer.read().restoreVerified,true);
  assert.equal(writer.read().writable,false);
  f.dispose();
});

function pagingFixture(f, count = 125) {
  const digest = saved.head.digest;
  const revisions = Array.from({ length: count }, (_, i) => ({
    revision: count - i - 1, expectedRevision: count-i-1 === 0 ? null : count-i-2,
    digest, actorId: "actor", clientMutationId: "mutation-" + i,
    createdAt: "2026-12-01T00:00:00.000Z", restoreOrigin: null,
  }));
  const checkpoints = Array.from({ length: count }, (_, i) => ({
    checkpointId: "12345678-1234-1234-1234-" + (count-i).toString(16).padStart(12, "0"),
    documentId: projectId, sourceRevision: 0, sourceDigest: digest,
    name: "Checkpoint " + i, createdBy: "actor", createdAt: "2026-12-01T00:00:00.000Z", approval: null,
  }));
  f.ctx.savedProject = { ...saved, head: { ...saved.head, revision: count - 1 } };
  let intercept;
  f.ctx.document.defaultView.fetch = async (path, options) => {
    f.requests.push({ path, options });
    const url = new URL(path, "http://localhost");
    const isRevision = url.pathname.endsWith("/history");
    const all = isRevision ? revisions : checkpoints;
    const field = isRevision ? "revision" : "checkpointId";
    const cursor = isRevision ? "beforeRevision" : "beforeCheckpointId";
    const next = isRevision ? "nextBeforeRevision" : "nextBeforeCheckpointId";
    const key = isRevision ? "revisions" : "checkpoints";
    const value = url.searchParams.get(cursor);
    const start = value === null ? 0 : all.findIndex(r => String(r[field]) === value) + 1;
    const end = start + Number(url.searchParams.get("limit"));
    const rows = all.slice(start, end);
    const body = { projectId, [key]: rows, [next]: end < all.length ? rows.at(-1)[field] : null };
    const response = { status: 200, ok: true, json: async () => body };
    return intercept ? intercept(response, options) : response;
  };
  return { revisions, checkpoints, intercept: fn => { intercept = fn; } };
}

test("mounted read-only history pages both lists independently with guarded controls, exact rows and focus", async () => {
  const f = fixture(), data = pagingFixture(f);
  await mountZ62(f.ctx);
  const more = kind => f.root().querySelector('[data-z62-more="' + kind + '"]');
  const rows = kind => f.root().querySelectorAll(kind === "revisions" ? "[data-z62-revision]" : "[data-r32cp]");
  assert.equal(f.requests.length, 4);
  assert.equal(rows("revisions").length, 100);
  assert.equal(rows("checkpoints").length, 100);
  assert.equal(f.root().querySelector("[data-r32cp-save]").attrs.disabled, "");
  for (const [kind, n, other] of [["checkpoints",120,"revisions"],["revisions",120,"checkpoints"],
    ["checkpoints",125,"revisions"],["revisions",125,"checkpoints"]]) {
    const held = deferred();
    data.intercept(() => held.promise);
    const button = more(kind), otherButton = more(other), count = f.requests.length, oldOther = rows(other).length;
    assert.equal(button.tag, "button");
    assert.equal(button.textContent, "Load more " + kind);
    assert.equal(button.attrs.disabled, undefined);
    button.focus();
    f.root().scrollTop = 123;
    activate(button);
    assert.equal(more(kind).attrs.disabled, "");
    if (more(other)) assert.equal(more(other).attrs.disabled, "");
    activate(button);
    if (otherButton) activate(otherButton);
    assert.equal(f.requests.length, count + 1);
    // Construct response from the intercepted cursor, not from DOM state.
    const all = data[kind], field = kind === "revisions" ? "revision" : "checkpointId";
    const cursor = kind === "revisions" ? "nextBeforeRevision" : "nextBeforeCheckpointId";
    const page = all.slice(n === 120 ? 100 : 120, n);
    held.resolve({ ok: true, json: async () => ({ projectId, [kind]: page, [cursor]: n === 120 ? page.at(-1)[field] : null }) });
    await settle();
    assert.equal(rows(kind).length, n);
    assert.equal(rows(other).length, oldOther);
    assert.equal(f.root().scrollTop, 123);
    if (n === 120) assert.equal(f.ctx.document.activeElement, more(kind));
    else assert.equal(more(kind), null);
    data.intercept(null);
  }
  assert.deepEqual(rows("revisions").map(r => r.attrs["data-z62-revision"]), data.revisions.map(r => String(r.revision)));
  assert.deepEqual(rows("checkpoints").map(r => r.attrs["data-r32cp"]), data.checkpoints.map(r => r.checkpointId));
  assert.equal(f.requests.length, 8);
  f.dispose();
});

test("continuation denial clears both lists, offers explicit reload, and late pages cannot remount after close", async () => {
  const f = fixture(), data = pagingFixture(f);
  await mountZ62(f.ctx);
  const more = kind => f.root().querySelector('[data-z62-more="' + kind + '"]');
  data.intercept(() => ({ ok: false, status: 403 }));
  activate(more("revisions"));
  await settle();
  assert.equal(f.root().attrs["data-z62-history"], "unavailable");
  assert.equal(f.root().querySelectorAll("[data-r32cp]").length, 0);
  assert.equal(f.root().querySelectorAll("[data-z62-revision]").length, 0);
  assert.match(f.root().textContent, /Older History could not be verified/);
  data.intercept(null);
  activate(more("reload"));
  await settle();
  assert.equal(f.root().attrs["data-z62-history"], "available");
  const held = deferred();
  data.intercept(() => held.promise);
  activate(more("checkpoints"));
  const signal = f.requests.at(-1).options.signal;
  activate(f.root().querySelector("[data-r32hist-close]"));
  assert.ok(signal.aborted);
  held.resolve({ ok: true, json: async () => ({ projectId, checkpoints: data.checkpoints.slice(100,120), nextBeforeCheckpointId: data.checkpoints[119].checkpointId }) });
  await settle();
  assert.equal(f.root(), null);
  f.dispose();
});

test("paging is aborted while a writer saves; late results cannot replace the acknowledged refresh", async () => {
  const f = fixture(), change = writerFixture(f), data = pagingFixture(f);
  const receipt = f.ctx.savedProject;
  change({ revision: 124 });
  await mountZ62(f.ctx);
  const more = kind => f.root().querySelector('[data-z62-more="' + kind + '"]');
  const held = deferred();
  data.intercept(() => held.promise);
  activate(more("revisions"));
  const oldSignal = f.requests.at(-1).options.signal;
  const script = f.ctx.document.createElement("div");
  f.ctx.frame.append(script);
  script.focus();
  change({ save: "saving" });
  assert.ok(oldSignal.aborted);
  assert.equal(f.root().attrs["data-z62-history"], "stale");
  assert.equal(more("checkpoints").attrs.disabled, "");
  const count = f.requests.length;
  activate(more("checkpoints"));
  assert.equal(f.requests.length, count);
  // Acknowledging a newer head must reset both cursors and reject the old page.
  const next = pagingFixture(f, 126);
  f.ctx.savedProject = receipt;
  change({ revision: 125, save: "saved" });
  await settle();
  assert.equal(f.root().attrs["data-z62-history"], "available");
  assert.equal(f.root().querySelectorAll("[data-z62-revision]").length, 100);
  assert.equal(f.root().querySelector("[data-z62-revision]").attrs["data-z62-revision"], "125");
  assert.equal(f.ctx.document.activeElement, script);
  held.resolve({ ok: true, json: async () => ({ projectId, revisions: data.revisions.slice(100,120), nextBeforeRevision: 5 }) });
  await settle();
  assert.equal(f.root().querySelectorAll("[data-z62-revision]").length, 100);
  assert.equal(f.root().querySelector("[data-z62-revision]").attrs["data-z62-revision"], "125");
  assert.equal(f.ctx.document.activeElement, script);
  assert.equal(next.revisions[0].revision, 125);
  f.dispose();
});

test("local short clock, long and unsafe names, checkpoint approval and stable repeat author", () => {
  assert.equal(localShortTime("2026-12-16T05:05:00Z", "America/New_York"), "00:05");
  assert.equal(localShortTime("2026-12-16T16:20:00Z", "America/New_York"), "11:20");
  assert.equal(localShortTime("2026-12-16T16:20:00Z", "Asia/Tokyo"), "01:20");
  const longName = "A".repeat(100);
  const f = fixture();
  const result = { ...available, revisions: [
    { ...available.revisions[0], actorDisplayName: longName },
    { ...available.revisions[1], actorDisplayName: "person@example.com" },
    { ...available.revisions[0], revision: 2, actorDisplayName: "Mira" },
  ], checkpoints: [
    { ...available.checkpoints[0], createdByDisplayName: "Jonah", approval: null },
    { ...available.checkpoints[0], checkpointId: "second", createdByDisplayName: "Dana",
      approval: { approvedBy: "opaque-dana", approvedAt: "2026-12-01T00:00:00Z" }, approvedByDisplayName: "Dana" },
  ] };
  const root = renderHistory(f.ctx.document, "1280x800", saved, result);
  assert.match(root.textContent, new RegExp(longName));
  assert.match(root.textContent, /Unknown author/);
  assert.doesNotMatch(root.textContent, /person@example.com|opaque-dana|2026-12-01T/);
  assert.match(root.textContent, /Approved by Dana/);
  assert.match(root.textContent, /Not approved/);
  const bars = root.querySelectorAll("[data-z62-revision]").map(node => node.style.borderLeftColor);
  assert.equal(bars[0], bars[2]);
  assert.notEqual(bars[0], bars[1]);
  assert.equal(root.querySelectorAll('[data-z62-approved="true"]').length, 1);
  const empty = renderHistory(f.ctx.document, "1280x800", saved, { ...available, checkpoints: [] });
  assert.equal(empty.querySelector("[data-z62-checkpoint-empty]").textContent, "No named checkpoints.");
});

for (const collision of [false, true]) test(
  collision ? "a new first-name collision refreshes authors after Load more" : "acknowledged save retains the loaded older revision page",
  async () => {
    const f = fixture(), change = writerFixture(f);
    const hash = "sha256:" + "b".repeat(64);
    let fullNames = false;
    const authorLabelsVersion = () => "sha256:" + (fullNames ? "c" : "a").repeat(64);
    const rows = head => Array.from({ length: head + 1 }, (_, i) => ({
      revision: head - i, expectedRevision: head - i === 0 ? null : head - i - 1,
      actorId: "actor", actorDisplayName: fullNames ? "Mira Chen" : "Mira",
      clientMutationId: "mutation-" + (head - i), digest: hash,
      createdAt: "2026-12-01T00:00:00Z", restoreOrigin: null,
    }));
    change({ revision: 124, digest: hash });
    const prefix = head => ({ status: "available", revisions: rows(head).slice(0, 100),
      checkpoints: [], nextBeforeRevision: head - 99, nextBeforeCheckpointId: null, authorLabelsVersion: authorLabelsVersion() });
    const cursors = [];
    f.ctx.document.defaultView.fetch = async path => {
      const match = /history\?limit=20&beforeRevision=(25|26|6)$/.exec(path);
      assert.ok(match);
      const cursor = Number(match[1]);
      cursors.push(cursor);
      return { ok: true, status: 200, json: async () => ({
        projectId, revisions: rows(cursor - 1).slice(0, 20), nextBeforeRevision: cursor > 20 ? cursor - 20 : null,
        authorLabelsVersion: authorLabelsVersion(),
      }) };
    };
    await openWith(f, async receipt => prefix(receipt.head.revision));
    const revisions = () => f.root().querySelectorAll("[data-z62-revision]").map(n => Number(n.getAttribute("data-z62-revision")));
    assert.deepEqual(revisions(), rows(124).slice(0, 100).map(r => r.revision));
    activate(f.root().querySelector('[data-z62-more="revisions"]'));
    await settle();
    assert.deepEqual(revisions(), rows(124).slice(0, 120).map(r => r.revision));
    assert.match(f.root().querySelector('[data-z62-revision="5"]').textContent, / · Mira · /);
    fullNames = collision;
    change({ revision: 125, digest: hash });
    await settle();
    if (collision) {
      for (const revision of f.root().querySelectorAll("[data-z62-revision]")) {
        assert.match(revision.textContent, / · Mira Chen · /);
      }
      assert.ok(revisions().includes(5), "the oldest previously loaded revision is still visible");
      assert.deepEqual(cursors, [25, 26, 6]);
    } else {
      assert.deepEqual(revisions(), rows(125).slice(0, 121).map(r => r.revision),
        "save must retain the previously loaded tail");
      assert.deepEqual(cursors, [25]);
    }
    f.dispose();
  });

test("script remount transfers the draft and desired scroll once, never across a different token or receipt", async () => {
  for (const kind of ["same", "same-saving", "saving-other-token", "saving-other-proof", "different-token", "different-proof", "different-actor", "different-membership", "full-dispose", "regressing"]) {
    const saving = kind.includes("saving"), retain = kind === "same" || kind === "same-saving";
    const f = fixture(), change = writerFixture(f);
    const hash = saved.head.digest;
    change({ revision: 124, digest: hash });
    const prefix = head => ({ status: "available", revisions: Array.from({length: 100}, (_, i) => ({
      revision: head-i, expectedRevision: head-i-1, digest: hash, actorId: "actor",
      clientMutationId: "mutation-" + (head-i), createdAt: "2026-12-01T00:00:00Z", restoreOrigin: null,
    })), checkpoints: [], nextBeforeRevision: head-99, nextBeforeCheckpointId: null });
    f.ctx.document.defaultView.fetch = async path => {
      assert.match(path, /history\?limit=20&beforeRevision=25$/);
      return { ok: true, json: async () => ({ projectId, revisions: prefix(24).revisions.slice(0,20), nextBeforeRevision: 5 }) };
    };
    await openWith(f, async receipt => prefix(receipt.head.revision));
    activate(f.root().querySelector('[data-z62-more="revisions"]'));
    await settle();
    assert.equal(f.root().querySelectorAll("[data-z62-revision]").length, 120);
    const input = f.root().querySelector("input");
    input.value = "  unsent name  ";
    activate(input, "input");
    f.root().scrollTop = 123;
    const token = {};
    const optimistic = { ...saved.head.document, title: "Optimistic structural edit" };
    if (saving) change({ save: "saving", document: optimistic });
    f.ctx.scriptRemountToken = kind === "full-dispose" ? null : token;
    f.dispose();
    f.ctx.scriptRemountToken = ["different-token", "saving-other-token"].includes(kind) ? {} : token;
    f.ctx.savedProject = { ...f.ctx.savedProject, head: { ...saved.head, revision: kind === "regressing" ? 123 : 124, ...(saving ? { document: optimistic } : {}) },
      ...(["different-proof", "saving-other-proof"].includes(kind) ? { requestHeaders: { ...headers } } : {}),
      ...(kind === "different-actor" ? { actorId: "other-actor" } : {}),
      ...(kind === "different-membership" ? { membershipVersion: 2 } : {}) };
    if (kind === "regressing") change({ revision: 123 });
    const held = deferred();
    let reads = 0;
    const ready = openWith(f, () => { reads++; return held.promise; });
    await Promise.resolve();
    if (saving) {
      await ready;
      assert.equal(reads, 0, "optimistic remount cannot authorize a read");
      assert.equal(f.root().querySelector("input").attrs.disabled, "");
      assert.equal(f.root().querySelector("input").value, retain ? "  unsent name  " : "", kind);
      assert.equal(f.root().querySelectorAll("[data-z62-revision]").length, 0);
      change({ save: "saved", revision: 125 });
      assert.equal(reads, 1);
    }
    assert.equal(f.root().attrs["data-z62-history"], "loading");
    assert.equal(f.root().querySelectorAll("[data-z62-revision]").length, 0, "handoff is not fresh authorization");
    assert.equal(f.root().querySelector("input").value, retain ? "  unsent name  " : "", kind);
    f.root().scrollTop = 0; // short loading placeholder clamps the scroll
    held.resolve(prefix(saving ? 125 : f.ctx.savedProject.head.revision));
    await ready;
    await settle();
    if (retain) assert.equal(f.root().scrollTop, 123);
    else assert.notEqual(f.root().scrollTop, 123);
    assert.equal(f.root().querySelectorAll("[data-z62-revision]").length, retain ? (saving ? 121 : 120) : 100, kind);
    f.ctx.scriptRemountToken = null;
    f.dispose();
  }
});

test("same-head checkpoint refresh and script-only remount retain both verified tails; denial drops them", async () => {
  const f = fixture(), change = writerFixture(f), data = pagingFixture(f);
  f.ctx.savedProject = { ...f.ctx.savedProject, headerContext: { mode: "local", role: "editor" } };
  change({ revision: 124 });
  const get = f.ctx.document.defaultView.fetch;
  f.ctx.document.defaultView.fetch = async (path, options) => {
    if (options.method !== "POST") return get(path, options);
    assert.ok(path.endsWith("/checkpoints"));
    const body = JSON.parse(options.body);
    const checkpoint = { ...body, documentId: projectId, sourceDigest: saved.head.digest,
      createdAt: "2026-12-02T00:00:00Z", createdBy: "actor", approval: null };
    data.checkpoints.unshift(checkpoint);
    return { ok: true, json: async () => ({ ...checkpoint, projectId, document: saved.head.document, duplicateDelivery: false }) };
  };
  const more = kind => f.root().querySelector('[data-z62-more="' + kind + '"]');
  const revisions = () => f.root().querySelectorAll("[data-z62-revision]").map(n => Number(n.getAttribute("data-z62-revision")));
  const checkpoints = () => f.root().querySelectorAll("[data-r32cp]").map(n => n.getAttribute("data-r32cp"));
  await mountZ62(f.ctx);
  for (const kind of ["revisions", "checkpoints"]) { activate(more(kind)); await settle(); }
  assert.equal(revisions().length, 120);
  assert.equal(checkpoints().length, 120);
  const input = f.root().querySelector("input");
  input.value = "Fresh checkpoint";
  activate(input, "input");
  const before = f.requests.length;
  activate(f.root().querySelector("[data-r32cp-save]"));
  await settle();
  assert.equal(f.requests.length - before, 4, "normal overlapping refresh must not bridge");
  assert.equal(f.root().querySelector("input").value, "");
  assert.deepEqual(checkpoints(), data.checkpoints.slice(0, 121).map(r => r.checkpointId));
  assert.deepEqual(revisions(), data.revisions.slice(0, 120).map(r => r.revision));
  // A real region-owner teardown and replacement, using the same receipt scope.
  f.ctx.scriptRemountToken = {};
  f.dispose();
  f.ctx.savedProject = { ...f.ctx.savedProject, head: { ...f.ctx.savedProject.head } };
  await mountZ62(f.ctx);
  f.ctx.scriptRemountToken = null;
  assert.deepEqual(checkpoints(), data.checkpoints.slice(0, 121).map(r => r.checkpointId));
  assert.deepEqual(revisions(), data.revisions.slice(0, 120).map(r => r.revision));
  for (const kind of ["revisions", "checkpoints"]) { activate(more(kind)); await settle(); }
  assert.deepEqual(checkpoints(), data.checkpoints.map(r => r.checkpointId));
  assert.deepEqual(revisions(), data.revisions.map(r => r.revision));
  assert.equal(more("revisions"), null);
  assert.equal(more("checkpoints"), null);
  data.intercept(() => ({ ok: false, status: 403 }));
  f.root().scrollTop = 123;
  f.ctx.scriptRemountToken = {};
  f.dispose();
  await mountZ62(f.ctx);
  f.ctx.scriptRemountToken = null;
  assert.equal(f.root().attrs["data-z62-history"], "unavailable");
  assert.deepEqual(revisions(), []);
  assert.deepEqual(checkpoints(), []);
  data.intercept(null);
  f.root().scrollTop = 45;
  activate(more("reload"));
  await settle();
  assert.equal(f.root().scrollTop, 45, "failed refresh ends the carried scroll intent");
  assert.equal(revisions().length, 100, "failed refresh must not resurrect a prior tail");
  assert.equal(checkpoints().length, 100);
  f.dispose();
});

test("each role sees the checkpoint controls the design gives it, in its order", () => {
  const approved = { ...available.checkpoints[0], checkpointId: "approved",
    approval: { approvedBy: "dana", approvedAt: "2026-12-01T00:00:00Z" } };
  const result = { ...available, checkpoints: [available.checkpoints[0], approved] };
  for (const mode of ["local", "account"]) for (const [role, open, done, form] of [
    ["producer", ["Compare with now", "Approve", "Restore…"], ["Compare with now", "Restore…"], true],
    ["editor", ["Compare with now", "Restore…"], ["Compare with now", "Restore…"], true],
    ["researcher", ["Compare with now"], ["Compare with now"], false],
    ["viewer", ["Compare with now"], ["Compare with now"], false],
  ]) {
    const f = fixture();
    const root = renderHistory(f.ctx.document, "1280x800", { ...saved, headerContext: { mode, role } }, result, { canApprove: true });
    const buttons = id => root.querySelectorAll('[data-r32cp="' + id + '"]')[0].querySelectorAll("button");
    assert.deepEqual(buttons("real-checkpoint").map(node => node.textContent), open, role);
    assert.deepEqual(buttons("approved").map(node => node.textContent), done, role);
    assert.equal(!!root.querySelector("input"), form, role);
    assert.equal(!!root.querySelector("[data-r32cp-save]"), form, role);
    const approve = root.querySelector("[data-r32cp-approve]");
    assert.equal(!!approve, role === "producer");
    if (approve) {
      assert.equal(approve.attrs["data-r32cp-approve"], "real-checkpoint");
      assert.equal(approve.attrs["data-r32cp-restore"], undefined);
      assert.equal(approve.attrs.disabled, undefined);
    }
  }
});

test("a live notification that changes nothing here leaves the open panel alone; a real change draws it", async () => {
  const f = fixture(), change = writerFixture(f);
  await openWith(f, async () => available);
  const root = f.root();
  assert.equal(root.attrs["data-z62-history"], "available");
  for (let i = 0; i < 3; i++) change({ message: "Someone moved their caret " + i });
  assert.equal(f.root(), root, "not redrawn");
  change({ writable: false });
  assert.notEqual(f.root(), root);
  assert.equal(f.root().querySelector("[data-r32cp-save]").attrs.disabled, "");
  f.dispose();
});

test("a role change that leaves the script writable still changes who can approve", async () => {
  const f = fixture(), change = writerFixture(f), context = { mode: "local", role: "producer" };
  // The page renews a member's role in place, then the shared script notifies.
  f.ctx.savedProject = { ...saved, headerContext: context };
  await openWith(f, async () => available);
  assert.ok(f.root().querySelector("[data-r32cp-approve]"));
  context.role = "editor";
  change({ message: "Reconnected" });
  assert.ok(!f.root().querySelector("[data-r32cp-approve]"));
  assert.ok(f.root().querySelector("[data-r32cp-restore]"));
  context.role = "producer";
  change({ message: "Reconnected" });
  assert.ok(f.root().querySelector("[data-r32cp-approve]"));
  f.dispose();
});

test("someone else's save leaves the name field open with its caret; other controls wait on the dialog and get focus back", async () => {
  const f = fixture(), change = writerFixture(f), reads = [];
  f.ctx.savedProject = { ...saved, headerContext: { mode: "local", role: "producer" } };
  f.ctx.edits.beginRestore = f.ctx.edits.completeRestore = () => assert.fail("nothing is restored here");
  const ready = openWith(f, () => { const held = deferred(); reads.push(held); return held.promise; });
  await Promise.resolve();
  assert.equal(f.root().querySelector("input").attrs.disabled, "", "nothing is known to name yet");
  reads[0].resolve(available);
  await ready;
  const input = () => f.root().querySelector("input");
  const type = value => { input().value = value; input().setSelectionRange(value.length, value.length); activate(input(), "input"); };
  input().focus();
  type("Cut");
  let revision = 4;
  const save = during => {
    change({ save: "saving" }); during();
    change({ save: "saved", revision: ++revision, digest: "sha256:" + revision.toString(16).repeat(64) }); during();
    assert.equal(f.root().attrs["data-z62-history"], "stale");
  };
  const finish = async (result = { ...available, revisions: newer(revision).revisions }) => { reads.at(-1).resolve(result); await settle(); };
  const steps = ["Cut f", "Cut for"];
  save(() => {
    assert.equal(f.ctx.document.activeElement, input());
    assert.equal(input().attrs.disabled, undefined);
    assert.equal(f.root().querySelector("[data-r32cp-save]").attrs.disabled, "");
    type(steps.shift());
  });
  await finish();
  assert.equal(f.ctx.document.activeElement, input());
  assert.equal(input().value, "Cut for");
  assert.deepEqual([input().selectionStart, input().selectionEnd], [7, 7]);
  for (const selector of ["[data-r32cp-save]", "[data-r32cp-compare]", "[data-r32cp-approve]", "[data-r32cp-restore]"]) {
    f.root().querySelector(selector).focus();
    save(() => assert.equal(f.ctx.document.activeElement, f.root(), selector));
    await finish();
    assert.equal(f.ctx.document.activeElement, f.root().querySelector(selector), selector);
  }
  // Focus that this person moved meanwhile is theirs.
  f.root().querySelector("[data-r32cp-approve]").focus();
  save(() => f.root().querySelector("[data-r32hist-close]").focus());
  await finish();
  assert.equal(f.ctx.document.activeElement, f.root().querySelector("[data-r32hist-close]"));
  // A read that fails closes the field, but never puts Enter on Close.
  input().focus();
  save(() => {});
  await finish(unavailable);
  assert.equal(input().attrs.disabled, "");
  assert.equal(input().value, "Cut for");
  assert.equal(f.ctx.document.activeElement, f.root());
  f.dispose();
});

test("a person who may no longer write cannot type a name while a save is read", async () => {
  for (const [role, patch] of [["editor", { writable: false }], ["viewer", {}], [null, {}]]) {
    const f = fixture(), change = writerFixture(f);
    f.ctx.savedProject = { ...saved, headerContext: { mode: "local", role } };
    await openWith(f, async () => available);
    change({ save: "saving", ...patch });
    const input = f.root().querySelector("input");
    assert.ok(!input || input.attrs.disabled === "", String(role));
    f.dispose();
  }
});

test("approving a checkpoint beyond the first 80 shows its approval, also when someone else approved it first", async () => {
  for (const status of [201, 409]) {
    const f = fixture(), change = writerFixture(f), data = pagingFixture(f);
    f.ctx.savedProject = { ...f.ctx.savedProject, headerContext: { mode: "local", role: "producer" } };
    change({ revision: 124 });
    await mountZ62(f.ctx);
    activate(f.root().querySelector('[data-z62-more="checkpoints"]'));
    await settle();
    const row = data.checkpoints[110], get = f.ctx.document.defaultView.fetch;
    f.ctx.document.defaultView.fetch = async (path, options) => {
      if (options.method !== "POST") return get(path, options);
      assert.ok(path.endsWith("/checkpoints/" + row.checkpointId + "/approve"));
      row.approval = { approvedBy: "producer", approvedAt: "2026-12-02T00:00:00.000Z" };
      row.approvedByDisplayName = "Dana";
      return { ok: status === 201, status, json: async () => ({ projectId, checkpointId: row.checkpointId, ...row.approval,
        clientMutationId: JSON.parse(options.body).clientMutationId, duplicateDelivery: false }) };
    };
    const before = f.requests.length;
    activate(f.root().querySelector('[data-r32cp-approve="' + row.checkpointId + '"]'));
    await settle(); await settle();
    const cards = f.root().querySelectorAll("[data-r32cp]");
    assert.equal(cards.length, 120, "the loaded list stays loaded");
    assert.deepEqual(cards.map(card => card.attrs["data-r32cp"]), data.checkpoints.slice(0, 120).map(item => item.checkpointId));
    assert.deepEqual(cards.filter(card => card.attrs["data-z62-approved"] === "true").map(card => card.attrs["data-r32cp"]), [row.checkpointId]);
    assert.match(cards[110].textContent, /Approved by Dana/u);
    assert.equal(cards[110].querySelector("[data-r32cp-approve]"), null);
    assert.equal(f.requests.length - before, 5, "four pages and the one approved row");
    f.dispose();
  }
});

test("visual picker preserves exact selection and focus across redraw, serializes cancellation and rejects detached controls", async () => {
  for (const role of ["viewer", "editor", "producer"]) {
    const f = fixture();
    const document = { projectId, id: projectId, title: "Saved", activeDraft: { blocks: [], supportingItems: [] } };
    const head = { ...saved.head, document };
    const attribution = { ...available.revisions[0], revision: head.revision, digest: head.digest,
      expectedRevision: 3, clientMutationId: "mutation", restoreOrigin: null };
    const checkpoints = [2, 1, 0].map(n => ({
      projectId, checkpointId: "12345678-1234-1234-1234-123456789ab" + n, documentId: projectId,
      sourceRevision: head.revision, sourceDigest: head.digest, name: "Saved cut " + n,
      createdBy: "actor", createdAt: attribution.createdAt, approval: null,
    }));
    f.ctx.savedProject = { ...saved, head, headerContext: { mode: "local", role } };
    const held = deferred();
    let hold = true, heldSignal, calls = [];
    const reply = body => ({ status: 200, ok: true, json: async () => body });
    f.ctx.document.defaultView.fetch = async (path, options) => {
      calls.push(path);
      assert.equal(options.method, "GET");
      assert.equal(options.body, undefined);
      if (path.endsWith("/checkpoints?limit=20&beforeCheckpointId=" + checkpoints[1].checkpointId))
        return reply({ projectId, checkpoints: [checkpoints[2]], nextBeforeCheckpointId: null });
      if (path.endsWith("/checkpoints/" + checkpoints[0].checkpointId) && hold) {
        hold = false; heldSignal = options.signal; await held.promise;
      }
      const cp = checkpoints.find(row => path.endsWith("/checkpoints/" + row.checkpointId));
      if (cp) return reply({ ...cp, document });
      if (path.endsWith("/history/4")) return reply({ ...head, attribution });
      if (path.endsWith("/history/compare?fromRevision=4&toRevision=4&detail=structured"))
        return reply({ projectId, from: attribution, to: attribution, structured: { changes: [], totalChanges: 0, truncated: false } });
      assert.fail(path);
    };
    await openWith(f, async () => ({ ...available, revisions: [attribution], checkpoints: checkpoints.slice(0, 2),
      nextBeforeCheckpointId: checkpoints[1].checkpointId }));
    const first = f.root().querySelectorAll("[data-r32cp-compare]")[0];
    first.focus();
    const opening = activate(first);
    await settle();
    const picker = f.root().querySelector("[data-z62-compare-picker]");
    assert.equal(picker.value, checkpoints[0].checkpointId);
    assert.equal(f.ctx.document.activeElement, picker);
    assert.equal(calls.length, 1);
    picker.value = checkpoints[1].checkpointId;
    const switching = activate(picker, "change");
    await settle();
    assert.equal(heldSignal.aborted, true);
    assert.equal(calls.length, 1, "no new authorized request until the cancelled request settles");
    assert.equal(f.root().querySelector("[data-r32cp-restore]"), null);
    f.resize("1024x768");
    assert.equal(f.root().querySelector("[data-z62-compare-picker]").value, checkpoints[1].checkpointId);
    assert.equal(f.ctx.document.activeElement, f.root().querySelector("[data-z62-compare-picker]"));
    await activate(first); // detached opening button must be inert
    held.resolve();
    await Promise.all([opening, switching]);
    assert.equal(calls.length, 4);
    assert.match(f.root().textContent, /Saved cut 1 · Revision 4 · Not approved → Current saved revision 4/);
    assert.match(f.root().textContent, /No supported saved Script changes/);
    const loadMore = f.root().querySelector('[data-z62-more="checkpoints"]');
    activate(loadMore);
    await settle();
    const currentPicker = f.root().querySelector("[data-z62-compare-picker]");
    assert.equal(currentPicker.value, checkpoints[1].checkpointId);
    assert.equal(currentPicker.querySelectorAll("option").length, 3);
    assert.match(f.root().textContent, /No supported saved Script changes/);
    assert.equal(calls.length, 5);
    currentPicker.value = "unverified";
    await activate(currentPicker, "change");
    assert.equal(calls.length, 5);
    activate(f.root().querySelector("[data-z62-compare-back]"));
    assert.equal(f.ctx.document.activeElement, f.root().querySelectorAll("[data-r32cp-compare]")[1]);
    assert.equal(f.root().querySelector("[data-z62-comparison]"), null);
    if (role === "viewer") assert.equal(f.root().querySelector("[data-r32cp-restore]"), null);
    f.dispose();
  }
});

test("checkpoint metadata names its creator and prefixes today's local time", () => {
  const today = new Date();
  today.setHours(11, 5, 0, 0);
  const older = new Date(today);
  older.setDate(older.getDate() - 1);
  const checkpoint = { ...available.checkpoints[0], sourceRevision: 42, createdByDisplayName: "Jonah" };
  const root = renderHistory(fixture().ctx.document, "1280x800", saved, {
    ...available, checkpoints: [
      { ...checkpoint, createdAt: today.toISOString() },
      { ...checkpoint, checkpointId: "older", createdAt: older.toISOString() },
    ],
  });
  const lines = root.querySelectorAll('[data-df-node="0.4.1.0"]').map(node => node.textContent);
  assert.deepEqual(lines, ["Revision 42 · named by Jonah · Today, 11:05", "Revision 42 · named by Jonah · 11:05"]);
});
