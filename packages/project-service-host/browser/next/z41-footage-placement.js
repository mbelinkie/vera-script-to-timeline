// r36 r13PlaceOpen uses the same lifted searchable placement window as Stash.
// Capture every legal choice once; the writer resolves its exact basis again.
import { rowGaps, rowLabel, rowSections } from "../row-model.js";
import { captureLibraryCard, captureLibraryGap, captureMoveRow, captureWordDrop,
  resolveUnattachedDrop, resolveWordDrop } from "./z53-card-drag-model.js";
import { libraryWords, libraryWordsStale, trackLibraryWords, refreshLibraryButtons, warnLibraryPlacement, clearLibraryPlacementWarning } from "./z41-library-selection.js";
import { renderPlacementDialog } from "./z57-stash-placement.js";
import { claimOverlay, releaseOverlay } from "./z64-overlays.js";
import { beatName } from "./z56-sort-model.js";
import { scriptUsesFor, resolveScriptUse } from "./saved-research-uses.js";

const quote = text => "“" + text + "”";
const sameUse = (a, b) => a.rowId === b.rowId && a.placementId === b.placementId && a.version === b.version;
const sectionName = heading => heading?.title || "Script";
const placementLabels = Object.freeze({
  "library-gap": "Places 1 Footage row with no narration, using the logged range.",
  "library-unattached": "Places footage in this row, waiting for words, using the logged range.",
  "library-selected": "Attaches footage to the selected words, using the logged range.",
});

// r36 cmRowName: a row without words goes by its visual's name. Rows that still share a name
// also say which row they are, so no two destinations read alike.
function rowNames(blocks) {
  const names = new Map(), rows = rowSections(blocks).flatMap(section => section.rows);
  for (const row of rows) {
    const visual = row.type === "visual_only" && [row, ...(row.additionalVisuals ?? [])].find(item => item?.payload);
    names.set(row.id, quote(visual ? beatName(visual.payload, visual.researchClip ?? visual.payload.researchClip) : rowLabel(row)));
  }
  const seen = new Map();
  for (const name of names.values()) seen.set(name, (seen.get(name) ?? 0) + 1);
  return new Map(rows.map((row, i) => [row.id, names.get(row.id) + (seen.get(names.get(row.id)) > 1 ? " · row " + (i + 1) : "")]));
}

export function footageChoices(model, catalog, card, selection) {
  const source = captureLibraryCard(model, catalog, card);
  if (!source) return null;
  const blocks = model.activeDraft?.blocks;
  if (!Array.isArray(blocks)) return null;
  const byId = new Map(blocks.map(row => [row.id, row])), names = rowNames(blocks);
  const choices = [];
  const add = (kind, target, sectionId, label, searchable) => {
    if (!target) return;
    const section = sectionName(byId.get(sectionId));
    const intent = Object.freeze({ kind, source, target });
    choices.push(Object.freeze({ key: JSON.stringify([kind, target]), sectionId, section, label,
      searchable: [section, label, searchable].filter(Boolean).join(" "), previewLabel: placementLabels[kind], intent }));
  };
  for (const gap of rowGaps(blocks)) {
    const after = byId.get(gap.afterRowId), before = byId.get(gap.beforeRowId);
    const label = after ? "After " + names.get(after.id) :
      before ? "At the start, before " + names.get(before.id) : "Empty section";
    add("library-gap", captureLibraryGap(model, gap), gap.sectionId, label, [after?.text, before?.text].join(" "));
  }
  for (const { sectionId, rows } of rowSections(blocks)) {
    for (const row of rows) {
      const basis = captureMoveRow(model, row.id);
      if (resolveUnattachedDrop(model, basis)) {
        add("library-unattached", basis, sectionId, "In " + names.get(row.id) + ", waiting for words", row.text);
      }
      if (selection?.row?.rowId === row.id && resolveWordDrop(model, selection)) {
        const { startOffset, endOffset } = selection.range;
        add("library-selected", selection, sectionId,
          "Attach to selected words " + quote(row.text.slice(startOffset, endOffset)), row.text);
      }
    }
  }
  const preview = Object.freeze({ allowed: choices.length > 0, label: "Choose where to place the footage." });
  return Object.freeze({ kind: "library-footage", source: "Footage " + quote(card.title), includeEnabled: false,
    withChildren: preview, withoutChildren: preview, choices: Object.freeze(choices) });
}

export function footageUseChoices(model, card) {
  const uses = scriptUsesFor(model, card);
  const labels = new Map();
  let rowNumber = 0;
  for (const { rows } of rowSections(model?.activeDraft?.blocks)) {
    for (const row of rows) labels.set(row.id, {
      label: "row " + (++rowNumber), excerpt: row.type === "visual_only" ? "Visuals-only row" : rowLabel(row),
    });
  }
  return uses.map((use, i) => {
    const label = labels.get(use.rowId);
    return { use: Object.freeze({ ...use }), label: "Use " + (i + 1) + " · " + (label?.label ?? "Script"),
      excerpt: label?.excerpt ?? "Script row" };
  });
}

const element = (document, tag, text) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
};

// One controller per mounted Library; both the chooser and the use menu own
// their focus, overlay lifetime and exact captured source.
export function mountFootagePlacement(ctx, list, owned) {
  const { document, frame, edits } = ctx;
  if (!frame || !document.addEventListener) return { close() {}, dispose() {} };
  const view = document.defaultView, saved = ctx.savedProject;
  let active = null, disposed = false, selected = null, hold = null, pressTimer = null;
  const model = () => edits?.state()?.document ?? saved.head?.document;
  const catalog = () => ctx.savedProject === saved ? saved.libraryFootage : null;
  const live = () => !disposed && ctx.savedProject === saved && ctx.slots.get("libraryFootage") === list;
  const acquire = () => { if (!hold) hold = edits?.holdBlurRefresh?.(); };
  const release = () => { view.clearTimeout(pressTimer); pressTimer = null; const fn = hold; hold = null; void fn?.(); };
  function refresh(readNative = false) {
    const root = ctx.slots.get("z20Root");
    selected = trackLibraryWords(document, root, model(), { readNative })?.target ?? null;
    refreshLibraryButtons(document, model(), saved.runtimePace?.wpm);
  }
  function rememberSelection() { refresh(true); }
  function close(restore = true) {
    const old = active;
    active = null;
    old?.node?.remove();
    for (const [node, inert] of old?.background ?? []) node.inert = inert;
    old?.button.setAttribute("aria-expanded", "false");
    releaseOverlay(document, close);
    if (restore && !disposed && old?.button.isConnected) old.button.focus({ preventScroll: true });
    release();
  }
  const currentCard = (root, card) => live() && root.isConnected && owned(root) === card &&
    Boolean(captureLibraryCard(model(), catalog(), card));
  function announce(message) {
    const status = element(document, "span", message);
    status.setAttribute("role", "status");
    status.setAttribute("data-z41-use-status", "");
    list.querySelector("[data-z41-use-status]")?.remove();
    list.append(status);
  }
  function jump(use) {
    if (!live() || !resolveScriptUse(model(), use)) { announce("That use is no longer in the script."); return; }
    document.dispatchEvent(new view.CustomEvent("vera:footage-jump", { detail: { use } }));
  }
  function showUses(root, button, card) {
    if (!currentCard(root, card)) return;
    const choices = footageUseChoices(model(), card);
    if (choices.length !== card.scriptCount) { announce("The uses changed. Open the Library again."); return; }
    if (choices.length === 1) { jump(choices[0].use); return; }
    if (!choices.length) return;
    const menu = element(document, "div");
    menu.setAttribute("data-fuselist", card.clipId);
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Script locations for " + card.title);
    const info = active = { node: menu, button, root, card, choices };
    claimOverlay(document, close);
    for (const choice of choices) {
      const item = element(document, "button");
      item.type = "button";
      item.setAttribute("role", "menuitem");
      item.setAttribute("data-fuseitem", choice.use.placementId);
      item.append(element(document, "span", choice.label), element(document, "span", choice.excerpt));
      item.addEventListener("click", () => {
        if (active !== info || !currentCard(root, card)) return close(true);
        const still = footageUseChoices(model(), card);
        const valid = still.length === choices.length && still.every((entry, i) => sameUse(entry.use, choices[i].use));
        close(true);
        if (valid) jump(choice.use);
        else announce("The uses changed. Choose the location again.");
      });
      menu.append(item);
    }
    document.body.append(menu);
    const rect = button.getBoundingClientRect(), width = menu.offsetWidth, height = menu.offsetHeight;
    Object.assign(menu.style, { left: Math.max(8, Math.min(rect.left, view.innerWidth - width - 8)) + "px",
      top: Math.max(8, rect.top - height - 6) + "px" });
    button.setAttribute("aria-expanded", "true");
    menu.querySelector("button")?.focus({ preventScroll: true });
  }
  function showPlacement(root, button, card) {
    if (!edits?.writable || !currentCard(root, card)) { release(); return; }
    view.clearTimeout(pressTimer); pressTimer = null;
    acquire();
    // selectionchange can still be on its way when the button is pressed from the keyboard.
    clearLibraryPlacementWarning(button);
    rememberSelection();
    if (libraryWordsStale(document, model())) { release(); warnLibraryPlacement(button, "The selected words changed. Select them again.", "⚠ Words changed"); return; }
    const kept = libraryWords(document, model());
    if (kept) {
      const source = captureLibraryCard(model(), catalog(), card);
      if (!source) { release(); return; }
      const target = kept.target;
      const focus = { selector: '[data-z41-card=' + JSON.stringify(card.clipId) + '] [data-fplace]' };
      const intent = { kind: "library-selected", source, target };
      const info = active = { button, root, card, pending: true };
      void edits.placeFootage(intent, { undoFocus: focus, after: focus,
        current: () => active === info && edits.writable && currentCard(root, card) &&
          Boolean(resolveWordDrop(model(), target)) &&
          JSON.stringify(libraryWords(document, model())?.target) === JSON.stringify(target) }).then(result => {
          if (!result?.ok && !result?.committed && active === info) {
            const stale = !resolveWordDrop(model(), target);
            warnLibraryPlacement(button, result?.message || "Footage could not be added. Try again.",
              stale ? "⚠ Words changed" : result?.trimRefused ? "⚠ Trim not saved" : "⚠ Add · try again");
          }
        }).finally(() => { if (active === info) close(false); });
      return;
    }
    const chooser = footageChoices(model(), catalog(), card, selected);
    if (!chooser) { release(); return; }
    claimOverlay(document, close);
    const ui = renderPlacementDialog(document, ctx.viewport(), chooser);
    const background = [...frame.children].map(node => [node, node.inert]);
    for (const [node] of background) node.inert = true;
    frame.append(ui.scrim);
    const info = active = { node: ui.scrim, button, root, card, ui, background, pending: false };
    ui.cancel.addEventListener("click", () => { if (!info.pending) close(true); });
    ui.go.addEventListener("click", async () => {
      const intent = ui.intent();
      if (active !== info || info.pending || !intent || !edits.writable || !currentCard(root, card)) return;
      info.pending = true;
      ui.setBusy(true);
      const focus = { selector: '[data-z41-card=' + JSON.stringify(card.clipId) + '] [data-fplace]' };
      try {
        const result = await edits.placeFootage(intent, { undoFocus: focus, after: focus,
          current: () => active === info && edits.writable && currentCard(root, card) });
        if (!result?.ok && !result?.committed && active === info) {
          warnLibraryPlacement(button, result?.message || "Footage could not be added. Try again.",
            result?.trimRefused ? "⚠ Trim not saved" : "⚠ Add · try again");
        }
      } finally {
        if (active === info) close(true);
      }
    });
    ui.focus();
  }
  const trigger = target => {
    const button = target?.closest?.("[data-fplace], [data-fpill]");
    const root = button?.closest("[data-z41-card]");
    return root && list.contains(root) && owned(root) && !button.hasAttribute("data-z41-unwired") ? { button, root, card: owned(root) } : null;
  };
  function click(event) {
    const hit = trigger(event.target);
    if (!hit) return;
    event.preventDefault();
    event.stopPropagation();
    if (active?.pending) return;
    if (active?.button === hit.button) { close(true); return; }
    if (active) close(false);
    if (hit.button.hasAttribute("data-fplace")) showPlacement(hit.root, hit.button, hit.card);
    else { release(); showUses(hit.root, hit.button, hit.card); }
  }
  function pointerdown(event) {
    if (active?.node && !active.node.contains(event.target) && !active.button.contains(event.target) && !active.ui) close(false);
    // r36: a press outside the placement window dismisses it. Focus returns to Place in script….
    if (active?.ui && !active.pending && !active.ui.dialog.contains(event.target)) { event.preventDefault(); close(true); return; }
    const script = ctx.slots.get("z20Root");
    if (script?.contains(event.target) && !active?.pending && !event.target.closest?.("[data-cmt-selbar]")) {
      trackLibraryWords(document, script, model(), { clear: true });
      refreshLibraryButtons(document, model(), saved.runtimePace?.wpm);
    }
    const hit = trigger(event.target);
    if (!active && hit?.button.hasAttribute("data-fplace") && event.button === 0) { rememberSelection(); acquire(); }
  }
  function pointerend() {
    if (!active && hold) pressTimer = view.setTimeout(release, 0);
  }
  function keydown(event) {
    if (!active) {
      const script = ctx.slots.get("z20Root");
      if (script?.contains(event.target) && !event.shiftKey && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "Escape"].includes(event.key)) {
        trackLibraryWords(document, script, model(), { clear: true });
        refreshLibraryButtons(document, model(), saved.runtimePace?.wpm);
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault(); event.stopImmediatePropagation();
      if (!active.pending) close(true);
    } else if (active.ui) {
      if ((event.ctrlKey || event.metaKey) && ["z", "y"].includes(event.key.toLowerCase())) event.stopImmediatePropagation();
      if (event.key === "Tab") {
        const nodes = [...active.ui.dialog.querySelectorAll("input, button")].filter(node => !node.disabled);
        const at = nodes.indexOf(document.activeElement);
        if (at < 0 || (event.shiftKey ? at === 0 : at === nodes.length - 1)) {
          event.preventDefault(); nodes[event.shiftKey ? nodes.length - 1 : 0]?.focus();
        }
      }
    } else if (active.node && ["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
      const items = [...active.node.querySelectorAll("button")], at = items.indexOf(document.activeElement);
      if (at < 0) return;
      event.preventDefault();
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
        (at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next]?.focus({ preventScroll: true });
    }
  }
  function focusin(event) {
    if (active?.node && !active.ui && !active.node.contains(event.target) && event.target !== active.button) close(false);
    if (active?.ui && !active.ui.dialog.contains(event.target)) active.ui.focus();
  }
  const listeners = [[list, "click", click], [document, "selectionchange", rememberSelection],
    [document, "pointerdown", pointerdown, true], [document, "pointerup", pointerend, true],
    [document, "pointercancel", pointerend, true], [document, "focusin", focusin, true],
    [view, "keydown", keydown, true]];
  for (const [target, type, handler, capture] of listeners) target.addEventListener(type, handler, capture);
  return { close, refresh, dispose() {
    disposed = true;
    close(false);
    for (const [target, type, handler, capture] of listeners) target.removeEventListener(type, handler, capture);
    list.querySelector("[data-z41-use-status]")?.remove();
  } };
}
