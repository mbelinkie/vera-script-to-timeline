// #1854: named section breaks, as S03 r36 draws them (decision 106). A divider's
// Add row has a small ▾ holding Add section; a heading's ⋯ holds Rename and Delete
// break; both name the section in one inline title field. Every change is one of the
// model's own section commands through the script writer: one save and one Undo.
import { rowGaps } from "../row-model.js";
import { captureGap, resolveGap } from "./z20-gap-model.js";
import { createZ20Block } from "./z20-row-frame.js";
import { instantiate as plainHeading } from "./z20-section-viewer.generated.js";
import { claimOverlay, releaseOverlay } from "./z64-overlays.js";
import { cssZoom } from "./css-zoom.js";

const addMenuWidth = 236;
const attr = (name, value) => `[${name}=${JSON.stringify(value)}]`;
const headingFocus = id => ({ selector: "#z20-script " + attr("data-secmore", id) });
const gapSelector = capture => "#z20-script " + attr("data-z20-gap-from", capture.fromRowId) + attr("data-z20-gap-to", capture.toRowId);
const gapFocus = capture => ({ selector: gapSelector(capture) + " [data-z20-gap-more]",
  fallbackSelector: gapSelector(capture) + ' [data-z20-gap-action="add-row"]' });

/** The section's saved title for a typed one, or null when nothing should change. */
export function sectionTitle(typed, saved) {
  const title = typed.replace(/\s+/gu, " ").trim();
  return !title || typed === saved || title === saved ? null : title;
}

/** r36's menu for one heading: the script's opening heading is not a removable break. */
export function sectionMenuItems(blocks, sectionId) {
  return [{ key: "rename", label: "Rename", sub: "Edit the title in place." },
    ...(blocks.findIndex(block => block.id === sectionId) > 0
      ? [{ key: "delete", label: "Delete break", sub: "Its rows join the section above. Undo restores it." }] : [])];
}

/** The control the writer is on now, in terms that still find it after the script is redrawn. */
export function focusNow(document) {
  const active = document.activeElement;
  if (active?.id) return { selector: "#" + CSS.escape(active.id) };
  const named = element => [...element.attributes].filter(({ name }) => name.startsWith("data-") && !name.startsWith("data-df-"))
    .map(({ name, value }) => attr(name, value)).join("");
  const own = active && active !== document.body ? named(active) : "";
  const scope = active?.closest?.("[data-z20-gap-from], [data-z20-block]");
  return own ? { selector: (scope && scope !== active ? named(scope) + " " : "") + own } : null;
}

// An open menu or a title being typed outlives a redraw that an earlier edit asked for.
const carried = new WeakMap();

export function mountSectionControls(root, savedDocument, edits, role, newId = () => crypto.randomUUID()) {
  if (!edits?.writable) return () => {};
  const document = root.ownerDocument, view = document.defaultView;
  // This page can outlive an edit (see beforeRedraw), so titles and headings are read when used.
  const blocks = () => (edits.state?.()?.document ?? savedDocument).activeDraft.blocks;
  const cleanups = [];
  let disposed = false, menu = null, editor = null, hold = null, timer;
  const listen = (target, name, listener, options) => {
    target.addEventListener(name, listener, options);
    cleanups.push(() => target.removeEventListener(name, listener, options));
  };
  // Leaving typed narration redraws the script; hold that while one of these is in use.
  const keep = () => { hold ??= edits.holdBlurRefresh(); };
  const letGo = focus => {
    if (menu || editor || !hold) return;
    const release = hold;
    hold = null;
    void release(focus);
  };
  // The native click follows pointerup, so nothing under the pointer may be redrawn before it.
  let pressed = null;
  const endPress = () => {
    view.clearTimeout(timer);
    const press = pressed;
    pressed = null;
    press?.done();
    letGo();
  };
  // An earlier edit's redraw restores its own focus last. Someone already naming a section, or in
  // a menu, keeps their place: only their own press or key takes them out of it.
  // The press that opened it is no such press, though its pointerup may still be on the way.
  const keepFocus = element => {
    if (!edits.redrawing || (pressed && !pressed.opened) || !element.isConnected) return false;
    view.queueMicrotask(() => { if (!disposed && element.isConnected) element.focus({ preventScroll: true }); });
    return true;
  };
  const headingOf = id => [...root.querySelectorAll("[data-sechead]")].find(heading => heading.getAttribute("data-sechead") === id);

  function closeMenu(restore) {
    releaseOverlay(document, closeMenu);
    if (!menu) return;
    const { element, trigger } = menu;
    menu = null;
    element.remove();
    trigger.setAttribute("aria-expanded", "false");
    if (restore) {
      trigger.focus({ preventScroll: true });
      letGo(trigger.hasAttribute("data-secmore") ? { ...headingFocus(trigger.getAttribute("data-secmore")), ifActive: trigger } : undefined);
    } else if (!pressed) letGo();
  }
  function openMenu(target, trigger, host, label, items, pick) {
    keep();
    if (pressed) pressed.opened = true;
    claimOverlay(document, closeMenu);
    const element = document.createElement("div");
    element.className = "z20-section-menu";
    element.setAttribute("role", "menu");
    element.setAttribute("aria-label", label);
    for (const { key, label: name, sub } of items) {
      const item = document.createElement("button");
      item.type = "button";
      item.setAttribute("role", "menuitem");
      item.setAttribute("data-z20-section-item", key);
      for (const text of [name, sub]) {
        const line = document.createElement("span");
        line.textContent = text;
        item.append(line);
      }
      item.addEventListener("click", () => { if (menu?.element === element && edits.writable) pick(key); });
      element.append(item);
    }
    host.append(element);
    trigger.setAttribute("aria-expanded", "true");
    menu = { target, element, trigger };
    element.children[0].focus();
    return element;
  }

  /** One inline title field: over a heading (Rename), or in a new heading above the row (Add section). */
  function openEditor(target, draft) {
    const { sectionId, capture } = target;
    const saved = sectionId ? blocks().find(block => block.id === sectionId)?.title ?? "" : "";
    let heading;
    if (sectionId) heading = headingOf(sectionId);
    else {
      const band = [...root.children].find(child => child.getAttribute("data-rowband") === capture.toRowId);
      const viewport = band?.getAttribute("data-df-variant");
      heading = band && plainHeading(document, viewport, { "0:data-sechead": "new", "0.0:data-section": "new", "0.0.0.0:text": "" });
      if (heading) band.before(heading);
    }
    if (!heading) return;
    keep();
    if (pressed) pressed.opened = true;
    const input = document.createElement("input");
    input.type = "text";
    input.maxLength = 300;
    input.autocomplete = "off";
    input.placeholder = "Section title";
    input.setAttribute("aria-label", "Section title. Enter saves, Escape cancels.");
    input.setAttribute("data-secedit", sectionId ?? "new");
    input.value = draft?.value ?? saved;
    heading.children[0].after(input);
    const mine = editor = { target, input, saving: false, close() {
      if (editor !== mine) return;
      editor = null;
      if (sectionId) input.remove(); else heading.remove();
    } };
    const cancel = restore => {
      mine.close();
      const back = sectionId ? headingFocus(sectionId) : gapFocus(capture);
      const control = restore ? document.querySelector(back.selector) : null;
      control?.focus({ preventScroll: true });
      letGo(control ? { ...back, ifActive: control } : undefined);
    };
    const save = async stay => {
      if (mine.saving || editor !== mine) return;
      const title = sectionTitle(input.value, saved);
      if (title === null) {
        // Removing an unnamed heading moves the rows below it, so a press on one of them finishes first.
        mine.saving = true;
        if (!stay && pressed) await new Promise(done => { pressed.done = done; });
        cancel(stay);
        return;
      }
      const id = sectionId ?? newId();
      const command = sectionId ? { kind: "rename_section", sectionId, title }
        : { kind: "create_section", sectionId: id, title, destination: { ...capture.destination } };
      mine.saving = true;
      input.readOnly = true;
      const after = stay ? headingFocus(id) : {};
      // The writer has already gone elsewhere: let that press finish on this page first. In a
      // row's text the page is not redrawn at all until they leave it, as after typing there.
      const press = pressed && new Promise(done => { pressed.done = done; });
      const beforeRedraw = stay ? undefined : async () => {
        await press;
        await edits.settled();
        if (disposed) return true;
        if (!document.activeElement?.closest?.("[data-prose]")) { Object.assign(after, focusNow(document)); return true; }
        editor = null;
        input.remove();
        // The saved heading takes this one's place, with its own ⋯ under its new name.
        const named = createZ20Block(document, { kind: "heading", id, title, menuTitle: title },
          heading.getAttribute("data-df-variant"), role);
        heading.replaceWith(named);
        wireHeading(named.querySelector("[data-secmore]"));
        letGo();
        return false;
      };
      const result = await edits.action(command, sectionId ? "Rename section" : "Add section", {
        undoFocus: sectionId ? headingFocus(id) : gapFocus(capture), after, beforeRedraw,
        message: sectionId ? "Section renamed." : "Section added." });
      if (disposed || result?.ok) return;
      // Refused: the typed name stays, with the writer's own explanation in the status line.
      mine.saving = false;
      input.readOnly = false;
      if (stay) input.focus();
    };
    input.addEventListener("keydown", event => {
      if (event.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Enter") void save(true);
      else if (!mine.saving) cancel(true);
    });
    input.addEventListener("blur", () => {
      // Switching windows leaves the field focused.
      if (disposed || document.activeElement === input) return;
      if (!keepFocus(input)) void save(false);
    });
    input.focus();
    // A name in progress keeps its caret, or the next key would replace all of it.
    if (draft) input.setSelectionRange(draft.start, draft.end, draft.direction);
    else if (sectionId) input.select();
  }

  // The ⋯ on each heading.
  function wireHeading(trigger) {
    const id = trigger.getAttribute("data-secmore");
    trigger.setAttribute("data-audit-controller", "true");
    trigger.removeAttribute("data-z20-unwired");
    listen(trigger, "click", () => {
      if (menu?.trigger === trigger) { closeMenu(true); return; }
      if (!edits.writable || editor) return;
      openMenu({ sectionId: id }, trigger, trigger.parentElement, trigger.getAttribute("aria-label"), sectionMenuItems(blocks(), id), key => {
        if (key === "rename") { menuToEditor({ sectionId: id }); return; }
        void edits.action({ kind: "delete_section_break", sectionId: id }, "Delete section break", {
          undoFocus: headingFocus(id), after: { selector: "#next-z11-row2 [data-undo]" },
          message: "Section break deleted. Its rows joined the section above." });
        closeMenu(false);
      }).setAttribute("data-secmenu", id);
    });
  }
  for (const trigger of root.querySelectorAll("[data-secmore]")) wireHeading(trigger);
  function menuToEditor(target) {
    // Open the field first so the menu's own release cannot redraw the script between them.
    const { element, trigger } = menu;
    menu = null;
    releaseOverlay(document, closeMenu);
    trigger.setAttribute("aria-expanded", "false");
    openEditor(target);
    element.remove();
    letGo();
  }

  // The ▾ on each divider between two rows of one section.
  for (const gap of rowGaps(savedDocument.activeDraft.blocks)) {
    if (gap.afterRowId === null || gap.beforeRowId === null) continue;
    const capture = captureGap(savedDocument, gap);
    const surface = capture && root.querySelector(attr("data-z20-gap-from", capture.fromRowId) + attr("data-z20-gap-to", capture.toRowId));
    const addRow = surface?.querySelector('[data-z20-gap-action="add-row"]');
    if (!addRow) continue;
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.textContent = "▾";
    trigger.setAttribute("data-z20-gap-more", "");
    trigger.setAttribute("aria-haspopup", "menu");
    trigger.setAttribute("aria-expanded", "false");
    trigger.setAttribute("aria-label", "More ways to add here: Add section");
    addRow.after(trigger);
    cleanups.push(() => trigger.remove());
    listen(trigger, "click", () => {
      if (menu?.trigger === trigger) { closeMenu(true); return; }
      if (!edits.writable || editor) return;
      const band = surface.parentElement;
      const element = openMenu({ capture }, trigger, band, "More ways to add here", [{ key: "add", label: "Add section",
        sub: "Starts a new section at the next row. Sections become markers in Resolve." }], () => menuToEditor({ capture }));
      element.setAttribute("data-addsecmenu", "");
      const box = band.getBoundingClientRect(), zoom = cssZoom(band, box) || 1;
      element.style.left = Math.max(8, Math.round((trigger.getBoundingClientRect().right - box.left) / zoom - addMenuWidth)) + "px";
    });
  }

  listen(document, "pointerdown", event => {
    if (event.button !== 0 || event.isPrimary === false) return;
    endPress();
    const own = event.target.closest?.("[data-secmore], [data-z20-gap-more], .z20-section-menu, [data-secedit]");
    if (!menu && !editor && !(own && root.contains(own))) return;
    pressed = { id: event.pointerId, done() {} };
    if (own && root.contains(own)) keep();
    if (menu && !menu.element.contains(event.target) && !menu.trigger.contains(event.target)) closeMenu(false);
  }, true);
  listen(document, "pointerup", event => {
    if (pressed?.id === event.pointerId) timer = view.setTimeout(endPress, 0);
  }, true);
  listen(document, "pointercancel", event => { if (pressed?.id === event.pointerId) endPress(); }, true);
  listen(document, "focusin", event => {
    if (menu && event.target !== menu.trigger && !menu.element.contains(event.target) &&
      !keepFocus(menu.element.contains(event.relatedTarget) ? event.relatedTarget : menu.element.children[0])) closeMenu(false);
  }, true);
  listen(document, "keydown", event => {
    if (!menu || event.isComposing || !(menu.element.contains(event.target) || event.target === menu.trigger)) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeMenu(true); return; }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = [...menu.element.children], step = event.key === "ArrowDown" ? 1 : items.length - 1;
    const at = items.indexOf(document.activeElement);
    items[at < 0 ? (step === 1 ? 0 : items.length - 1) : (at + step) % items.length].focus();
  }, true);
  listen(view, "blur", () => { closeMenu(false); endPress(); });
  listen(view, "resize", () => closeMenu(false));
  cleanups.push(edits.subscribe(() => { if (!edits.writable) closeMenu(false); }));

  const last = carried.get(edits);
  carried.delete(edits);
  const { sectionId, capture } = last?.documentId === savedDocument.id ? last.target : {};
  if (sectionId ? headingOf(sectionId) : capture && resolveGap(savedDocument, capture)) {
    if (last.draft) openEditor(last.target, last.draft);
    else {
      document.querySelector(sectionId ? headingFocus(sectionId).selector : gapFocus(capture).selector)?.click();
      menu?.element.children[last.item]?.focus();
    }
  }

  return () => {
    const kept = editor && !editor.saving
      ? { target: editor.target, draft: { value: editor.input.value, start: editor.input.selectionStart,
        end: editor.input.selectionEnd, direction: editor.input.selectionDirection } }
      : menu && { target: menu.target, item: Math.max(0, [...menu.element.children].indexOf(document.activeElement)) };
    if (kept) carried.set(edits, { documentId: savedDocument.id, ...kept });
    disposed = true;
    closeMenu(false);
    editor?.close();
    endPress();
    for (const cleanup of cleanups) cleanup();
  };
}
