/* global setImmediate */
import assert from "node:assert/strict";
import { test } from "node:test";
import { headerModel, headerLabels } from "../../packages/project-service-host/browser/next/z10-header-model.js";
import { renderHeader, mountHeader, headerState, headerTemplate, headerStyleStates, headerRowTips, refreshHeader, releaseHeader, headerSaveStatus } from "../../packages/project-service-host/browser/next/z10-header.js";
import { mountSection } from "../../packages/project-service-host/browser/next/project-settings-sections.js";
import { builder } from "../../packages/project-service-host/browser/next/settings-dom.js";

const title = "Saved title <not markup>";
const receipt = (headerContext) => ({ project: { title }, headerContext });
const producer = headerModel(receipt({ mode: "local", role: "producer", memberCount: 7 }));
const fakeDocument = {
  body: {}, activeElement: null,
  createElement(tag) { return this.createElementNS(null, tag); },
  createTextNode: (text) => ({ text }),
  createElementNS(namespace, tag) {
    return {
      namespace, tag, tagName: tag.toUpperCase(), ownerDocument: fakeDocument, attrs: {}, children: [], style: {},
      setAttribute(key, value) { this.attrs[key] = value; },
      getAttribute(key) { return this.attrs[key] ?? null; },
      hasAttribute(key) { return Object.hasOwn(this.attrs, key); },
      removeAttribute(key) { delete this.attrs[key]; },
      get parentNode() { return this.parent ?? null; },
      append(...values) {
        for (const value of values) {
          if (value.parent) value.remove();
          value.parent = this; this.children.push(value);
        }
      },
      insertBefore(value, before) {
        if (value.parent) value.remove();
        value.parent = this;
        this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, value);
      },
      replaceChildren(...values) { for (const child of [...this.children]) child.remove?.(); this.children = []; this.append(...values); },
      get textContent() { return textOf(this); },
      set textContent(value) { this.children = []; this.append(fakeDocument.createTextNode(value)); },
      matches(selector) { return selector.startsWith("[") && this.hasAttribute(selector.slice(1, -1)); },
      contains(node) { return descendants(this).includes(node); },
      focus() { fakeDocument.activeElement = this; },
      remove() {
        if (!this.parent) return;
        if (this.contains(fakeDocument.activeElement)) fakeDocument.activeElement = fakeDocument.body;
        this.parent.children = this.parent.children.filter(node => node !== this);
        this.parent = null;
      },
      querySelectorAll(selector) {
        return descendants(this).slice(1).filter(node => selector.split(",").some(part => {
          part = part.trim();
          const valued = /^\[([\w-]+)="([^"]*)"\]$/u.exec(part);
          if (valued) return node.getAttribute?.(valued[1]) === valued[2];
          if (part.startsWith("[")) return node.hasAttribute?.(part.slice(1, -1));
          const not = /^(\w+):not\(\[([\w-]+)\]\)$/u.exec(part);
          if (not) return node.tag === not[1] && !node.hasAttribute(not[2]);
          return node.tag === part;
        }));
      },
      querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
      listeners: new Map(),
      addEventListener(name, handler) { this.listeners.set(name, handler); },
      removeEventListener(name, handler) { if (this.listeners.get(name) === handler) this.listeners.delete(name); },
    };
  },
  addEventListener() {},
  removeEventListener() {},
};
function descendants(node) {
  return [node, ...(node.children ?? []).flatMap(descendants)];
}
const find = (root, attr) => descendants(root).find((node) => node.attrs?.[attr] !== undefined);
const textOf = (node) => descendants(node).map((item) => item.text ?? "").join("");

test("Members describes Editors using the shared Research wording", async () => {
  const body = fakeDocument.createElement("div");
  const release = mountSection("members", {
    h: builder(fakeDocument), add: node => { body.append(node); return node; },
    settings: { members: async () => [{ role: "editor", actorId: "editor", displayName: "Edda" }] },
    readOnly: false, actorId: "owner",
  });
  try {
    await Promise.resolve();
    const group = descendants(body).find(node => node.className === "ps-group-head" && textOf(node.children[0]) === "Editors · 1");
    assert.ok(group);
    assert.equal(textOf(group.children[1]), "Research and write the script. Can’t change shared settings or manage members.");
    const role = descendants(body).find(node => node.getAttribute?.("aria-label") === "Role for Edda");
    assert.ok(role);
    assert.equal(textOf(role), "Editor");
    assert.equal(role.hasAttribute("disabled"), true);
    assert.equal(role.hasAttribute("data-ps-na"), false);
    assert.equal(role.hasAttribute("data-unavailable-control"), false);
  } finally { release(); }
});

test("Z10 saved receipt never infers roles, presence or roster permission", () => {
  assert.equal(producer.title, title);
  assert.equal(producer.memberCount, 7);
  for (const role of ["editor", "viewer", "researcher", null, "invented"]) {
    const model = headerModel(receipt({ mode: "account", role, memberCount: 7 }));
    assert.equal(model.memberCount, null);
    if (!["editor", "viewer", "researcher"].includes(role)) {
      assert.equal(model.role, null);
      assert.equal(headerLabels(model).role, "Read only");
    }
  }
  for (const [role, label] of [["producer", "Producer"], ["editor", "Editor"], ["researcher", "Researcher · read only"], ["viewer", "Viewer · read only"]]) {
    const model = headerModel(receipt({ mode: "account", role }));
    assert.equal(model.role, role);
    assert.equal(headerLabels(model).role, label);
    assert.equal(model.saveStatus, ["producer", "editor"].includes(role) ? "Saved" : "");
    assert.equal(headerState(model), "authoring-" + role);
  }
  assert.equal(headerModel(receipt(undefined)).role, null);
  assert.equal(headerModel(receipt({ role: "producer", memberCount: -1 })).memberCount, null);
  assert.equal(producer.saveStatus, "Saved");
  assert.equal(producer.presence, null);
  assert.equal(headerLabels({ ...producer, role: "researcher" }).role, "Researcher · read only");
  assert.equal(headerStyleStates(receipt({ role: "producer" }))[0], headerTemplate(headerState(producer)));
});

test("Z10 r3 templates bind saved text, four roles and explicit synthetic states at both sizes", () => {
  const base = headerModel(receipt({ mode: "account", role: "editor" }));
  const cases = [
    ["authoring-editor", base],
    ["authoring-producer", producer],
    ["authoring-viewer", { ...base, role: "viewer", saveStatus: "" }],
    ["authoring-researcher", headerModel(receipt({ mode: "account", role: "researcher" }))],
    ["signin-unavailable-in-app", { ...base, saveStatus: "Offline · changes kept here" }],
    ["signin-reconnect-checking", { ...base, saveStatus: "Checking before saving" }],
    ["authoring-long-name", { ...base, title: title.repeat(12) }],
    ["other-demoted", { ...base, role: "viewer", saveStatus: "" }],
    ["authoring-producer", { ...producer, presence: { label: "Synthetic participant activity", initials: "SP" } }],
  ];
  for (const [state, model] of cases) {
    for (const viewport of ["1280x800", "1024x768"]) {
      const root = renderHeader(fakeDocument, viewport, model, state);
      assert.equal(root.attrs["data-df-lift"], "z10-header-" + state);
      assert.equal(root.attrs["data-df-variant"], viewport);
      const heading = find(root, "data-toptitle");
      assert.equal(heading.tag, "h1");
      assert.equal(textOf(heading), model.title);
      assert.equal(heading.attrs.title, model.title);
      assert.equal(textOf(find(root, "data-chip")), headerLabels(model).role);
      assert.equal(find(root, "data-chip").attrs["aria-label"], headerLabels(model).roleLabel);
      assert.equal(textOf(find(root, "data-sync")), model.saveStatus);
      const presence = find(root, "data-pres");
      assert.equal(Boolean(presence), Boolean(model.presence));
      if (model.presence) {
        assert.equal(presence.attrs["aria-label"], model.presence.label);
        assert.equal(textOf(presence), model.presence.initials + (viewport === "1280x800" ? model.presence.label : ""));
      }
      const links = root.querySelectorAll("a");
      assert.equal(links.length, 3);
      assert.equal(find(root, "data-vera-home").attrs["aria-label"], "VERA home");
      const logo = find(root, "data-vera-home").children[0];
      assert.equal(logo.tag, "svg");
      assert.deepEqual(logo.children.map(side => [side.attrs.fill, side.attrs.d]),
        [["#c49b50", "M4 8H15L27 40H16Z"], ["#76a5dc", "M33 8H44L32 40H29.5L25.25 28.67Z"]]);
      const research = links.find(node => node.attrs["data-mode"] === "research");
      const authoring = links.find(node => node.attrs["data-mode"] === "authoring");
      assert.equal(textOf(research), "Research");
      assert.equal(textOf(authoring), "Authoring");
      assert.equal(authoring.attrs["aria-current"], "page");
      assert.notEqual(research.attrs["aria-current"], "page");
      assert.equal(find(root, "data-gear").attrs["aria-label"], "Project settings");
      assert.equal(textOf(find(root, "data-gear")), "⚙");
      assert.equal(find(root, "data-gear").attrs.title, "Project settings");
      const account = find(root, "data-acct-btn");
      assert.equal(account.attrs["aria-label"], model.account);
      assert.equal(account.attrs.title, model.account);
      assert.equal(textOf(account), model.accountInitials + (viewport === "1280x800" ? model.account : "") + "▾");
      assert.ok(find(root, "data-vs-btn"));
      // r3: Report a problem, icon only, directly left of the gear, and live.
      const report = find(root, "data-report");
      assert.equal(report.tag, "button");
      assert.equal(report.attrs["aria-label"], "Report a problem");
      assert.equal(report.attrs["aria-haspopup"], "dialog");
      assert.equal(report.attrs["aria-expanded"], "false");
      assert.equal(report.attrs["aria-disabled"], undefined);
      assert.equal(textOf(report), "");
      assert.equal(report.children[0].tag, "svg");
      assert.equal(report.parent.attrs["data-popwrap"], "report");
      const wraps = root.children.filter(node => node.attrs?.["data-popwrap"]).map(node => node.attrs["data-popwrap"]);
      assert.deepEqual(wraps, ["report", "settings", "vs", "acct"]);
      assert.doesNotMatch(textOf(root), /Alex Rivera|Jonah edited|Harbor Lights Explainer|4 members|Timeline project|Script to Timeline|Members/);
      for (const control of root.querySelectorAll("a,button")) {
        if (control === report) continue;
        assert.equal(control.attrs["aria-disabled"], "true");
        assert.equal(control.attrs["aria-controls"], undefined);
        assert.equal(control.attrs["aria-describedby"], undefined);
        assert.equal(control.attrs.onclick, undefined);
        assert.equal(control.attrs.href, undefined);
        if (control.tag === "button") assert.equal(control.attrs.type, "button");
        else {
          assert.equal(control.attrs.role, "link");
          assert.equal(control.attrs.tabindex, "0");
        }
      }
      for (const attr of ["data-r35suite-btn", "data-r35proj-btn", "data-r32chip"]) assert.equal(find(root, attr), undefined);
    }
  }
  assert.throws(() => renderHeader(fakeDocument, "1280x800", { ...base, presence: { label: "Synthetic participant" } }), /Missing/);
  assert.throws(() => renderHeader(fakeDocument, "1280x800", base, "not-a-state"), /Unknown/);
  assert.throws(() => renderHeader(fakeDocument, "1280x800", { ...base, title: undefined }), /Missing text.attribute binding/);
  const unknown = headerModel(receipt({ role: "invented", memberCount: 7 }));
  assert.equal(textOf(find(renderHeader(fakeDocument, "1280x800", unknown), "data-chip")), "Read only");
});

test("Z10 explicit Sync failed presentation has failed tone without retry authority at both sizes", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    for (const [template, role] of [["authoring-long-name", "editor"], ["authoring-researcher", "researcher"]]) {
      const model = { ...producer, role, saveStatus: "Sync failed" };
      const row = renderHeader(fakeDocument, viewport, model, template);
      const status = find(row, "data-sync");
      assert.equal(status.parentNode.getAttribute("data-save-tone"), "failed", viewport + " " + template);
      assert.equal(find(row, "data-sync-retry"), undefined);
      const healthy = renderHeader(fakeDocument, viewport, { ...model, saveStatus: "Saved" }, template);
      assert.notEqual(find(healthy, "data-sync").parentNode.getAttribute("data-save-tone"), "failed");
    }
  }
});

test("Z10 mount switches only its own row on viewport change and releases the listener", () => {
  const host = { ownerDocument: fakeDocument, replaceChildren(...children) { this.children = children; },
    querySelector(selector) { return this.children[0].querySelector(selector); } };
  let listener;
  const media = {
    matches: false,
    addEventListener(name, fn) { assert.equal(name, "change"); listener = fn; },
    removeEventListener(name, fn) { assert.equal(name, "change"); assert.equal(fn, listener); listener = undefined; },
  };
  const cleanup = mountHeader(host, receipt({ mode: "local", role: "producer", memberCount: 7 }), media);
  assert.equal(host.children[0].attrs["data-df-variant"], "1280x800");
  assert.equal(host.children[0].attrs["data-df-lift"], "z10-header-authoring-producer");
  media.matches = true; listener();
  assert.equal(host.children[0].attrs["data-df-variant"], "1024x768");
  assert.doesNotMatch(textOf(host.children[0]), /7 members/);
  cleanup();
  assert.deepEqual(host.children, []);
  assert.equal(listener, undefined);
});

test("Z10 viewport redraw reads the current shared role receipt", () => {
  const host = { ownerDocument: fakeDocument, replaceChildren(...children) { this.children = children; },
    querySelector(selector) { return this.children[0].querySelector(selector); } };
  let listener;
  const media = { matches: false, addEventListener(_name, fn) { listener = fn; }, removeEventListener() {} };
  const saved = receipt({ mode: "account", role: "editor" });
  const cleanup = mountHeader(host, saved, media);
  try {
    assert.equal(find(host.children[0], "data-chip").getAttribute("aria-label"), "Your role: Editor");
    saved.headerContext.role = "viewer";
    refreshHeader(host);
    assert.equal(find(host.children[0], "data-chip").getAttribute("aria-label"), "Your role: Viewer, read only");
    media.matches = true; listener();
    assert.equal(find(host.children[0], "data-chip").getAttribute("aria-label"), "Your role: Viewer, read only");
    assert.equal(host.children[0].attrs["data-df-lift"], "z10-header-authoring-viewer");
    assert.equal(textOf(find(host.children[0], "data-sync")), "");
  } finally { cleanup(); }
});

const failedCapture = {
  label: "Sync failed", tone: "failed", color: "rgb(224, 122, 122)",
  retryCount: 1, retryLabel: "Try again", retryDisabled: "true", retryVisible: true, retryOrder: true,
};

test("Z10 exact long-sync-failed verification rejects missing, healthy, active or misplaced retry state", async () => {
  const { stateHook } = await import("./z10-header.measure-state.mjs");
  const selector = "#next-z10-header [data-topline1]";
  const region = { id: "s03.dfz-z10.header-row1.long-sync-failed", state: "tl1104.authoring-long-sync-failed",
    design: { selector: "[data-topline1]" }, app: { selector } };
  for (const viewport of ["1280x800", "1024x768"]) {
    const pageFor = snapshot => ({ locator: () => ({
      count: async () => 1,
      getAttribute: async name => name === "data-df-lift" ? "z10-header-authoring-long-name" : viewport,
      evaluate: async () => snapshot,
    }) });
    const verify = stateHook.plan(region).verify;
    await verify({ page: pageFor(failedCapture), viewport });
    for (const patch of [{ label: "Saved" }, { tone: null }, { color: "rgb(111, 191, 138)" },
      { retryCount: 0 }, { retryCount: 2 }, { retryLabel: "Retry" }, { retryDisabled: null },
      { retryVisible: false }, { retryOrder: false }]) {
      await assert.rejects(verify({ page: pageFor({ ...failedCapture, ...patch }), viewport }), /wrong seeded state/);
    }
  }
});

test("Z10 measurement maps exact registered r3 states, not legacy or arbitrary variants", async () => {
  const { headerFixtureFor, headerFixtureKeys, headerRoleAccount, setupHeader, restoreHeader, stateHook } =
    await import("./z10-header.measure-state.mjs");
  const { loadFidelityInputs } = await import("../visual-fidelity.mjs");
  const prefix = "s03.dfz-z10.header-row1.";
  const expected = {
    default: "authoring-editor", "role-producer": "authoring-producer",
    "role-viewer": "authoring-viewer", "sync-offline": "signin-unavailable-in-app",
    "sync-hold": "signin-reconnect-checking", "presence-jonah": "authoring-producer",
    "long-title": "authoring-long-name", "made-viewer": "other-demoted",
    "role-researcher": "authoring-researcher", "long-sync-failed": "authoring-long-name",
    "researcher-long-sync": "authoring-researcher", "authoring-gated": "authoring-not-available",
  };
  const regions = (await loadFidelityInputs()).regions.regions.filter(r => r.id.startsWith(prefix));
  assert.equal(regions.length, Object.keys(expected).length);
  assert.deepEqual(headerFixtureKeys, Object.keys(expected));
  for (const r of regions) {
    const fixture = r.id.slice(prefix.length), template = expected[fixture];
    assert.ok(template);
    assert.equal(r.state, "tl1104." + ({ "long-sync-failed": "authoring-long-sync-failed", "researcher-long-sync": "authoring-researcher-long-sync" }[fixture] ?? template));
    assert.deepEqual(headerFixtureFor(r), { fixture, template, live: fixture === "role-producer" });
    assert.ok(stateHook.matches(r));
    const role = headerRoleAccount(r);
    if (fixture === "made-viewer") {
      assert.equal(stateHook.plan(r, { role: "viewer" }), null);
      continue;
    }
    if (role) {
      assert.equal(role, { default: "editor", "role-researcher": "researcher", "role-viewer": "viewer" }[fixture]);
      assert.equal(stateHook.plan(r), null);
      for (const wrong of ["producer", "editor", "researcher", "viewer"].filter(value => value !== role)) {
        assert.equal(stateHook.plan(r, { role: wrong }), null);
      }
      const plan = stateHook.plan(r, { role });
      assert.deepEqual(plan.query, {});
      assert.equal(plan.setup, undefined);
      assert.equal(plan.restore, undefined);
      assert.equal(plan.label, "live seeded " + role + " account");
      for (const viewport of ["1280x800", "1024x768"]) {
        const page = { evaluate: async () => ({ mode: "account", role }), locator: selector => {
          assert.equal(selector, r.app.selector);
          return { count: async () => 1, getAttribute: async name => name === "data-df-lift" ? "z10-header-" + template : viewport };
        } };
        await plan.verify({ page, viewport });
        await assert.rejects(plan.verify({ page: { ...page, evaluate: async () => ({ mode: "local", role }) }, viewport }), /wrong seeded state/);
        await assert.rejects(plan.verify({ page: { ...page, evaluate: async () => ({ mode: "account", role: "producer" }) }, viewport }), /wrong seeded state/);
      }
      for (const invalid of [{ ...r, authority: "s03-r36" }, { ...r, state: "tl1104.unsupported" },
        { ...r, app: { ...r.app, selector: "#other" } }, { ...r, reference: { ...r.reference, entry: "other" } }]) {
        assert.equal(headerRoleAccount(invalid), null);
        assert.equal(stateHook.plan(invalid, { role }), null);
      }
      continue;
    }
    const plan = stateHook.plan(r);
    assert.deepEqual(plan.query, {});
    assert.equal(plan.restore, restoreHeader);
    assert.equal(plan.label, fixture === "role-producer" ? "live seeded producer" : "synthetic state on saved seed");
    for (const viewport of ["1280x800", "1024x768"]) {
      const calls = [];
      const page = { evaluate: async (_fn, args) => calls.push(args), locator: selector => {
        assert.equal(selector, r.app.selector);
        return { count: async () => 1, getAttribute: async name => name === "data-df-lift" ? "z10-header-" + template : viewport,
          evaluate: async () => failedCapture };
      } };
      await plan.setup({ page, viewport });
      const setupCalls = [{ viewport, state: fixture, template }];
      if (fixture === "long-sync-failed" || fixture === "researcher-long-sync") {
        setupCalls.push({ viewport, save: "failed", retry: fixture === "long-sync-failed" });
      }
      assert.deepEqual(calls, setupCalls);
      await plan.verify({ page, viewport });
      await assert.rejects(plan.verify({ page, viewport: viewport === "1280x800" ? "1024x768" : "1280x800" }), /wrong seeded state/);
      await plan.restore({ page, viewport });
      assert.equal(calls.at(-1), viewport);
    }
    for (const invalid of [{ ...r, id: prefix + "unsupported" }, { ...r, id: "unrelated." + fixture },
      { ...r, state: "s03." + fixture }, { ...r, state: "tl1104.unsupported" },
      { ...r, state: "tl1104." + (template === "authoring-editor" ? "authoring-viewer" : "authoring-editor") }]) {
      assert.equal(headerFixtureFor(invalid), null);
      assert.equal(stateHook.plan(invalid), null);
    }
  }
  for (const state of ["authoring-producer", "constructor", "__proto__", "unsupported"]) {
    await assert.rejects(setupHeader({ state, page: { evaluate: () => assert.fail("invalid fixture reached browser") } }), /unsupported header state/);
  }
});

test("live Z10 mount enables the gear and account and reattaches it without another subscription", () => {
  const host = { ownerDocument: fakeDocument, replaceChildren(...children) { this.children = children; },
    querySelector(selector) { return this.children[0].querySelector(selector); } };
  let resize;
  const media = { matches: false, addEventListener(_name, fn) { resize = fn; }, removeEventListener() {} };
  let subscribed = 0;
  const settings = { subscribe(listener) {
    subscribed++; listener({ open: false }); return () => { subscribed--; };
  } };
  const cleanup = mountHeader(host, receipt({ mode: "local", role: "producer" }), media, settings);
  const check = () => {
    const gear = find(host.children[0], "data-gear");
    assert.equal(gear.attrs["aria-disabled"], undefined);
    assert.equal(gear.attrs["aria-expanded"], "false");
    assert.equal(gear.attrs["aria-controls"], "highlight-appearance-dialog");
    for (const node of host.children[0].querySelectorAll("a,button")) {
      if (node === gear || node.hasAttribute("data-report") || node.hasAttribute("data-acct-btn")) continue;
      assert.equal(node.attrs["aria-disabled"], "true");
    }
    assert.equal(find(host.children[0], "data-acct-btn").attrs["aria-disabled"], undefined);
    assert.equal(subscribed, 1);
  };
  check(); media.matches = true; resize(); check();
  cleanup(); assert.equal(subscribed, 0);
});

test("live row tooltip listeners detach and reattach after a synthetic header replacement", () => {
  const host = { ownerDocument: fakeDocument, replaceChildren(...children) { this.children = children; },
    querySelector(selector) { return this.children[0].querySelector(selector); } };
  const media = { matches: false, addEventListener() {}, removeEventListener() {} };
  const saved = receipt({ mode: "local", role: "producer" });
  const cleanup = mountHeader(host, saved, media);
  const original = host.children[0];
  const tips = headerRowTips(host);
  assert.ok(original.listeners.has("mouseover"));
  tips.detach();
  assert.equal(original.listeners.has("mouseover"), false);
  const replacement = renderHeader(fakeDocument, "1280x800", headerModel(saved));
  host.replaceChildren(replacement);
  tips.attach(replacement, "1280x800");
  assert.ok(replacement.listeners.has("mouseover"));
  cleanup();
  assert.equal(replacement.listeners.has("mouseover"), false);
});

test("the open Project settings panel and focused control survive resize and script remount", () => {
  const host = { ownerDocument: fakeDocument, replaceChildren(...children) { this.children = children; },
    querySelector(selector) { return this.children[0].querySelector(selector); } };
  let resize;
  const media = { matches: false, addEventListener(_name, fn) { resize = fn; }, removeEventListener() {} };
  const saved = receipt({ mode: "local", role: "producer" });
  const name = { phase: "ready", writable: true, draft: "Saved name", intended: null,
    current: { value: "Saved name", stored: "Saved name" }, message: "" };
  const title = { state: () => name, subscribe(listener) { listener(name); return () => {}; }, open() {}, close() {} };
  const view = { open: true, section: "general", sub: null };
  const settings = { writable: true, title, hasUnsavedName: () => false, view: () => view,
    subscribe(listener) { listener(view); return () => {}; } };
  const panel = () => host.querySelector("section");
  let cleanup = mountHeader(host, saved, media, settings);
  const original = panel();
  const input = original.querySelector("input");
  assert.equal(input.value, "Saved name");
  input.focus();
  media.matches = true; resize();
  assert.equal(panel(), original, "resize moves the existing panel");
  assert.equal(fakeDocument.activeElement, input, "resize restores exact focus");
  cleanup();
  assert.equal(fakeDocument.activeElement, fakeDocument.body);
  cleanup = mountHeader(host, saved, media, settings);
  assert.equal(panel(), original, "script remount moves the same panel");
  assert.equal(fakeDocument.activeElement, input, "script remount restores exact focus");
  // A deliberate focus move outside the dialog must not be stolen.
  const other = {};
  cleanup();
  fakeDocument.activeElement = other;
  cleanup = mountHeader(host, saved, media, settings);
  assert.equal(fakeDocument.activeElement, other);
  cleanup();
  fakeDocument.activeElement = null;
});

test("#2460: the Research switch is a real link at VERA's own address, stays one after a resize, and is inert anywhere else", () => {
  const projectId = "11111111-2222-4333-8444-555555555555";
  const saved = { ...receipt({ mode: "account", role: "viewer" }), project: { title, projectId } };
  let resize;
  const media = { matches: false, addEventListener: (_, handler) => { resize = handler; }, removeEventListener() {} };
  const hosted = href => {
    const document = Object.create(fakeDocument, { defaultView: { value: { location: new URL(href) } } });
    const host = { ownerDocument: document, replaceChildren(...children) { this.children = children; },
      querySelector(selector) { return this.children[0]?.querySelector(selector) ?? null; } };
    return { host, link: () => host.querySelector('[data-mode="research"]') };
  };
  const own = hosted(`https://vera.example/p/${projectId}/authoring?panel=stash`);
  const cleanup = mountHeader(own.host, saved, media);
  for (const compact of [false, true]) {
    media.matches = compact;
    resize();
    assert.equal(own.link().attrs.href, `https://vera.example/p/${projectId}/research`);
    assert.equal(own.link().attrs["aria-disabled"], undefined);
    assert.equal(own.link().attrs.tabindex, "0");
    assert.equal(typeof own.link().listeners.get("click"), "function");
  }
  cleanup();
  media.matches = false;
  for (const href of [`http://127.0.0.1:4173/next/?project=${projectId}`, `http://127.0.0.1:4173/?project=${projectId}`]) {
    const { host, link } = hosted(href);
    const done = mountHeader(host, saved, media);
    assert.equal(link().attrs.href, undefined);
    assert.equal(link().attrs["aria-disabled"], "true");
    assert.equal(link().listeners.get("click"), undefined);
    done();
  }
});

test("explicit gated presentation selects neither mode as drawn; live receipts cannot opt in", () => {
  const gated = { ...producer, authoringUnavailable: true };
  assert.equal(headerState(gated), "authoring-not-available");
  for (const viewport of ["1280x800", "1024x768"]) {
    const row = renderHeader(fakeDocument, viewport, gated);
    const research = row.querySelector('[data-mode="research"]');
    const authoring = row.querySelector('[data-mode="authoring"]');
    assert.notEqual(research.attrs["aria-current"], "page");
    assert.notEqual(authoring.attrs["aria-current"], "page");
    assert.equal(authoring.attrs["aria-disabled"], "true");
    assert.equal(authoring.attrs.href, undefined);
    assert.equal(authoring.attrs.tabindex, "0");
    assert.equal(authoring.attrs["data-authoring-unavailable"], "1");
  }
  assert.equal(headerState(headerModel({ ...receipt({ role: "producer", authoringUnavailable: true }), authoringUnavailable: true })), "authoring-producer");
});

test("account and gated tooltip measurement hooks accept only approved tuples", async () => {
  const { stateHook: account } = await import("./z10-account.measure-state.mjs");
  const { stateHook: tips } = await import("./z10-row1-tips.measure-state.mjs");
  const { loadFidelityInputs } = await import("../visual-fidelity.mjs");
  const regions = (await loadFidelityInputs()).regions.regions;
  for (const [id, hook] of [["s03.dfz-z10.account-menu.default", account],
    ["s03.dfz-z10.na-tip.authoring", tips]]) {
    const region = regions.find(r => r.id === id);
    assert.equal(region.status, "pending");
    assert.ok(hook.matches(region));
    assert.ok(hook.plan(region));
    assert.equal(hook.plan({ ...region, id: "unrelated" }), null);
    assert.equal(hook.plan({ ...region, state: "tl1104.unsupported" }), null);
  }
});


// Direct request-port regression, no browser or real session required.
test("account sign-out request rejects redirect and duplicate or stale completion", async () => {
  const { createAccountController } = await import("../../packages/project-service-host/browser/next/z10-account.js");
  const proof = { "X-VERA-Authoring": "1", "X-VERA-CSRF": "fake-csrf" };
  let saved = { ...receipt({ mode: "account", role: "viewer" }), requestHeaders: proof };
  const navigations = [], requests = [];
  const controller = createAccountController({ document: fakeDocument, receipt: () => saved,
    request: (path, options) => new Promise(resolve => requests.push({ path, options, resolve })),
    navigate: path => navigations.push(path) });
  const row = renderHeader(fakeDocument, "1280x800", headerModel(saved));
  const wrap = row.querySelector('[data-popwrap="acct"]');
  controller.attach(wrap, "1280x800");
  const click = wrap.listeners.get("click");
  const press = selector => click({ target: { closest: s => s === selector ? {} : null } });
  const trigger = "[data-acct-btn]", signout = "[data-acct-signout]";
  const settle = async (request, response) => { request.resolve(response); await new Promise(resolve => setImmediate(resolve)); };
  try {
    press(signout); assert.equal(requests.length, 0, "closed menu refuses activation");
    press(trigger);
    saved = { ...saved, requestHeaders: {} };
    press(signout); assert.equal(requests.length, 0, "receipt rechecked on activation");
    saved = { ...saved, requestHeaders: { ...proof, "X-Untrusted": "not forwarded" } };
    press(signout); press(signout);
    assert.equal(requests.length, 1, "single-flight even when events are dispatched");
    const { path, options } = requests[0];
    assert.equal(path, "/authoring/account/sign-out");
    assert.equal(options.method, "POST");
    assert.deepEqual(options.headers, proof);
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.cache, "no-store");
    assert.equal(options.redirect, "error");
    await settle(requests[0], { ok: true, redirected: true });
    assert.deepEqual(navigations, [], "even a successful redirected response must not navigate");
    assert.ok(wrap.querySelector("[data-acct-error]"));
    press(signout);
    await settle(requests[1], { ok: false, redirected: false });
    assert.deepEqual(navigations, [], "failed response must not navigate");
    press(signout);
    await settle(requests[2], { ok: true, redirected: false });
    assert.deepEqual(navigations, ["/"]);
    press(trigger); press(signout);
    assert.equal(requests.length, 3, "successful session cannot sign out twice");
  } finally { controller.dispose(); }
  const replacement = createAccountController({ document: fakeDocument, receipt: () => saved,
    request: (path, options) => new Promise(resolve => requests.push({ path, options, resolve })),
    navigate: path => navigations.push(path) });
  replacement.attach(wrap, "1280x800");
  const activate = wrap.listeners.get("click");
  activate({ target: { closest: s => s === trigger ? {} : null } });
  activate({ target: { closest: s => s === signout ? {} : null } });
  assert.equal(requests.length, 4);
  replacement.dispose();
  assert.equal(requests[3].options.signal.aborted, true);
  await settle(requests[3], { ok: true, redirected: false });
  assert.deepEqual(navigations, ["/"], "disposed mount ignores late successful response");
  fakeDocument.activeElement = null;
});

test("gated Authoring activation prevents only click Enter and Space", async () => {
  const { wireRowTips } = await import("../../packages/project-service-host/browser/next/z10-row1-tips.js");
  const row = renderHeader(fakeDocument, "1280x800", { ...producer, authoringUnavailable: true });
  const cleanup = wireRowTips({ document: fakeDocument, host: row, row, viewport: "1280x800" });
  try {
    for (const gated of [true, false]) for (const key of [undefined, "Enter", " ", "Tab"]) {
      let prevented = 0;
      const event = { key, target: { closest: selector => gated && selector === "[data-authoring-unavailable]" ? {} : null },
        preventDefault: () => prevented++ };
      row.listeners.get(key === undefined ? "click" : "keydown")(event);
      assert.equal(prevented, gated && key !== "Tab" ? 1 : 0);
    }
  } finally { cleanup(); }
});

test("live Z10 status updates in place, retries only the current writable failure and survives resize", async () => {
  const host = { ownerDocument: fakeDocument, replaceChildren(...children) { this.children = children; },
    querySelector(selector) { return this.children[0].querySelector(selector); } };
  let resize, subscriptions = 0, subscriber, calls = 0;
  let state = { save: "saved", writable: true };
  const media = { matches: false, addEventListener(_name, fn) { resize = fn; },
    removeEventListener() { resize = undefined; } };
  const update = (save, writable = true) => { state = { save, writable }; subscriber?.(state); };
  const edits = {
    state: () => state,
    subscribe(fn) { subscriptions++; subscriber = fn; return () => { subscriptions--; subscriber = undefined; }; },
    retrySave() { calls++; update("saving"); return Promise.resolve(); },
  };
  const cleanup = mountHeader(host, receipt({ mode: "local", role: "producer" }), media, undefined, undefined, edits);
  const row = host.children[0];
  const status = find(row, "data-sync");
  const retry = () => find(host.children[0], "data-sync-retry");
  const report = find(row, "data-report");
  report.focus();
  assert.equal(subscriptions, 1);
  assert.equal(textOf(status), "Saved");
  update("saving");
  assert.equal(textOf(status), "Saving…");
  assert.equal(retry(), undefined);
  update("failed");
  assert.equal(textOf(status), "Sync failed");
  assert.equal(status.attrs["role"], "status");
  assert.equal(host.children[0], row);
  assert.equal(fakeDocument.activeElement, report);
  assert.equal(find(row, "data-pres"), undefined);
  const failed = retry();
  assert.equal(failed.tag, "button");
  assert.equal(failed.attrs.type, "button");
  assert.equal(failed.attrs["aria-disabled"], undefined);
  assert.equal(textOf(failed), "Try again");
  const activate = failed.listeners.get("click");
  update("failed");
  assert.equal(retry(), failed, "unchanged notification does not replace the retry");
  failed.focus();
  await activate();
  await activate();
  assert.equal(calls, 1);
  assert.equal(retry(), undefined);
  assert.equal(textOf(status), "Saving…");
  assert.equal(fakeDocument.activeElement, status, "keyboard focus stays at the status while retrying");
  assert.equal(status.attrs.tabindex, "-1");
  update("failed");
  assert.equal(fakeDocument.activeElement, retry(), "failed retry returns focus to the new retry button");
  retry().focus();
  update("saving");
  report.focus();
  update("failed");
  assert.equal(fakeDocument.activeElement, report, "retry notifications do not steal focus elsewhere");
  media.matches = true; resize();
  assert.equal(subscriptions, 1);
  assert.equal(host.children[0].attrs["data-df-variant"], "1024x768");
  const compact = retry();
  assert.equal(compact.attrs["data-df-variant"], "1024x768");
  await activate();
  assert.equal(calls, 1, "detached button cannot retry");
  const compactActivate = compact.listeners.get("click");
  update("conflict");
  assert.equal(retry(), undefined);
  await compactActivate();
  update("uncertain");
  assert.equal(retry(), undefined);
  update("failed", false);
  assert.equal(retry(), undefined);
  assert.equal(calls, 1);
  update("failed");
  const live = headerSaveStatus(host);
  const beforeFixture = retry().listeners.get("click");
  live.detach();
  const synthetic = renderHeader(fakeDocument, "1024x768", { ...producer, saveStatus: "Sync failed" });
  host.replaceChildren(synthetic);
  update("saving"); update("failed");
  assert.equal(retry(), undefined, "fixture never acquires live behavior");
  await beforeFixture();
  assert.equal(calls, 1);
  const restored = renderHeader(fakeDocument, "1024x768", producer);
  host.replaceChildren(restored);
  live.attach(restored, "1024x768");
  assert.equal(subscriptions, 1);
  await retry().listeners.get("click")();
  assert.equal(calls, 2);
  update("saved");
  assert.equal(textOf(find(host.children[0], "data-sync")), "Saved");
  assert.equal(retry(), undefined);
  update("failed");
  const disposed = retry().listeners.get("click");
  cleanup(); releaseHeader(host);
  assert.equal(subscriptions, 0);
  assert.equal(resize, undefined);
  await disposed();
  assert.equal(calls, 2);
  fakeDocument.activeElement = null;
});

test("Z10 receipt-only and synthetic rows never expose a live retry", () => {
  const host = { ownerDocument: fakeDocument, replaceChildren(...children) { this.children = children; },
    querySelector(selector) { return this.children[0].querySelector(selector); } };
  const media = { matches: false, addEventListener() {}, removeEventListener() {} };
  const edits = { state: () => ({ save: "failed", writable: true }),
    subscribe: () => assert.fail("read-only/account mounts cannot subscribe"),
    retrySave: () => assert.fail("read-only/account mounts cannot retry") };
  for (const context of [{ mode: "account", role: "editor" }, { mode: "local", role: "viewer" }]) {
    const cleanup = mountHeader(host, receipt(context), media, undefined, undefined, edits);
    assert.equal(find(host.children[0], "data-sync-retry"), undefined);
    cleanup(); releaseHeader(host);
  }
  const synthetic = renderHeader(fakeDocument, "1280x800", { ...producer, saveStatus: "Sync failed" });
  assert.equal(find(synthetic, "data-sync-retry"), undefined);
});

test("Z10 retry rechecks authority at click time and coalesces an unresolved activation", async () => {
  const host = { ownerDocument: fakeDocument, replaceChildren(...children) { this.children = children; },
    querySelector(selector) { return this.children[0].querySelector(selector); } };
  const media = { matches: false, addEventListener() {}, removeEventListener() {} };
  let state = { save: "failed", writable: true }, calls = 0;
  const pending = Promise.withResolvers();
  const edits = { state: () => state, subscribe: () => () => {},
    retrySave() { calls++; return pending.promise; } };
  const cleanup = mountHeader(host, receipt({ mode: "local", role: "producer" }), media, undefined, undefined, edits);
  try {
    const activate = find(host.children[0], "data-sync-retry").listeners.get("click");
    // No notification has arrived: the visible control is stale.
    state = { save: "failed", writable: false };
    const stale = activate();
    assert.equal(calls, 0);
    await stale;
    state = { save: "failed", writable: true };
    const first = activate();
    const duplicate = activate();
    assert.equal(calls, 1);
    pending.resolve();
    await Promise.all([first, duplicate]);
  } finally {
    pending.resolve();
    cleanup();
    releaseHeader(host);
  }
});

test("DF-65 C9 overview regions use the production project entry and rebuilt selectors", async () => {
  const fidelity = await import("../visual-fidelity.mjs");
  const { discoverStateHooks, resolveState } = await import("./measure-region.mjs");
  const { headerRoleAccount } = await import("./z10-header.measure-state.mjs");
  const { requiredRoleAccount, requestedRoleAccounts } = await import("./measure-seed.mjs");
  const { regions } = await fidelity.loadFidelityInputs();
  const hooks = await discoverStateHooks();
  const find = id => regions.regions.find(region => region.id === id);
  const pairs = [
    ["s03.app-window", "s03.dfz-next-frame.default"],
    ["s03.header-row1.default", "s03.dfz-z10.header-row1.default"],
    ["s03.header-row2.default", "s03.dfz-z11-header-row2.default"],
    ["s03.script-page.default", "s03.dfz-page-scroller.default"],
  ];
  const app = { origin: "http://127.0.0.1:41234", projectId: "seed-project" };
  for (const [id, counterpart] of pairs) {
    const region = find(id);
    assert.equal(region.status, "pending", id);
    assert.equal(region.app.state, "next-project", id);
    assert.equal(region.app.entryPath, "/", id);
    assert.equal(region.app.selector, find(counterpart).app.selector, id);
    assert.deepEqual(region.viewports, ["1280x800", "1024x768"], id);
    const role = "editor";
    assert.equal(requiredRoleAccount(region), role, id);
    assert.equal(headerRoleAccount(region), role, id);
    assert.deepEqual(requestedRoleAccounts([region]), { viewer: false, editor: true, researcher: false });
    for (const wrong of [undefined, "producer", "viewer", "researcher"])
      assert.equal(resolveState(region, hooks, { role: wrong }), null, id);
    for (const invalid of [{ ...region, state: "s03.invalid" },
      { ...region, app: { ...region.app, selector: "#foreign" } }]) {
      assert.equal(requiredRoleAccount(invalid), null, id);
      assert.equal(resolveState(invalid, hooks, { role }), null, id);
    }
    const plan = resolveState(region, hooks, { role });
    assert.ok(plan, id);
    assert.equal(plan.setup, undefined, id);
    assert.equal(typeof plan.verify, "function", id);
    assert.equal(fidelity.nextProjectUrl(app, plan.query, region.app.entryPath),
      "http://127.0.0.1:41234/?project=seed-project", id);
    if (id !== "s03.header-row1.default") {
      for (const invalid of [
        { ...region, authority: "other" },
        { ...region, app: { ...region.app, entryPath: "/next/" } },
        { ...region, design: { selector: "#foreign" } },
      ]) {
        assert.equal(requiredRoleAccount(invalid), null, id);
        assert.equal(resolveState(invalid, hooks, { role }), null, id);
      }
      for (const viewport of region.viewports) {
        const size = fidelity.VIEWPORTS[viewport];
        const fakePage = ({ mode = "account", actualRole = "editor", pathname = "/",
          panel = "library", tab = "library", rowState = "default" } = {}) => ({
          evaluate: async () => ({ mode, role: actualRole }),
          url: () => app.origin + pathname + "?project=seed-project",
          viewportSize: () => size,
          locator: selector => {
            if (selector === "#next-side-panel > [data-fpanel]")
              return { count: async () => Number(panel === "library") };
            const header = selector === "#next-z10-header [data-topline1]";
            assert.ok(header || selector === "#next-z11-row2 > [data-topline2]");
            return {
              count: async () => 1,
              getAttribute: async name => name === "data-df-lift"
                ? (header ? "z10-header-authoring-editor" : "z11-row2-" + rowState) : viewport,
              locator: marker => ({
                count: async () => 1,
                getAttribute: async () => String(marker === {
                  library: "[data-foot-btn]", stash: "[data-stash-btn]", comments: "[data-cmt-view-btn]",
                }[tab]),
              }),
            };
          },
        });
        await plan.verify({ page: fakePage(), viewport });
        for (const wrong of [{ mode: "local" }, { actualRole: "producer" },
          { pathname: "/next/" }, { panel: "stash" }, { tab: "comments" },
          { rowState: "role-producer" }]) {
          await assert.rejects(plan.verify({ page: fakePage(wrong), viewport }), /wrong seeded state/);
        }
      }
    }
  }
  assert.equal(find("s03.app-window").routes[0].steps[0].app.selector, "button[data-r32hist-btn]");
  assert.equal(fidelity.nextProjectUrl(app), "http://127.0.0.1:41234/next/?project=seed-project");
  assert.throws(() => fidelity.nextProjectUrl(app, {}, "/classic"), /entry path/);
});
