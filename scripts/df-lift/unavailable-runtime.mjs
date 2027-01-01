/* global document, getComputedStyle */
import assert from "node:assert/strict";

// Runs both in a real browser and against small fake DOM elements in unit tests.
// Discover marker names independently of the identity attributes, including hidden
// mounted controls. Identity alone is stale after a controller wires a button.
export function collectUnavailable(root = document) {
  const marker = /^(?:data-(?:z\d+|next)-unwired|data-ps-na|data-authoring-unavailable)$/u;
  const label = /^not available yet(?: in this view)?[.!]?$/iu;
  const wording = /\bnot available yet[.!]?$/iu;
  // The marker/identity is the claim, not its evidence. Inspect the actual
  // control and raw controller/model facts separately. Facts are present on
  // enabled controls too, and controller attachment updates them independently.
  // No role, route, or condition-ID-only exception is permitted.
  const predicateFor = (el, id) => {
    const attr = name => el.getAttribute(name);
    const has = name => attr(name) !== null;
    const parent = selector => el.closest?.(selector) ?? null;
    const fact = (name, node = el) => node?.getAttribute("data-audit-" + name);
    const noController = fact("controller") === "false";
    const button = el.tagName.toLowerCase() === "button";
    const proof = (control, unavailable) => ({ control: !!control, unavailable: !!unavailable });
    const ctrl = marker => proof(button && has(marker), noController);
    const row2 = parent("[data-audit-current-tab]");
    const tab = (marker, name) => proof(button && has(marker) && row2,
      fact("current-tab", row2) === name || fact("tab-permitted") === "false");
    const scriptRoot = parent("[data-audit-editing]");
    // The script page draws these inert, and a writable session's controllers connect them.
    const notEditing = control => proof(control && scriptRoot, fact("editing", scriptRoot) === "false");
    const rangeCard = parent("[data-z41-card]");
    const selection = parent("[data-cmt-selbar]");
    const noComment = (fact("comment-account", selection) === "false" || fact("comment-range", selection) === "false") &&
      ["true", "false"].includes(fact("comment-account", selection)) && ["true", "false"].includes(fact("comment-range", selection));
    const stash = parent("[data-audit-stash-writable]");
    const extras = parent("[data-z68-extras]");
    const quote = parent("[data-z42-card]");
    const history = parent("[data-z62-history]");
    const sortTrial = parent("[data-audit-trial-supported]");
    const sortRow = marker => proof(has(marker) && sortTrial, fact("trial-supported", sortTrial) === "false");
    const project = name => {
      const section = parent('[data-sub="' + name + '"]');
      return proof(button && section && el.textContent.trim() === (name === "archive" ? "Archive project…" : "Delete project…"),
        fact("controller", section) === "false");
    };
    const catalog = (name, tag, type) => {
      const section = parent("[data-audit-catalog-client]");
      return proof(!!section && has("data-ps-na") && attr("aria-disabled") === "true" &&
        attr("data-catalog-control") === name && el.tagName.toLowerCase() === tag &&
        (!type || attr("type") === type), fact("catalog-client", section) === "false");
    };
    switch (id) {
      case "settings.catalog.paid-transcription.no-client": return catalog("svc-asr", "select");
      case "settings.catalog.paid-translation.no-client": return catalog("svc-mt", "select");
      case "settings.catalog.monthly-limit.no-client": return catalog("monthly-limit", "input", "radio");
      case "settings.catalog.no-limit.no-client": return catalog("no-limit", "input", "radio");
      case "settings.catalog.source-captions.no-client": return catalog("source-captions", "input", "checkbox");
      case "settings.catalog.description.no-client": return catalog("description", "textarea");
      case "settings.catalog.join-policy.no-client": return catalog("join-policy", "input", "checkbox");
      case "settings.catalog.keywords.no-client": return ["input", "button"].includes(el.tagName.toLowerCase()) ?
        catalog("keywords", el.tagName.toLowerCase()) : null;
      case "settings.catalog.rights-basis.no-client": return button ? catalog("rights-basis", "button") : catalog("rights-basis", "input", "radio");
      case "settings.catalog.ownership.no-client": return catalog("ownership", "button", "button");
      case "audio.trim.no-verified-geometry": {
        const panel = parent("[data-z70-dark-panel]");
        const transport = parent('[data-f="transport"]');
        const timing = fact("audio-timing", panel), editable = fact("audio-editable", panel);
        return proof(button && has("data-z70-unwired") && !!panel && !!transport && ["step-back", "play", "step-fwd", "prange", "loop", "set-in", "set-out"].includes(attr("data-f")),
          has("disabled") && (timing === "diagnostic" && editable === "false" ||
            ["checking", "unverified"].includes(timing) && editable === "true"));
      }
      case "script.audio.bed-face.read-only": return proof(button && has("data-z23-unwired") && has("data-bed-face") &&
        parent("[data-bed-face-wrap]")?.getAttribute("data-bed-face-wrap") === attr("data-bed-face"), fact("audio-editable") === "false");
      case "footer.pace.no-settings": return ctrl("data-r34rt");
      case "settings.project.archive.no-catalog": return project("archive");
      case "settings.project.delete.no-catalog": return project("delete");
      case "header.view-settings.no-controller": return proof(button && has("data-vs-btn") && parent('[data-popwrap="vs"]'),
        attr("aria-disabled") === "true" && !has("aria-controls"));
      case "header.authoring.rollout": return proof(attr("data-mode") === "authoring",
        fact("header-state", parent("[data-audit-header-state]")) === "authoring-not-available" && attr("aria-disabled") === "true");
      case "header.toolbar.undo.no-controller": return proof(button && has("data-undo") && row2, noController);
      case "header.toolbar.undo-menu.no-controller": return proof(button && has("data-undomenu") && row2, noController);
      case "header.toolbar.sort.no-controller": return proof(button && has("data-otosort") && row2, noController);
      case "header.toolbar.library.current-or-restricted": return tab("data-foot-btn", "library");
      case "header.toolbar.stash.current-or-restricted": return tab("data-stash-btn", "stash");
      case "header.toolbar.comments.current-or-restricted": return tab("data-cmt-view-btn", "comments");
      case "header.toolbar.recording.current-or-restricted": return tab("data-rec-btn", "recording");
      case "script.section.menu.no-controller": return ctrl("data-secmore");
      case "script.row.menu.no-controller": return ctrl("data-rowmenu");
      case "script.card.footage.no-selector": {
        const kind = attr("data-z31-kind");
        const standalone = kind === "visual_only" && attr("data-z31-placement") === attr("data-z31-row");
        const extra = has("data-z31-clip") && kind === "visual_only" && !standalone;
        const hasSelector = has("data-z31-clip") && (standalone || ["primary", "unattached"].includes(kind));
        return proof(has("data-z31-footage") && !extra,
          noController || (fact("controller") === "true" && !hasSelector));
      }
      case "library.footage.preview-thumb.no-range": return proof(button && has("data-fthumb") && rangeCard, fact("controller", rangeCard) === "false");
      case "library.footage.preview-title.no-range": return proof(button && has("data-ftitle") && rangeCard, fact("controller", rangeCard) === "false");
      case "library.footage.preview.no-range": return proof(has("data-z41-card"), noController);
      case "library.quote.place.no-capability": return ctrl("data-q30place");
      case "stash.add-section.read-only": return proof(button && has("data-addsec") && stash, fact("stash-writable", stash) === "false");
      case "stash.section-menu.read-only": return proof(button && has("data-secmorest") && stash, fact("stash-writable", stash) === "false");
      case "stash.edit-item.read-only": return proof(button && has("data-open") && stash, fact("stash-writable", stash) === "false");
      case "stash.item-menu.read-only": return proof(button && has("data-more") && stash, fact("stash-writable", stash) === "false");
      case "comments.thread.no-controller": return ctrl("data-cmt-item");
      case "script.selection.comment.no-capability": return proof(button && attr("data-cmt-selbtn") === "comment" && selection, noComment);
      case "sorting.toolbar.move-to.no-trial": return ctrl("data-omoveto");
      case "sorting.toolbar.undo.no-trial": return ctrl("data-oundo");
      case "sorting.toolbar.discard.no-trial": return ctrl("data-odiscard");
      case "sorting.toolbar.status-undo.no-trial": return ctrl("data-ostatusundo");
      case "sorting.toolbar.back.no-trial": return ctrl("data-oback");
      case "sorting.toolbar.accept.no-trial": return ctrl("data-oaccept");
      case "sorting.row.select.no-trial": return sortRow("data-ogutter");
      case "sorting.row.move.no-trial": return sortRow("data-ohandle");
      case "sorting.section.move.no-trial": return sortRow("data-osechandle");
      case "stash.menu.no-operation": return proof(button && has("data-sact") && parent("[data-smenu]"), fact("operation") === "false");
      case "stash.section-fold.no-controller": return proof(button && has("data-sechead") && stash, fact("stash-folding", stash) === "false");
      case "stash.complete-item.no-controller": return proof(el.tagName.toLowerCase() === "input" && has("data-done") && stash, fact("stash-completion", stash) === "false");
      case "stash.hide-completed.no-controller": return proof(el.tagName.toLowerCase() === "input" && has("data-hidedone") && stash, fact("stash-filter", stash) === "false");
      case "stash.note-fold.no-controller": return proof(button && has("data-chev") && stash, fact("stash-folding", stash) === "false");
      case "script.card.menu.not-editing": return notEditing(button && has("data-vmore"));
      case "script.card.camera.not-editing": return notEditing(button && has("data-frame"));
      case "script.card.type-picker.not-editing": return notEditing(has("data-sel"));
      case "script.card.hold-duration.not-editing": return notEditing(has("data-holdin"));
      case "script.row.add-visual.not-editing": return notEditing(button && has("data-addvisual"));
      case "script.selection.stash.no-controller": return proof(button && selection && attr("data-cmt-selbtn") === "stash",
        fact("stash-words", selection) === "false");
      case "script.selection.row-shape.no-controller": return proof(button && selection && ["split", "joinprev", "joinnext"].includes(attr("data-cmt-selbtn")),
        fact("row-shape", selection) === "false");
      case "script.row.comment.no-account": return ctrl("data-cmt-addrow");
      case "script.card.comment-marker.no-thread": return ctrl("data-cmt-marker");
      case "extras.restore.not-editing": return proof(button && has("data-xrestore") && extras, fact("stash-writable", extras) === "false");
      case "extras.menu.not-editing": return proof(button && has("data-more") && extras, fact("stash-writable", extras) === "false");
      case "library.quote.uses.none": return proof(button && has("data-q30used") && quote,
        noController || quote?.getAttribute("data-z42-use-count") === "0");
      // Works once this page has its catch-up answer; Sorting pauses it, and a host can have it off.
      case "header.toolbar.contributions.not-ready": return ctrl("data-cxbtn");
      case "comments.status.no-controller": return ctrl("data-cmt-resolve");
      case "history.close.restore-pending": return proof(button && has("data-r32hist-close") && history, fact("restore-pending", history) === "true");
      case "history.cancel.restore-busy": return proof(button && has("data-z62-restore-cancel") && history, fact("restore-busy", history) === "true");
      case "history.page.no-result": return proof(button && has("data-z62-more") && history,
        fact(attr("data-z62-more") === "reload" ? "can-reload" : "can-page", history) === "false");
      default: return null;
    }
  };
  const result = [];
  for (const el of root.querySelectorAll("*")) {
    const marks = [...el.attributes].filter(a => marker.test(a.name) ||
      (["title", "aria-description", "aria-label"].includes(a.name) && wording.test(a.value.trim())) ||
      (a.name === "aria-describedby" && a.value.trim().split(/\s+/u).some(id =>
        wording.test(root.getElementById?.(id)?.textContent?.trim() ?? ""))))
      .map(a => a.name);
    // Prompter and other CSS-only disabled controls can expose the unavailable
    // wording solely as generated content. Inspect it without using identity
    // attributes as discovery input; ordinary disabled controls remain excluded.
    if (!marks.length && el.getAttribute("aria-disabled") === "true") {
      for (const pseudo of ["::before", "::after"]) {
        const content = getComputedStyle(el, pseudo).content ?? "";
        if (wording.test(content.trim().replace(/^["']|["']$/gu, ""))) marks.push("css" + pseudo);
      }
    }
    // Plain visible words count too, unless they are a tooltip: its control names it instead.
    let owner = el;
    if (!marks.length && el.getAttribute("role") !== "tooltip" && !el.closest?.('[role="tooltip"]') &&
        label.test([...el.childNodes ?? []].filter(node => node.nodeType === 3).map(node => node.textContent).join("").trim())) {
      marks.push("text");
      owner = el.closest?.("[data-unavailable-control], [data-unavailable-condition]") ?? el;
    }
    marks.sort();
    if (!marks.length) continue;
    const condition = owner.getAttribute("data-unavailable-condition");
    result.push({
      markers: marks, debt: owner.getAttribute("data-unavailable-control"), condition,
      ...(condition ? { predicate: predicateFor(owner, condition) } : {}),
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
    assert.ok(item.predicate?.control === true && item.predicate?.unavailable === true,
      context + ": unproved unavailable condition " + item.condition + " (" + JSON.stringify(item.predicate ?? null) + ")");
    return { ...item, id: item.condition, label: item.condition, owner: null };
  });
}

export const runtimeViewports = ["1280x800", "1024x768"];
export const runtimeRoutes = Object.freeze({
  enrolled: ["script", "home-wired", "research-tip", "card-menu", "clip-menu", "still-menu", "change-menu", "add-menu", "footage-picker", "wordless-add",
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
  "footage-picker": "[data-z51-library-picker] [data-z51-picker-research]",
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
