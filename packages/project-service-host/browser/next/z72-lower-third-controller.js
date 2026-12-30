import { lowerThirdEditBasis } from "./z72-lower-third-action.js";
import { lowerThirdFields, savedLowerThirds } from "./z72-lower-third-model.js";
import { createLowerThirdPanel, lowerThirdCopy, lowerThirdTemplate, mountLowerThirdAlert, resizeLowerThirdPanel } from "./z72-lower-third.js";
import { resolveSelection } from "./z51-selection-model.js";
import { setGraphicNote } from "./z33-graphics.js";
import { claimOverlay, releaseOverlay } from "./z64-overlays.js";

const KEYS = ["country", "year", "top", "bottom", "topOn", "bottomOn"];
const FIELD = { country: "country", year: "year", top: "top", bottom: "bottom", topOn: "ovr-top", bottomOn: "ovr-bottom" };

/** The saved form of what the panel shows, or what is still missing and where. */
export function lowerThirdValues(shown, pinned, { clearBadge }) {
  if (!pinned.values.properties.country.enum.includes(shown.country)) return { message: "Choose a Country.", field: "country" };
  const values = { country: shown.country, badgeOverrideAssetId: null,
    topLineOverride: shown.topOn && shown.top.trim() ? shown.top : null,
    bottomLineOverride: shown.bottomOn && shown.bottom.trim() ? shown.bottom : null };
  if (shown.country !== (pinned.values.if?.properties?.country?.const ?? "otis")) {
    const year = Number(shown.year), { minimum = 1, maximum = Infinity } = pinned.values.properties.year ?? {};
    if (!/^\d+$/u.test(shown.year) || year < minimum || year > maximum) return { message: "Enter a Year as a whole number.", field: "year" };
    values.year = year;
  }
  if (!clearBadge) return { message: "The saved custom badge isn’t available. Use the built-in badge to save changes.", field: "country" };
  return { values };
}

const sameValues = (item, revision, values) => item.templateRevision === revision && item.badgeOverrideAssetId === null &&
  item.country === values.country && item.year === (values.year ?? null) &&
  item.topLineOverride === values.topLineOverride && item.bottomLineOverride === values.bottomLineOverride;

/** One Undo step's name, as S17 r10 words them. */
function stepName(item, values, label) {
  if (item.country !== values.country) return "Country: " + label;
  if (item.year !== (values.year ?? null)) return "Year: " + values.year;
  for (const [key, name] of [["topLineOverride", "Top line"], ["bottomLineOverride", "Bottom line"]]) {
    if (item[key] !== values[key]) return values[key] === null ? "Use automatic " + name : item[key] === null ? "Override " + name : name + " text";
  }
  return "Edit lower third";
}

// The lifted controls are the actual form, and the page's writer owns every save and Undo.
// As in S17 r10, a change to a placed lower third is saved as it is made. Each save redraws the
// script, so the open panel belongs to a session that the next mount takes over.
function createSession(document, pinned) {
  let ctx, open = null, submitting = false, carried = false, alert = null, waiting = null;
  const omitted = pinned?.values.if?.properties?.country?.const ?? "otis";

  const find = selector => open.panel.querySelector(selector);
  const control = key => find(`[data-f="${FIELD[key]}"]`);
  const node = path => find(`[data-df-node="${path}"]`);
  const read = () => Object.fromEntries(KEYS.map(key => [key, key.endsWith("On") ? control(key).checked : control(key).value]));
  const liveDocument = () => ctx.edits.state()?.document;
  const liveItem = () => savedLowerThirds(liveDocument()).find(item => item.id === open.item.id && item.rowId === open.item.rowId);
  const cardOf = id => ctx.requireSlot("z20Root").querySelector(`[data-z33-card="${document.defaultView.CSS.escape(id)}"]`);

  function say(message = "", field) {
    let status = find("[data-z72-status]");
    if (!message) { status?.remove(); return; }
    if (!status) {
      status = document.createElement("span");
      status.setAttribute("role", "alert");
      status.setAttribute("data-z72-status", "");
      (open.panel.children[1] ?? open.panel).append(status);
    }
    if (status.textContent !== message) status.textContent = message;
    if (field) control(field).focus();
  }

  function close(focus = true) {
    if (!open) { releaseOverlay(document, close); return; }
    if (open.kind === "edit") void commit(true);
    const { panel, item, from, release } = open;
    open = null;
    panel.remove();
    releaseOverlay(document, close);
    if (focus) (from?.isConnected ? from : cardOf(item.id))?.focus({ preventScroll: true });
    void release?.();
  }

  /** Redraw the words that follow from the fields, leaving what the person typed alone. */
  function update() {
    if (open.year && read().country && control("country").value !== omitted && !control("year").value) { control("year").value = open.year; open.year = ""; }
    const shown = read();
    const fields = lowerThirdFields({ ...open.item, country: shown.country, year: /^\d+$/u.test(shown.year) ? Number(shown.year) : null,
      topLineOverride: shown.topOn ? shown.top : null, bottomLineOverride: shown.bottomOn ? shown.bottom : null,
      badgeOverrideAssetId: open.clearBadge ? null : open.item.badgeOverrideAssetId }, pinned);
    if (!shown.country) fields.countryLabel = "";
    const copy = lowerThirdCopy(fields);
    const year = control("year");
    year.disabled = !pinned || fields.omitYear;
    year.toggleAttribute("data-z72-off", fields.omitYear);
    // Trying Otis doesn't lose the Year: S17 r10 brings it back with the next country.
    if (fields.omitYear) { if (year.value) open.year = year.value; year.value = ""; }
    control("country").setAttribute("data-val", shown.country);
    control("country").disabled = control("topOn").disabled = control("bottomOn").disabled = !pinned;
    for (const [key, on, path, label] of [["top", shown.topOn, "0.3", "Top line"], ["bottom", shown.bottomOn, "0.4", "Bottom line"]]) {
      const input = control(key);
      input.disabled = !pinned || !on;
      input.setAttribute("data-z72-line", copy[key].tone);
      input.setAttribute("aria-label", label + ", " + copy[key].mode.slice(2));
      if (!on) input.value = copy[key].text;
      node(path + ".0.0.2.0").textContent = copy[key].mode;
    }
    node("0.2.0").textContent = copy.yearNote;
    node("0.5.0").textContent = copy.lookupNote;
    node("0.6.1.0").textContent = copy.badge;
  }

  const shownFor = item => {
    const fields = lowerThirdFields(item, pinned), copy = lowerThirdCopy(fields);
    return { country: item.country, year: item.year == null ? "" : String(item.year),
      top: item.topLineOverride ?? copy.top.text, bottom: item.bottomLineOverride ?? copy.bottom.text,
      topOn: item.topLineOverride != null, bottomOn: item.bottomLineOverride != null };
  };

  /** Show a newly saved version (this edit, or an Undo). A field changed since stays as typed. */
  function refresh(item) {
    const fresh = shownFor(item), shown = read();
    for (const key of KEYS) {
      if (shown[key] !== open.base[key]) continue;
      if (key.endsWith("On")) control(key).checked = fresh[key];
      else if (control(key).value !== fresh[key]) control(key).value = fresh[key];
    }
    open.item = item;
    open.base = fresh;
    open.basis = lowerThirdEditBasis(liveDocument(), item.rowId, item.id);
    update();
  }

  const send = (basis, values, label) => ctx.edits.panel(basis.rowId, { kind: "lower_third_action",
    intent: { kind: "edit", basis, value: { templateRevision: pinned.revision, values } } }, label,
  { selector: `[data-z33-card="${document.defaultView.CSS.escape(basis.eventId)}"]` }).catch(() => ({ ok: false }));
  const failed = result => result.message || "The lower third could not be saved. Close this panel and try again.";

  /** Save a placed lower third's fields if they differ from the saved ones. */
  async function commit(closing = false) {
    if (!open || open.kind !== "edit" || !pinned || !ctx.edits.writable) return;
    // Closing again on words already refused gives up on saving them, but leaves them on the page to copy.
    if (closing && open.refused && open.refused === JSON.stringify(read())) { keepWords(read()); return; }
    // Closing while a save is on its way: the last words still follow it.
    if (submitting) { if (closing) open.last = read(); else open.again = true; return; }
    const shown = read(), next = lowerThirdValues(shown, pinned, { clearBadge: open.clearBadge });
    if (!KEYS.some(key => shown[key] !== open.base[key]) && !open.forced) { say(); return; }
    if (!next.values) { if (!closing) say(next.message); return; }
    if (sameValues(open.item, pinned.revision, next.values)) { say(); return; }
    const attempt = open, label = control("country").selectedOptions[0]?.textContent ?? "";
    open.forced = false;
    submitting = true;
    const result = await send(open.basis, next.values, stepName(open.item, next.values, label));
    submitting = false;
    if (open !== attempt) {
      await finish(attempt, attempt.last ?? shown, result, label);
      // A card pressed, or a field changed in a panel opened, while that save was on its way.
      const card = waiting && savedLowerThirds(liveDocument()).find(value => value.id === waiting);
      waiting = null;
      if (card && !open) edit(card, cardOf(card.id));
      else if (open?.again) { open.again = false; await commit(); }
      return;
    }
    const item = liveItem();
    if (item) refresh(item);
    // A change that is in the script but not confirmed yet is the save status's to report, not a failure.
    say(result.ok || result.committed ? "" : failed(result));
    if (open.again) { open.again = false; if (result.ok) await commit(); }
  }

  function keepWords(shown) {
    const words = [shown.topOn && shown.top, shown.bottomOn && shown.bottom].filter(Boolean);
    if (words.length) ctx.edits.retain(words.join("\n"));
  }

  /** The panel closed while its last words were being saved. Save what followed, or bring it back with them. */
  async function finish(attempt, shown, result, label) {
    const { values } = lowerThirdValues(shown, pinned, { clearBadge: true });
    const saved = () => savedLowerThirds(liveDocument()).find(item => item.id === attempt.item.id);
    let item = saved(), last = result;
    if (item && values && result.ok && !sameValues(item, pinned.revision, values)) {
      last = await send(lowerThirdEditBasis(liveDocument(), item.rowId, item.id), values, stepName(item, values, label));
      item = saved();
    }
    if (last.ok || !values || item && sameValues(item, pinned.revision, values)) return;
    if (!item || open || !ctx.edits.writable) { keepWords(shown); return; }
    const writing = document.activeElement?.closest?.("[data-prose]");
    show("edit", item, lowerThirdEditBasis(liveDocument(), item.rowId, item.id), cardOf(item.id), !writing);
    for (const key of KEYS) if (key.endsWith("On")) control(key).checked = shown[key]; else control(key).value = shown[key];
    update();
    open.refused = JSON.stringify(read());
    say(failed(last));
  }

  async function place() {
    if (submitting) return;
    const next = lowerThirdValues(read(), pinned, { clearBadge: true });
    if (!next.values) { say(next.message, next.field); return; }
    const attempt = open, { rowId } = open.basis, known = new Set(savedLowerThirds(liveDocument()).map(item => item.id));
    submitting = true;
    find("[data-z72-place]").disabled = true;
    const result = await ctx.edits.visual(rowId, { kind: "lower_third_action", intent: { kind: "place", basis: open.basis,
      value: { templateRevision: pinned.revision, values: next.values } } }, "Place EV24 Lower third", { rowId, offset: open.basis.endOffset ?? 0 })
      .catch(() => ({ ok: false }));
    submitting = false;
    waiting = null;
    if (open !== attempt) return;
    // Placing again after a stalled connection would put it in twice.
    if (!result.ok && !result.committed) { find("[data-z72-place]").disabled = false; say(failed(result)); return; }
    const placed = savedLowerThirds(liveDocument()).find(item => item.rowId === rowId && !known.has(item.id));
    open.from = placed && cardOf(placed.id);
    close();
  }

  // S17 r10 floatDrag: move the panel by its header, within the page.
  function drag(event) {
    if (event.button !== 0 || event.target.closest("button")) return;
    const { panel } = open, view = document.defaultView, bounds = panel.offsetParent ?? ctx.frame;
    const start = { x: event.clientX - panel.offsetLeft, y: event.clientY - panel.offsetTop };
    const between = (value, low, high) => Math.max(low, Math.min(value, Math.max(low, high)));
    const move = moved => {
      const top = between(moved.clientY - start.y, 82, bounds.clientHeight - 120);
      Object.assign(panel.style, { right: "auto", left: between(moved.clientX - start.x, 0, bounds.clientWidth - panel.offsetWidth) + "px",
        top: top + "px", maxHeight: bounds.clientHeight - top - 12 + "px" });
    };
    const up = () => {
      view.removeEventListener("pointermove", move);
      view.removeEventListener("pointerup", up);
      view.removeEventListener("pointercancel", up);
    };
    view.addEventListener("pointermove", move);
    view.addEventListener("pointerup", up);
    view.addEventListener("pointercancel", up);
    event.preventDefault();
  }

  function extraButton(text, attribute, act) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = text;
    button.setAttribute("data-z72-extra", "");
    button.setAttribute(attribute, "");
    button.addEventListener("click", act);
    open.panel.children[1].append(button);
  }

  function show(kind, item, basis, from, focus = true) {
    close(false);
    const fields = lowerThirdFields(item, pinned), template = lowerThirdTemplate(fields);
    const panel = createLowerThirdPanel(document, fields, ctx.viewport(), template);
    open = { kind, item, basis, from, panel, template, release: ctx.edits.holdBlurRefresh(), clearBadge: !item.badgeOverrideAssetId };
    claimOverlay(document, close);
    const closeButton = find('[data-f="fclose"]');
    closeButton.disabled = false;
    closeButton.removeAttribute("aria-disabled");
    closeButton.removeAttribute("tabindex");
    closeButton.addEventListener("click", () => close());
    if (kind === "place") {
      const empty = document.createElement("option");
      empty.value = ""; empty.textContent = "Choose a country…";
      const country = control("country");
      if (!country.options[0].value) country.options[0].remove();
      country.prepend(empty);
      country.value = "";
    }
    open.base = kind === "place" ? read() : shownFor(item);
    update();
    // Taking the panel away while a changed field has focus fires that field's change once more.
    const mine = () => open?.panel === panel;
    panel.addEventListener("input", () => { if (mine()) update(); });
    panel.addEventListener("change", event => {
      if (!mine()) return;
      // Turning an override on starts from the automatic words, if VERA knows them.
      for (const key of ["top", "bottom"]) {
        const input = control(key);
        if (event.target === control(key + "On") && event.target.checked && lowerThirdCopy(lowerThirdFields({ ...open.item,
          country: read().country, year: Number(read().year) || null, topLineOverride: null, bottomLineOverride: null }, pinned))[key].tone === "resolve") input.value = "";
      }
      update();
      if (kind === "edit") void commit(); else say();
    });
    panel.addEventListener("keydown", event => {
      if (event.key !== "Escape") return;
      event.preventDefault(); event.stopPropagation();
      close();
    });
    panel.children[0].addEventListener("pointerdown", drag);
    if (kind === "place") extraButton("Place", "data-z72-place", () => void place());
    else if (!open.clearBadge && pinned) extraButton("Use built-in badge", "data-z72-badge", event => {
      open.clearBadge = open.forced = true;
      event.currentTarget.remove();
      control("country").focus();
      update();
      void commit();
    });
    ctx.frame.append(panel);
    // S17 r10 openG focuses the heading.
    const heading = find("h3");
    heading.setAttribute("tabindex", "-1");
    heading.style.outline = "none";
    if (focus) heading.focus({ preventScroll: true });
  }

  const busy = () => submitting || !ctx.edits.writable || !!ctx.frame.querySelector('[data-f="float"]') && !open;

  function edit(item, from, { useCurrent = false } = {}) {
    const basis = lowerThirdEditBasis(liveDocument(), item.rowId, item.id);
    if (submitting && !useCurrent && open?.kind !== "place") { close(false); waiting = item.id; return; }
    if (!basis || busy()) return;
    show("edit", useCurrent ? { ...item, templateRevision: pinned.revision } : item, basis, from);
    if (useCurrent) {
      open.item = item;
      open.forced = true;
      void commit();
    }
  }

  function openPlace(snapshot, from) {
    if (busy() || !pinned) return false;
    const words = resolveSelection(liveDocument(), snapshot);
    if (!words) return false;
    show("place", { id: "new", rowId: snapshot.rowId, payloadId: "", graphicId: "", graphicRevisionId: "", templateRevision: pinned.revision,
      range: snapshot.text.slice(words.startOffset, words.endOffset), country: "", year: null, topLineOverride: null, bottomLineOverride: null,
      badgeOverrideAssetId: null }, snapshot, from);
    return true;
  }

  // A saved template VERA doesn't have can't be edited: say so beside the script, with both ways out.
  function showAlert(item) {
    alert?.mounted.dispose();
    const mounted = mountLowerThirdAlert(ctx.frame, ctx.requireSlot("sidePanel"), lowerThirdFields(item, pinned), ctx.viewport());
    const root = ctx.frame.querySelector("[data-z72-template-missing]");
    const [choose, remove] = root.querySelectorAll("button");
    choose.disabled = remove.disabled = false;
    choose.addEventListener("click", () => edit(item, cardOf(item.id), { useCurrent: true }));
    remove.addEventListener("click", async () => {
      const basis = lowerThirdEditBasis(liveDocument(), item.rowId, item.id);
      if (!basis || busy()) return;
      choose.disabled = remove.disabled = true;
      await ctx.edits.visual(item.rowId, { kind: "lower_third_action", intent: { kind: "remove", basis } }, "Remove lower third",
        { rowId: item.rowId, offset: 0 });
    });
    alert = { id: item.id, mounted, choose };
  }

  function mount(next) {
    ctx = next;
    carried = false;
    const script = ctx.requireSlot("z20Root"), items = savedLowerThirds(ctx.savedProject.head.document);
    const mismatched = pinned ? items.filter(item => item.templateRevision !== pinned.revision) : [];
    alert = null;
    if (mismatched.length) showAlert(mismatched[0]);
    ctx.onResize(() => alert?.mounted.resize(ctx.viewport()));
    ctx.defer(() => { alert?.mounted.dispose(); alert = null; });
    const cardFor = event => event.target.closest?.("[data-z33-card][data-z33-template-revision]:not([data-z73-row])");
    const openCard = card => {
      const id = card.getAttribute("data-z33-card"), item = savedLowerThirds(liveDocument()).find(value => value.id === id);
      if (!item) return;
      if (!pinned || item.templateRevision === pinned.revision) { edit(item, card); return; }
      // Only Choose template changes a template; its card just shows which one is meant.
      if (alert?.id !== item.id) showAlert(item);
      alert.choose.focus();
    };
    const click = event => { const card = cardFor(event); if (card && !event.target.closest("[data-vmore]")) openCard(card); };
    const key = event => {
      const card = cardFor(event);
      if (card && event.target === card && ["Enter", " "].includes(event.key)) { event.preventDefault(); openCard(card); }
    };
    for (const card of script.querySelectorAll("[data-z33-card][data-z33-template-revision]")) setGraphicNote(card, null);
    script.addEventListener("click", click);
    script.addEventListener("keydown", key);
    ctx.slots.set("openLowerThird", openPlace);
    ctx.onResize(() => {
      if (!open) return;
      open.panel.removeAttribute("style");
      resizeLowerThirdPanel(open.panel, ctx.viewport(), open.template);
    });
    ctx.defer(ctx.edits.subscribe(() => { if (!ctx.edits.writable) close(false); }));
    ctx.defer(() => {
      script.removeEventListener("click", click);
      script.removeEventListener("keydown", key);
      ctx.slots.delete("openLowerThird");
      if (!carried) close(false);
    });
    if (open?.kind === "edit" && !submitting) {
      const item = liveItem();
      if (item) refresh(item);
      else close(false);
    }
  }
  return { mount, close, carry() { carried = true; return this; } };
}

export function mountLowerThirdController(ctx, pinned, kept) {
  const session = kept ?? createSession(ctx.document, pinned);
  session.mount(ctx);
  return session;
}
