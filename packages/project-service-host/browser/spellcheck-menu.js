import { replaceExact, usableSuggestion } from "./spellcheck-core.js";
import { isProjectDictionaryWord } from "./spellcheck-dictionary-key.js";

// Editor-owned adapter registration: the menu never writes a document or
// synthesizes an independent save/undo transaction.
export function spellingAdapter(field, hit) {
  const detail = { hit, adapter: null };
  field.dispatchEvent(new field.ownerDocument.defaultView.CustomEvent("vera-spelling-prepare", { bubbles: true, detail }));
  return detail.adapter;
}
export function suggestionsFrom(reply) {
  return [...new Set((Array.isArray(reply?.suggestions) ? reply.suggestions : []).filter(usableSuggestion))].slice(0, 5);
}
export function replacementFor(hit, suggestion) {
  const flag = hit.item.flag;
  const after = replaceExact(hit.text, flag, suggestion);
  return after === null || after === hit.text ? null : { start: flag.start, end: flag.replaceEnd, text: suggestion, after };
}
export function performSpellingReplacement(controller, hit, adapter, suggestion) {
  const edit = replacementFor(hit, suggestion);
  return !!edit && controller.valid(hit) && adapter.valid() && adapter.replace(edit) !== false;
}

/** `claim` and `release` let a page treat this like its other open menus. */
export function mountSpellcheckMenu(document, controller, { claim, release } = {}) {
  const view = document.defaultView;
  let active = null, pressed = null;
  const fieldFor = target => target?.closest?.("[data-vera-spelling]");
  const valid = menu => controller.valid(menu.hit) && menu.adapter.valid();
  function close(restore = false) {
    const menu = active;
    active = null;
    if (!menu) return;
    release?.(dismiss);
    const focus = restore && valid(menu);
    if (focus) menu.hit.field.focus({ preventScroll: true });
    menu.node.remove();
    menu.adapter.release?.();
  }
  const unsubscribe = controller.subscribeInvalidation(() => {
    if (active && !valid(active)) close();
    if (pressed && !controller.valid(pressed)) pressed = null;
  });
  function pointerdown(event) {
    if (active?.node.contains(event.target)) return;
    close(true);
    pressed = null;
    if (event.button !== 2) return;
    const field = fieldFor(event.target);
    if (field) pressed = controller.capture(field, event.clientX, event.clientY);
    // Preserve the editor/caret until the contextmenu event consumes this hit.
    if (pressed) event.preventDefault();
  }
  function contextmenu(event) {
    const field = fieldFor(event.target);
    const hit = field && pressed?.field === field && controller.valid(pressed) &&
      [...pressed.item.range.getClientRects()].some(r => event.clientX >= r.left && event.clientX < r.right &&
        event.clientY >= r.top && event.clientY < r.bottom) ? pressed :
      field && controller.capture(field, event.clientX, event.clientY);
    pressed = null;
    if (!hit) { close(); return; }
    close();
    const adapter = spellingAdapter(field, hit);
    if (!adapter?.valid() || !controller.valid(hit)) { adapter?.release?.(); return; }
    event.preventDefault();
    event.stopImmediatePropagation();
    const node = document.createElement("div");
    node.className = "vera-spelling-menu";
    node.dataset.veraSpellingMenu = "";
    node.setAttribute("role", "menu");
    node.setAttribute("aria-label", "Spelling suggestions");
    const options = document.createElement("div");
    const status = document.createElement("div");
    status.className = "vera-spelling-status";
    status.setAttribute("role", "status");
    status.textContent = "Checking suggestions…";
    const menu = { hit, adapter, node, busy: false };
    active = menu;
    claim?.(dismiss);
    function button(label, action) {
      const b = document.createElement("button");
      b.type = "button";
      b.setAttribute("role", "menuitem");
      b.textContent = label;
      b.addEventListener("click", () => {
        if (active !== menu) return;
        if (!valid(menu)) { close(); return; }
        if (!menu.busy) void action();
      });
      return b;
    }
    function replace(suggestion) {
      // Restore the original editor before its existing edit path sets the caret.
      field.focus({ preventScroll: true });
      try { performSpellingReplacement(controller, hit, adapter, suggestion); }
      finally { close(); }
    }
    const add = button("Add to project dictionary", async () => {
      field.focus({ preventScroll: true });
      if (!valid(menu)) { close(); return; }
      menu.busy = true;
      status.textContent = "Adding…";
      const ok = await controller.add(hit.item.flag.check);
      if (active !== menu) return;
      menu.busy = false;
      if (ok) close(true);
      else { status.textContent = "Couldn't add word. Try again."; add.focus({ preventScroll: true }); }
    });
    const ignore = button("Ignore", () => {
      field.focus({ preventScroll: true });
      if (valid(menu)) controller.ignore(hit.item.flag.check);
      close();
    });
    const canAdd = isProjectDictionaryWord(hit.item.flag.check);
    node.append(options, status, ...(canAdd ? [add] : []), ignore);
    // A lower-third form may be in a modal top layer.
    (field.closest("dialog[open]") ?? document.body).append(node);
    const position = () => {
      node.style.left = Math.max(4, Math.min(event.clientX, view.innerWidth - node.offsetWidth - 4)) + "px";
      node.style.top = Math.max(4, Math.min(event.clientY, view.innerHeight - node.offsetHeight - 4)) + "px";
    };
    position();
    (canAdd ? add : ignore).focus({ preventScroll: true });
    void controller.suggest(hit.item.flag.check).then(reply => {
      if (active !== menu || !valid(menu)) return;
      const choices = suggestionsFrom(reply).filter(s => replacementFor(hit, s));
      for (const suggestion of choices) options.append(button(suggestion, () => replace(suggestion)));
      if (!menu.busy) status.textContent = choices.length ? "" : "No suggestions";
      position();
    }).catch(() => {
      if (active === menu && !menu.busy) status.textContent = "Suggestions unavailable";
    });
  }
  function keydown(event) {
    if (!active) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); close(true); return; }
    if (event.key === "Tab") { event.preventDefault(); event.stopImmediatePropagation(); close(true); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const buttons = [...active.node.querySelectorAll("button")], index = buttons.indexOf(document.activeElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 :
      (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }
  function focusin(event) {
    if (active && !active.node.contains(event.target) && event.target !== active.hit.field) close();
  }
  const dismiss = () => { pressed = null; close(); };
  const listeners = [["pointerdown", pointerdown], ["contextmenu", contextmenu], ["keydown", keydown],
    ["focusin", focusin], ["pointercancel", () => { pressed = null; }], ["scroll", event => { if (!active?.node.contains(event.target)) dismiss(); }]];
  for (const [type, fn] of listeners) document.addEventListener(type, fn, true);
  view.addEventListener("resize", dismiss);
  view.addEventListener("blur", dismiss);
  return () => {
    dismiss(); unsubscribe();
    for (const [type, fn] of listeners) document.removeEventListener(type, fn, true);
    view.removeEventListener("resize", dismiss);
    view.removeEventListener("blur", dismiss);
  };
}
