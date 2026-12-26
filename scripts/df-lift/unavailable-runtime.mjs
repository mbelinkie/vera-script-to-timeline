/* global document, getComputedStyle */
import assert from "node:assert/strict";

// Runs both in a real browser and against small fake DOM elements in unit tests.
// Discover marker names independently of the identity attributes, including hidden
// mounted controls. Identity alone is stale after a controller wires a button.
export function collectUnavailable(root = document) {
  const marker = /^(?:data-(?:z\d+|next)-unwired|data-ps-na|data-authoring-unavailable)$/u;
  const wording = /\bnot available yet[.!]?$/iu;
  const result = [];
  for (const el of root.querySelectorAll("*")) {
    const marks = [...el.attributes].filter(a => marker.test(a.name) ||
      (["title", "aria-description", "aria-label"].includes(a.name) && wording.test(a.value.trim())) ||
      (a.name === "aria-describedby" && a.value.trim().split(/\s+/u).some(id =>
        wording.test(root.getElementById?.(id)?.textContent?.trim() ?? ""))))
      .map(a => a.name).sort();
    if (!marks.length) continue;
    result.push({
      markers: marks, debt: el.getAttribute("data-unavailable-control"),
      condition: el.getAttribute("data-unavailable-condition"),
      // Use semantic manifest names in the receipt, not arbitrary script text,
      // comment snippets, dynamic titles, or element identifiers.
      tag: el.tagName.toLowerCase(),
      visible: Boolean(el.getClientRects().length) && getComputedStyle(el).visibility !== "hidden",
    });
  }
  return result;
}

export function matchUnavailable(occurrences, manifest, route) {
  const debt = new Map(manifest.unavailableControls.map(row => [row.id, row]));
  const conditions = manifest.unavailableConditions;
  return occurrences.map(item => {
    const context = route + ": " + item.markers.join(", ");
    assert.ok(Boolean(item.debt) !== Boolean(item.condition),
      context + ": exactly one stable unavailable identity required (" + [item.debt, item.condition].filter(Boolean).join(", ") + ")");
    if (item.debt) {
      const row = debt.get(item.debt);
      assert.ok(row, context + ": unlisted unavailable control " + item.debt);
      return { ...item, id: row.id, label: row.control, owner: row.issue };
    }
    assert.ok(Object.hasOwn(conditions, item.condition), context + ": unknown unavailable condition " + item.condition);
    return { ...item, id: item.condition, label: item.condition, owner: null };
  });
}

export const runtimeViewports = ["1280x800", "1024x768"];
export const runtimeRoutes = Object.freeze({
  enrolled: ["script", "home-wired", "research-tip", "card-menu", "clip-menu", "still-menu", "change-menu", "add-menu", "wordless-add",
    "selection-toolbar", "selection-menu", "graphic-menu", "sorting",
    "library-all", "library-footage", "library-quotes", "library-used", "library-unused",
    "stash", "stash-menu", "extras", "view-settings", "settings-members", "settings-general",
    "settings-paid", "settings-script", "settings-video", "settings-delivery", "audio-trim", "prompter"],
  editor: ["script", "comments", "discussion", "history", "discussion-lost", "discussion-stashed"],
  viewer: ["script"],
});

export const runtimeRoleLabels = Object.freeze({ enrolled: "Producer", editor: "Editor", viewer: "Viewer · read only" });
const menu = "#next-frame > [data-menu-pop]";
const panel = "#next-side-panel";
export const requiredRouteWitnesses = Object.freeze({
  script: "#z20-script [data-z20-block]",
  "home-wired": '[data-vera-home][href^="/?open="]:not([aria-disabled]):not([aria-describedby])',
  "research-tip": '[data-mode="research"][aria-describedby="na-tip"]',
  "card-menu": menu + " [role=menuitem]",
  "clip-menu": menu + " [role=menuitem]",
  "still-menu": menu + " [role=menuitem]",
  "change-menu": menu + '[aria-label="Change type"] [role=menuitem]',
  "add-menu": menu + " [role=menuitem]",
  "wordless-add": menu + " [role=menuitem]",
  "selection-toolbar": "[data-cmt-selbar] [data-cmt-selbtn]",
  "selection-menu": menu + ' [data-z51-action="select:graphic"]',
  "graphic-menu": "[data-z73-graphic-menu] [role=menuitem]",
  sorting: "#next-sort-body [data-orow]",
  "library-all": panel + " [data-z41-card]",
  ...Object.fromEntries(["footage", "quotes"].map(kind => ["library-" + kind, `[data-q30kind="${kind}"][aria-checked="true"]`])),
  ...Object.fromEntries(["used", "unused"].map(use => ["library-" + use, `[data-fp-use="${use}"][aria-checked="true"]`])),
  stash: '[data-df-family="z44-stash"][data-cmt-stash] [data-sitem]',
  "stash-menu": "[data-smenu] button",
  extras: '[data-df-family="z68-extras"][data-cmt-stash] [data-sitem]',
  "view-settings": "#r33-view [data-topaa]",
  ...Object.fromEntries(["members", "general", "paid", "script", "video", "delivery"].map(section =>
    ["settings-" + section, `#highlight-appearance-dialog [data-set-nav="${section}"][aria-current="true"]`])),
  "audio-trim": '[data-z70-dark-panel] button[data-f="play"]',
  prompter: '[data-z77-prompter="base"] .z77-row',
  comments: '[data-z45-comments-panel] [data-cmt-group="active"] [data-cmt-item]',
  discussion: "[data-cmt-panel] [data-cmt-composer]",
  history: '[data-z62-history="available"] [data-z62-revision]',
  "discussion-lost": '[data-cmt-loc] [data-cmt-act="show-row"]',
  "discussion-stashed": '[data-cmt-loc] [data-cmt-act="show-stash"]',
});

export function assertRuntimeRoutes(receipts) {
  const seen = new Set();
  for (const receipt of receipts) {
    const { role, route, viewport, witnesses } = receipt;
    const key = [role, viewport, route].join("/");
    assert.ok(runtimeViewports.includes(viewport) && runtimeRoutes[role]?.includes(route), "Unexpected runtime route " + key);
    assert.ok(!seen.has(key), "Duplicate runtime route " + key);
    assert.ok(Array.isArray(witnesses) && witnesses.length && witnesses.every(w =>
      typeof w.selector === "string" && w.selector && Number.isSafeInteger(w.count) && w.count > 0),
    "Missing nonempty route witness " + key);
    assert.equal(receipt.actualRole, runtimeRoleLabels[role], "Wrong witnessed role " + key);
    assert.ok(requiredRouteWitnesses[route] && witnesses.some(w => w.selector === requiredRouteWitnesses[route]),
      "Missing specific route witness " + key);
    seen.add(key);
  }
  for (const [role, routes] of Object.entries(runtimeRoutes)) {
    for (const size of runtimeViewports) for (const route of routes) {
      const key = [role, size, route].join("/");
      assert.ok(seen.has(key), "Missing runtime route " + key);
    }
  }
}

export function runtimeSummary(receipts, manifest) {
  assertRuntimeRoutes(receipts);
  const observed = [...new Set(receipts.flatMap(r => r.controls.filter(c => c.owner).map(c => c.id)))].sort();
  const outstanding = manifest.unavailableControls.filter(row => !observed.includes(row.id))
    .map(({ id, sites, issue }) => ({ id, sites, issue, status: "not-observed" }));
  return { observed, outstanding };
}
