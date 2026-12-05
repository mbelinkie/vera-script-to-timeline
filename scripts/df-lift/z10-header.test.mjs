import assert from "node:assert/strict";
import { test } from "node:test";
import { headerModel, headerLabels } from "../../packages/project-service-host/browser/next/z10-header-model.js";
import { renderHeader, mountHeader } from "../../packages/project-service-host/browser/next/z10-header.js";

const title = "Saved title <not markup>";
const receipt = (headerContext) => ({ project: { title }, headerContext });
const producer = headerModel(receipt({ mode: "local", role: "producer", memberCount: 7 }));
const fakeDocument = {
  createTextNode: (text) => ({ text }),
  createElementNS(namespace, tag) {
    return {
      namespace, tag, attrs: {}, children: [],
      setAttribute(key, value) { this.attrs[key] = value; },
      removeAttribute(key) { delete this.attrs[key]; },
      append(value) { this.children.push(value); },
      querySelectorAll(selector) { return descendants(this).filter((node) => node.tag === selector); },
    };
  },
};
function descendants(node) {
  return [node, ...(node.children ?? []).flatMap(descendants)];
}
const find = (root, attr) => descendants(root).find((node) => node.attrs?.[attr] !== undefined);
const textOf = (node) => descendants(node).map((item) => item.text ?? "").join("");

test("Z10 labels reflect the saved receipt, never infer role or roster permission", () => {
  assert.equal(producer.title, title);
  assert.equal(headerLabels(producer, "1280x800").context, "Timeline project · 7 members");
  assert.equal(headerLabels(producer, "1024x768").context, "Timeline project");
  for (const role of ["editor", "viewer", null, "invented"]) {
    const model = headerModel(receipt({ mode: "account", role, memberCount: 7 }));
    assert.equal(model.memberCount, null);
    assert.equal(headerLabels(model, "1280x800").context, "Timeline project");
  }
  assert.equal(headerModel(receipt({ role: "viewer" })).saveStatus, "");
  assert.equal(headerModel(receipt(undefined)).role, null);
  assert.equal(headerModel(receipt({ role: "producer", memberCount: -1 })).memberCount, null);
  assert.equal(producer.saveStatus, "Saved");
  assert.equal(producer.presence, null);
});

test("Z10 all sixteen locked templates bind real text and explicit synthetic state fixtures", () => {
  const base = headerModel(receipt({ mode: "account", role: "editor" }));
  const cases = {
    default: base,
    "role-producer": producer,
    "role-viewer": { ...base, role: "viewer", saveStatus: "" },
    "sync-offline": { ...base, saveStatus: "Offline" },
    "sync-hold": { ...base, saveStatus: "Saved" },
    "presence-jonah": { ...base, presence: { label: "Synthetic participant activity", initials: "SP" } },
    "long-title": { ...base, title: title.repeat(12) },
    "made-viewer": { ...base, role: "viewer", saveStatus: "" },
  };
  for (const [state, model] of Object.entries(cases)) {
    for (const viewport of ["1280x800", "1024x768"]) {
      const root = renderHeader(fakeDocument, viewport, model, state);
      assert.equal(root.attrs["data-df-lift"], "z10-header-" + state);
      assert.equal(root.attrs["data-df-variant"], viewport);
      assert.equal(textOf(find(root, "data-toptitle")), model.title);
      assert.equal(find(root, "data-r35proj-btn").attrs["aria-label"], headerLabels(model, viewport).projectLabel);
      assert.ok(textOf(root).includes(headerLabels(model, viewport).context));
      assert.equal(textOf(find(root, "data-r32chip")), headerLabels(model, viewport).role);
      assert.equal(textOf(find(root, "data-r32sync")), model.saveStatus);
      assert.equal(Boolean(find(root, "data-r32pres")), state === "presence-jonah");
      if (model.presence) assert.equal(find(root, "data-r32pres").attrs["aria-label"], model.presence.label);
      assert.doesNotMatch(textOf(root), /Alex Rivera|Jonah edited|Harbor Lights Explainer|4 members/);
      for (const button of root.querySelectorAll("button")) {
        assert.equal(button.attrs.type, "button");
        assert.equal(button.attrs["aria-disabled"], "true");
        assert.equal(button.attrs["aria-controls"], undefined);
        assert.equal(button.attrs.onclick, undefined);
      }
    }
  }
  assert.throws(() => renderHeader(fakeDocument, "1280x800", base, "presence-jonah"), /Missing/);
  assert.throws(() => renderHeader(fakeDocument, "1280x800", base, "not-a-state"), /Unknown/);
});

test("Z10 mount switches only its own row on viewport change and releases the listener", () => {
  const host = { ownerDocument: fakeDocument, replaceChildren(...children) { this.children = children; } };
  let listener;
  const media = {
    matches: false,
    addEventListener(name, fn) { assert.equal(name, "change"); listener = fn; },
    removeEventListener(name, fn) { assert.equal(name, "change"); assert.equal(fn, listener); listener = undefined; },
  };
  const cleanup = mountHeader(host, receipt({ mode: "local", role: "producer", memberCount: 7 }), media);
  assert.equal(host.children[0].attrs["data-df-variant"], "1280x800");
  assert.equal(host.children[0].attrs["data-df-lift"], "z10-header-role-producer");
  media.matches = true; listener();
  assert.equal(host.children[0].attrs["data-df-variant"], "1024x768");
  assert.doesNotMatch(textOf(host.children[0]), /7 members/);
  cleanup();
  assert.deepEqual(host.children, []);
  assert.equal(listener, undefined);
});
