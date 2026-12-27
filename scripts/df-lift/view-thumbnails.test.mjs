import assert from "node:assert/strict";
import { test } from "node:test";
import { createViewPreferences } from "../../packages/project-service-host/browser/next/view-preferences.js";
import {
  applyThumbnailGeometry, markThumbnail, mountThumbnailPreview, previewPosition,
  thumbnailArtAvailable, thumbnailGeometry, thumbnailLaneLayout,
} from "../../packages/project-service-host/browser/next/view-thumbnails.js";

test("r36 exact thumbnail range, zero band, side-by-side rounding and lane cutoff", () => {
  for (const v of [0, 1, 2]) assert.equal(thumbnailGeometry(v).layout, "zero");
  assert.deepEqual(thumbnailGeometry(3), { layout: "adaptive", sideWidth: "77px", stackedWidth: "12%" });
  assert.deepEqual(thumbnailGeometry(22), { layout: "adaptive", sideWidth: "109px", stackedWidth: "22%" });
  assert.deepEqual(thumbnailGeometry(42), { layout: "adaptive", sideWidth: "143px", stackedWidth: "42%" });
  assert.equal(thumbnailGeometry(43).layout, "stacked");
  assert.equal(thumbnailGeometry(100).stackedWidth, "100%");
  assert.deepEqual(thumbnailLaneLayout(287, false), { side: false, cutawaySide: false });
  assert.deepEqual(thumbnailLaneLayout(288, false), { side: true, cutawaySide: false });
  assert.deepEqual(thumbnailLaneLayout(317, false), { side: true, cutawaySide: false });
  assert.deepEqual(thumbnailLaneLayout(318, false), { side: true, cutawaySide: true });
  assert.deepEqual(thumbnailLaneLayout(310, true), { side: true, cutawaySide: true });
  const root = new Node();
  applyThumbnailGeometry(root, 0);
  assert.equal(root.getAttribute("data-view-thumbnails"), "zero");
  applyThumbnailGeometry(root, 100);
  assert.equal(root.style["--view-thumbnail-stacked-width"], "100%");
  assert.equal(root.getAttribute("data-view-thumbnails"), "stacked");
});

test("preview coordinates use r36 dimensions and stay inside viewport", () => {
  assert.deepEqual(previewPosition({ left: 550, top: 50 }, 1280, 800, false),
    { width: 244, left: 296, top: 50 });
  assert.deepEqual(previewPosition({ left: 50, top: 750 }, 1024, 768, true),
    { width: 208, left: 8, top: 639 });
  assert.equal(previewPosition({ left: 5, top: 5 }, 120, 80, true).width, 104);
});

class Target {
  listeners = new Map();
  addEventListener(type, fn) { this.listeners.set(type, fn); }
  removeEventListener(type, fn) { assert.equal(this.listeners.get(type), fn); this.listeners.delete(type); }
  fire(type, event = {}) { this.listeners.get(type)?.(event); }
}
class Node extends Target {
  attrs = new Map();
  children = [];
  style = { setProperty(key, value) { this[key] = value; } };
  textContent = "";
  box = { left: 600, top: 200, right: 800, bottom: 240 };
  getBoundingClientRect() { return this.box; }
  setAttribute(key, value) { this.attrs.set(key, value); }
  getAttribute(key) { return this.attrs.get(key); }
  append(node) { node.remove(); node.parent = this; this.children.push(node); }
  remove() {
    if (!this.parent) return;
    this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
  contains(node) { return node === this || this.children.some(n => n.contains(node)); }
  matches(selector) { return this.attrs.has(selector.slice(1, -1)); }
  closest(selector) { return this.matches(selector) ? this : this.parent?.closest(selector) ?? null; }
  querySelector(selector) {
    for (const child of this.children) {
      if (child.matches(selector)) return child;
      const found = child.querySelector(selector);
      if (found) return found;
    }
    return null;
  }
}
function fixture() {
  const preferences = createViewPreferences();
  const doc = new Target(), view = new Target();
  doc.defaultView = view;
  doc.createElement = () => new Node();
  doc.body = new Node();
  Object.assign(view, { innerWidth: 1280, innerHeight: 800, getComputedStyle: node => node.style });
  const scroller = new Node(), root = new Node();
  scroller.setAttribute("data-scroller", "");
  scroller.box = { left: 0, top: 100, right: 900, bottom: 700 };
  root.ownerDocument = doc;
  doc.body.append(scroller);
  scroller.append(root);
  const make = (art, backgroundImage, label = "") => {
    const card = new Node(), body = new Node(), media = new Node();
    card.append(body);
    body.append(media);
    root.append(card);
    markThumbnail(card, body, media, art);
    media.style.backgroundImage = backgroundImage;
    media.textContent = label;
    return { card, media };
  };
  const first = make("frame", 'url("data:image/png;base64,first")');
  const second = make("design", "linear-gradient(red, blue)", "<literal title>");
  const missing = make("unavailable", 'url("https://unverified.invalid/picture")');
  const preview = () => doc.body.querySelector("[data-view-thumbnail-preview]");
  const dispose = mountThumbnailPreview(root, preferences, () => false);
  return { preferences, doc, view, root, first, second, missing, preview, dispose };
}
test("zero preview has one exact owner, no unverified fallback or stale art after size, focus or disposal", () => {
  const f = fixture(), { root, preferences, first, second, missing, preview } = f;
  root.fire("pointerover", { target: first.card });
  assert.equal(preview(), null);
  preferences.set("thumbs", 0);
  root.fire("pointerover", { target: first.card });
  assert.equal(preview().style.backgroundImage, first.media.style.backgroundImage);
  assert.equal(preview().getAttribute("aria-hidden"), "true");
  root.fire("pointerover", { target: second.card });
  assert.equal(preview().style.backgroundImage, second.media.style.backgroundImage);
  assert.equal(preview().children[0].textContent, "<literal title>");
  root.fire("pointerover", { target: missing.card });
  assert.equal(preview(), null);
  // An authorized async frame appears only for the currently hovered card.
  missing.media.setAttribute("data-view-thumbnail", "frame");
  missing.media.style.backgroundImage = 'url("data:image/png;base64,missing")';
  root.fire("vera-thumbnail-painted", { target: first.card });
  assert.equal(preview(), null);
  root.fire("vera-thumbnail-painted", { target: missing.card });
  assert.equal(preview().style.backgroundImage, missing.media.style.backgroundImage);
  root.fire("pointerout", { target: missing.card });
  assert.equal(preview(), null);
  root.fire("focusin", { target: first.card });
  assert.equal(preview().style.backgroundImage, first.media.style.backgroundImage);
  const nestedControl = new Node();
  first.card.append(nestedControl);
  root.fire("focusout", { target: first.card, relatedTarget: nestedControl });
  root.fire("focusin", { target: nestedControl });
  assert.equal(preview(), null);
  root.fire("focusin", { target: first.card });
  f.doc.fire("keydown", { key: "Escape" });
  assert.equal(preview(), null);
  root.fire("focusin", { target: second.card });
  preferences.set("thumbs", 22);
  assert.equal(preview(), null);
  preferences.set("thumbs", 0);
  root.fire("focusin", { target: second.card });
  f.doc.fire("scroll");
  assert.equal(preview(), null);
  root.fire("focusin", { target: second.card });
  f.dispose();
  assert.equal(preview(), null);
  assert.equal(root.listeners.size + f.doc.listeners.size + f.view.listeners.size, 0);
  root.fire("vera-thumbnail-painted", { target: second.card });
  assert.equal(preview(), null);
  assert.equal(thumbnailArtAvailable("safe-url-unresolved"), false);
});
