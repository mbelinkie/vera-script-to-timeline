// #2461: a placed quote box opens in its card, as r36 draws it ("Quote box · this use only", S03
// Integrated Authoring r36). Each field is saved as it is left, as one Undo step. Only this use
// changes: the narration and the saved quote in the Library stay as they are.
import { canEditAuthoring, scriptPageRole } from "./authoring-role.js";
import { setGraphicNote } from "./z33-graphics.js";
import { FIELDS, changedWords, labelOf, placedBox, quoteBoxBasis, quotePageTarget } from "./z33-quote-box-action.js";
import { openPageFraming } from "./z32-page-capture.js";
import { graphicBackgroundControls } from "./z33-graphic-background-controls.js";
import { claimOverlay, releaseOverlay } from "./z64-overlays.js";

function createEditor(document, eventId, values) {
  const make = (tag, attributes = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    node.append(...children);
    return node;
  };
  const inputs = {};
  const field = ([name, short, label]) => {
    const input = inputs[name] = make(name === "displayText" ? "textarea" : "input",
      { "data-q30ed-f": short, ...(name === "displayText" ? { rows: "3" } : { type: "text" }) });
    input.value = values[name];
    return make("label", {}, make("span", {}, label), input);
  };
  const [text, name, title, cite] = FIELDS.map(field);
  const form = make("div", { "data-q30ed": eventId },
    make("div", { "data-q30ed-head": "" }, make("strong", {}, "Quote box · this use only"),
      make("span", {}, "Edits here change only this box. The narration and the saved quote in the Library stay as they are.")),
    text, make("div", { "data-q30ed-pair": "" }, name, title), cite,
    make("div", { "data-q30ed-row": "" }, make("span", {}, "Template"), make("span", { "data-q30ed-tpl": "" },
      (values.templateProjectRevisionId ? "Project quote template" : "EV24 Quote Box") + " · pinned")));
  return { node: make("div", { "data-z33-quote-editor": eventId }, form), form, inputs };
}

// Each save redraws the script, so the open fields belong to a session that the next mount takes
// over. The same nodes move into the redrawn card, with the words, caret and focus they had.
function createSession(document) {
  let ctx, open = null, carried = false;
  const script = () => ctx.requireSlot("z20Root");
  const liveDocument = () => ctx.edits.state()?.document;
  const cardOf = id => [...script().querySelectorAll("[data-z33-quote]")].find(card => card.getAttribute("data-z33-card") === id);
  const changed = (state, field) => changedWords(field, state.inputs[field].value, state.saved[field]);

  function warnBeforeUnload(event) {
    if (!open || !FIELDS.some(([field]) => changed(open, field))) return;
    event.preventDefault();
    event.returnValue = "";
  }

  function say(state, message = "") {
    state.status?.remove();
    state.status = null;
    if (!message) return;
    state.status = document.createElement("span");
    state.status.setAttribute("role", "alert");
    state.status.textContent = message;
    state.form.append(state.status);
  }

  /** Take the saved box (this edit, an Undo, or someone else's change). A field being typed in stays as typed. */
  function refresh(state, values) {
    for (const [field] of FIELDS) {
      const input = state.inputs[field];
      if (!changed(state, field) && state.saved[field] !== values[field]) input.value = values[field];
      state.saved[field] = values[field];
    }
  }

  // One field at a time. A field left while another is saving waits for it.
  async function save(state) {
    if (state.saving) return;
    state.saving = true;
    while (state.left.size) {
      const [field] = state.left, value = state.inputs[field].value, was = state.saved[field];
      state.left.delete(field);
      if (!changed(state, field)) continue;
      if (field === "displayText" && !value.trim()) { say(state, "Enter the display text."); continue; }
      const label = "Edit quote box " + labelOf(field).toLowerCase();
      const result = await ctx.edits.panel(state.basis.rowId, { kind: "quote_box_action",
        intent: { basis: state.basis, field, was, value } }, label,
      { selector: `[data-z33-card="${state.basis.eventId}"]` }, "Quote box saved.").catch(() => ({ ok: false }));
      const now = placedBox(liveDocument(), state.basis.rowId, state.basis.eventId);
      if (now) refresh(state, now.event.quoteBox);
      // A change that is in the script but not confirmed yet is the save status's to report.
      if (result.ok || result.committed) { state.refused.delete(field); say(state); continue; }
      state.refused.set(field, value);
      say(state, result.message || "This quote box could not be saved.");
      if (open !== state) ctx.edits.retain(value);
    }
    state.saving = false;
  }

  function leave(event) {
    const state = open;
    if (!state || state.moving) return;
    const field = FIELDS.map(([name]) => name).find(name => state.inputs[name] === event.target);
    if (!field || !changed(state, field) || state.refused.get(field) === event.target.value) return;
    state.left.add(field);
    void save(state);
  }

  function attach(card) {
    card.append(open.node);
    card.setAttribute("aria-expanded", "true");
  }

  function close(focus = true) {
    if (!open) { releaseOverlay(document, close); return; }
    const state = open, card = cardOf(state.basis.eventId);
    open = null;
    document.defaultView?.removeEventListener?.("beforeunload", warnBeforeUnload);
    for (const [field] of FIELDS) {
      if (!changed(state, field)) continue;
      const { value } = state.inputs[field];
      if (ctx.edits.writable && state.refused.get(field) !== value) state.left.add(field);
      else if (value.trim()) ctx.edits.retain(value);
    }
    state.sizes?.disconnect();
    state.node.remove();
    card?.setAttribute("aria-expanded", "false");
    ctx.slots.get("measureConnectors")?.();
    releaseOverlay(document, close);
    if (focus) card?.focus({ preventScroll: true });
    void save(state);
    void state.release();
  }

  function show(card) {
    const rowId = card.closest("[data-rowid]")?.getAttribute("data-rowid"), eventId = card.getAttribute("data-z33-card");
    const found = ctx.edits.writable && placedBox(liveDocument(), rowId, eventId);
    if (!found) return;
    close(false);
    const values = found.event.quoteBox;
    open = { ...createEditor(document, eventId, values), basis: quoteBoxBasis(liveDocument(), rowId, eventId),
      saved: Object.fromEntries(FIELDS.map(([field]) => [field, values[field]])), left: new Set(), refused: new Map(),
      release: ctx.edits.holdBlurRefresh() };
    const state = open;
    state.backgroundSaved = found.event.backgroundEffect ?? null;
    state.background = graphicBackgroundControls(document, state.backgroundSaved, async value => {
      state.backgroundBusy = true;
      state.background.update(value, false);
      const result = await ctx.edits.panel(state.basis.rowId, { kind: "graphic_background_intent",
        intent: { basis: state.basis, was: state.backgroundSaved, value } }, "Edit graphic background",
        { selector: `[data-z33-card="${state.basis.eventId}"]` }).catch(() => ({ ok: false }));
      state.backgroundBusy = false;
      const current = placedBox(liveDocument(), state.basis.rowId, state.basis.eventId);
      state.backgroundSaved = current?.event.backgroundEffect ?? null;
      state.background.update(state.backgroundSaved, ctx.edits.writable);
      if (!result.ok && !result.committed) say(state, result.message || "The graphic background could not be saved.");
    });
    state.form.append(state.background.node);
    open.node.addEventListener("change", leave);
    open.node.addEventListener("focusout", leave);
    document.defaultView?.addEventListener?.("beforeunload", warnBeforeUnload);
    claimOverlay(document, close);
    attach(card);
    // The card grows under the script's range lines, and again if the quote's field is made taller.
    const { ResizeObserver } = document.defaultView;
    if (!ResizeObserver) return;
    open.sizes = new ResizeObserver(() => ctx.slots.get("measureConnectors")?.());
    open.sizes.observe(open.node);
  }

  const toggle = card => { if (open?.basis.eventId === card.getAttribute("data-z33-card")) close(); else show(card); };

  // A separate, native button leaves the card's existing text editor and menu
  // activation alone. Resolve again on activation in case the writer's head moved.
  function mountFraming(card) {
    const rowId = card.closest("[data-rowid]")?.getAttribute("data-rowid");
    const eventId = card.getAttribute("data-z33-card");
    const target = () => quotePageTarget(liveDocument(), rowId, eventId);
    const initial = quotePageTarget(ctx.savedProject.head.document, rowId, eventId);
    const controls = document.createElement("div");
    controls.className = "z32-page-capture";
    controls.setAttribute("data-z33-page-framing", "");
    if (initial) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "z32-page-primary";
      button.textContent = "Cues and framing";
      button.setAttribute("aria-label", "Cues and framing for quote background");
      const status = document.createElement("span");
      status.setAttribute("role", "status");
      button.addEventListener("click", async event => {
        event.stopPropagation();
        if (!button.isConnected || !ctx.edits.writable) return;
        const stillTarget = () => {
          const now = target();
          return button.isConnected && !!now && now.occurrenceId === initial.occurrenceId && now.payloadId === initial.payloadId && now.pin === initial.pin;
        };
        const page = [...script().querySelectorAll("[data-z32-occurrence]")].find(node =>
          node.getAttribute("data-z32-row") === initial.rowId &&
          node.getAttribute("data-z32-occurrence") === initial.occurrenceId &&
          node.getAttribute("data-z32-payload") === initial.payloadId);
        status.textContent = "";
        if (!page || !stillTarget() || !await openPageFraming(page, stillTarget, button)) {
          status.textContent = "Could not open Cues and framing. Reopen the quote or its background page card.";
        }
      });
      // The card's key handler must not treat a button key as card activation.
      button.addEventListener("keydown", event => event.stopPropagation());
      controls.append(button, status);
    } else {
      controls.textContent = "No saved page behind this quote box. Use Add a page on the background Web Capture card. If needed, first change the background picture card’s type to Web Capture.";
    }
    card.append(controls);
    return () => controls.remove();
  }

  function mount(next) {
    ctx = next;
    carried = false;
    const root = script();
    const framing = [];
    for (const card of root.querySelectorAll("[data-z33-quote]")) {
      setGraphicNote(card, null);
      framing.push(mountFraming(card));
    }
    const removeFraming = () => framing.forEach(remove => remove());
    const click = event => {
      const card = event.target.closest("[data-z33-quote]");
      if (card && !event.target.closest("[data-z33-quote-editor],button")) toggle(card);
      else if (!card && !event.target.closest('[role="button"]')) close(false);
    };
    const keydown = event => {
      const card = event.target.closest("[data-z33-quote]");
      if (!card) return;
      if (event.key === "Escape" && open && card.contains(open.node)) {
        event.stopPropagation();
        event.preventDefault();
        close();
      } else if (event.target === card && ["Enter", " "].includes(event.key)) { event.preventDefault(); toggle(card); }
    };
    root.addEventListener("click", click);
    root.addEventListener("keydown", keydown);
    ctx.defer(ctx.edits.subscribe(() => {
      if (!ctx.edits.writable) { removeFraming(); close(false); }
    }));
    ctx.defer(() => {
      removeFraming();
      root.removeEventListener("click", click);
      root.removeEventListener("keydown", keydown);
      if (!carried) close(false);
    });
    if (!open) return;
    const { moving } = open, card = cardOf(open.basis.eventId);
    const found = placedBox(liveDocument(), open.basis.rowId, open.basis.eventId);
    open.moving = null;
    if (!found || !card) { close(false); return; }
    refresh(open, found.event.quoteBox);
    if (!open.backgroundBusy) {
      open.backgroundSaved = found.event.backgroundEffect ?? null;
      open.background.update(open.backgroundSaved, ctx.edits.writable);
    }
    attach(card);
    if (moving?.field && (!document.activeElement || document.activeElement === document.body)) {
      moving.field.focus({ preventScroll: true });
      moving.field.setSelectionRange(moving.start, moving.end);
    }
  }

  return { mount, close, carry() {
    carried = true;
    if (open) {
      const field = Object.values(open.inputs).find(input => input === document.activeElement);
      // Taking the old card away is not leaving the field.
      open.moving = { field, start: field?.selectionStart, end: field?.selectionEnd };
    }
    return this;
  } };
}

/** Only a person who can edit this script gets the fields; every other card keeps its note. */
export function mountQuoteBoxes(ctx, kept) {
  if (!ctx.edits?.writable || !canEditAuthoring(scriptPageRole(ctx.savedProject))) {
    kept?.close(false);
    return undefined;
  }
  const session = kept ?? createSession(ctx.document);
  session.mount(ctx);
  return session;
}
