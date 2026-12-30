import assert from "node:assert/strict";
import { test } from "node:test";
import { canSort, scriptAddress, sortingBarModel, noteCompletionDelta } from
  "../../packages/project-service-host/browser/next/z56-sort-bar-model.js";
import { sortingAddress } from "../../packages/project-service-host/browser/next/z56-sorting.js";

test("only saved editor and producer sessions can sort", () => {
  for (const role of ["editor", "producer", "viewer", "researcher", "administrator", undefined]) {
    assert.equal(canSort({ head: { document: {} }, headerContext: { role } }), ["editor", "producer"].includes(role));
  }
  assert.equal(canSort({ headerContext: { role: "producer" } }), false);
  assert.equal(canSort(undefined), false);
});
test("Back removes only the sorting address, idempotently", () => {
  const url = "https://local.example/next/?project=p&panel=stash&other=1#row";
  assert.equal(scriptAddress(sortingAddress(url)), url);
  assert.equal(scriptAddress(scriptAddress(sortingAddress(url))), url);
});
test("normal presentation has no pending changes or selection", () => {
  const view = sortingBarModel();
  assert.equal(view.pending, false);
  assert.equal(view.changeLine, "No changes yet");
  assert.equal(view.selectionLine, "No rows selected");
  assert.equal(view.noUndo, true);
  assert.equal(view.statusUndo, false);
});
test("explicit pending projection counts unique IDs and separates selection", () => {
  const view = sortingBarModel({ changedIds: ["a", "a"], undoDepth: 1, status: "Checked note", statusUndo: true });
  assert.equal(view.changeLine, "1 row changed · Not applied until you accept");
  assert.equal(view.selectionLine, "No rows selected");
  assert.equal(view.noUndo, false);
  assert.equal(view.statusUndo, true);
  assert.equal(sortingBarModel({ changedIds: ["a", "b"], selectedIds: ["a", "a"] }).selectionLine, "1 row selected");
  assert.equal(sortingBarModel({ changedIds: ["a", "b"] }).changeLine, "2 rows changed · Not applied until you accept");
  assert.equal(sortingBarModel({ statusUndo: true }).statusUndo, false);
});
test("only a changed saved note counts, never an already checked note", () => {
  const before = { stash: [{ rows: [{ id: "a", stashChecklist: { completed: true } },
    { id: "b", stashChecklist: { completed: false } }] }],
    stashOutline: [{ rowId: "a", kind: "note" }, { rowId: "b", kind: "note" }] };
  const original = globalThis.structuredClone(before);
  assert.deepEqual(noteCompletionDelta(before, before, ""), {});
  const proposed = globalThis.structuredClone(before);
  proposed.stash[0].rows[1].stashChecklist.completed = true;
  const delta = noteCompletionDelta(before, proposed, "Checked test note");
  assert.deepEqual(delta.changedIds, ["b"]);
  assert.equal(sortingBarModel(delta).changeLine, "1 row changed · Not applied until you accept");
  assert.deepEqual(before, original);
});

test("both lifted chrome variants bind every slot at each viewport without sample data", async () => {
  const { renderSortToolbar, renderSortStatus, renderSortBack, sortBarStyles } =
    await import("../../packages/project-service-host/browser/next/z56-sort-bar.js");
  // The generated templates only need these DOM primitives; no browser or action.
  const doc = {
    createTextNode: text => text,
    createElementNS: (_namespace, tag) => ({
      tag, attrs: {}, children: [],
      setAttribute(key, value) { this.attrs[key] = value; },
      append(child) { this.children.push(child); },
    }),
  };
  const text = node => typeof node === "string" ? node : node.children.map(text).join("");
  const buttons = node => typeof node === "string" ? [] :
    [...(node.tag === "button" ? [node] : []), ...node.children.flatMap(buttons)];
  assert.equal(sortBarStyles.length, 5);
  for (const viewport of ["1280x800", "1024x768"]) {
    const normal = renderSortToolbar(doc, viewport);
    const pending = renderSortToolbar(doc, viewport, { changedIds: ["a"], undoDepth: 1 });
    assert.equal(normal.id, "next-sort-toolbar");
    assert.equal(normal.attrs["data-df-variant"], viewport);
    assert.match(text(normal), /SortingNo changes yetNo rows selected/u);
    assert.match(text(pending), /1 row changed · Not applied until you accept/u);
    assert.deepEqual(buttons(normal).map(text), ["Move to…", "Stash selected", "↶ Undo", "Discard all"]);
    assert.equal(buttons(normal)[2].attrs["aria-disabled"], "true");
    assert.equal(buttons(pending)[2].attrs["aria-disabled"], "false");
    const status = renderSortStatus(doc, viewport);
    assert.equal(status.id, "next-sort-status");
    assert.equal(status.attrs["role"], "status");
    assert.equal(status.attrs["aria-live"], "polite");
    assert.match(text(status), /Sorting\. Moves, Stash changes and edits stay pending/u);
    assert.equal(buttons(status).length, 0);
    const pendingStatus = renderSortStatus(doc, viewport, {
      changedIds: ["a"], undoDepth: 1, status: "Checked actual note", statusUndo: true,
    });
    assert.match(text(pendingStatus), /Checked actual noteUndoSpace select/u);
    assert.equal(buttons(pendingStatus).length, 1);
    assert.equal(text(renderSortBack(doc, viewport)), "← Back to script");
  }
});

const { decorateSortRows, createSortNavigation, consumeSortFocus, mountSortChrome } =
  await import("../../packages/project-service-host/browser/next/z56-sorting.js");
const { renderRow2 } = await import("../../packages/project-service-host/browser/next/z11-row2.js");

function fakeDom() {
  const walk = node => [node, ...(node.children ?? []).flatMap(walk)];
  const document = { createTextNode: text => ({ text }), getElementById: id => walk(frame).find(n => n.id === id) };
  document.createElementNS = (_ns, tag) => {
    const styles = new Map(), listeners = new Map();
    const node = {
      ownerDocument: document, tag, attrs: {}, children: [], listeners,
      style: {
        getPropertyValue: key => styles.get(key)?.[0] ?? "",
        getPropertyPriority: key => styles.get(key)?.[1] ?? "",
        setProperty: (key, value, priority = "") => styles.set(key, [value, priority]),
        removeProperty: key => styles.delete(key),
      },
      setAttribute(key, value) { this.attrs[key] = value; },
      getAttribute(key) { return this.attrs[key] ?? null; },
      hasAttribute(key) { return Object.hasOwn(this.attrs, key); },
      removeAttribute(key) { delete this.attrs[key]; },
      append(child) { child.parent = this; this.children.push(child); },
      remove() { if (this.parent) { this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; } },
      before(other) { other.parent = this.parent; this.parent.children.splice(this.parent.children.indexOf(this), 0, other); },
      after(other) { other.parent = this.parent; this.parent.children.splice(this.parent.children.indexOf(this) + 1, 0, other); },
      replaceWith(other) { this.before(other); this.remove(); },
      querySelectorAll(selector) {
        const attr = /^\[([^\]]+)\]$/u.exec(selector)?.[1];
        return walk(this).slice(1).filter(n => attr ? Object.hasOwn(n.attrs ?? {}, attr) : n.tag === selector);
      },
      querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
      get textContent() { return walk(this).map(n => n.text ?? "").join(""); },
      set textContent(text) { this.text = text; this.children = []; },
      closest(selector) { return this.hasAttribute(selector.slice(1, -1)) ? this : null; },
      addEventListener(name, fn) { listeners.set(name, fn); },
      removeEventListener(name, fn) { if (listeners.get(name) === fn) listeners.delete(name); },
      focus() { document.activeElement = this; },
    };
    return node;
  };
  const frame = document.createElementNS("", "div");
  const make = (id, parent = frame) => { const node = document.createElementNS("", "div"); node.id = id; parent.append(node); return node; };
  return { document, frame, make };
}
const savedAs = role => ({ head: { document: {} }, headerContext: { role } });

test("row2 decorates only authorized sorting, removes normal-only controls and preserves tabs/counts", () => {
  const { document, make } = fakeDom();
  const counts = { library: null, stash: 7, comments: 2, contributions: null };
  const host = make("row2");
  for (const role of ["editor", "producer", "viewer", "researcher"]) {
    for (const viewport of ["1280x800", "1024x768"]) {
      for (const sorting of [false, true]) {
        const row = renderRow2(document, viewport, role === "viewer" ? "role-viewer" : "default", counts);
        host.append(row);
        decorateSortRows(host, savedAs(role), sorting, viewport);
        decorateSortRows(host, savedAs(role), sorting, viewport);
        const permitted = ["editor", "producer"].includes(role);
        const query = marker => row.querySelectorAll("[" + marker + "]");
        assert.equal(query("data-otosort").length, Number(permitted && !sorting));
        assert.equal(query("data-oback").length, Number(permitted && sorting));
        assert.equal(query("data-stash-btn").length, 1);
        assert.equal(query("data-cmt-view-btn").length, 1);
        assert.equal(query("data-foot-btn").length, Number(!(permitted && sorting)));
        assert.equal(query("data-topundo").length, Number(!(permitted && sorting)));
        if (permitted && !sorting) assert.equal(query("data-otosort")[0].getAttribute("data-z56-sort"), "");
        if (permitted && sorting) {
          assert.equal(query("data-oback")[0].getAttribute("data-df-variant"), viewport);
          assert.ok(row.children.every(node => !["0.2", "0.7"].includes(node.getAttribute("data-df-node"))));
        }
        row.remove();
      }
    }
  }
});

test("Back uses exact inverse destination, ignores double activation and consumes focus once", () => {
  const href = "https://example.test/next/?project=p&panel=stash#row";
  const store = new Map(), navigated = [];
  const view = {
    location: { href: sortingAddress(href), replace: url => navigated.push(url), assign: url => navigated.push(url) },
    sessionStorage: { getItem: key => store.get(key), setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key) },
  };
  const back = { target: { closest: selector => selector === "[data-oback]" ? {} : null } };
  createSortNavigation(view, savedAs("viewer"), true)(back);
  const navigate = createSortNavigation(view, savedAs("editor"), true);
  navigate(back); navigate(back);
  assert.deepEqual(navigated, [href]);
  view.location.href = href;
  let focused = 0;
  const button = { focus: () => focused++ };
  assert.equal(consumeSortFocus(view, button), true);
  assert.equal(consumeSortFocus(view, button), false);
  assert.equal(focused, 1);
  view.location.href = sortingAddress(href);
  createSortNavigation(view, savedAs("producer"), true)(back);
  view.location.href = href.replace("project=p", "project=q");
  assert.equal(consumeSortFocus(view, button), false);
  view.location.href = href;
  assert.equal(consumeSortFocus(view, button), false);
  view.location.href = sortingAddress(href);
  Object.defineProperty(view, "sessionStorage", { get() { throw Error("denied"); } });
  createSortNavigation(view, savedAs("editor"), true)(back);
  assert.equal(navigated.at(-1), href);
});

test("cancelled navigation releases the latch and clears focus; absent Sort consumes stale intent", async () => {
  const href = "https://example.test/next/?project=p";
  const store = new Map(), navigated = [];
  let reject;
  const view = {
    location: { href: sortingAddress(href) },
    sessionStorage: { getItem: key => store.get(key), setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key) },
    navigation: { navigate(url, options) {
      navigated.push([url, options]);
      const committed = new Promise((_resolve, fail) => { reject = fail; });
      return { committed, finished: committed };
    } },
  };
  const back = { target: { closest: selector => selector === "[data-oback]" ? {} : null } };
  const navigate = createSortNavigation(view, savedAs("editor"), true);
  navigate(back); navigate(back);
  assert.deepEqual(navigated, [[href, { history: "replace" }]]);
  assert.equal(store.size, 1);
  reject(Error("cancelled"));
  await Promise.resolve();
  assert.equal(store.size, 0);
  navigate(back);
  assert.equal(navigated.length, 2);
  view.location.href = href;
  assert.equal(consumeSortFocus(view, null), false);
  assert.equal(store.size, 0);
  assert.equal(consumeSortFocus(view, { focus: () => assert.fail("stale focus") }), false);
  reject(Error("cleanup"));
  await Promise.resolve();
});

test("Sorting chrome replaces the script and footer while fonts are still pending, including resize", async () => {
  const { default: region } = await import("../../packages/project-service-host/browser/next/98-z56-sorting.region.js");
  const { document, make } = fakeDom();
  let row = make("next-body-row"), script = make("next-script-panel", row), footer = make("next-footer");
  make("next-script-change", row);
  let resolveFonts;
  const fonts = new Promise(resolve => { resolveFonts = resolve; });
  document.fonts = { load: () => fonts };
  let resize, viewport = "1280x800";
  const dispose = [];
  const ready = region.mount({ document, savedProject: savedAs("editor"), params: new globalThis.URLSearchParams("z56-state=sorting"),
    viewport: () => viewport, onResize: fn => { resize = fn; }, defer: fn => dispose.push(fn) });
  assert.equal(script.style.getPropertyValue("display"), "none");
  assert.equal(footer.style.getPropertyValue("display"), "none");
  assert.equal(document.getElementById("next-sort-toolbar").getAttribute("data-df-variant"), viewport);
  row.remove(); footer.remove();
  row = make("next-body-row"); script = make("next-script-panel", row); footer = make("next-footer");
  make("next-script-change", row);
  viewport = "1024x768";
  resize();
  assert.equal(script.style.getPropertyValue("display"), "none");
  assert.equal(footer.style.getPropertyValue("display"), "none");
  assert.equal(document.getElementById("next-sort-toolbar").getAttribute("data-df-variant"), viewport);
  for (const cleanup of dispose.reverse()) cleanup();
  resolveFonts([]);
  await ready;
  assert.equal(footer.style.getPropertyValue("display"), "");
  assert.equal(document.getElementById("next-sort-toolbar"), undefined);
});

test("chrome brackets the body, restores hidden nodes on dispose and reacquires replacement shell", () => {
  const { document, frame, make } = fakeDom();
  make("header");
  let row = make("next-body-row"), script = make("next-script-panel", row), footer = make("next-footer");
  script.style.setProperty("display", "grid", "important");
  let chrome = mountSortChrome(document, "1280x800");
  assert.deepEqual(frame.children.map(n => n.id), ["header", "next-sort-toolbar", "next-body-row", "next-footer", "next-sort-status"]);
  assert.equal(script.style.getPropertyValue("display"), "none");
  assert.equal(footer.style.getPropertyValue("display"), "none");
  const oldScript = script, oldFooter = footer, oldToolbar = chrome.toolbar;
  row.remove(); footer.remove();
  row = make("next-body-row"); script = make("next-script-panel", row); footer = make("next-footer");
  chrome.dispose();
  assert.equal(oldScript.style.getPropertyValue("display"), "grid");
  assert.equal(oldScript.style.getPropertyPriority("display"), "important");
  assert.equal(oldFooter.style.getPropertyValue("display"), "");
  assert.equal(oldToolbar.listeners.size, 0);
  chrome = mountSortChrome(document, "1024x768", { changedIds: ["x"], undoDepth: 1, statusUndo: true });
  assert.equal(chrome.toolbar.getAttribute("data-df-variant"), "1024x768");
  for (const root of [chrome.toolbar, chrome.status]) {
    assert.ok(root.querySelectorAll("button").length);
    for (const button of root.querySelectorAll("button")) {
      assert.equal(button.getAttribute("data-z56-unwired"), "");
      const fire = type => button.listeners.get(type)({ type, currentTarget: button });
      assert.equal(button.getAttribute("aria-description"), null);
      fire("pointerenter");
      assert.equal(button.getAttribute("aria-description"), "Not available yet");
      fire("focus");
      fire("pointerleave");
      assert.equal(button.getAttribute("aria-description"), "Not available yet");
      fire("blur");
      assert.equal(button.getAttribute("aria-description"), null);
      fire("focus");
      assert.equal(button.getAttribute("aria-description"), "Not available yet");
      fire("blur");
      assert.equal(button.getAttribute("aria-description"), null);
      for (const [type, key] of [["click"], ["keydown", "Enter"], ["keyup", " "], ["keydown", "Tab"]]) {
        let prevented = false, stopped = false;
        root.listeners.get(type)({ type, key, target: button, preventDefault: () => { prevented = true; }, stopPropagation: () => { stopped = true; } });
        assert.equal(prevented, key !== "Tab");
        assert.equal(stopped, key !== "Tab");
      }
    }
  }
  chrome.dispose();
  assert.equal(script.style.getPropertyValue("display"), "");
  assert.equal(footer.style.getPropertyValue("display"), "");
  assert.deepEqual(frame.children.map(n => n.id), ["header", "next-body-row", "next-footer"]);
});

test("row2 region carries exact Back focus across resize without stealing other focus", async () => {
  const { default: row2Region } = await import("../../packages/project-service-host/browser/next/20-z11-row2.region.js");
  const { document, make } = fakeDom();
  const host = make("row2"), outside = make("outside");
  host.contains = node => { for (let p = node; p; p = p.parent) if (p === host) return true; return false; };
  host.replaceChildren = (...nodes) => {
    if (host.contains(document.activeElement)) document.activeElement = outside;
    for (const child of [...host.children]) child.remove();
    for (const node of nodes) host.append(node);
  };
  const href = "https://example.test/next/?project=p&panel=stash";
  const store = new Map();
  document.defaultView = {
    location: { href: sortingAddress(href), replace() {} },
    sessionStorage: { getItem: key => store.get(key), setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key) },
  };
  const savedProject = { ...savedAs("editor"), project: { projectId: "p" }, libraryBadgeCounts: null };
  createSortNavigation(document.defaultView, savedProject, true)({ target: { closest: () => ({}) } });
  document.defaultView.location.href = href;
  const callbacks = new Set(), dispose = [];
  const compact = {
    matches: false, addEventListener: (_name, fn) => callbacks.add(fn),
    removeEventListener: (_name, fn) => callbacks.delete(fn),
  };
  const frame = Object.assign(new EventTarget(), {
    querySelector: () => null,
    hasAttribute: () => false,
  });
  row2Region.mount({ savedProject, document, compact, frame, params: new globalThis.URL(href).searchParams,
    requireSlot: () => host, defer: fn => dispose.push(fn) });
  const sort = () => host.querySelectorAll("[data-otosort]")[0];
  assert.equal(document.activeElement, sort());
  compact.matches = true;
  for (const callback of callbacks) callback();
  assert.equal(document.activeElement, sort());
  outside.focus();
  compact.matches = false;
  for (const callback of callbacks) callback();
  assert.equal(document.activeElement, outside);
  for (const cleanup of dispose.reverse()) cleanup();
  assert.equal(callbacks.size, 0);
});

test("pending fixture uses authorized note delta, restores the same mounted chrome and keeps receipt/list unchanged", async () => {
  const { pendingFixtureInPage } = await import("./z56-pending-fixture.mjs");
  const { renderSortToolbar, renderSortStatus } = await import("../../packages/project-service-host/browser/next/z56-sort-bar.js");
  const { guardSortChrome } = await import("../../packages/project-service-host/browser/next/z56-sorting.js");
  const saved = { ...savedAs("producer"), head: { revision: 17, document: {
    stash: [{ rows: [
      { id: "already", text: "Already checked", stashChecklist: { completed: true } },
      { id: "clip", text: "Not a note" },
      { id: "actual", text: "Actual saved note", stashChecklist: { completed: false } },
    ] }],
    stashOutline: [{ rowId: "already", kind: "note" }, { rowId: "clip", kind: "clip" }, { rowId: "actual", kind: "note" }],
  } } };
  const baseline = globalThis.structuredClone(saved);
  for (const viewport of ["1280x800", "1024x768"]) {
    const { document: doc, make } = fakeDom();
    const row = make("next-body-row");
    make("next-script-panel", row);
    make("next-footer");
    const body = make("next-sort-body", row);
    body.setAttribute("data-z56-state", "sorting");
    body.innerHTML = "unchanged saved rows";
    const chrome = mountSortChrome(doc, viewport);
    const deps = { currentProject: () => saved, canSort, noteCompletionDelta, sortingBarModel,
      renderSortToolbar, renderSortStatus, guardSortChrome, doc };
    const apply = action => pendingFixtureInPage({ action, viewport }, deps);
    for (const role of ["viewer", "researcher"]) {
      saved.headerContext.role = role;
      await assert.rejects(apply("setup"), /authorized/);
      assert.equal(doc.getElementById("next-sort-toolbar"), chrome.toolbar);
    }
    saved.headerContext.role = "producer";
    assert.deepEqual(await apply("setup"), { changedId: "actual", status: "Checked “Actual saved note”. Pending until you accept." });
    const pendingToolbar = doc.getElementById("next-sort-toolbar");
    const pendingStatus = doc.getElementById("next-sort-status");
    assert.notEqual(pendingToolbar, chrome.toolbar);
    assert.notEqual(pendingStatus, chrome.status);
    assert.equal(pendingStatus.querySelector("[data-ostatusundo]").hasAttribute("data-z56-unwired"), true);
    await apply("verify");
    await assert.rejects(apply("setup"), /already installed/);
    saved.head.revision++;
    await assert.rejects(apply("verify"), /receipt/);
    saved.head.revision--;
    body.innerHTML = "different";
    await assert.rejects(apply("verify"), /list changed/);
    body.innerHTML = "unchanged saved rows";
    await apply("restore");
    assert.equal(doc.getElementById("next-sort-toolbar"), chrome.toolbar);
    assert.equal(doc.getElementById("next-sort-status"), chrome.status);
    assert.equal(chrome.toolbar.listeners.size, 3);
    assert.equal(pendingToolbar.listeners.size, 0);
    assert.equal(pendingStatus.listeners.size, 0);
    await apply("restore");
    const actualNote = saved.head.document.stash[0].rows[2];
    actualNote.text = "  A long   actual saved note with more than forty characters.  ";
    assert.deepEqual(await apply("setup"), { changedId: "actual",
      status: "Checked “A long actual saved note with more than…”. Pending until you accept." });
    await apply("restore");
    actualNote.text = "Actual saved note";
    await apply("setup");
    saved.headerContext.role = "viewer";
    await assert.rejects(apply("restore"), /role changed/);
    assert.equal(doc.getElementById("next-sort-toolbar"), chrome.toolbar);
    saved.headerContext.role = "producer";
    assert.deepEqual(saved, baseline);
    // A checked saved note does not produce pending on its own.
    saved.head.document.stash[0].rows[2].stashChecklist.completed = true;
    await assert.rejects(apply("setup"), /no unchecked named note/);
    saved.head.document.stash[0].rows[2].stashChecklist.completed = false;
    chrome.dispose();
  }
});

test("seven Sorting polish targets retain their exact crops and authorized rest-state route at both sizes", async () => {
  const { readFile } = await import("node:fs/promises");
  const { stateHook } = await import("./z56-sorting.measure-state.mjs");
  const { withMeasurementState } = await import("./measure-region.mjs");
  const { regions } = JSON.parse(await readFile(new globalThis.URL("../../design/fidelity/regions/z56.json", import.meta.url)));
  const row = (sample, section, index) => [
    `[data-scroller] [data-orow="${sample}"]`,
    `#next-sort-body [data-orow][data-z56-section-index="${section}"][data-z56-row-index="${index}"]`,
  ];
  const targets = {
    head: ['[data-scroller] [data-ohead="n1"]', '#next-sort-body [data-ohead][data-z56-section-index="0"]'],
    "row-camera": row("s03", 0, 4),
    "row-camera-short": row("s09", 1, 4),
    "row-cutaway": row("nrq30", 0, 0),
    "row-later": row("s01", 0, 1),
    "row-footage": row("k1", 0, 3),
    toolbar: ["[data-otoolbar]", "#next-sort-toolbar"],
  };
  const targetIds = Object.keys(targets).map(part => "s03.dfz-z56-" + part + ".sorting");
  assert.deepEqual(regions.map(r => r.id).sort(), [...targetIds,
    "s03.dfz-z56-toolbar.sorting-pending", "s03.dfz-z56-status.sorting",
    "s03.dfz-z56-status.sorting-pending"].sort());
  for (const [part, [designSelector, appSelector]] of Object.entries(targets)) {
    const id = "s03.dfz-z56-" + part + ".sorting";
    const region = regions.find(r => r.id === id);
    assert.equal(region.status, part === "head" ? "locked" : "pending", id);
    assert.equal(region.kind, "region", id);
    assert.equal(region.authority, "s03-r29", id);
    assert.deepEqual(region.reference, { design: "s03-r36", entry: "default" }, id);
    assert.equal(region.state, "s03.sorting", id);
    assert.deepEqual(region.design, { selector: designSelector }, id);
    assert.deepEqual(region.app, { state: "next-project", title: "Harbor Lights Explainer", selector: appSelector }, id);
    assert.deepEqual(region.viewports, ["1280x800", "1024x768"], id);
    assert.equal(stateHook.matches(region), true);
    const plan = stateHook.plan(region);
    assert.deepEqual(plan.query, { "z56-state": "sorting" });
    assert.equal(plan.setup, undefined);
    assert.equal(plan.restore, undefined);
    for (const viewport of region.viewports) {
      let authorized = true, count = 1, state = "sorting", variant = viewport, captures = 0;
      const page = {
        evaluate: async () => authorized,
        locator: selector => ({
          count: async () => selector === appSelector ? count : 1,
          getAttribute: async attr => attr === "data-z56-state" ? state : attr === "data-df-variant" ? variant :
            "z56-sort-" + selector.slice("#next-sort-".length) + "-sorting",
        }),
      };
      const args = { page, viewport };
      const capture = () => ++captures;
      assert.equal(await withMeasurementState(plan, args, capture), 1);
      authorized = false;
      await assert.rejects(withMeasurementState(plan, args, capture), /authorized receipt/);
      authorized = true;
      count = 2;
      await assert.rejects(withMeasurementState(plan, args, capture), /matched 2 elements/);
      count = 1;
      state = "other";
      await assert.rejects(withMeasurementState(plan, args, capture), /wrong seeded state/);
      state = "sorting";
      variant = viewport === "1280x800" ? "1024x768" : "1280x800";
      await assert.rejects(withMeasurementState(plan, args, capture), /wrong seeded state\/template or viewport/);
      assert.equal(captures, 1, id + " " + viewport);
    }
  }
});

test("four pending fidelity regions use the live address and only pending variants install projection", async () => {
  const { readFile } = await import("node:fs/promises");
  const { stateHook } = await import("./z56-sorting.measure-state.mjs");
  const { withMeasurementState } = await import("./measure-region.mjs");
  const { regions } = JSON.parse(await readFile(new globalThis.URL("../../design/fidelity/regions/z56.json", import.meta.url)));
  const chrome = regions.filter(r => /-z56-(toolbar|status)\./u.test(r.id));
  assert.equal(chrome.length, 4);
  for (const region of chrome) {
    assert.equal(region.status, "pending");
    assert.deepEqual(region.viewports, ["1280x800", "1024x768"]);
    assert.equal(stateHook.matches(region), true);
    const plan = stateHook.plan(region);
    const pending = region.state === "s03.sorting-pending";
    assert.deepEqual(plan.query, { "z56-state": "sorting" });
    assert.equal(Boolean(plan.setup), pending);
    assert.equal(Boolean(plan.restore), pending);
    const actions = [];
    const page = {
      evaluate: async (_fn, args) => { if (args) actions.push(args.action); return true; },
      locator: selector => ({
        count: async () => 1,
        getAttribute: async attr => attr === "data-z56-state" ? "sorting" : attr === "data-df-variant" ? "1280x800" :
          "z56-sort-" + selector.slice("#next-sort-".length) + "-" + region.state.slice(4),
      }),
    };
    const args = { page, viewport: "1280x800" };
    assert.equal(await withMeasurementState(plan, args, async () => "captured"), "captured");
    assert.deepEqual(actions, pending ? ["setup", "verify", "verify", "restore"] : []);
    actions.length = 0;
    await assert.rejects(withMeasurementState(plan, args, async () => { throw Error("capture failure"); }), /capture failure/);
    assert.deepEqual(actions, pending ? ["setup", "verify", "restore"] : []);
  }
  assert.equal(stateHook.plan({ id: "s03.dfz-z56-other.sorting-pending", state: "s03.sorting-pending" }), null);
});

test("live chrome separates pending, selection, in-flight and uncertain acceptance", async () => {
  const { trialBarDelta } = await import("../../packages/project-service-host/browser/next/z56-sort-bar-model.js");
  const state = { writable: true, pending: true, movedRowIds: ["r"], undoDepth: 1 };
  const delta = trialBarDelta(state, ["r"]);
  assert.equal(delta.live, true);
  assert.equal(delta.canMove, true);
  assert.equal(delta.canUndo, true);
  assert.equal(delta.canDiscard, true);
  assert.equal(sortingBarModel(delta).pending, true);
  assert.equal(trialBarDelta({ ...state, busy: true }, ["r"]).canMove, false);
  assert.equal(trialBarDelta({ ...state, busy: true }, ["r"]).canUndo, false);
  assert.equal(trialBarDelta({ ...state, writable: false, uncertain: true }, ["r"]).canDiscard, false);
  assert.equal(trialBarDelta(null, ["r"]).canMove, false);
  assert.equal(sortingBarModel(trialBarDelta({ ...state, movedRowIds: [] }, [])).pending, true);
});

test("live toolbar dispatches Stash selected only with writable selection", async () => {
  const { trialBarDelta } = await import("../../packages/project-service-host/browser/next/z56-sort-bar-model.js");
  const { document, make } = fakeDom();
  const row = make("next-body-row");
  make("next-script-panel", row);
  make("next-footer");
  const calls = [];
  const actions = Object.fromEntries(["data-omoveto", "data-oundo", "data-odiscard", "data-ostatusundo", "data-ostashsel"]
    .map(marker => [marker, () => calls.push(marker)]));
  for (const viewport of ["1280x800", "1024x768"]) {
    const rest = mountSortChrome(document, viewport, trialBarDelta({
      writable: true, pending: false, undoDepth: 0, movedRowIds: [],
    }, []), actions);
    for (const marker of ["data-omoveto", "data-oundo", "data-odiscard", "data-ostashsel"]) {
      const node = rest.toolbar.querySelector("[" + marker + "]");
      assert.equal(node.getAttribute("aria-disabled"), "true", marker);
      assert.equal(node.hasAttribute("data-z56-unwired"), false);
      rest.toolbar.listeners.get("click")({ type: "click", target: node, preventDefault() {}, stopPropagation() {} });
    }
    assert.deepEqual(calls, [], viewport + " rest chrome must not dispatch");
    rest.dispose();
  }
  const state = { writable: true, pending: true, undoDepth: 1, movedRowIds: ["a"] };
  for (const busy of [false, true]) {
    const chrome = mountSortChrome(document, "1280x800", trialBarDelta({ ...state, busy }, ["a"]), actions);
    for (const marker of ["data-omoveto", "data-oundo", "data-odiscard", "data-ostashsel"]) {
      const node = chrome.toolbar.querySelector("[" + marker + "]");
      const supported = true;
      assert.equal(node.hasAttribute("data-z56-unwired"), !supported);
      assert.equal(node.getAttribute("aria-disabled"), String(!supported || busy));
      chrome.toolbar.listeners.get("click")({ type: "click", target: node, preventDefault() {}, stopPropagation() {} });
    }
    chrome.dispose();
  }
  assert.deepEqual(calls, ["data-omoveto", "data-oundo", "data-odiscard", "data-ostashsel"]);
});

test("interaction dispatches exact current gaps through the controller and never mutates the saved document", async () => {
  const { createSortInteraction } = await import("../../packages/project-service-host/browser/next/z56-sorting.js");
  const row = id => ({ id, type: "narration", text: id, tokens: [], primaryVisualSequence: { slots: [] } });
  const heading = id => ({ id, type: "section", title: id });
  const document = { activeDraft: { blocks: [heading("S"), row("a"), row("b"), heading("T"), row("c"), row("d")] }, stash: [] };
  const original = globalThis.structuredClone(document);
  let state = { document, writable: true, busy: false };
  const moves = [];
  const saved = { head: { document }, sortTrial: { read: () => state, move: command => moves.push(command) } };
  const interaction = createSortInteraction(saved, {}, () => {});
  interaction.toggle("a");
  interaction.extend("a", "b");
  assert.deepEqual(interaction.selected(), ["a", "b"]);
  assert.deepEqual(interaction.source("b"), ["a", "b"]);
  const gap = { sectionId: "T", beforeRowId: "d", afterRowId: "c" };
  interaction.dispatch("row", interaction.selected(), gap);
  assert.deepEqual(moves, [{ kind: "move_rows", rowIds: ["a", "b"], destination: gap }]);
  state = { ...state, document: { activeDraft: { blocks: [heading("S"), row("a"), row("b"), heading("T"), row("c"), row("x"), row("d")] } } };
  interaction.dispatch("row", interaction.selected(), gap);
  state.busy = true;
  interaction.dispatch("row", ["a"], { sectionId: "T", beforeRowId: "c", afterRowId: null });
  state.busy = false;
  state.writable = false;
  interaction.dispatch("row", ["a"], { sectionId: "T", beforeRowId: "c", afterRowId: null });
  assert.equal(moves.length, 1);
  assert.deepEqual(document, original);
});

test("plain arrows reset the range anchor without changing the selected run or writing", async () => {
  const { createSortInteraction } = await import("../../packages/project-service-host/browser/next/z56-sorting.js");
  const row = id => ({ id, type: "narration", text: id, tokens: [], primaryVisualSequence: { slots: [] } });
  const heading = id => ({ id, type: "section", title: id });
  const blocks = [heading("S"), ...["r1", "r2", "r3", "r4", "r5", "r6"].map(row), heading("T"), row("t1"), row("t2")];
  const document = { activeDraft: { blocks }, stash: [] };
  let state = { document, writable: true, busy: false };
  const moves = [];
  let redraws = 0;
  const interaction = createSortInteraction({ head: { document }, sortTrial: {
    read: () => state, move: command => moves.push(command),
  } }, {}, () => redraws++);
  interaction.toggle("r2");
  const before = redraws;
  for (const id of ["r3", "r4", "r5"]) interaction.navigate?.(id);
  assert.deepEqual(interaction.selected(), ["r2"], "plain movement retains selection");
  assert.equal(redraws, before, "plain movement does not rebuild the list");
  interaction.extend("r5", "r6");
  assert.deepEqual(interaction.selected(), ["r5", "r6"], "range begins at last plain-arrow destination");
  interaction.extend("r6", "r5");
  assert.deepEqual(interaction.selected(), ["r5"]);
  interaction.extend("r5", "r4");
  assert.deepEqual(interaction.selected(), ["r4", "r5"]);
  interaction.navigate("r6");
  interaction.navigate("t1");
  assert.deepEqual(interaction.selected(), ["r4", "r5"]);
  interaction.extend("t1", "t2");
  assert.deepEqual(interaction.selected(), ["t1", "t2"]);
  assert.equal(interaction.extend("t2", "r6").boundaryReached, true);
  assert.deepEqual(interaction.selected(), ["t1"]);

  interaction.navigate("r3");
  interaction.clear();
  interaction.extend("r5", "r6");
  assert.deepEqual(interaction.selected(), ["r5", "r6"]);
  interaction.navigate("r3");
  interaction.toggle("r2");
  interaction.extend("r2", "r1");
  assert.deepEqual(interaction.selected(), ["r1", "r2"], "toggle replaces the navigation anchor");

  interaction.navigate("r5");
  state = { ...state, document: { ...document, activeDraft: { blocks: blocks.filter(block => block.id !== "r5") } } };
  interaction.reconcile();
  interaction.extend("r3", "r4");
  assert.deepEqual(interaction.selected(), ["r2", "r3", "r4"]);
  interaction.clear();
  interaction.navigate("r2");
  state.busy = true;
  interaction.navigate("r4");
  assert.equal(interaction.extend("r4", "r6"), null);
  state.busy = false;
  state.writable = false;
  interaction.navigate("r4");
  assert.equal(interaction.extend("r4", "r6"), null);
  state.writable = true;
  // Disabled navigation never moves DOM focus away from r2.
  interaction.extend("r2", "r6");
  assert.deepEqual(interaction.selected(), ["r2", "r3", "r4", "r6"]);
  // With no pending plain navigation, disabled navigation cannot replace
  // the selected range's stable anchor even if focus changes independently.
  interaction.clear();
  interaction.toggle("r2");
  state.busy = true;
  interaction.navigate("r4");
  state.busy = false;
  state.writable = false;
  interaction.navigate("r4");
  state.writable = true;
  interaction.extend("r4", "r6");
  assert.deepEqual(interaction.selected(), ["r2", "r3", "r4", "r6"]);
  assert.deepEqual(moves, []);
});

test("a focus jump after plain arrows starts Shift selection at the newly focused row", async () => {
  const { createSortInteraction } = await import("../../packages/project-service-host/browser/next/z56-sorting.js");
  const ids = Array.from({ length: 8 }, (_, i) => "r" + (i + 1));
  const blocks = [{ id: "S", type: "section", title: "S" }, ...ids.map(id => ({
    id, type: "narration", text: id, tokens: [], primaryVisualSequence: { slots: [] },
  }))];
  const document = { activeDraft: { blocks }, stash: [] };
  const interaction = createSortInteraction({ head: { document }, sortTrial: {
    read: () => ({ document, writable: true, busy: false }),
  } }, {}, () => {});
  for (const selected of [false, true]) {
    interaction.clear();
    if (selected) interaction.toggle("r2");
    interaction.navigate("r3");
    // A mouse click focuses r7 without using the plain-arrow handler.
    interaction.extend("r7", "r8");
    assert.deepEqual(interaction.selected(), ["r7", "r8"], "do not select intervening rows");
    interaction.extend("r8", "r7");
    assert.deepEqual(interaction.selected(), ["r7"], "subsequent Shift reverses the new range");
  }
});

async function exitDialogFixture() {
  const { requestSortExit } = await import("../../packages/project-service-host/browser/next/z56-sorting.js");
  const { document, frame } = fakeDom();
  document.body = frame;
  document.querySelector = selector => frame.querySelector(selector);
  document.querySelectorAll = selector => frame.querySelectorAll(selector);
  document.createElement = tag => {
    const node = document.createElementNS("", tag);
    if (tag === "dialog") {
      node.showModal = () => {};
      node.close = () => node.listeners.get("close")();
    }
    return node;
  };
  let state = { pending: true, writable: true };
  const calls = [];
  let accept = async () => ({ ok: true });
  const trial = {
    read: () => state,
    accept: async () => { calls.push("accept"); return accept(); },
    discard: async () => { calls.push("discard"); return { ok: true }; },
    abandon: () => { calls.push("abandon"); return true; },
  };
  const saved = { sortTrial: trial };
  const view = { document, confirm: () => true };
  const go = () => calls.push("go");
  const open = () => requestSortExit(view, saved, go);
  const get = marker => document.querySelector("[" + marker + "]");
  const click = marker => get(marker).listeners.get("click")();
  const settled = () => new Promise(resolve => globalThis.setImmediate(resolve));
  return { document, calls, open, get, click, settled,
    setState: next => { state = next; }, state: () => state,
    setAccept: next => { accept = next; } };
}

test("pending exit offers explicit accept/discard, never discards uncertain writes, and blocks busy navigation", async () => {
  const { document, calls, open, click, settled, setState, state: readState } = await exitDialogFixture();
  const state = readState();
  state.busy = true; open();
  assert.equal(document.querySelector("[data-z56-dialog]"), null);
  state.busy = false; open();
  assert.ok(document.querySelector("[data-oaccept]"));
  assert.ok(document.querySelector("[data-odiscardall]"));
  click("data-oreturn");
  assert.deepEqual(calls, []);
  setState({ pending: true, uncertain: true });
  open();
  assert.equal(document.querySelector("[data-odiscardall]"), null);
  assert.ok(document.querySelector("[data-oaccept]"));
  click("data-oaccept"); await settled();
  assert.deepEqual(calls, ["accept", "go"]);
  setState({ pending: true, stale: true });
  open();
  assert.equal(document.querySelector("[data-oaccept]"), null);
  click("data-odiscardall"); await settled();
  assert.deepEqual(calls, ["accept", "go", "abandon", "go"]);
  setState({ pending: true, writable: true });
  open(); click("data-odiscardall"); await settled();
  assert.deepEqual(calls, ["accept", "go", "abandon", "go", "discard", "go"]);
});

for (const outcome of ["refused", "uncertain", "stale"]) {
  test("failed Accept keeps the same dialog and current safe choices: " + outcome, async () => {
    const { document, calls, open, get, click, settled, setState, setAccept } = await exitDialogFixture();
    const reason = "Synthetic " + outcome + " reason";
    setAccept(async () => {
      setState({ pending: true, writable: outcome === "refused", message: reason,
        uncertain: outcome === "uncertain", stale: outcome === "stale" });
      return { ok: false, message: reason };
    });
    open();
    const modal = get("data-z56-dialog");
    const oldAccept = get("data-oaccept");
    const oldDiscard = get("data-odiscardall");
    click("data-oaccept");
    await settled();
    assert.equal(get("data-z56-dialog"), modal, "refusal must not close or replace the dialog");
    assert.equal(modal.querySelector("p").getAttribute("role"), "status");
    assert.equal(modal.querySelector("p").textContent, reason);
    assert.deepEqual(calls, ["accept"]);
    assert.equal(document.activeElement, get("data-oreturn"));
    assert.ok(modal.querySelectorAll("button").every(button => !button.disabled));
    assert.equal(get("data-oaccept")?.textContent ?? null,
      outcome === "stale" ? null : outcome === "uncertain" ? "Retry acceptance" : "Accept");
    assert.equal(get("data-odiscardall")?.textContent ?? null,
      outcome === "uncertain" ? null : outcome === "stale" ? "Abandon and reload" : "Discard");
    // A detached control must not be able to initiate a different or unsafe choice.
    oldDiscard.listeners.get("click")();
    oldAccept.listeners.get("click")();
    await settled();
    assert.deepEqual(calls, ["accept"]);
    if (outcome === "stale") click("data-odiscardall");
    else {
      setAccept(async () => ({ ok: true }));
      click("data-oaccept");
    }
    await settled();
    assert.deepEqual(calls, ["accept", outcome === "stale" ? "abandon" : "accept", "go"]);
    assert.equal(get("data-z56-dialog"), null);
  });
}

test("busy and newly uncertain exit choices cannot discard or close an unresolved save", async () => {
  const { calls, open, get, click, settled, setState, setAccept } = await exitDialogFixture();
  let release;
  setAccept(() => new Promise(resolve => { release = resolve; }));
  open();
  const modal = get("data-z56-dialog");
  click("data-oaccept");
  assert.ok(modal.querySelectorAll("button").every(button => button.disabled));
  click("data-oaccept");
  click("data-odiscardall");
  click("data-oreturn");
  let prevented = false;
  modal.listeners.get("cancel")({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(get("data-z56-dialog"), modal);
  assert.deepEqual(calls, ["accept"]);
  setState({ pending: true, uncertain: true, stale: true });
  release({ ok: false, message: "Unknown receipt" });
  await settled();
  assert.equal(get("data-oaccept").textContent, "Retry acceptance");
  assert.equal(get("data-odiscardall"), null);
  click("data-oreturn");
  assert.deepEqual(calls, ["accept"]);
  assert.equal(get("data-z56-dialog"), null);
});

test("exit choice is revalidated when the trial state changes before the click", async () => {
  const { calls, open, get, click, setState } = await exitDialogFixture();
  open();
  const modal = get("data-z56-dialog");
  setState({ pending: true, uncertain: true, message: "Unknown receipt" });
  click("data-odiscardall");
  assert.deepEqual(calls, []);
  assert.equal(get("data-z56-dialog"), modal);
  assert.equal(get("data-odiscardall"), null);
  assert.equal(get("data-oaccept").textContent, "Retry acceptance");
  assert.equal(modal.querySelector("p").textContent, "Unknown receipt");
});


test("Sorting keyboard and cross-panel drag use only current contiguous row identity", async () => {
  const { createSortInteraction, bindSortList } = await import("../../packages/project-service-host/browser/next/z56-sorting.js");
  const { renderStashDrop } = await import("../../packages/project-service-host/browser/next/z56-pending-stash.js");
  const { document, make } = fakeDom();
  const blocks = ["a", "b", "c"].map(id => ({ id, type: "narration", text: id, tokens: [], primaryVisualSequence: { slots: [] } }));
  const savedDoc = { activeDraft: { blocks }, stash: [] };
  let state = { document: savedDoc, writable: true, busy: false };
  const calls = [];
  const trial = { read: () => state, stageStash: async ids => { calls.push([...ids]); return { ok: true }; } };
  const saved = { head: { document: savedDoc }, headerContext: { role: "editor" }, sortTrial: trial };
  const interaction = createSortInteraction(saved, document, () => {});
  const body = make("next-sort-body"), row = make("row", body);
  row.setAttribute("data-orow", "a");
  const dispose = bindSortList(body, [], interaction);
  interaction.toggle("a"); interaction.extend("a", "b");
  let prevented = false;
  const key = fields => body.listeners.get("keydown")({ key: "s", target: row,
    preventDefault() { prevented = true; }, ...fields });
  key({ ctrlKey: true }); assert.equal(prevented, false);
  key({}); assert.equal(prevented, true);
  await Promise.resolve();
  assert.deepEqual(calls, [["a", "b"]]);
  const zone = renderStashDrop(document, saved, state);
  const event = { dataTransfer: {}, preventDefault() { prevented = true; } };
  prevented = false;
  zone.listeners.get("drop")(event); assert.equal(prevented, false);
  interaction.toggle("a"); interaction.extend("a", "b");
  const handle = make("handle", row);
  handle.setAttribute("data-ohandle", "a");
  const transfer = { setData(type, value) { assert.equal(type, "text/plain"); assert.equal(value, "Sorting"); } };
  body.listeners.get("dragstart")({ target: handle, dataTransfer: transfer, preventDefault() {} });
  assert.equal(transfer.effectAllowed, "move");
  zone.listeners.get("dragover")(event);
  assert.equal(zone.textContent, "Drop to stash 2 rows · pending");
  body.listeners.get("dragend")();
  assert.equal(zone.textContent, "Drop here to stash · pending");
  zone.listeners.get("drop")(event); assert.equal(calls.length, 1);
  interaction.beginDrag(["a", "b"]);
  state = { ...state, busy: true };
  zone.listeners.get("drop")(event); assert.equal(calls.length, 1);
  state = { ...state, busy: false };
  interaction.beginDrag(["a", "b"]);
  zone.listeners.get("drop")(event); await Promise.resolve();
  assert.deepEqual(calls, [["a", "b"], ["a", "b"]]);
  interaction.beginDrag(["a", "c"]);
  zone.listeners.get("drop")(event); assert.equal(calls.length, 2);
  const heading = make("heading", body);
  heading.setAttribute("data-osechandle", "section");
  body.listeners.get("dragstart")({ target: heading, dataTransfer: transfer, preventDefault() {} });
  zone.listeners.get("drop")(event); assert.equal(calls.length, 2);
  dispose();
});

test("summary expansion is singular, trial-bound, nonmutating and independent of selection", async () => {
  const { createSortInteraction } = await import("../../packages/project-service-host/browser/next/z56-sorting.js");
  const blocks = ["a", "b", "c"].map(id => ({ id, type: "narration", text: id, tokens: [], primaryVisualSequence: { slots: [] } }));
  const document = { activeDraft: { blocks }, stash: [] };
  const original = structuredClone(document);
  let state = { document, writable: true, busy: false, pending: true };
  const writes = [];
  const trial = { read: () => state, move: x => writes.push(x), undo: () => writes.push("undo"),
    accept: () => writes.push("accept"), discard: () => writes.push("discard") };
  const interaction = createSortInteraction({ head: { document }, sortTrial: trial }, {}, () => {});
  interaction.toggle("a");
  assert.equal(interaction.toggleSummary("b"), true);
  assert.equal(interaction.expanded(), "b");
  assert.deepEqual(interaction.selected(), ["a"]);
  assert.equal(interaction.toggleSummary("c"), true);
  assert.equal(interaction.expanded(), "c");
  assert.equal(interaction.toggleSummary("missing"), false);
  assert.equal(interaction.toggleSummary("c"), true);
  assert.equal(interaction.expanded(), null);
  interaction.toggleSummary("b");
  assert.equal(interaction.collapseSummary(), "b");
  assert.deepEqual(interaction.selected(), ["a"]);
  interaction.toggleSummary("b");
  state = { ...state, busy: true };
  assert.equal(interaction.toggleSummary("c"), false);
  assert.equal(interaction.collapseSummary(), null);
  state = { ...state, busy: false, writable: false };
  assert.equal(interaction.toggleSummary("c"), false);
  state = { ...state, writable: true, document: { activeDraft: { blocks: [blocks[2], blocks[0]] }, stash: [] } };
  interaction.reconcile();
  assert.equal(interaction.expanded(), null);
  assert.deepEqual(interaction.selected(), ["a"]);
  const readOnly = createSortInteraction({ head: { document } }, {}, () => {});
  assert.equal(readOnly.toggleSummary("a"), false);
  assert.equal(readOnly.expanded(), null);
  assert.deepEqual(writes, []);
  assert.deepEqual(document, original);
});
