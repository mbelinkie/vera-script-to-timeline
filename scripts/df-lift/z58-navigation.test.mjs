import assert from "node:assert/strict";
import { test } from "node:test";
import { uniqueCommentTarget, revealCommentTarget } from "../../packages/project-service-host/browser/next/comment-navigation.js";
import { stashItemAddress } from "../../packages/project-service-host/browser/next/sidebar-navigation.js";

test("an exact scoped target is focused and scrolled; absent, duplicate and hidden targets are untouched", () => {
  const doc = {activeElement: null};
  const calls = [];
  const target = (id, visible = true) => {
    const attrs = new Map([["data-z20-block", id], ["data-sitem", id]]);
    let blur;
    return {ownerDocument: doc, isConnected: true, getClientRects: () => visible ? [{}] : [],
      getAttribute: k => attrs.get(k) ?? null, setAttribute: (k, v) => attrs.set(k, v), removeAttribute: k => attrs.delete(k),
      addEventListener: (type, fn) => { assert.equal(type, "blur"); blur = fn; },
      removeEventListener: () => { blur = null; }, blur: () => blur?.(),
      focus: opts => { calls.push(["focus", id, opts]); doc.activeElement = nodeFor(id); },
      scrollIntoView: opts => calls.push(["scroll", id, opts])};
  };
  const exact = target("original"), other = target("lookalike"), hidden = target("hidden", false);
  const nodeFor = id => ({original: exact, lookalike: other, hidden})[id];
  let nodes = [other, exact, hidden];
  const root = {querySelectorAll: sel => {
    assert.ok(["[data-z20-block]", "[data-sitem]"].includes(sel));
    return nodes;
  }};
  for (const attribute of ["data-z20-block", "data-sitem"]) {
    assert.equal(uniqueCommentTarget(root, attribute, "original"), exact);
    assert.equal(revealCommentTarget(root, attribute, "original"), true);
    assert.equal(exact.getAttribute("data-comment-destination"), "");
    assert.equal(other.getAttribute("data-comment-destination"), null);
    assert.equal(exact.getAttribute("tabindex"), "-1");
    assert.deepEqual(calls.splice(0), [["focus", "original", {preventScroll: true}], ["scroll", "original", {block: "center", inline: "nearest"}]]);
    exact.blur();
    assert.equal(exact.getAttribute("tabindex"), null);
    assert.equal(exact.getAttribute("data-comment-destination"), null);
    for (const id of ["absent", "hidden"]) assert.equal(revealCommentTarget(root, attribute, id), false);
  }
  nodes.push(exact);
  assert.equal(revealCommentTarget(root, "data-sitem", "original"), false);
  assert.equal(uniqueCommentTarget(root, "data-id", "original"), null);
  assert.deepEqual(calls, []);
});

test("Stash item navigation selects actual Stash rather than From the script", () => {
  const from = "https://local.invalid/next/?project=sample&panel=comments&stash-view=script";
  const next = new URL(stashItemAddress(from));
  assert.equal(next.searchParams.get("project"), "sample");
  assert.equal(next.searchParams.get("panel"), "stash");
  assert.equal(next.searchParams.has("stash-view"), false);
});
