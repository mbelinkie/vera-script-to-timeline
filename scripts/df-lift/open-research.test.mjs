// #2460: the header's Research switch and the picker's "Open in VERA Research" open
// Research on this script's project, and only when the page's own address says where it is.
import assert from "node:assert/strict";
import { test } from "node:test";
import { connectResearch, researchAddress, researchMissing, waitForSaves } from
  "../../packages/project-service-host/browser/next/open-research.js";

const id = "11111111-2222-4333-8444-555555555555", other = "99999999-2222-4333-8444-555555555555";
const own = `https://vera.example/p/${id}/authoring`, research = `https://vera.example/p/${id}/research`;

test("Research's address comes only from VERA's own address for the same project", () => {
  assert.equal(researchAddress(own, id), research);
  // What is open in Authoring isn't carried over.
  assert.equal(researchAddress(own + "?panel=stash#row", id), research);
  for (const href of [
    `http://127.0.0.1:4173/next/?project=${id}`,
    `http://127.0.0.1:4173/?project=${id}`,
    `https://vera.example/p/${id}/research`,
    `https://vera.example/p/${id}/authoring/more`,
    `https://vera.example/p/not-a-project/authoring`,
  ]) assert.equal(researchAddress(href, id), null, href);
  assert.equal(researchAddress(own, other), null, "never another project's Research");
  assert.equal(researchAddress(own, undefined), null);
  assert.equal(researchAddress(undefined, id), null);
  assert.equal(researchMissing, "Research isn’t connected to this page");
});

function setup({ href = own, edits, sortTrial } = {}) {
  const went = [], handlers = {};
  const document = { defaultView: { location: { href, assign: address => went.push(address) } } };
  const link = { attrs: { "aria-disabled": "true" }, ownerDocument: document,
    setAttribute(key, value) { this.attrs[key] = value; }, removeAttribute(key) { delete this.attrs[key]; },
    addEventListener(name, handler) { handlers[name] = handler; } };
  connectResearch(link, { address: research, edits, saved: () => ({ sortTrial }) });
  const click = (over = {}) => {
    const event = { button: 0, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...over };
    return { event, done: handlers.click(event) };
  };
  return { went, link, click };
}
const held = () => { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; };

test("a real link opens Research once this page's saves have finished", async () => {
  const save = held(), { went, link, click } = setup({ edits: { settled: () => save.promise } });
  assert.equal(link.attrs.href, research);
  assert.equal(link.attrs["aria-disabled"], undefined);
  const first = click(), second = click();
  assert.equal(first.event.defaultPrevented, true);
  assert.equal(second.event.defaultPrevented, true);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(went, [], "the page doesn't change while a save is under way");
  save.release();
  await Promise.all([first.done, second.done]);
  assert.deepEqual(went, [research], "a second click doesn't open it twice");
});

test("a new-tab click is left to the browser, because this page stays", async () => {
  for (const over of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
    const { went, click } = setup();
    const { event, done } = click(over);
    await done;
    assert.equal(event.defaultPrevented, false);
    assert.deepEqual(went, []);
  }
});

test("a save that fails or never finishes can't hold someone here; the page's own leave warning still asks", async () => {
  const failed = setup({ edits: { settled: () => Promise.reject(new Error("offline")) } });
  await failed.click().done;
  assert.deepEqual(failed.went, [research]);
  const started = Date.now();
  await waitForSaves({ settled: () => new Promise(() => {}) }, 20);
  assert.ok(Date.now() - started < 1000);
  let live = 0;
  await waitForSaves({ live: true, settledHead: async () => { live += 1; }, settled: () => assert.fail("a live script settles its own way") }, 20);
  assert.equal(live, 1);
  await waitForSaves(undefined, 20);
});

test("Sorting asks about a pending order first, as its other ways out do", async () => {
  const busy = setup({ href: own + "?z56-state=sorting", sortTrial: { read: () => ({ busy: true }) } });
  await busy.click().done;
  assert.deepEqual(busy.went, [], "an order being saved is never abandoned");
  const clean = setup({ href: own + "?z56-state=sorting", sortTrial: { read: () => ({}) } });
  await clean.click().done;
  assert.deepEqual(clean.went, [research]);
});
