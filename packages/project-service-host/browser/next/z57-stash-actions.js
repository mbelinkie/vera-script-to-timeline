import { claimOverlay, releaseOverlay } from "./z64-overlays.js";
// DF-57 (#1164), slice 1: stashing a row from its ⋯, as S03 r29 (carried in r36)
// does it. Lifted from r36: the row actions menu's own box (a shell) and one menu
// item, repeated per action. Stash runs the model's own `stash_rows` through the
// DF-50 writer, so it saves, joins Undo and redraws the Stash panel like any edit.
// Delete and range use the same writer; audio stays inert.
import * as item from "./z57-row-item.generated.js";
import * as shell from "./z57-row-menu.generated.js";
import { z20Blocks } from "./z20-model.js";
import { captureRowRange, rowActionFor, rowDeleteNeedsConfirmation, sameRowIntent } from "./z57-row-range.js";
import { mountRowRange } from "./z57-row-range-controller.js";
import { gapBeside } from "./z50-script-writer.js";

const menuWidth = 280;
const quoted = name => "“" + name + "”";
// r36's own ids: "rm-" + safeId(row), as z20-row-frame.js gives the ⋯.
const safeId = id => String(id).replace(/[^A-Za-z0-9_-]/gu, "_");
const words = text => String(text ?? "").replace(/\[[^\]]*\]/gu, " ").split(/\s+/u).filter(Boolean);

/** r36 stReturnLabel, read from the saved row's Stash origin (what stash_rows will do with it). */
export function stashReturnLabel(row) {
  const origin = row?.stashOrigin;
  if (origin?.sourceNoteRowId) {
    return origin.returnEligible ? "Removes this copy; the note stays in Stash" : "Saves this row in Stash (its link to the note ended)";
  }
  if (origin?.returnEligible && origin.kind === "note") return "Returns as a note";
  if (origin?.returnEligible && origin.kind === "clip") return "Returns as a clip";
  return "Returns as a row (edited)";
}

/** r36 cmRMVals for one ordinary row: the menu's actions, in r36's order. */
export function rowMenuItems(row) {
  const spoken = words(row?.text).length > 0;
  const populated = rowDeleteNeedsConfirmation(row);
  return [
    { key: "stash", label: "Stash", sub: "Leaves the script and build. " + stashReturnLabel(row) + ".", wired: true },
    { key: "music", label: spoken ? "Add audio bed starting in this row" : "Add audio starting at this row’s start",
      sub: spoken ? "" : "The visual keeps its own hold; the audio can continue into the next row.", wired: false },
    { key: "delete", label: "Delete row", sub: populated ? "Asks first." : "Empty row. Undo stays available.", wired: true },
    { key: "range", label: "Select range", sub: "This row starts the range; the next row you choose in this section ends it.", wired: true },
    { key: "add-wall", label: "Add Wall of Text row below", sub: "", wired: true },
  ];
}

/** r36 cmRMOpen: under the ⋯, right edges aligned, inside the scroller's content. */
export function menuPlacement(scroller, button) {
  return {
    top: Math.round(button.bottom - scroller.top + scroller.scrollTop + 4),
    left: Math.round(Math.max(8, Math.min(button.right - scroller.left - menuWidth, scroller.clientWidth - menuWidth - 8))),
  };
}

export function stashCommand(rowId, newId = () => crypto.randomUUID()) {
  return { kind: "stash_rows", rowIds: [rowId], bundleId: newId() };
}

export function renderRowMenu(document, viewport, name, items) {
  const menu = shell.instantiate(document, viewport, { "0:data-cmt-rm": "1", "0:aria-label": "Row actions for " + name });
  for (const action of items) {
    const entry = item.instantiate(document, viewport,
      { "0:data-cmt-rm-item": action.key, "0.0.0.0:text": action.label, "0.1.0.0:text": action.sub });
    // No helper line, no empty span: the label then centres (#1934 row menu).
    if (!action.sub) entry.children[1].remove();
    if (!action.wired) entry.setAttribute("data-z57-unwired", "");
    menu.append(entry);
  }
  return menu;
}

// What outlives a remount. Every edit, and leaving prose after typing, redraws
// every region (z50-typing remount), so an open menu reopens on the redrawn ⋯.
// Hold the blur refresh until a physical trigger click has opened the menu.
const carriedMenus = new WeakMap();
const pendingOwners = new WeakSet();

/**
 * Row ⋯ opens the menu; Escape, a press outside, focus elsewhere or a second press
 * closes it. `scroller()` is looked up on each open: DF-12 rebuilds the page scroller
 * when the viewport crosses the compact breakpoint, and `onResize` closes the menu then.
 */
export function mountRowMenu({ root, scroller, edits, viewport, onResize = () => {} }) {
  const document = root.ownerDocument;
  let open = null, disposed = false, press = null, release = null, timer = null;
  const identity = () => JSON.stringify([edits.state()?.document?.projectId, edits.state()?.document?.id]);
  const owner = identity();
  const live = () => !disposed && edits.writable && identity() === owner;
  const busy = () => pendingOwners.has(edits);
  const clearPress = () => {
    globalThis.clearTimeout(timer);
    timer = null;
    press = null;
    const done = release;
    release = null;
    void done?.();
  };
  const buttons = () => root.querySelectorAll("[data-rowmenu]");
  const buttonFor = rowId => [...buttons()].find(button => button.getAttribute("data-rowmenu") === rowId);
  for (const button of buttons()) {
    button.removeAttribute("data-z20-unwired");
    button.setAttribute("aria-expanded", "false");
  }
  const close = (focus) => {
    releaseOverlay(document, close);
    if (!open) return;
    const { menu, button } = open;
    open = null;
    menu.removeEventListener("click", click);
    menu.remove();
    button.setAttribute("aria-expanded", "false");
    if (focus) button.focus();
  };
  const show = (button) => {
    if (!live() || busy()) return;
    const rowId = button.getAttribute("data-rowmenu");
    const saved = edits.state()?.document.activeDraft.blocks.find(block => block.id === rowId);
    const block = edits.state() && z20Blocks(edits.state().document).find(entry => entry.id === rowId);
    const host = scroller();
    if (!saved || !block || !host?.contains(button)) return;
    claimOverlay(document, close);
    const menu = renderRowMenu(document, viewport(), quoted(block.name), rowMenuItems(saved));
    const box = host.getBoundingClientRect();
    const { top, left } = menuPlacement({ top: box.top, left: box.left, clientWidth: host.clientWidth,
      scrollTop: host.scrollTop }, button.getBoundingClientRect());
    menu.style.top = top + "px";
    menu.style.left = left + "px";
    menu.addEventListener("click", click);
    host.append(menu);
    button.setAttribute("aria-expanded", "true");
    open = { menu, button, rowId, name: block.name,
      intent: captureRowRange(edits.state().document, rowId, rowId),
      confirmDelete: rowDeleteNeedsConfirmation(saved) };
    menu.querySelector("[data-cmt-rm-item]")?.focus();
  };
  const focusRow = id => { if (live()) buttonFor(id)?.focus(); };
  const run = (command, label, rowId, rowIntent, after = { selector: "#next-z11-row2 [data-undo]" }) => {
    if (!live() || busy()) return;
    pendingOwners.add(edits);
    void (async () => {
      try {
        const result = await edits.action(command, label, {
          undoFocus: { selector: "#rm-" + safeId(rowId) },
          after,
          ...(rowIntent ? { rowIntent } : {}),
        });
        if (!result?.ok) focusRow(rowId);
      } finally { pendingOwners.delete(edits); }
    })();
  };
  const dispatch = (action, intent, rowId, ask) => {
    if (!live() || busy() || !intent || !sameRowIntent(edits.state()?.document, intent)) {
      focusRow(rowId); return;
    }
    if (action === "delete" && ask) {
      const count = intent.rowIds.length;
      if (!document.defaultView.confirm(count === 1 ? "Delete this row?" : "Delete " + count + " selected rows?")) {
        focusRow(rowId); return;
      }
    }
    if (!live() || !sameRowIntent(edits.state()?.document, intent)) { focusRow(rowId); return; }
    const { command, label } = rowActionFor(intent, action);
    run(command, label, rowId, intent);
  };
  const range = mountRowRange({ root, edits, buttonFor, dispatch, busy });
  const pick = entry => {
    if (!open || !open.menu.contains(entry) || !live() || busy() || entry.hasAttribute("data-z57-unwired")) return;
    const { rowId, name, intent, confirmDelete } = open;
    const key = entry.getAttribute("data-cmt-rm-item");
    if (!["stash", "delete", "range", "add-wall"].includes(key)) return;
    close(false);
    if (key === "stash") run(stashCommand(rowId), "Stash " + quoted(name), rowId);
    else if (key === "delete") dispatch("delete", intent, rowId, confirmDelete);
    else if (key === "add-wall") {
      const destination = gapBeside(edits.state().document.activeDraft.blocks, rowId, true);
      if (!destination) { focusRow(rowId); return; }
      const id = crypto.randomUUID();
      run({ kind: "create_row", destination, row: {
        type: "visual_only", id, orderKey: "row-" + id, version: 1,
        payload: { kind: "visual", payloadId: crypto.randomUUID(), pictureKind: "wall_of_text",
          source: { kind: "wall_of_text", text: "" }, audioPolicy: "mute" },
        visualOnlyTiming: { kind: "visual_only" },
      } }, "Add Wall of Text row", rowId, null, { find: () => {
        const copy = document.querySelector(`[data-rowid="${id}"] [data-wall-copy]`);
        if (!copy) return null;
        copy.open = true;
        return copy.querySelector("textarea");
      } });
    } else if (!range.start(rowId, intent)) focusRow(rowId);
  };
  const click = (event) => {
    if (range.click(event)) { clearPress(); return; }
    const button = event.target.closest?.("[data-rowmenu]");
    if (button && root.contains(button)) {
      const same = open?.button === button;
      close(same);
      if (!same) show(button);
      clearPress();
      return;
    }
    const entry = event.target.closest?.("[data-cmt-rm] [data-cmt-rm-item]");
    if (entry) pick(entry);
  };
  const pointerdown = event => {
    clearPress();
    const button = event.target.closest?.("[data-rowmenu]");
    if (button && root.contains(button) && event.button === 0 && event.isPrimary !== false && live() && !busy()) {
      release = edits.holdBlurRefresh?.();
      press = { button, pointerId: event.pointerId };
    }
    if (open && !open.menu.contains(event.target) && !open.button.contains(event.target)) close(false);
  };
  const endPress = event => {
    if (!press || (event.pointerId != null && event.pointerId !== press.pointerId)) return;
    if (event.type === "pointerup" && press.button.contains(event.target)) timer = globalThis.setTimeout(clearPress, 0);
    else clearPress();
  };
  // Focus moves to the trigger before its second click can toggle the menu.
  const focusin = (event) => {
    if (open && event.target !== open.button && !open.menu.contains(event.target)) close(false);
  };
  const keydown = (event) => {
    if (!open || event.isComposing || !(open.menu.contains(event.target) || event.target === open.button)) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); return; }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const entries = [...open.menu.querySelectorAll("[data-cmt-rm-item]")];
    const at = entries.indexOf(document.activeElement), down = event.key === "ArrowDown";
    event.preventDefault();
    entries[at < 0 ? (down ? 0 : entries.length - 1) : (at + (down ? 1 : entries.length - 1)) % entries.length].focus();
  };
  const cancel = () => { clearPress(); close(false); range.close(false); };
  root.addEventListener("click", click);
  document.addEventListener("pointerdown", pointerdown, true);
  document.addEventListener("pointerup", endPress, true);
  document.addEventListener("pointercancel", endPress, true);
  document.addEventListener("focusin", focusin, true);
  document.addEventListener("keydown", keydown, true);
  document.defaultView.addEventListener("blur", cancel);
  onResize(cancel);
  const carried = carriedMenus.get(edits);
  carriedMenus.delete(edits);
  if (carried?.owner === owner && live()) {
    const button = buttonFor(carried.rowId);
    if (button) show(button);
  }
  return () => {
    if (open && live() && !busy()) carriedMenus.set(edits, { owner, rowId: open.rowId });
    disposed = true;
    cancel();
    range.dispose();
    root.removeEventListener("click", click);
    document.removeEventListener("pointerdown", pointerdown, true);
    document.removeEventListener("pointerup", endPress, true);
    document.removeEventListener("pointercancel", endPress, true);
    document.removeEventListener("focusin", focusin, true);
    document.removeEventListener("keydown", keydown, true);
    document.defaultView.removeEventListener("blur", cancel);
  };
}
