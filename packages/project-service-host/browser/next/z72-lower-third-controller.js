import { lowerThirdEditBasis } from "./z72-lower-third-action.js";
import { lowerThirdFields, savedLowerThirds } from "./z72-lower-third-model.js";
import { createLowerThirdPanel, lowerThirdTemplate, resizeLowerThirdPanel } from "./z72-lower-third.js";
import { resolveSelection } from "./z51-selection-model.js";
import { claimOverlay, releaseOverlay } from "./z64-overlays.js";

// One normal-entry panel per mount. The page writer owns every write and Undo.
// The lifted controls are the actual form; no classic dialog or second write queue.
export function mountLowerThirdController(ctx, pinned) {
  const { frame, document, edits } = ctx;
  const script = ctx.requireSlot("z20Root");
  let panel, opening, template, restoreFocus, releaseBlur, submitting = false;
  const close = (focus = true) => {
    panel?.remove(); panel = undefined; opening = undefined;
    releaseOverlay(document, close);
    if (focus) restoreFocus?.();
    restoreFocus = undefined;
    const release = releaseBlur; releaseBlur = undefined;
    void release?.();
  };
  const liveDocument = () => edits.state()?.document;
  const submit = async (kind, value) => {
    if (!opening || submitting || !edits.writable) return;
    submitting = true;
    const attempt = opening, { basis } = attempt;
    const escapedRow = document.defaultView.CSS.escape(basis.rowId);
    const focus = kind === "edit" ? { selector: `[data-rowband="${escapedRow}"] [data-z33-card="${document.defaultView.CSS.escape(basis.eventId)}"]` }
      : { rowId: basis.rowId, offset: basis.endOffset ?? 0 };
    for (const control of panel.querySelectorAll("button, select, input")) control.disabled = true;
    try {
      const result = await edits.visual(basis.rowId, { kind: "lower_third_action", intent: { kind, basis, value } },
        kind === "place" ? "Place lower third" : kind === "remove" ? "Remove lower third" : "Edit lower third", focus);
      if (opening !== attempt) return;
      if (result.ok) close();
      else if (panel) panel.querySelector("[data-z72-status]").textContent = result.message || "The lower third could not be saved. Reopen its fields.";
    } catch {
      if (opening === attempt && panel) panel.querySelector("[data-z72-status]").textContent = "The lower third could not be saved. Reopen its fields.";
    } finally {
      submitting = false;
    }
  };
  const render = item => {
    panel?.remove();
    const fields = lowerThirdFields(item, pinned);
    template = lowerThirdTemplate(fields);
    panel = createLowerThirdPanel(document, fields, ctx.viewport(), template);
    const missing = fields.schemaStatus === "revision-mismatch";
    if (missing) {
      const [choose, remove] = panel.querySelectorAll("button");
      for (const button of [choose, remove]) button.disabled = false;
      choose.disabled = !pinned;
      choose.addEventListener("click", () => render({ ...item, templateRevision: pinned.revision }));
      remove.addEventListener("click", () => void submit("remove"));
    } else {
      const closeButton = panel.querySelector("button");
      closeButton.disabled = false; closeButton.removeAttribute("aria-disabled"); closeButton.removeAttribute("tabindex");
      closeButton.addEventListener("click", () => close());
      const byName = name => panel.querySelector(`[data-f="${name}"]`);
      const country = byName("country"), year = byName("year");
      const top = byName("top"), bottom = byName("bottom");
      const topOverride = byName("top-override"), bottomOverride = byName("bottom-override");
      if (opening.kind === "place") {
        country.options[0].textContent = "Choose a country…"; country.value = "";
      }
      country.disabled = !pinned; year.disabled = !pinned;
      topOverride.disabled = bottomOverride.disabled = !pinned;
      const status = document.createElement("span"); status.setAttribute("role", "status"); status.setAttribute("data-z72-status", "");
      const save = document.createElement("button"); save.type = "button"; save.textContent = opening.kind === "place" ? "Place" : "Save fields";
      save.setAttribute("data-z72-save", ""); save.disabled = !pinned;
      const body = panel.children[1];
      let clearBadge = !item.badgeOverrideAssetId;
      if (!clearBadge) {
        const builtIn = document.createElement("button"); builtIn.type = "button"; builtIn.textContent = "Use built-in badge";
        builtIn.setAttribute("data-z72-save", ""); builtIn.disabled = !pinned;
        builtIn.addEventListener("click", () => { clearBadge = true; builtIn.disabled = true; status.textContent = "Built-in badge selected."; });
        body.append(builtIn);
      }
      body.append(status, save);
      const update = () => {
        const projected = lowerThirdFields({ ...item, country: country.value, year: year.valueAsNumber || null,
          topLineOverride: topOverride.checked ? top.value : null, bottomLineOverride: bottomOverride.checked ? bottom.value : null }, pinned);
        year.disabled = !pinned || projected.omitYear;
        top.disabled = !pinned || !topOverride.checked; bottom.disabled = !pinned || !bottomOverride.checked;
        if (!topOverride.checked) top.value = projected.topText ?? "";
        if (!bottomOverride.checked) bottom.value = projected.bottomText ?? "";
        country.setAttribute("data-val", country.value);
        const node = path => panel.querySelector(`[data-df-node="${path}"]`);
        node("0.2.0").textContent = projected.omitYear ? "Year is not applicable to this country." : "Country and Year drive the automatic lines.";
        node("0.3.0.0.2.0").textContent = topOverride.checked ? "Override" : "Automatic";
        node("0.4.0.0.2.0").textContent = bottomOverride.checked ? "Override" : "Automatic";
        byName("lookupnote").textContent = projected.lookupStatus === "available" ? "Automatic text available from the pinned lookup." : "Automatic text unavailable from the pinned lookup.";
      };
      country.addEventListener("change", update); year.addEventListener("input", update);
      topOverride.addEventListener("change", update); bottomOverride.addEventListener("change", update);
      update();
      save.addEventListener("click", () => {
        if (!pinned.values.properties.country.enum.includes(country.value)) { status.textContent = "Choose a Country."; country.focus(); return; }
        if (!year.disabled && (!year.value || !year.validity.valid)) { status.textContent = "Enter a positive whole Year."; year.focus(); return; }
        if (!clearBadge) { status.textContent = "Custom badge is unavailable; choose the built-in template before saving."; return; }
        const values = { country: country.value, badgeOverrideAssetId: null,
          topLineOverride: topOverride.checked && top.value.trim() ? top.value : null,
          bottomLineOverride: bottomOverride.checked && bottom.value.trim() ? bottom.value : null };
        if (!year.disabled) values.year = year.valueAsNumber;
        void submit(opening.kind, { templateRevision: pinned.revision, values });
      });
    }
    if (missing) {
      const status = document.createElement("span"); status.setAttribute("role", "status"); status.setAttribute("data-z72-status", ""); panel.append(status);
    }
    panel.addEventListener("keydown", event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); } });
    (missing ? ctx.requireSlot("sidePanel") : frame).append(panel);
    panel.querySelector("button:not([disabled])")?.focus({ preventScroll: true });
  };
  const openEdit = card => {
    if (submitting || !edits.writable || frame.querySelector('[data-f="float"]') && !panel) return;
    const rowId = card.closest("[data-rowband]")?.getAttribute("data-rowband");
    const eventId = card.getAttribute("data-z33-card");
    const model = liveDocument();
    const basis = lowerThirdEditBasis(model, rowId, eventId);
    const item = basis && savedLowerThirds(model).find(value => value.rowId === rowId && value.id === eventId);
    if (!item) return;
    close(false); releaseBlur = edits.holdBlurRefresh(); claimOverlay(document, close);
    restoreFocus = () => { if (card.isConnected) card.focus({ preventScroll: true }); };
    opening = { kind: "edit", basis }; render(item);
  };
  const openPlace = (snapshot, from) => {
    if (submitting || !pinned || !edits.writable || frame.querySelector('[data-f="float"]') && !panel) return false;
    const words = resolveSelection(liveDocument(), snapshot);
    if (!words) return false;
    close(false); releaseBlur = edits.holdBlurRefresh(); claimOverlay(document, close);
    restoreFocus = () => { if (from?.isConnected) from.focus({ preventScroll: true }); };
    opening = { kind: "place", basis: snapshot };
    render({ id: "new", rowId: snapshot.rowId, payloadId: "", graphicId: "", graphicRevisionId: "", templateRevision: pinned.revision,
      range: snapshot.text.slice(words.startOffset, words.endOffset), country: "", year: null, topLineOverride: null, bottomLineOverride: null, badgeOverrideAssetId: null });
    return true;
  };
  const cardFor = event => event.target.closest?.("[data-z33-card][data-z33-template-revision]");
  const click = event => { const card = cardFor(event); if (card && !event.target.closest("[data-vmore]")) openEdit(card); };
  const key = event => { const card = cardFor(event); if (card && event.target === card && ["Enter", " "].includes(event.key)) { event.preventDefault(); openEdit(card); } };
  for (const card of script.querySelectorAll("[data-z33-card][data-z33-template-revision]")) card.removeAttribute("data-z33-unwired");
  script.addEventListener("click", click); script.addEventListener("keydown", key);
  ctx.slots.set("openLowerThird", openPlace);
  ctx.onResize(() => { if (panel) {
    if (panel.hasAttribute("data-z72-panel")) resizeLowerThirdPanel(panel, ctx.viewport(), template);
    else panel.setAttribute("data-df-variant", ctx.viewport());
  } });
  ctx.defer(edits.subscribe(() => { if (!edits.writable) close(false); }));
  ctx.defer(() => { close(false); script.removeEventListener("click", click); script.removeEventListener("keydown", key); ctx.slots.delete("openLowerThird"); });
}
