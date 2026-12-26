// DF-57: inline Stash item menu and modal destination picker. All choices and
// captured write intent come from the saved model; only the edit controller writes.
import * as menuTemplate from "./z57-stash-menu.generated.js";
import * as itemTemplate from "./z57-stash-item.generated.js";
import * as scrimTemplate from "./z57-place-scrim.generated.js";
import * as dialogTemplate from "./z57-place-dialog.generated.js";
import * as gapTemplate from "./z57-place-gap.generated.js";
import * as headingTemplate from "./z57-place-heading.generated.js";
import { createPlacementChooser, filterChoices, placementIntent, placementFocus, stashMenuItems } from "./z57-placement-model.js";

// Direct Restore is a captured choice just like a placement dialog. Never
// derive its destination again on a later head or dispatch in read-only mode.
export async function restoreExtra(edits, intent, item) {
  if (!edits?.writable || !intent || !item || intent.rowIds[0] !== item.id) return { ok: false };
  return edits.placement(intent, "Restore " + item.sum, {
    undoFocus: { selector: '[data-xrestore=' + JSON.stringify(item.id) + ']' },
    after: { selector: '[data-rowmenu=' + JSON.stringify(item.id) + ']' },
  });
}

export function renderStashMenu(document, viewport, trigger, items) {
  const menu = menuTemplate.instantiate(document, viewport, {
    "0:data-smenu": trigger.getAttribute("data-more"),
    "0:aria-label": trigger.getAttribute("aria-label"),
  });
  const level = Number(trigger.closest("[data-sitem]").getAttribute("aria-level"));
  menu.style.marginLeft = (16 + Math.min(Math.max(0, level - 1), 2) * 10) + "px";
  for (const action of items) {
    const button = itemTemplate.instantiate(document, viewport, {
      "0:data-sact": action.key, "0.0.0.0:text": action.label,
    });
    // Unsupported actions retain their design labels but are never dispatched.
    button.setAttribute("aria-disabled", String(!action.wired && ["place", "copy"].includes(action.key)));
    if (!action.wired) button.setAttribute("data-z57-unwired", "");
    menu.append(button);
  }
  return menu;
}

const selector = '[data-cmt-stash] [data-more]:not([data-z44-unwired]):not([data-z68-unwired])';
const directRestoreSelector = '[data-z68-extras] [data-xrestore]:not([data-z68-unwired])';
const findTrigger = (host, id) => [...host.querySelectorAll(selector)].find(el => el.getAttribute("data-more") === id);
const html = (document, tag, text) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
};

// Each text and attribute slot is explicitly bound. The source sample is never
// used as live content. The radiogroup is a lift boundary with repeated choices.
function templateValues(template, viewport, resolve) {
  return Object.fromEntries(template.variants[viewport].slots.map(slot => {
    const value = resolve(slot);
    if (value === undefined) throw Error("Unknown Stash placement binding: " + slot.key);
    return [slot.key, String(value)];
  }));
}

export function renderPlacementDialog(document, viewport, chooser) {
  const title = "Place in script";
  const scrim = scrimTemplate.instantiate(document, viewport, {});
  // These paths are the static source chrome and the dynamic source/count
  // fields. Radio choices are separately instantiated from the same archive.
  const dialog = dialogTemplate.instantiate(document, viewport, templateValues(dialogTemplate, viewport, slot => {
    const { key, kind } = slot;
    if (kind === "data-place" || kind === "data-incl" || kind === "data-placecount" ||
        kind === "data-placeq" || kind === "data-placecancel" || kind === "data-placego") return "1";
    if (kind === "aria-label") return key.startsWith("0:") ? title :
      key.startsWith("0.1.") ? "Filter destinations by row or section text" : "Where in the script";
    if (kind === "aria-modal") return "true";
    if (kind === "placeholder") return "Filter destinations";
    if (kind === "value") return "";
    if (kind === "aria-disabled") return "false";
    if (kind === "text") {
      if (key.startsWith("0.0.0.")) return title;
      if (key.startsWith("0.0.1.")) return chooser.source;
      if (key.startsWith("0.0.2.")) return "Include items below";
      if (key.startsWith("0.0.3.")) return chooser.withChildren.label;
      if (key.startsWith("0.3.0.")) return "Cancel";
      if (key.startsWith("0.3.1.")) return "Place here";
    }
    return undefined;
  }));
  const include = dialog.querySelector("[data-incl]");
  if (!chooser.includeEnabled) include?.closest("label").remove();
  else { include.disabled = false; include.checked = true; }
  const search = dialog.querySelector("[data-placeq]");
  const list = dialog.querySelector('[role="radiogroup"]');
  const count = dialog.querySelector("[data-placecount]");
  const go = dialog.querySelector("[data-placego]");
  const cancel = dialog.querySelector("[data-placecancel]");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-label", title);
  count.setAttribute("role", "status");
  search.disabled = false;
  search.setAttribute("type", "search");
  search.setAttribute("placeholder", "Filter destinations");
  list.setAttribute("role", "radiogroup");
  list.setAttribute("aria-label", "Where in the script");
  go.setAttribute("type", "button");
  cancel.setAttribute("type", "button");
  scrim.append(dialog);
  let selectedKey = chooser.choices[0]?.key ?? null;
  let query = "", includeChildren = true;
  let none = null, busy = false;
  const updateConfirm = () => {
    const intent = placementIntent(chooser, query, selectedKey, includeChildren);
    go.setAttribute("aria-disabled", String(busy || !intent));
    go.disabled = busy || !intent;
    const label = (includeChildren ? chooser.withChildren : chooser.withoutChildren).label;
    count.querySelector("span").textContent = label;
  };
  function renderChoices() {
    const filtered = filterChoices(chooser.choices, query, selectedKey);
    selectedKey = filtered.selectedKey;
    list.replaceChildren();
    none?.remove();
    none = null;
    if (!filtered.visible.length) {
      none = html(document, "span", "No destinations match.");
      none.setAttribute("data-placenone", "1");
      list.before(none);
    }
    let section = Symbol("none");
    for (const choice of filtered.visible) {
      if (section !== choice.sectionId) {
        section = choice.sectionId;
        list.append(headingTemplate.instantiate(document, viewport,
          templateValues(headingTemplate, viewport, slot => slot.kind === "text" ? choice.section : undefined)));
      }
      const gap = gapTemplate.instantiate(document, viewport, templateValues(gapTemplate, viewport, slot => {
        if (slot.kind === "data-gap") return choice.key;
        if (slot.kind === "text") return choice.label;
        if (slot.kind === "name") return "stgap";
        return undefined;
      }));
      const radio = gap.querySelector("input");
      radio.disabled = false;
      radio.type = "radio";
      radio.name = "stgap";
      radio.checked = choice.key === selectedKey;
      radio.addEventListener("change", () => {
        if (radio.checked && !busy) { selectedKey = choice.key; updateConfirm(); }
      });
      list.append(gap);
    }
    updateConfirm();
  }
  search.addEventListener("input", () => { query = search.value; renderChoices(); });
  if (chooser.includeEnabled) include.addEventListener("change", () => {
    includeChildren = include.checked; updateConfirm();
  });
  renderChoices();
  return {
    scrim, dialog, go, cancel,
    focus() { (list.querySelector("input:checked") ?? search).focus(); },
    intent: () => busy ? null : placementIntent(chooser, query, selectedKey, includeChildren),
    setBusy(value) {
      busy = value;
      for (const node of dialog.querySelectorAll("input, button")) node.disabled = value;
      dialog.setAttribute("aria-busy", String(value));
      updateConfirm();
    },
  };
}

// Keep the pending guard across a successful writer remount. The edit writer
// also guards uncertain outcomes and stale captured snapshots independently.
let pending = false;
// Only logical identity may survive a redraw, scoped to the current edit owner.
const carriedMenus = new WeakMap();
const fresh = press => press && performance.now() - press.at < 1000;
export function mountStashPlacement({ host, frame, edits, viewport, onResize }) {
  const document = host.ownerDocument;
  let open = null, modal = null, disposed = false, pressed = null, consumed = null;
  const project = edits.state()?.document?.id;
  let release = null, clickTimer = null, restorePress = null;
  const clearPress = () => {
    globalThis.clearTimeout(clickTimer);
    clickTimer = null;
    pressed = consumed = restorePress = null;
    const done = release;
    release = null;
    void done?.();
  };
  const liveTrigger = target => {
    const trigger = target.closest?.(selector);
    return trigger && host.contains(trigger) ? trigger : null;
  };
  const closeMenu = (focus = false) => {
    if (!open) return;
    const { menu, trigger, row } = open;
    open = null;
    menu.remove();
    row.removeAttribute("data-z57-menu-open");
    trigger.setAttribute("aria-expanded", "false");
    if (focus) trigger.focus();
  };
  const showMenu = trigger => {
    if (!edits.writable || pending || modal) return;
    const id = trigger.getAttribute("data-more");
    const items = stashMenuItems(edits.state()?.document, id);
    if (!items.length) return;
    const row = trigger.closest("[data-sitem]");
    const menu = renderStashMenu(document, viewport(), trigger, items);
    row.after(menu);
    row.setAttribute("data-z57-menu-open", "");
    trigger.setAttribute("aria-expanded", "true");
    open = { menu, trigger, row, id, items };
    menu.querySelector("[data-sact]")?.focus();
  };
  function closeModal(focus = true) {
    if (!modal) return;
    const { ui, id, background } = modal;
    modal = null;
    ui.scrim.remove();
    for (const [node, wasInert] of background) node.inert = wasInert;
    if (focus) findTrigger(host, id)?.focus();
  }
  function showModal(id, copy) {
    const chooser = createPlacementChooser(edits.state()?.document, id, copy);
    if (!chooser || !edits.writable || pending) { findTrigger(host, id)?.focus(); return; }
    const ui = renderPlacementDialog(document, viewport(), chooser);
    // Keep keyboard and pointer interaction inside this real modal, including
    // the page's global Undo and row-action controls.
    const background = [...frame.children].map(node => [node, node.inert]);
    for (const [node] of background) node.inert = true;
    frame.append(ui.scrim);
    modal = { id, chooser, ui, background };
    ui.cancel.addEventListener("click", () => { if (!pending) closeModal(); });
    ui.go.addEventListener("click", async () => {
      if (pending || !edits.writable || modal?.ui !== ui) return;
      const intent = ui.intent();
      if (!intent) return;
      pending = true;
      ui.setBusy(true);
      try {
        const label = (copy ? "Copy " : "Place ") + "“" + chooser.source + "”";
        const result = await edits.placement(intent, label, placementFocus(chooser));
        if (!result?.ok && !disposed) closeModal();
      } finally {
        pending = false;
        if (modal?.ui === ui) { ui.setBusy(false); closeModal(); }
      }
    });
    ui.focus();
  }
  const click = event => {
    const trigger = liveTrigger(event.target);
    if (trigger) {
      const trailing = fresh(consumed) && consumed.id === trigger.getAttribute("data-more") &&
        event.detail > 0 && (event.pointerId == null || event.pointerId === consumed.pointerId);
      if (!(trailing && open?.trigger === trigger)) {
        const same = open?.trigger === trigger;
        closeMenu(same);
        if (!same) showMenu(trigger);
      }
      // Release only after the menu is open, so the blur refresh carries an
      // actual menu rather than replacing the trigger mid-gesture.
      clearPress();
      return;
    }
    clearPress();
    const button = event.target.closest?.("[data-sact]");
    if (!open || !button || !open.menu.contains(button)) return;
    const action = open.items.find(item => item.key === button.getAttribute("data-sact"));
    if (!action?.wired || pending || !edits.writable) return;
    const { id } = open;
    closeMenu(false);
    showModal(id, action.key === "copy");
  };
  const pointerdown = event => {
    clearPress();
    const direct = event.target.closest?.(directRestoreSelector);
    if (direct && host.contains(direct) && event.button === 0 && event.isPrimary !== false && edits.writable && !pending && !modal) {
      release = edits.holdBlurRefresh?.();
      restorePress = { trigger: direct, pointerId: event.pointerId };
    }
    const trigger = liveTrigger(event.target);
    if (trigger && event.button === 0 && event.isPrimary !== false && edits.writable && !pending && !modal) {
      // Typing blur can redraw the entire Stash between pointerdown and click.
      // Use the writer's existing gesture hold instead of depending on the
      // renderer finishing that redraw before the physical click arrives.
      release = edits.holdBlurRefresh?.();
      pressed = { id: trigger.getAttribute("data-more"), at: performance.now(), pointerId: event.pointerId };
    }
    if (open && !open.menu.contains(event.target) && !open.trigger.contains(event.target)) closeMenu();
  };
  const cancelPress = event => {
    if (restorePress) {
      if (event.pointerId != null && event.pointerId !== restorePress.pointerId) return;
      if (event.type === "pointerup" && restorePress.trigger.contains(event.target)) clickTimer = globalThis.setTimeout(clearPress, 0);
      else clearPress();
      return;
    }
    const press = pressed ?? consumed;
    if (!press || (event.pointerId != null && event.pointerId !== press.pointerId)) return;
    if (event.type === "pointerup" && liveTrigger(event.target)?.getAttribute("data-more") === press.id) {
      // A native click normally follows pointerup. Do not hold the writer
      // indefinitely if the browser suppresses that click.
      clickTimer = globalThis.setTimeout(clearPress, 0);
      return;
    }
    if (consumed && open?.id === consumed.id) closeMenu();
    clearPress();
  };
  const focusin = event => {
    if (open && event.target !== open.trigger && !open.menu.contains(event.target)) {
      closeMenu(); clearPress();
    } else if (pressed && !open && liveTrigger(event.target)?.getAttribute("data-more") !== pressed.id) {
      clearPress();
    }
    if (modal && !modal.ui.dialog.contains(event.target)) modal.ui.focus();
  };
  const keydown = event => {
    clearPress();
    if (modal) {
      if (event.key === "Escape") {
        event.preventDefault(); event.stopImmediatePropagation();
        if (!pending) closeModal();
      } else if (event.key === "Tab") {
        const nodes = [...modal.ui.dialog.querySelectorAll("input, button")].filter(node => !node.disabled);
        if (!nodes.length) { event.preventDefault(); return; }
        const at = nodes.indexOf(document.activeElement);
        if (at < 0 || (event.shiftKey ? at === 0 : at === nodes.length - 1)) {
          event.preventDefault();
          nodes[event.shiftKey ? nodes.length - 1 : 0].focus();
        }
      } else if ((event.ctrlKey || event.metaKey) && ["z", "y"].includes(event.key.toLowerCase())) {
        // Native search editing stays available, but not the global script Undo.
        event.stopImmediatePropagation();
      }
      return;
    }
    if (!open || !(open.menu.contains(event.target) || event.target === open.trigger)) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeMenu(true); return; }
    if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
    const entries = [...open.menu.querySelectorAll("[data-sact]")];
    const at = entries.indexOf(document.activeElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    event.preventDefault();
    entries[at < 0 ? (step === 1 ? 0 : entries.length - 1) : (at + step + entries.length) % entries.length].focus();
  };
  const windowBlur = () => { clearPress(); closeMenu(); };
  host.addEventListener("click", click);
  document.addEventListener("pointerdown", pointerdown, true);
  document.addEventListener("pointerup", cancelPress, true);
  document.addEventListener("pointercancel", cancelPress, true);
  document.addEventListener("focusin", focusin, true);
  document.defaultView.addEventListener("keydown", keydown, true);
  document.defaultView.addEventListener("blur", windowBlur);
  onResize(() => {
    clearPress();
    closeMenu();
    if (!pending) { closeModal(); return; }
    if (!modal) return;
    // A compact resize can replace frame children while the save is in flight.
    for (const node of frame.children) {
      if (node === modal.ui.scrim || modal.background.some(([prior]) => prior === node)) continue;
      modal.background.push([node, node.inert]);
      node.inert = true;
    }
  });
  const carried = carriedMenus.get(edits);
  carriedMenus.delete(edits);
  if (carried && carried.project === project && edits.writable && !pending) {
    const trigger = findTrigger(host, carried.id);
    if (trigger && (!carried.press || fresh(carried.press))) {
      showMenu(trigger);
      if (open && carried.press) consumed = carried.press;
    }
  }
  return () => {
    disposed = true;
    if (edits.writable && !pending && !modal) {
      const press = fresh(consumed) ? consumed : !open && fresh(pressed) ? pressed : null;
      if (open || press) carriedMenus.set(edits, { id: open?.id ?? press.id, press, project });
    }
    clearPress();
    closeMenu();
    closeModal(false);
    host.removeEventListener("click", click);
    document.removeEventListener("pointerdown", pointerdown, true);
    document.removeEventListener("pointerup", cancelPress, true);
    document.removeEventListener("pointercancel", cancelPress, true);
    document.removeEventListener("focusin", focusin, true);
    document.defaultView.removeEventListener("keydown", keydown, true);
    document.defaultView.removeEventListener("blur", windowBlur);
  };
}
