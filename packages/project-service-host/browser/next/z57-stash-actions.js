import { claimOverlay, releaseOverlay } from "./z64-overlays.js";
// DF-57 (#1164), slice 1: stashing a row from its ⋯, as S03 r29 (carried in r36)
// does it. Lifted from r36: the row actions menu's own box (a shell) and one menu
// item, repeated per action. Stash runs the model's own `stash_rows` through the
// DF-50 writer, so it saves, joins Undo and redraws the Stash panel like any edit.
// The other actions look exactly as designed and say "Not available yet".
import * as item from "./z57-row-item.generated.js";
import * as shell from "./z57-row-menu.generated.js";
import { z20Blocks } from "./z20-model.js";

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

// r36 counts every visual the row shows except On Camera and undefined cards.
function visualCount(row) {
  const slots = row?.primaryVisualSequence?.slots ?? [];
  const primary = slots.filter(slot => slot?.payload && !["on_camera", "undefined"].includes(slot.payload.kind)).length;
  return primary + (row?.overlayEvents?.length ?? 0) + (row?.type === "visual_only"
    ? Number(!!row.payload) + (row.additionalVisuals?.length ?? 0) : 0);
}

/** r36 cmRMVals for one ordinary row: the menu's actions, in r36's order. */
export function rowMenuItems(row) {
  const spoken = words(row?.text).length > 0;
  const populated = spoken || visualCount(row) > 0;
  return [
    { key: "stash", label: "Stash", sub: "Leaves the script and build. " + stashReturnLabel(row) + ".", wired: true },
    { key: "music", label: spoken ? "Add audio bed starting in this row" : "Add audio starting at this row’s start",
      sub: spoken ? "" : "The visual keeps its own hold; the audio can continue into the next row.", wired: false },
    { key: "delete", label: "Delete row", sub: populated ? "Asks first." : "Empty row. Undo stays available.", wired: false },
    { key: "range", label: "Select range", sub: "This row starts the range; the next row you choose in this section ends it.", wired: false },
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
    // r36 leaves an empty helper line as an empty span.
    if (!action.sub) entry.children[1].replaceChildren();
    if (!action.wired) entry.setAttribute("data-z57-unwired", "");
    menu.append(entry);
  }
  return menu;
}

// What outlives a remount. Every edit, and leaving prose after typing, redraws
// every region (z50-typing remount), so a ⋯ pressed just before it, or a menu open
// across it, reopens on the redrawn ⋯ (r36 keeps cmRM in state across renders).
let carried = null;
let pending = false;

/**
 * Row ⋯ opens the menu; Escape, a press outside, focus elsewhere or a second press
 * closes it. `scroller()` is looked up on each open: DF-12 rebuilds the page scroller
 * when the viewport crosses the compact breakpoint, and `onResize` closes the menu then.
 */
export function mountRowMenu({ root, scroller, edits, viewport, onResize = () => {} }) {
  const document = root.ownerDocument;
  let open = null, pressed = null, pressedAt = 0;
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
    menu.remove();
    button.setAttribute("aria-expanded", "false");
    if (focus) button.focus();
  };
  const show = (button) => {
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
    open = { menu, button, rowId, name: block.name };
    menu.querySelector("[data-cmt-rm-item]")?.focus();
  };
  const pick = (entry) => {
    // One Stash at a time: a second pick before the first lands would name a row already gone.
    if (!open || pending || entry.hasAttribute("data-z57-unwired")) return;
    const { rowId, name } = open;
    close(false);
    pending = true;
    void edits.action(stashCommand(rowId), "Stash " + quoted(name), {
      undoFocus: { selector: "#rm-" + safeId(rowId) },
      after: { selector: "#next-z11-row2 [data-undo]" },
    }).then(result => {
      // Refused (or a conflict): nothing redraws, so focus goes back to the ⋯ as r36's cmRMClose does.
      if (!result?.ok) document.getElementById("rm-" + safeId(rowId))?.focus();
    }).finally(() => { pending = false; });
  };
  const click = (event) => {
    const button = event.target.closest?.("[data-rowmenu]");
    if (button && root.contains(button)) {
      pressed = null;
      const same = open?.button === button;
      close(same);
      if (!same) show(button);
      return;
    }
    const entry = event.target.closest?.("[data-cmt-rm] [data-cmt-rm-item]");
    if (entry) pick(entry);
  };
  const pointerdown = (event) => {
    const button = event.target.closest?.("[data-rowmenu]");
    pressed = button && root.contains(button) ? button.getAttribute("data-rowmenu") : null;
    pressedAt = performance.now();
    if (open && !event.target.closest?.("[data-cmt-rm], [data-rowmenu]")) close(false);
  };
  // Focus moves to the trigger before its second click can toggle the menu.
  const focusin = (event) => {
    if (open && event.target !== open.button && !open.menu.contains(event.target)) close(false);
  };
  const keydown = (event) => {
    if (!open || !(open.menu.contains(event.target) || event.target === open.button)) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); return; }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const entries = [...open.menu.querySelectorAll("[data-cmt-rm-item]")];
    const at = entries.indexOf(document.activeElement), down = event.key === "ArrowDown";
    event.preventDefault();
    entries[at < 0 ? (down ? 0 : entries.length - 1) : (at + (down ? 1 : entries.length - 1)) % entries.length].focus();
  };
  root.addEventListener("click", click);
  document.addEventListener("pointerdown", pointerdown, true);
  document.addEventListener("focusin", focusin, true);
  document.addEventListener("keydown", keydown, true);
  onResize(() => close(false));
  // A menu open (or a ⋯ pressed) when the last mount went away opens again here.
  if (carried) {
    const button = buttonFor(carried);
    carried = null;
    if (button) show(button);
  }
  return () => {
    // A press counts only while its click can still be on the way (a drag off the ⋯ never clicks).
    carried = open?.rowId ?? (pressed && performance.now() - pressedAt < 1000 ? pressed : null);
    close(false);
    root.removeEventListener("click", click);
    document.removeEventListener("pointerdown", pointerdown, true);
    document.removeEventListener("focusin", focusin, true);
    document.removeEventListener("keydown", keydown, true);
  };
}
