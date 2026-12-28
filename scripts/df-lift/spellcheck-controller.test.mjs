import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSpellcheckController, textRanges, dictionaryKeys, containsCaret } from "../../packages/project-service-host/browser/spellcheck-controller.js";
const receipt = (projectId, words = []) => ({ schemaVersion: "authoring-project-dictionary/v1", projectId, words });
const bounds = { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 };
const turn = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  const registry = new Map(), events = new Map(), timers = new Map(), jobs = [], reads = [];
  let tick = 0, intersection, mutation, enabled = true, preferenceListener;
  const doc = {
    body: {}, activeElement: null,
    defaultView: {
      CSS: { highlights: registry }, Highlight: class extends Set { constructor(...ranges) { super(ranges); } },
      setTimeout(fn) { timers.set(++tick, fn); return tick; },
      clearTimeout(id) { timers.delete(id); },
      addEventListener() {}, removeEventListener() {},
      innerWidth: 1280, innerHeight: 800,
    },
    addEventListener(event, fn) { events.set(event, fn); },
    removeEventListener(event) { events.delete(event); },
    createTreeWalker(root) { let i = 0; return { nextNode: () => root.nodes[i++] }; },
    createRange() {
      let start, end, a, b;
      return { setStart(node, offset) { start = node; a = offset; },
        setEnd(node, offset) { end = node; b = offset; },
        toString() { return start === end ? start.data.slice(a,b) :
          start.data.slice(a) + start.root.nodes.slice(start.index+1,end.index).map(n => n.data).join("") + end.data.slice(0,b); },
        getClientRects() { return [start.rect ?? start.root.box]; },
      };
    },
    getSelection() { return null; },
    querySelectorAll() { return [first, second]; },
  };
  function field(parts) {
    const root = { ownerDocument: doc, isConnected: true, isContentEditable: true, nodeType: 1,
      parentElement: null, box: bounds, getBoundingClientRect() { return this.box; },
      matches(s) { return s === "[data-vera-spelling]"; },
      closest(s) { return this.matches(s) ? this : null; }, querySelectorAll() { return []; },
      get textContent() { return this.nodes.map(n => n.data).join(""); },
    };
    root.nodes = parts.map((data,index) => ({ root, index, data, get length() { return this.data.length; } }));
    return root;
  }
  const first = field(["wr","ng"]), second = field(["offscreen"]);
  const controller = createSpellcheckController({
    document: doc,
    makeObserver(fn) { intersection = fn; return { observe() {}, unobserve() {}, disconnect() {} }; },
    makeMutationObserver(fn) { mutation = fn; return { observe() {}, disconnect() {} }; },
    preference: { getEnabled: () => enabled, subscribe(fn) { preferenceListener = fn; return () => {}; } },
    checker: { run(job) { return new Promise(resolve => jobs.push({ job, resolve })); } },
    request(project, method, body) { return new Promise(resolve => reads.push({ project, method, body, resolve })); },
  });
  return { first, second, controller, registry, jobs, reads, doc,
    visible(field, yes = true) { intersection([{ target: field, isIntersecting: yes, intersectionRect: bounds }]); },
    access(projectId, writable = true, accessId = 1) { controller.setAccess({ projectId, writable, accessId }); },
    enable(value) { enabled = value; preferenceListener(); },
    event(type, target, detail) { events.get(type)?.({ type, target, detail }); },
    async run() { const pending = [...timers.values()]; timers.clear(); for (const fn of pending) fn(); await turn(); },
    mutate(field) { mutation([{ type: "characterData", target: { nodeType: 3, parentElement: field } }]); },
  };
}
const flag = token => ({ ...token, check: token.value, replaceEnd: token.end });
test("UTF-16 ranges across styled nodes, exact text and caret boundaries", () => {
  const f = fixture();
  const mapped = textRanges(f.first);
  assert.equal(mapped.text, "wrng");
  assert.equal(mapped.range({ start: 0, end: 4, value: "wrng" }).toString(), "wrng");
  assert.equal(mapped.range({ start: 0, end: 4, value: "wrong" }), null);
  assert.equal(containsCaret({ start: 0, end: 4 }, 4), true);
  assert.equal(containsCaret({ start: 0, end: 4 }, 5), false);
  f.controller.dispose();
});
test("dictionary receipt validates project, schema and canonical word keys", () => {
  assert.deepEqual([...dictionaryKeys(receipt("p", ["José", "JOSE\u0301"]), "p")], ["josé"]);
  assert.equal(dictionaryKeys(receipt("q"), "p"), null);
  assert.equal(dictionaryKeys(receipt("p", ["123"]), "p"), null);
  assert.equal(dictionaryKeys({ projectId: "p", words: [] }, "p"), null);
});
test("only visible tokens checked; input, IME, disable and late worker results", async () => {
  const f = fixture();
  f.access("p"); f.visible(f.first);
  await f.run();
  assert.equal(f.reads.length, 1);
  f.reads[0].resolve(receipt("p")); await turn();
  assert.deepEqual(f.jobs[0].job.tokens.map(t => t.value), ["wrng"]);
  f.jobs[0].resolve({ flags: f.jobs[0].job.tokens.map(flag) }); await turn();
  assert.equal(f.registry.get("vera-spelling").size, 1);
  f.event("compositionstart", f.first);
  assert.equal(f.registry.has("vera-spelling"), false);
  await f.run(); assert.equal(f.jobs.length, 1);
  f.event("compositionend", f.first); await f.run();
  assert.equal(f.jobs.length, 2);
  f.enable(false);
  f.jobs[1].resolve({ flags: f.jobs[1].job.tokens.map(flag) }); await turn();
  assert.equal(f.registry.has("vera-spelling"), false);
  f.controller.dispose();
});
test("late dictionary reads and flags cannot cross project/access generations", async () => {
  const f = fixture();
  f.access("a"); f.visible(f.first); await f.run();
  f.access("b"); await f.run();
  assert.deepEqual(f.reads.map(r => r.project), ["a", "b"]);
  f.reads[0].resolve(receipt("a", ["wrng"])); await turn();
  assert.equal(f.jobs.length, 0);
  f.reads[1].resolve(receipt("b")); await turn();
  assert.deepEqual(f.jobs[0].job.accepted, []);
  f.access("b", false, 2);
  f.jobs[0].resolve({ flags: f.jobs[0].job.tokens.map(flag) }); await turn();
  assert.equal(f.registry.has("vera-spelling"), false);
  f.controller.dispose();
});
test("dictionary addition requires matching receipt; ignore and visibility invalidate flags", async () => {
  const f = fixture();
  f.access("p"); f.visible(f.first); await f.run();
  f.reads[0].resolve(receipt("p")); await turn();
  f.jobs[0].resolve({ flags: f.jobs[0].job.tokens.map(flag) }); await turn();
  const failed = f.controller.add("wrng");
  f.reads[1].resolve({ projectId: "other", word: "wrng", changed: true });
  assert.equal(await failed, false);
  assert.equal(f.registry.get("vera-spelling").size, 1);
  const added = f.controller.add("wrng");
  f.reads[2].resolve({ projectId: "p", word: "WRNG", changed: true });
  assert.equal(await added, true);
  assert.equal(f.registry.has("vera-spelling"), false);
  await f.run();
  assert.deepEqual(f.jobs[1].job.accepted, ["wrng"]);
  f.visible(f.first, false);
  f.jobs[1].resolve({ flags: f.jobs[1].job.tokens.map(flag) }); await turn();
  assert.equal(f.registry.has("vera-spelling"), false);
  f.controller.dispose();
});
test("matching project dictionary notification rereads and rejects stale reads and worker replies", async () => {
  const f = fixture();
  const changed = projectId => f.event("vera-project-dictionary-changed", f.doc, { projectId });
  f.access("p"); f.visible(f.first); await f.run();
  changed("q"); await f.run();
  assert.equal(f.reads.length, 1, "another project's event must not invalidate");
  changed("p"); await f.run();
  assert.equal(f.reads.length, 2);
  f.reads[0].resolve(receipt("p", ["wrng"])); await turn();
  assert.equal(f.jobs.length, 0, "superseded GET cannot restore an accepted word");
  f.reads[1].resolve(receipt("p", ["wrng"])); await turn();
  assert.deepEqual(f.jobs[0].job.accepted, ["wrng"]);
  changed("p"); await f.run();
  f.reads[2].resolve(receipt("p")); await turn();
  assert.deepEqual(f.jobs[1].job.accepted, []);
  f.jobs[1].resolve({ flags: f.jobs[1].job.tokens.map(flag) }); await turn();
  assert.equal(f.registry.get("vera-spelling").size, 1, "removed word is flagged again");
  f.jobs[0].resolve({ flags: [] }); await turn();
  assert.equal(f.registry.get("vera-spelling").size, 1, "old acceptance cannot clear the new flag");
  changed("q"); await f.run();
  assert.equal(f.reads.length, 3);
  assert.equal(f.registry.get("vera-spelling").size, 1);
  f.controller.dispose();
});
test("native spelling is disabled explicitly only on opted-in authored controls", () => {
  const root = new URL("../../packages/project-service-host/browser/", import.meta.url);
  const read = file => readFileSync(new URL(file, root), "utf8");
  assert.match(read("next/narration-region.js"), /else if \(editable\) \{[\s\S]*?paragraph\.spellcheck = false;\s*paragraph\.setAttribute\("data-vera-spelling", "narration"\)/);
  assert.match(read("narration-editor.js"), /editor\.spellcheck = false;\s*editor\.dataset\.veraSpelling = "narration"/);
  assert.match(read("lower-third.js"), /if \(key === "topLineOverride" \|\| key === "bottomLineOverride"\) \{\s*input\.spellcheck = false;\s*input\.dataset\.veraSpelling/);
});
test("remote redraw invalidates a pending result; failed read does not start checking", async () => {
  const f = fixture();
  f.access("p"); f.visible(f.first); await f.run();
  f.reads[0].resolve(receipt("wrong-project")); await turn();
  assert.equal(f.jobs.length, 0);
  f.controller.refreshDictionary(); await f.run();
  f.reads[1].resolve(receipt("p")); await turn();
  assert.equal(f.jobs.length, 1);
  f.first.nodes[1].data = "ong";
  f.mutate(f.first);
  f.jobs[0].resolve({ flags: f.jobs[0].job.tokens.map(flag) }); await turn();
  assert.equal(f.registry.has("vera-spelling"), false);
  await f.run();
  assert.deepEqual(f.jobs[1].job.tokens.map(t => t.value), ["wrong"]);
  f.controller.dispose();
});
test("session ignore is preserved across access refresh, scoped to the project", async () => {
  const f = fixture();
  f.access("p"); f.visible(f.first); await f.run();
  f.reads[0].resolve(receipt("p")); await turn();
  assert.equal(f.controller.ignore("wrng"), true);
  f.access("p", false, 2);
  f.access("p", true, 3); await f.run();
  f.reads[1].resolve(receipt("p")); await turn();
  assert.deepEqual(f.jobs.at(-1).job.accepted, ["wrng"]);
  f.access("q"); await f.run();
  f.reads[2].resolve(receipt("q")); await turn();
  assert.deepEqual(f.jobs.at(-1).job.accepted, []);
  f.controller.dispose();
});

test("menu captures only the painted flag's visible rect and rejects stale actions across text and access changes", async () => {
  const f = fixture();
  f.access("p"); f.visible(f.first); await f.run();
  f.reads[0].resolve(receipt("p")); await turn();
  f.jobs[0].resolve({ flags: f.jobs[0].job.tokens.map(flag) }); await turn();
  assert.equal(f.controller.capture(f.first, 101, 10), null);
  assert.equal(f.controller.capture(f.second, 5, 5), null);
  const hit = f.controller.capture(f.first, 5, 5);
  assert.ok(f.controller.valid(hit));
  let invalidated = 0;
  f.controller.subscribeInvalidation(() => { if (!f.controller.valid(hit)) invalidated++; });
  f.first.nodes[1].data = "ong";
  assert.equal(f.controller.valid(hit), false);
  f.mutate(f.first);
  assert.ok(invalidated);
  f.first.nodes[1].data = "ng";
  assert.equal(f.controller.valid(hit), false, "same text after an edit must not resurrect the hit");
  await f.run(); f.jobs.at(-1).resolve({ flags: f.jobs.at(-1).job.tokens.map(flag) }); await turn();
  const newer = f.controller.capture(f.first, 5, 5);
  assert.ok(f.controller.valid(newer));
  f.access("p", false, 2);
  assert.equal(f.controller.valid(newer), false);
  assert.equal(f.controller.capture(f.first, 5, 5), null);
  f.controller.dispose();
});

test("an add receipt after access loss cannot unflag another project", async () => {
  const f = fixture();
  f.access("p"); f.visible(f.first); await f.run();
  f.reads[0].resolve(receipt("p")); await turn();
  f.jobs[0].resolve({ flags: f.jobs[0].job.tokens.map(flag) }); await turn();
  const add = f.controller.add("wrng");
  f.access("q"); await f.run();
  f.reads[1].resolve({ projectId: "p", word: "wrng", changed: true });
  assert.equal(await add, false);
  f.reads[2].resolve(receipt("q")); await turn();
  assert.deepEqual(f.jobs.at(-1).job.accepted, []);
  f.controller.dispose();
});
test("a word is spared only while it is being typed, not when the caret is merely in it", async () => {
  const f = fixture();
  f.access("p"); f.visible(f.first);
  await f.run(); f.reads.shift().resolve(receipt("p")); await turn(); await turn();
  const answer = async () => { const { job, resolve } = f.jobs.shift(); resolve({ flags: job.tokens.map(flag) }); await turn(); };
  await answer();
  const shown = () => [...f.registry.get("vera-spelling") ?? []].map(String);
  // The caret sits at the end of the word.
  f.doc.activeElement = f.first;
  f.first.contains = () => true;
  f.doc.getSelection = () => ({ isCollapsed: true, anchorNode: f.first.nodes[1], anchorOffset: 2 });
  const createRange = f.doc.createRange;
  f.doc.createRange = () => Object.assign(createRange(), { selectNodeContents(root) { this.setStart(root.nodes[0], 0); } });
  f.event("selectionchange", f.first);
  assert.deepEqual(shown(), ["wrng"]);
  f.event("beforeinput", f.first); f.event("input", f.first);
  await f.run(); await answer();
  assert.deepEqual(shown(), []);
  f.event("pointerdown", f.first);
  assert.deepEqual(shown(), ["wrng"]);
  f.controller.dispose();
});
test("a field moved by something growing above it is still checked and still has its menu", async () => {
  const f = fixture();
  f.access("p"); f.visible(f.first);
  f.first.box = { left: 0, top: 48, right: 100, bottom: 68, width: 100, height: 20 };
  await f.run(); f.reads.shift().resolve(receipt("p")); await turn(); await turn();
  const { job, resolve } = f.jobs.shift(); resolve({ flags: job.tokens.map(flag) }); await turn();
  assert.deepEqual([...f.registry.get("vera-spelling")].map(String), ["wrng"]);
  assert.ok(f.controller.capture(f.first, 10, 58));
  assert.equal(f.controller.capture(f.first, 10, 10), null);
  f.controller.dispose();
});
