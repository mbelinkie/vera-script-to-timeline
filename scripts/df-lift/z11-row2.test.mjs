/* global structuredClone, URLSearchParams, setImmediate, Response, Event, EventTarget */
import assert from "node:assert/strict";
import { test } from "node:test";
import { URL } from "node:url";
import { activeCommentCount, libraryCount, row2Bindings, row2Counts, row2OmittedBadges, row2Selected, row2State, row2States, row2Tab, savedStashCount, sidebarPanel, tabAddress, closeExtrasAddress, historyAddress } from "../../packages/project-service-host/browser/next/z11-row2-data.js";
import { mountRow2, renderRow2, row2StyleStates } from "../../packages/project-service-host/browser/next/z11-row2.js";
import { addressParams, sidebarClosed, shouldMountLibrary } from "../../packages/project-service-host/browser/next/sidebar-navigation.js";
import { createBodyRow } from "../../packages/project-service-host/browser/next/body-row.js";
import { sortingAddress } from "../../packages/project-service-host/browser/next/z56-sorting.js";
import row2Region from "../../packages/project-service-host/browser/next/20-z11-row2.region.js";
import { startHiddenLibraryBadgeRead } from "../../packages/project-service-host/browser/next/library-badge-read.js";

const base = { schemaVersion: "script-document/v2", activeDraft: { blocks: [], supportingItems: [] } };
const saved = {
  ...base,
  stash: [{ rows: [{ id: "note", attachedFootage: { clip: {} } }, { id: "clip" }, { id: "row" }] }],
  stashOutline: [{ rowId: "note", kind: "note" }, { rowId: "clip", kind: "clip" }, { rowId: "row", kind: "row" }],
  stashResearchItems: [{ id: "research" }],
};
const viewports = ["1280x800", "1024x768"];
const walk = (node) => [node, ...(node.children ?? []).flatMap(walk)];
const content = (node) => node.text ?? (node.children ?? []).map(content).join("");
const marker = (node, name) => walk(node).find((item) => item.attrs?.[name] === "1");
const fakeDocument = {
  createTextNode: (text) => ({ text }),
  createElementNS: (_namespace, tag) => ({
    tag, attrs: {}, children: [], style: {},
    setAttribute(name, value) { this.attrs[name] = value; },
    removeAttribute(name) { delete this.attrs[name]; },
    hasAttribute(name) { return Object.hasOwn(this.attrs, name); },
    getAttribute(name) { return this.attrs[name] ?? null; },
    append(child) { child.parent = this; this.children.push(child); },
    before(child) { child.parent = this.parent; this.parent.children.splice(this.parent.children.indexOf(this), 0, child); },
    remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); },
    focus() { fakeDocument.focusedNode = this; },
    querySelectorAll(selector) {
      const attribute = /^\[([a-z0-9-]+)\]$/u.exec(selector)?.[1];
      return walk(this).filter((node) => attribute ? node.attrs?.[attribute] !== undefined : node.tag === selector);
    },
  }),
};

test("Z11 Stash derives totals from saved items including attached footage and legacy rows", () => {
  assert.equal(savedStashCount(saved), 5);
  assert.equal(savedStashCount(base), 0);
  assert.equal(savedStashCount({ ...base, stash: [{ rows: [{ id: "legacy" }] }] }), 1);
  assert.equal(savedStashCount(undefined), null);
  assert.equal(savedStashCount({ ...saved, schemaVersion: "script-document/v1" }), null);
  assert.equal(savedStashCount({ ...saved, stash: [{ rows: [...saved.stash[0].rows, { id: "row" }] }] }), null);
  assert.equal(savedStashCount({ ...saved, stashOutline: [] }), null);
  assert.equal(savedStashCount({ ...saved, stashOutline: [...saved.stashOutline, saved.stashOutline[0]] }), null);
  assert.equal(savedStashCount({ ...saved, stashOutline: saved.stashOutline.map((entry, index) =>
    index === 0 ? { ...entry, rowId: "missing" } : entry) }), null);
  assert.equal(savedStashCount({ ...saved, stashOutline: saved.stashOutline.map((entry, index) =>
    index === 0 ? saved.stashOutline[1] : entry) }), null);
});

const known = { library: { quotes: 4, clips: 10 }, stash: 8, comments: 8, contributions: 6 };
const unknown = { library: null, stash: null, comments: null, contributions: null };
const tabOf = { "data-foot-btn": "library", "data-stash-btn": "stash", "data-cmt-view-btn": "comments" };

test("Z11 counts come from the real catalogs and comment groups, or stay unknown", () => {
  const available = (n) => ({ status: "available", cards: Array.from({ length: n }, (_, id) => ({ id })) });
  assert.deepEqual(libraryCount(available(10), available(4)), { quotes: 4, clips: 10 });
  assert.deepEqual(libraryCount(available(0), available(0)), { quotes: 0, clips: 0 });
  assert.equal(libraryCount(available(10), { status: "unavailable", cards: [] }), null);
  assert.equal(libraryCount({ status: "unavailable", cards: [] }, available(4)), null);
  assert.equal(libraryCount(undefined, null), null);
  assert.equal(activeCommentCount({ groups: [{ key: "active", count: 8 }, { key: "res", count: 2 }] }), 8);
  assert.equal(activeCommentCount({ groups: [{ key: "active", count: 0 }] }), 0);
  assert.equal(activeCommentCount(null), null);
  assert.equal(activeCommentCount({ groups: [{ key: "active", count: -1 }] }), null);
  const project = { head: { document: saved }, libraryFootage: available(10),
    commentPanelView: { groups: [{ key: "active", count: 3 }] } };
  const original = structuredClone(project);
  assert.deepEqual(row2Counts(project, available(4)), { library: { quotes: 4, clips: 10 }, stash: 5, comments: 3, contributions: null });
  assert.deepEqual(row2Counts(project), { library: null, stash: 5, comments: 3, contributions: null });
  assert.deepEqual(row2Counts(project, null, { quotes: 0, clips: 0 }), { library: { quotes: 0, clips: 0 }, stash: 5, comments: 3, contributions: null });
  assert.deepEqual(row2Counts(project, null, null), { library: null, stash: 5, comments: 3, contributions: null });
  assert.equal(row2Counts(project, null, { quotes: Number.MAX_SAFE_INTEGER, clips: 1 }).library, null);
  assert.equal(row2Counts(project, null, { quotes: 1, clips: 2, extra: true }).library, null);
  assert.deepEqual(row2Counts(undefined), unknown);
  assert.deepEqual(project, original);
});

test("Z11 labels use r36's wording with the real counts", () => {
  const at = (state, counts, prefix) => {
    const values = row2Bindings(state, counts);
    return (key) => values[prefix + key];
  };
  const editor = at("default", known, "0.6");
  assert.equal(editor(".0:aria-label"), "Library, 4 quotes and 10 clips. Closes the library panel.");
  assert.equal(editor(".0.1.0.0:text"), "14");
  assert.equal(editor(".1:aria-label"), "Stash, 8 items. Opens Stash in the sidebar.");
  assert.equal(editor(".2:aria-label"), "Comments, 8 active. Opens the sidebar.");
  assert.equal(editor(".0:aria-controls"), "cmt-sidebar");
  const values = row2Bindings("default", known);
  assert.equal(values["0.4:aria-label"], "Show contributions, 6 unreviewed changes by others. Shows the contributions bar.");
  assert.equal(values["0.4.1.0.0:text"], "6");
  assert.equal(values["0.0.0:aria-label"], "Nothing to undo in this session");
  assert.equal(values["0.3:aria-controls"], "r32-history");
  assert.equal(values["0.8:aria-controls"], "r32-build");
  const stashOpen = at("stash", { ...known, stash: 1 }, "0.6");
  assert.equal(stashOpen(".0:aria-label"), "Library, 4 quotes and 10 clips. Opens the library panel.");
  assert.equal(stashOpen(".1:aria-label"), "Stash, 1 item. Closes Stash in the sidebar.");
  assert.equal(at("comments", known, "0.6")(".2:aria-label"), "Comments, 8 active. Closes the sidebar.");
  const empty = at("default", { ...known, library: { quotes: 0, clips: 0 } }, "0.6");
  assert.equal(empty(".0:aria-label"), "Library, empty. Closes the library panel.");
  assert.equal(empty(".0.1.0.0:text"), "0");
  const blank = row2Bindings("default", unknown);
  assert.equal(blank["0.6.0:aria-label"], "Library, count unavailable. Closes the library panel.");
  assert.equal(blank["0.6.1:aria-label"], "Stash, count unavailable. Opens Stash in the sidebar.");
  assert.equal(blank["0.6.2:aria-label"], "Comments, count unavailable. Opens the sidebar.");
  assert.equal(blank["0.4:aria-label"], "Show contributions, count unavailable. Shows the contributions bar.");
  assert.equal(blank["0.6.0.1.0.0:text"], "");
  for (const key of ["0.6.1.1.0.0:text", "0.6.2.1.0.0:text", "0.4.1.0.0:text"]) assert.equal(blank[key], "—");
  const none = row2Bindings("default", { ...known, contributions: 0 });
  assert.equal(none["0.4:aria-label"], "Show contributions. Shows the contributions bar.");
  assert.equal(row2Bindings("role-viewer", known)["0.4.0:aria-label"], "Library, 4 quotes and 10 clips. Closes the library panel.");
  assert.deepEqual(row2OmittedBadges(known), []);
  assert.deepEqual(row2OmittedBadges(unknown), ["data-fpcount"]);
  assert.deepEqual(row2OmittedBadges({ ...known, contributions: 0 }), ["data-cxpend"]);
});

test("Z11 a tab opens the same project with that tab's state", () => {
  const href = "http://127.0.0.1:4000/next/?project=p&panel=stash";
  assert.equal(tabAddress(href, "comments"), "http://127.0.0.1:4000/next/?project=p&panel=comments");
  assert.equal(tabAddress(href, "library"), "http://127.0.0.1:4000/next/?project=p");
  assert.equal(tabAddress("http://127.0.0.1:4000/next/?project=p", "stash"), "http://127.0.0.1:4000/next/?project=p&panel=stash");
  const extras = "https://local.example/next/?project=p&panel=stash&stash-view=script&other=1#row";
  assert.equal(tabAddress(extras, "comments"), extras.replace("panel=stash", "panel=comments"));
  assert.equal(tabAddress(extras, "library"), extras.replace("&panel=stash", ""));
  assert.throws(() => tabAddress(href, "role-producer"), /sidebar tab/);
  assert.deepEqual(row2States.map(row2Tab), ["library", "library", "library", "stash", "comments"]);
});

test("Z11 explicit Extras closure is distinct from Library and Sorting defaults, and is role-gated", () => {
  const extras = "https://local.example/next/?project=p&panel=stash&stash-view=script&other=1#row";
  const closed = closeExtrasAddress(extras);
  assert.equal(closed, extras.replace("panel=stash", "panel=closed"));
  assert.equal(tabAddress(closed, "stash"), extras);
  assert.equal(tabAddress(closed, "library"), extras.replace("&panel=stash", ""));
  assert.equal(tabAddress(closed, "comments"), extras.replace("panel=stash", "panel=comments"));
  assert.equal(sortingAddress(closed), sortingAddress(extras));
  assert.equal(row2State("closed"), "closed");
  assert.equal(row2Tab("closed"), null);
  assert.equal(sidebarPanel(new URLSearchParams()), "library");
  assert.equal(sidebarPanel(new URLSearchParams("z56-state=sorting")), "stash");
  for (const suffix of ["", "&z56-state=sorting"]) {
    const params = new URLSearchParams("panel=closed&stash-view=script" + suffix);
    assert.equal(sidebarPanel(params), "closed");
    for (const role of ["producer", "editor", "viewer", "researcher", "unknown", undefined]) {
      const editable = role === "producer" || role === "editor";
      const ctx = { savedProject: { headerContext: { role } }, params };
      const reader = role === "viewer" || role === "researcher";
      assert.equal(row2Selected(role, sidebarPanel(params)), editable ? "closed" : reader ? "viewer-closed" : "role-viewer");
      assert.equal(sidebarClosed(role, params), editable || reader);
      assert.equal(shouldMountLibrary(ctx), !editable && !reader);
    }
    assert.equal(shouldMountLibrary({ params }), false);
  }
});

test("Z11 closed toolbar keeps all tabs inactive and actionable; Z12 keeps both hidden shell slots", () => {
  assert.deepEqual(row2StyleStates("closed"), row2StyleStates("stash"));
  for (const viewport of viewports) {
    const root = renderRow2(fakeDocument, viewport, "closed", known);
    assert.equal(root.attrs["data-df-variant"], viewport);
    assert.ok(root.hasAttribute("data-z11-sidebar-closed"));
    for (const [key, tab] of Object.entries(tabOf)) {
      const button = marker(root, key);
      assert.equal(button.attrs["aria-pressed"], "false");
      assert.equal(button.attrs["data-z11-tab"], tab);
      assert.equal(button.hasAttribute("data-z11-unwired"), false);
      assert.match(button.attrs["aria-label"], /\. Opens /u);
    }
    assert.equal(content(marker(root, "data-foot-btn")), "Library14");
    assert.equal(content(marker(root, "data-stash-btn")), "Stash8");
    assert.equal(content(marker(root, "data-cmt-view-btn")), "Comments8");
    for (const isClosed of [false, true]) {
      const { splitter, panel } = createBodyRow(fakeDocument, viewport, isClosed);
      for (const node of [splitter, panel]) {
        assert.equal(node.hasAttribute("hidden"), isClosed);
        assert.equal(node.style.display, isClosed ? "none" : undefined);
      }
      assert.equal(panel.attrs.id, "next-side-panel");
    }
    assert.equal(renderRow2(fakeDocument, viewport, "stash", known).hasAttribute("data-z11-sidebar-closed"), false);
  }
});

test("closed read-only toolbar reopens Library without gaining script edit controls", () => {
  for (const viewport of viewports) {
    const root = renderRow2(fakeDocument, viewport, "viewer-closed", known);
    assert.ok(root.hasAttribute("data-z11-viewer-closed"));
    for (const key of Object.keys(tabOf)) assert.equal(marker(root, key).attrs["aria-pressed"], "false");
    assert.equal(marker(root, "data-foot-btn").attrs["data-z11-tab"], "library");
    assert.equal(marker(root, "data-stash-btn").attrs["data-z11-tab"], undefined);
    assert.equal(marker(root, "data-otosort"), undefined);
    assert.equal(marker(root, "data-undo"), undefined);
  }
});

test("Z11 History replaces the exclusive float, preserves the full address and does not reload an open History", () => {
  const base = "https://local.example/next/?project=p&panel=stash&stash-view=script&other=1";
  for (const float of ["", "&float=music", "&float=lower-third", "&float=unknown&float=music"]) {
    assert.equal(historyAddress(base + float + "#row"), base + "&float=history#row");
  }
  const open = base + "&float=history#row";
  assert.equal(historyAddress(open), open);
  assert.throws(() => tabAddress(open, "history"), /sidebar tab/);
});

test("Z11 every generated slot is explicitly bound in all five states and both sizes", async () => {
  for (const state of row2States) {
    const template = await import("../../packages/project-service-host/browser/next/z11-row2-" + state + ".generated.js");
    for (const viewport of viewports) {
      const values = row2Bindings(state, known);
      const keys = template.variants[viewport].slots.map(({ key }) => key);
      assert.deepEqual(Object.keys(values).sort(), keys.sort());
      const missing = { ...values };
      delete missing[keys[0]];
      assert.throws(() => template.instantiate(fakeDocument, viewport, missing), /Missing/);
      const root = renderRow2(fakeDocument, viewport, state, known);
      assert.equal(root.attrs["data-df-variant"], viewport);
      assert.equal(root.attrs["data-df-lift"], "z11-row2-" + state);
      assert.equal(content(marker(root, "data-stash-btn")), "Stash8");
      assert.equal(content(marker(root, "data-foot-btn")), "Library14");
      assert.equal(content(marker(root, "data-cmt-view-btn")), "Comments8");
      assert.equal(content(marker(root, "data-cxpend")), "6");
      assert.equal(content(marker(root, "data-r32build-btn")), state === "role-viewer" ? "Build results" : "Build");
      // #2010: Prompter stands just before Build, for every role, with no count until #2014.
      const buttons = root.querySelectorAll("button");
      assert.deepEqual(buttons.slice(-2).map(content), ["Prompter", state === "role-viewer" ? "Build results" : "Build"]);
      const takes = marker(root, "data-takesbtn");
      assert.equal(content(takes), "Presenter takes");
      assert.equal(buttons[buttons.indexOf(takes) - 1], marker(root, "data-cxbtn"));
      assert.equal(buttons[buttons.indexOf(takes) + 1], marker(root, "data-foot-btn"));
      assert.equal(content(marker(root, "data-cxbtn").children[0]), viewport === "1024x768" ? "Contributions" : "Show contributions");
      assert.match(marker(root, "data-cxbtn").attrs["aria-label"], /^Show contributions, /u);
      assert.equal(Boolean(marker(root, "data-otosort")), state !== "role-viewer");
      assert.equal(Boolean(marker(root, "data-undo")), state !== "role-viewer");
      const open = row2Tab(state);
      for (const [key, tab] of Object.entries(tabOf)) {
        const button = marker(root, key);
        assert.equal(button.attrs["aria-pressed"], String(tab === open));
        assert.equal(button.attrs["aria-controls"], "cmt-sidebar");
        // The open tab's own action (close the panel) is not wired yet, nor a Viewer's tabs.
        const wired = tab !== open && state !== "role-viewer";
        assert.equal(button.attrs["data-z11-tab"], wired ? tab : undefined);
        assert.equal(Object.hasOwn(button.attrs, "data-z11-unwired"), !wired);
      }
      for (const button of root.querySelectorAll("button")) {
        assert.equal(button.attrs.type, "button");
        assert.equal(button.attrs.tabindex, undefined, "every control is reachable by keyboard");
        assert.equal(["data-z11-tab", "data-z11-unwired", "data-r32hist-btn", "data-prompter-btn", "data-takesbtn"].filter(key => Object.hasOwn(button.attrs, key)).length, 1);
        if (button.attrs["data-r32hist-btn"]) assert.equal(button.attrs["aria-controls"], "r32-history");
        // Only r36's own disabled Undo carries aria-disabled.
        assert.equal(button.attrs["aria-disabled"], button.attrs["data-undo"] ? "true" : undefined);
      }
      for (const node of walk(root)) {
        assert.ok(!["form", "a", "script", "input"].includes(node.tag));
        assert.ok(Object.keys(node.attrs ?? {}).every((name) => !/^on|^href$|^formaction$/u.test(name)));
      }
      const blank = renderRow2(fakeDocument, viewport, state, unknown);
      assert.equal(marker(blank, "data-fpcount"), undefined, "an unread Library count is left out, as r36 does");
      assert.equal(content(marker(blank, "data-cxpend")), "—", "an unknown count is a dash, not zero");
      assert.equal(content(marker(blank, "data-stash-btn")), "Stash—");
      assert.equal(content(marker(blank, "data-cmt-view-btn")), "Comments—");
      assert.equal(marker(renderRow2(fakeDocument, viewport, state, { ...known, contributions: 0 }), "data-cxpend"), undefined);
    }
  }
  assert.equal(row2State("administrator"), "default");
});

test("Z11 Viewer Comments and Library expose the actual selected tab at both sizes", () => {
  for (const viewport of viewports) {
    for (const state of ["viewer-comments", "role-viewer"]) {
      const root = renderRow2(fakeDocument, viewport, state, known);
      const comments = state === "viewer-comments";
      assert.equal(root.attrs["data-df-lift"], "z11-row2-role-viewer");
      assert.equal(root.attrs["data-df-variant"], viewport);
      assert.equal(marker(root, "data-cmt-view-btn").attrs["aria-pressed"], String(comments));
      assert.equal(marker(root, "data-foot-btn").attrs["aria-pressed"], String(!comments));
      assert.equal(marker(root, "data-stash-btn").attrs["aria-pressed"], "false");
      assert.equal(marker(root, "data-foot-btn").attrs["data-z11-tab"], comments ? "library" : undefined);
      assert.equal(marker(root, "data-stash-btn").attrs["data-z11-tab"], undefined);
      assert.equal(marker(root, "data-undo"), undefined);
      assert.equal(marker(root, "data-otosort"), undefined);
    }
  }
});

test("Z11 mount re-renders on breakpoint and count changes, opens tabs and releases listeners", () => {
  const listeners = new Set();
  const media = {
    matches: false,
    addEventListener(type, fn) { assert.equal(type, "change"); listeners.add(fn); },
    removeEventListener(type, fn) { assert.equal(type, "change"); listeners.delete(fn); },
  };
  const clicks = new Set();
  const host = {
    ownerDocument: fakeDocument, children: [],
    replaceChildren(...children) { this.children = children; },
    contains(node) { return this.children.some((child) => walk(child).includes(node)); },
    addEventListener(type, fn) { assert.equal(type, "click"); clicks.add(fn); },
    removeEventListener(type, fn) { assert.equal(type, "click"); clicks.delete(fn); },
  };
  const opened = [];
  const click = (node) => { for (const fn of clicks) fn({ target: { closest: selector => {
    const key = /^button\[([^\]]+)\]$/.exec(selector)?.[1];
    return key && node.hasAttribute(key) ? node : null;
  } } }); };
  const row = mountRow2(host, "comments", unknown, media, (tab) => opened.push(tab), () => opened.push("history"));
  const first = host.children[0];
  assert.equal(first.attrs["data-df-variant"], viewports[0]);
  assert.equal(content(marker(first, "data-cmt-view-btn")), "Comments—");
  assert.equal(listeners.size, 1);
  for (const fn of listeners) fn();
  assert.equal(host.children[0], first, "same breakpoint keeps the row");
  media.matches = true;
  for (const fn of listeners) fn();
  assert.equal(host.children.length, 1);
  assert.notEqual(host.children[0], first);
  assert.equal(host.children[0].attrs["data-df-variant"], viewports[1]);
  assert.equal(marker(host.children[0], "data-cmt-view-btn").attrs["aria-pressed"], "true");
  row.update(known);
  assert.equal(host.children[0].attrs["data-df-variant"], viewports[1]);
  assert.equal(content(marker(host.children[0], "data-foot-btn")), "Library14");
  click(marker(host.children[0], "data-stash-btn"));
  click(marker(host.children[0], "data-cmt-view-btn"));
  click(marker(host.children[0], "data-r32hist-btn"));
  click(marker(host.children[0], "data-foot-btn"));
  assert.deepEqual(opened, ["stash", "history", "library"], "History and other tabs open; unwired controls do nothing");
  click(marker(first, "data-r32hist-btn"));
  assert.deepEqual(opened, ["stash", "history", "library"], "detached History does not navigate");
  row.stop();
  for (const state of row2States) {
    const mounted = mountRow2(host, state, known, media, () => assert.fail("History is not a tab"), () => opened.push(state));
    click(marker(host.children[0], "data-r32hist-btn"));
    mounted.stop();
  }
  assert.deepEqual(opened.slice(3), row2States);
  const closed = mountRow2(host, "closed", known, media, tab => opened.push(tab), () => assert.fail("not History"));
  for (const key of Object.keys(tabOf)) click(marker(host.children[0], key));
  assert.deepEqual(opened.slice(-3), ["library", "stash", "comments"]);
  // Sorting removes Library from the toolbar; late hidden counts must not
  // throw or replace the toolbar, including in this newly closed state.
  const closedRoot = host.children[0];
  marker(closedRoot, "data-foot-btn").remove();
  closed.updateLibrary({ quotes: 1, clips: 2 });
  assert.equal(host.children[0], closedRoot);
  closed.stop();
  assert.equal(host.children.length, 0);
  assert.equal(listeners.size, 0);
  assert.equal(clicks.size, 0);
});

test("Z11 reads only real panel addresses, not role queries or invalid panel values", () => {
  for (const [query, panel] of [
    ["", "library"], ["panel=stash", "stash"], ["panel=comments", "comments"],
    ["panel=library", "library"], ["panel=role-producer", "library"],
    ["panel=role-viewer", "library"], ["panel=bogus", "library"],
    ["role=producer", "library"], ["role=viewer&panel=comments", "comments"],
    ["role=administrator&panel=stash", "stash"], ["panel=administrator", "library"],
  ]) assert.equal(sidebarPanel(new URLSearchParams(query)), panel, query);
  assert.equal(sidebarPanel(undefined), "library");
  // r36's srtStart: Sorting replaces an open Library with Stash and keeps Stash or Comments.
  for (const [query, panel] of [["z56-state=sorting", "stash"], ["z56-state=sorting&panel=stash", "stash"],
    ["z56-state=sorting&panel=comments", "comments"], ["z56-state=other", "library"]]) {
    assert.equal(sidebarPanel(new URLSearchParams(query)), panel, query);
  }
  assert.equal(row2Selected("viewer", sidebarPanel(new URLSearchParams("z56-state=sorting"))), "viewer-stash",
    "the Sorting address can open only read-only Stash for a Viewer");
  const href = "https://local.example/next/?project=p&role=producer#row";
  for (const tab of ["stash", "comments", "library"]) {
    const address = new URL(tabAddress(href, tab));
    assert.equal(address.searchParams.get("project"), "p");
    assert.equal(address.hash, "#row");
    const requested = sidebarPanel(address.searchParams);
    assert.equal(requested, tab);
    assert.equal(row2Selected("viewer", requested), tab === "library" ? "role-viewer" : "viewer-" + tab,
      "URL cannot promote the actual Viewer to editing authority");
    assert.equal(row2Selected("editor", requested), tab === "library" ? "default" : tab);
  }
});

test("Z11 panel selection cannot override the real role or select a hidden panel without an editing role", () => {
  for (const role of ["producer", "editor", "viewer", "researcher", undefined, null, "unknown", "owner", "administrator"]) {
    const library = role === "producer" ? "role-producer" : role === "editor" ? "default" : "role-viewer";
    for (const value of [null, "", "library", "default", "role-viewer", "role-producer", "bogus"]) {
      assert.equal(row2Selected(role, value), library, `${role}: ${value}`);
    }
    for (const panel of ["stash", "comments"]) {
      const expected = ["producer", "editor"].includes(role) ? panel : ["viewer", "researcher"].includes(role) ? "viewer-" + panel : library;
      assert.equal(row2Selected(role, panel), expected);
    }
  }
});

test("Z11 a Viewer can open read-only Stash and Comments without editing controls", () => {
  for (const role of ["viewer", "researcher"]) {
    assert.equal(row2Selected(role, "comments"), "viewer-comments");
    assert.equal(row2Tab(row2Selected(role, "comments")), "comments");
    assert.equal(row2Selected(role, "stash"), "viewer-stash");
    assert.equal(row2Tab(row2Selected(role, "stash")), "stash");
    for (const size of ["1280x800", "1024x768"]) {
      const root = renderRow2(fakeDocument, size, row2Selected(role, "stash"), { library: null, comments: null });
      for (const key of ["data-otosort", "data-undo"]) assert.equal(marker(root, key), undefined);
      const stash = marker(root, "data-stash-btn");
      assert.equal(stash.attrs["data-z11-tab"], undefined);
      assert.equal(stash.attrs["aria-pressed"], "true");
      assert.ok(marker(root, "data-r32hist-btn"));
    }
  }
  assert.equal(row2Selected("producer", "viewer-comments"), "role-producer");
});

test("Z11 hidden Library starts only the count task; Viewer defaults to Library but can open Comments", async () => {
  const makeSaved = (role = "producer") => ({
    project: { projectId: "00000000-0000-4000-8000-000000000005" },
    head: { document: { ...base, projectId: "00000000-0000-4000-8000-000000000005" } },
    headerContext: { role },
  });
  assert.equal(row2Region.read, undefined, "the count is no longer an ordered pre-read");
  for (const [role, state] of [["producer", "stash"], ["producer", "comments"], ["producer", "closed"], ["editor", "closed"], ["viewer", "comments"], ["researcher", "comments"], ["viewer", "stash"], ["researcher", "stash"], ["viewer", "closed"], ["researcher", "closed"]]) {
    const savedProject = makeSaved(role);
    const paths = [];
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const task = startHiddenLibraryBadgeRead(savedProject, new URLSearchParams("panel=" + state), async path => {
      paths.push(path);
      return held;
    });
    assert.deepEqual(paths, ["/authoring/research/00000000-0000-4000-8000-000000000005/library-counts"]);
    assert.equal(task.counts, null);
    assert.equal(task.pending, true);
    let settled = false;
    void task.settled.then(() => { settled = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false);
    release(Response.json({ quotes: 0, clips: 0 }));
    await task.settled;
    assert.deepEqual(task.counts, { quotes: 0, clips: 0 });
  }
  assert.equal(startHiddenLibraryBadgeRead(makeSaved(), new URLSearchParams("panel=stash"), undefined), undefined,
    "an invalidated authorized GET cannot be reused for a fresh hidden load");
  for (const [role, state] of [["producer", null], ["viewer", null], ["researcher", null], ["unknown", "stash"], ["unknown", "closed"]]) {
    const task = startHiddenLibraryBadgeRead(makeSaved(role), new URLSearchParams(state ? "panel=" + state : ""),
      () => assert.fail("visible Library must keep its catalog path"));
    assert.equal(task, undefined);
  }
});

test("Z11 replacing a panel load invalidates the old count without touching the new task", async () => {
  const projectId = "00000000-0000-4000-8000-000000000005";
  const project = { project: { projectId }, head: { document: base }, headerContext: { role: "producer" } };
  const old = Promise.withResolvers();
  const first = startHiddenLibraryBadgeRead(project, new URLSearchParams("panel=stash"), () => old.promise);
  let oldUpdates = 0;
  const unsubscribe = first.subscribe(() => oldUpdates++);
  unsubscribe();
  first.cancel();
  await first.settled;
  const second = startHiddenLibraryBadgeRead({ ...project }, new URLSearchParams("panel=comments"),
    () => Response.json({ quotes: 3, clips: 5 }));
  await second.settled;
  old.resolve(Response.json({ quotes: 7, clips: 9 }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(oldUpdates, 0);
  assert.equal(first.counts, null);
  assert.deepEqual(second.counts, { quotes: 3, clips: 5 });
});

test("Z11 hidden mount and remount do not await counts; only the live badge changes", async () => {
  const fetches = [], cleanup = [], clickListeners = new Set(), destinations = [];
  const view = {
    location: { href: "http://127.0.0.1:4000/next/?project=00000000-0000-4000-8000-000000000005&panel=stash&float=music#row", assign(href) { destinations.push(href); this.href = href; } },
    localStorage: { getItem: () => "" },
    fetch: async path => { fetches.push(path); throw new Error("hidden Library must not fetch the quote catalog"); },
  };
  const document = { ...fakeDocument, defaultView: view };
  const host = {
    ownerDocument: document, children: [],
    replaceChildren(...children) { this.children = children; },
    contains(node) { return this.children.some(child => walk(child).includes(node)); },
    addEventListener(type, fn) { assert.equal(type, "click"); clickListeners.add(fn); },
    removeEventListener(type, fn) { assert.equal(type, "click"); clickListeners.delete(fn); },
  };
  const compact = new EventTarget();
  compact.matches = false;
  const savedProject = {
    project: { projectId: "00000000-0000-4000-8000-000000000005" },
    head: { document: { ...base, projectId: "00000000-0000-4000-8000-000000000005" } },
    headerContext: { role: "producer" },
  };
  const frame = Object.assign(new EventTarget(), {
    querySelector: () => null,
    hasAttribute: () => false,
  });
  let restoreLocked = false;
  const params = new URLSearchParams("panel=stash");
  let release, requests = 0;
  const held = new Promise(resolve => { release = resolve; });
  const task = savedProject.libraryBadgeRead = startHiddenLibraryBadgeRead(savedProject, params, () => {
    requests++;
    return held;
  });
  const mount = receipt => row2Region.mount({ savedProject: receipt, document, compact, frame,
    edits: { state: () => ({ restoreLocked }) }, params, requireSlot: () => host, defer: fn => cleanup.push(fn) });
  const dispose = () => { for (const fn of cleanup.splice(0).reverse()) fn(); };
  assert.equal(mount(savedProject), undefined, "mount is synchronous while count is held");
  const oldRoot = host.children[0];
  assert.equal(marker(oldRoot, "data-fpcount"), undefined);
  assert.equal(task.pending, true);
  dispose();
  const receipt = { ...savedProject };
  assert.equal(mount(receipt), undefined, "script remount cannot await count");
  assert.equal(requests, 1);
  assert.equal(fetches.length, 0);
  const root = host.children[0];
  const focused = marker(root, "data-foot-btn");
  document.activeElement = focused;
  assert.equal(marker(root, "data-fpcount"), undefined);
  release(Response.json({ quotes: 0, clips: 0 }));
  await task.settled;
  assert.equal(host.children[0], root, "late badge must not replace row");
  assert.equal(marker(root, "data-foot-btn"), focused, "focused tab identity retained");
  assert.equal(document.activeElement, focused);
  assert.equal(marker(oldRoot, "data-fpcount"), undefined, "disposed row is never updated");
  assert.equal(marker(root, "data-foot-btn").attrs["aria-label"], "Library, empty. Opens the library panel.");
  assert.equal(content(marker(root, "data-fpcount")), "0");
  assert.ok(marker(root, "data-undo"), "the row's Undo control remains mounted");
  // DF-56: a Producer's Sort rows is wired, not marked unwired.
  assert.equal(marker(root, "data-otosort").attrs["data-z56-sort"], "");
  assert.equal(marker(root, "data-otosort").attrs["data-z11-unwired"], undefined);
  const history = marker(root, "data-r32hist-btn");
  const clickHistory = () => { for (const fn of clickListeners) fn({ target: {
    closest: selector => selector === "button[data-r32hist-btn]" ? history : null,
  } }); };
  clickHistory();
  assert.deepEqual(destinations, ["http://127.0.0.1:4000/next/?project=00000000-0000-4000-8000-000000000005&panel=stash&float=history#row"]);
  clickHistory();
  assert.equal(destinations.length, 1, "already open History does not navigate");
  view.location.href = destinations[0].replace("&float=history", "");
  restoreLocked = true;
  clickHistory();
  assert.equal(destinations.length, 1, "an unresolved restore cannot navigate");
  restoreLocked = false;
  clickHistory();
  assert.deepEqual(destinations, [destinations[0], destinations[0]], "closing the float allows reopening");
  receipt.commentPanelView = { groups: [{ key: "active", count: 1, items: [] }] };
  frame.dispatchEvent(new Event("vera-comments-changed"));
  assert.match(marker(host.children[0], "data-cmt-view-btn").attrs["aria-label"], /1 active/);
  assert.equal(content(marker(host.children[0], "data-fpcount")), "0");
  assert.equal(fakeDocument.focusedNode, marker(host.children[0], "data-foot-btn"),
    "a late Comments count redraws the row and returns focus to the same control");
  compact.matches = true;
  compact.dispatchEvent(new Event("change"));
  assert.equal(content(marker(host.children[0], "data-fpcount")), "0", "resize retains settled count");
  dispose();
  assert.equal(mount({ ...receipt }), undefined, "settled count is available on first paint of a new owner");
  assert.equal(content(marker(host.children[0], "data-fpcount")), "0");
  assert.equal(requests, 1);
  const resized = host.children[0];
  task.cancel();
  assert.equal(host.children[0], resized, "invalidation changes only the badge");
  assert.equal(marker(resized, "data-fpcount"), undefined);
  assert.match(marker(resized, "data-foot-btn").attrs["aria-label"], /count unavailable/);
  dispose();
  frame.dispatchEvent(new Event("vera-comments-changed"));
  assert.equal(host.children.length, 0);
  assert.equal(clickListeners.size, 0);
});

test("Z11 Viewer capture enrolls only its exact state and verifies real account receipts", async () => {
  const { needsViewer, withViewerSession } = await import("./measure-seed.mjs");
  const { resolveState, withMeasurementState } = await import("./measure-region.mjs");
  const { stateHook } = await import("./z11-row2.measure-state.mjs");
  const { VIEWPORTS } = await import("../visual-fidelity.mjs");
  const id = "s03.dfz-z11-header-row2.role-viewer";
  const selector = '[data-df-lift="z11-row2-role-viewer"]';
  const region = { id, state: "s03.role-viewer", design: { selector: "[data-topline2]" },
    app: { state: "next-project", selector } };
  assert.equal(needsViewer(region), true);
  for (const wrong of [
    { ...region, id: "s03.header-row2.role-viewer" },
    { ...region, id: "s03.dfz-z11-header-row2.other.role-viewer" },
    { ...region, id: "s03.dfz-z11-header-row2.role-producer" },
    { ...region, state: "s03.default" },
    { ...region, state: undefined },
  ]) assert.equal(needsViewer(wrong), false);
  assert.equal(needsViewer({ ...region, id: "s03.dfz-z35-return.role-viewer" }), true);
  assert.equal(needsViewer({ ...region, id: "s03.dfz-z21-prose.role-viewer" }), true);
  for (const role of [undefined, "producer", "editor"]) assert.equal(resolveState(region, [stateHook], { role }), null);
  for (const wrong of [
    { ...region, state: "s03.default" },
    { ...region, app: { ...region.app, selector: "#wrong" } },
    { ...region, app: { ...region.app, state: "new-project" } },
    { ...region, design: { selector: "#wrong" } },
  ]) assert.equal(resolveState(wrong, [stateHook], { role: "viewer" }), null);

  const origin = "http://127.0.0.1:41234", projectId = "fixture-project";
  const viewer = { origin: "http://127.0.0.1:41235", actorId: "fixture-viewer", storageState: { cookies: [] } };
  const head = { revision: 119 };
  const fixture = { origin, projectId, saved: head, viewer };
  const good = { project: { projectId }, head, headerContext: { mode: "account", role: "viewer" } };
  let receipt = good, closed = 0, opened = 0;
  const browser = { newContext: async ({ storageState }) => {
    assert.equal(storageState, viewer.storageState);
    opened++;
    return { close: async () => closed++, newPage: async () => ({
      goto: async url => assert.equal(url, viewer.origin + "/next/?project=" + projectId),
      locator: () => ({ waitFor: async () => {}, getAttribute: async key => key === "data-project-id" ? projectId : "119" }),
      evaluate: async () => receipt,
      close: async () => closed++,
    }) };
  } };
  const never = () => assert.fail("must not reach Viewer capture");
  for (const invalid of [undefined, { ...viewer, origin }, { ...viewer, storageState: undefined }, { ...viewer, actorId: undefined }]) {
    await assert.rejects(withViewerSession(browser, { ...fixture, viewer: invalid }, never), /separate seeded Viewer/);
  }
  assert.equal(opened, 0);
  for (const wrong of [
    { ...good, headerContext: { mode: "local", role: "viewer" } },
    { ...good, headerContext: { mode: "account", role: "producer" } },
    { ...good, head: { revision: 120 } },
    { ...good, project: { projectId: "wrong" } },
  ]) {
    receipt = wrong;
    await assert.rejects(withViewerSession(browser, fixture, never));
  }
  assert.equal(closed, 8);
  receipt = good;
  await withViewerSession(browser, fixture, async session => {
    assert.equal(session.origin, viewer.origin);
    const plan = resolveState(region, [stateHook], session);
    assert.deepEqual(plan.query, {});
    for (const viewport of Object.keys(VIEWPORTS)) {
      const valid = { mode: "account", role: "viewer", template: "z11-row2-role-viewer", variant: viewport,
        size: VIEWPORTS[viewport], panel: null, panelCount: 1, libraryPressed: "true" };
      const measure = async (after = {}, before = {}) => {
        let state = { ...valid, ...before };
        const page = {
          evaluate: async () => ({ mode: state.mode, role: state.role }),
          viewportSize: () => state.size,
          url: () => viewer.origin + "/next/?project=" + projectId + (state.panel ? "&panel=" + state.panel : ""),
          locator(target) {
            if (target === "#next-side-panel > [data-fpanel]") return { count: async () => state.panelCount };
            assert.equal(target, selector);
            return { count: async () => 1,
              getAttribute: async key => key === "data-df-lift" ? state.template : state.variant,
              locator(marker) {
                assert.ok(["[data-foot-btn]", "[data-stash-btn]", "[data-cmt-view-btn]"].includes(marker));
                return { count: async () => 1,
                  getAttribute: async () => marker === "[data-foot-btn]" ? state.libraryPressed : "false" };
              },
            };
          },
        };
        return withMeasurementState(plan, { page, viewport }, () => {
          state = { ...valid, ...after };
          return "captured";
        });
      };
      assert.equal(await measure(), "captured");
      for (const wrong of [{ role: "producer" }, { mode: "local" }, { template: "z11-row2-role-producer" },
        { variant: "wrong" }, { size: { width: 1, height: 1 } }, { panel: "stash" }, { panelCount: 0 },
        { libraryPressed: "false" }]) {
        await assert.rejects(measure(wrong), /wrong seeded state/);
        await assert.rejects(measure({}, wrong), /wrong seeded state/);
      }
    }
  });
  assert.equal(closed, 10);
});


test("DF-65 project-bearing root preserves project identity across existing panel links", () => {
  const id = "c7120289-0914-5a17-a07c-00c5e7ce3dff";
  const root = "http://synthetic/?project=" + id.toUpperCase();
  assert.equal(addressParams(root).get("project"), id);
  const comments = tabAddress(root, "comments");
  assert.equal(new URL(comments).pathname, "/");
  assert.equal(addressParams(comments).get("project"), id);
  assert.equal(addressParams(comments).get("panel"), "comments");
  assert.equal(addressParams("http://synthetic/next/?project=" + id).get("project"), id);
  assert.equal(addressParams("http://synthetic/p/" + id + "/authoring?project=other").get("project"), id);
  assert.equal(addressParams("http://synthetic/?open=" + id).has("project"), false);
});
