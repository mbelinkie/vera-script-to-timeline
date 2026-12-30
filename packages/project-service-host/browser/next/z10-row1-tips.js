// Header row 1's own tooltips (TL1104 r3, #1138). Both looks are generated lifts:
// the gear's "Project settings" tooltip (tl1104.gear-tooltip) and r3's
// "Not available yet" tooltip (#na-tip, tl1104.authoring-not-available-tip).
// Controls not wired yet look exactly as drawn; only on hover or keyboard focus
// does the note say so. This file binds the design's words and places them.
import * as gearTip from "./z10-gear-tip.generated.js";
import * as naTip from "./z10-na-tip.generated.js";
import { researchMissing } from "./open-research.js";

export const tipTemplates = [gearTip, naTip];

/** Row-1 controls that can have nothing to do here, in row order. Research has only when this page knows its address (#2460). */
export const unwiredControls = ["[data-vera-home]", '[data-mode="research"]', "[data-vs-btn]"];

export function renderGearTip(document, viewport) {
  const element = gearTip.instantiate(document, viewport, { "0:id": "gear-tip", "0:data-gear-tip": "1",
    "0.0:text": "Project settings" });
  // The lift drops ARIA roles it doesn't allow; r3's tooltips are role="tooltip".
  element.setAttribute("role", "tooltip");
  return element;
}

export function renderUnwiredTip(document, viewport, text = "Not available yet") {
  const element = naTip.instantiate(document, viewport, { "0:id": "na-tip", "0.0:text": text });
  element.setAttribute("role", "tooltip");
  return element;
}

/**
 * Where a control's note sits: r3 hangs #na-tip from the mode switch's right edge.
 * The other controls use the same note in their own positioned wrapper; the VERA
 * mark, at the row's left end, hangs it from the header's left edge instead.
 */
function placeFor(control, host) {
  if (control.matches("[data-vera-home]")) return { parent: host, left: true };
  return { parent: control.closest("[data-modeswitch], [data-popwrap]") };
}

/**
 * Wire one rendered row. Returns its cleanup. The report button's own tooltip and
 * panel belong to the report controller and are left alone.
 */
export function wireRowTips({ document, host, row, viewport }) {
  let shown = null; // { control, tip }
  const unwired = [...unwiredControls, '[data-authoring-unavailable="1"]'].join(", ");

  function hide() {
    if (!shown) return;
    shown.tip.remove();
    shown.control.removeAttribute("aria-describedby");
    shown = null;
  }
  function show(control) {
    if (shown?.control === control) return;
    hide();
    let tip, parent;
    if (control.matches("[data-gear]")) {
      tip = renderGearTip(document, viewport);
      parent = control.closest('[data-popwrap="settings"]');
    } else {
      const place = placeFor(control, host);
      tip = renderUnwiredTip(document, viewport, control.matches('[data-mode="research"]') ? researchMissing : undefined);
      parent = place.parent;
      if (place.left) Object.assign(tip.style, { left: "0px", right: "auto" });
    }
    parent.append(tip);
    control.setAttribute("aria-describedby", tip.id);
    shown = { control, tip };
  }
  const target = event => {
    const control = event.target.closest?.("[data-gear], " + unwired);
    return control?.matches("[data-gear]") || control?.getAttribute("aria-disabled") === "true" ? control : null;
  };
  const handlers = {
    mouseover(event) {
      const control = target(event);
      if (control) show(control);
      // One tooltip at a time: hovering Report a problem shows its own instead.
      else if (event.target.closest?.("[data-report], [data-acct-btn]")) hide();
    },
    mouseout(event) {
      const control = target(event);
      if (control && control === shown?.control && !control.contains(event.relatedTarget)) {
        if (document.activeElement !== control) hide();
      }
    },
    focusin(event) { const control = target(event); if (control) show(control); else if (event.target.closest?.("[data-acct-btn]")) hide(); },
    focusout(event) { if (target(event) === shown?.control) hide(); },
    click(event) {
      if (event.target.closest?.("[data-authoring-unavailable]")) event.preventDefault();
    },
    keydown(event) {
      if (event.key === "Escape" && shown) { event.stopPropagation(); hide(); }
      if (event.target.closest?.("[data-authoring-unavailable]") && ["Enter", " "].includes(event.key)) event.preventDefault();
    },
  };
  for (const [name, handler] of Object.entries(handlers)) row.addEventListener(name, handler);
  return () => {
    hide();
    for (const [name, handler] of Object.entries(handlers)) row.removeEventListener(name, handler);
  };
}
