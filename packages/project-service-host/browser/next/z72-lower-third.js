import { createFloatingShell } from "./z70-floating-shell.js";
import * as fieldsTemplate from "./z72-fields-default.generated.js";
import * as unavailableTemplate from "./z72-fields-lookup-unavailable.generated.js";
import * as missingTemplate from "./z72-template-missing.generated.js";

// S17 r10's own ids. Only one fields panel is ever open.
const HEADING = "s17-fh", YEAR_NOTE = "s17-yn";

export function lowerThirdTemplate(fields) {
  if (fields.schemaStatus === "revision-mismatch") return missingTemplate;
  return fields.lookupStatus === "available" ? fieldsTemplate : unavailableTemplate;
}

// S17 r10: what stands in an automatic line that VERA can't show yet.
export const RESOLVE_LINE = "Automatically filled in Resolve";

/** S17 r10's words for the present fields. The panel is drawn, and redrawn as it is edited, from these. */
export function lowerThirdCopy(fields) {
  const line = (override, text) => ({ mode: override == null ? "· automatic" : "· override",
    text: text ?? (override == null ? RESOLVE_LINE : ""),
    tone: override != null ? "override" : text == null ? "resolve" : "automatic" });
  const known = fields.schemaStatus === "matched";
  const place = fields.countryLabel + (fields.omitYear || fields.year == null ? "" : " " + fields.year);
  return {
    yearNote: fields.omitYear ? "Otis doesn’t use a Year, so Year is inactive." : "Country and Year drive the automatic lines.",
    top: line(fields.topLineOverride, fields.topText), bottom: line(fields.bottomLineOverride, fields.bottomText),
    lookupNote: fields.lookupStatus === "available" ? "Automatic text from the pinned EV24 lookup (checked-in table · " + place + ")."
      : known && fields.hasLookup ? "This Country and Year aren’t in the checked-in lookup table. Resolve fills the automatic lines when it builds."
        : "The pinned EV24 lookup isn’t available. Resolve fills each automatic line when it builds.",
    badge: fields.badgeOverrideAssetId != null ? "Saved custom badge" : fields.country ? fields.countryLabel + " badge (from Country)" : "Badge follows Country",
  };
}

function fieldBindings(fields) {
  const copy = lowerThirdCopy(fields);
  const values = {
    "0.0.0.0:text": fields.range ? "On the timeline: V4 over “" + fields.range + "”" : "Saved word range unavailable",
    "0.0.1.0:text": fields.schemaStatus === "matched" ? "EV24 Lower third · revision 2 · pinned" : "EV24 Lower third · pinned",
    "0.1.0.0:text": "Country", "0.1.0.1:data-f": "country", "0.1.0.1:data-val": fields.country,
    "0.1.1.0:text": "Year",
    "0.1.1.1:data-f": "year", "0.1.1.1:aria-describedby": YEAR_NOTE,
    "0.1.1.1:value": fields.year == null ? "" : String(fields.year),
    "0.2:id": YEAR_NOTE,
    "0.2.0.0:text": copy.yearNote,
    "0.3.0.0.0.0:text": "Top line", "0.3.0.0.2.0.0:text": copy.top.mode,
    "0.3.0.1.0:data-f": "ovr-top", "0.3.0.1.1:text": "Override",
    "0.3.1:data-f": "top", "0.3.1:aria-label": "Top line, " + copy.top.mode.slice(2), "0.3.1:value": copy.top.text,
    "0.4.0.0.0.0:text": "Bottom line", "0.4.0.0.2.0.0:text": copy.bottom.mode,
    "0.4.0.1.0:data-f": "ovr-bottom", "0.4.0.1.1:text": "Override",
    "0.4.1:data-f": "bottom", "0.4.1:aria-label": "Bottom line, " + copy.bottom.mode.slice(2), "0.4.1:value": copy.bottom.text,
    "0.5:data-f": "lookupnote", "0.5.0.0:text": copy.lookupNote,
    "0.6.0.0:text": "Badge",
    "0.6.1.0.0:text": copy.badge,
    "0.6.2.0:text": "Custom badges aren’t available.",
  };
  for (let index = 0; index < 6; index++) {
    const option = fields.options[index];
    values["0.1.0.1." + index + ":value"] = option?.value ?? "";
    values["0.1.0.1." + index + ".0.0:text"] = option?.label ?? "";
  }
  return values;
}

function missingBindings(fields) {
  return {
    "0:data-f": "gmissing", "0.0.0:text": "This lower third uses a template VERA doesn’t have",
    "0.1.0:text": "It won’t build until you choose EV24 Lower third revision 2 or remove it. VERA won’t change it for you.",
    "0.2.0:data-f": "choose", "0.2.0.0.0:text": "Choose template",
    "0.2.1:data-f": "remove", "0.2.1.0:text": "Remove",
  };
}

export function createLowerThirdPanel(document, fields, viewport, template = lowerThirdTemplate(fields)) {
  const missing = template === missingTemplate;
  const values = missing ? missingBindings(fields) : fieldBindings(fields);
  const body = template.instantiate(document, viewport, values);
  const root = missing ? body : createFloatingShell(document, viewport, "EV24 Lower third · fields");
  if (!missing) {
    root.setAttribute("aria-labelledby", HEADING);
    root.querySelector("h3").setAttribute("id", HEADING);
    // Replace the lifted empty shell boundary rather than nesting a second body.
    root.children[1].replaceWith(body);
  }
  root.setAttribute(missing ? "data-z72-template-missing" : "data-z72-panel", fields.id);
  for (const [key, value] of Object.entries({
    row: fields.rowId, payload: fields.payloadId, graphic: fields.graphicId, revision: fields.graphicRevisionId,
    "template-revision": fields.templateRevision, "schema-status": fields.schemaStatus, "lookup-status": fields.lookupStatus,
    country: fields.country, year: fields.year ?? "", "badge-override": fields.badgeOverrideAssetId ?? "",
  })) root.setAttribute("data-z72-" + key, String(value));
  for (const control of root.querySelectorAll("input, select, button")) control.setAttribute("disabled", "");
  if (missing) {
    root.setAttribute("role", "alert");
    return root;
  }
  const find = path => body.querySelector('[data-df-node="' + path + '"]');
  const country = find("0.1.0.1");
  // Keep the lifted option structure for available entries; bind further
  // verified schema choices with the same lifted option template. No samples.
  const options = [...country.children];
  for (const option of options.slice(fields.options.length)) option.remove();
  for (const entry of fields.options.slice(6)) {
    country.append(template.instantiate(document, viewport, {
      "0.1.0.1.5:value": entry.value, "0.1.0.1.5.0.0:text": entry.label,
    }, { path: "0.1.0.1.5" }));
  }
  country.value = fields.country;
  const year = find("0.1.1.1");
  year.setAttribute("type", "number");
  if (fields.omitYear) year.setAttribute("data-z72-off", "");
  if (Number.isSafeInteger(fields.yearMinimum)) year.setAttribute("min", String(fields.yearMinimum));
  if (Number.isSafeInteger(fields.yearMaximum)) year.setAttribute("max", String(fields.yearMaximum));
  year.value = fields.year == null ? "" : String(fields.year);
  for (const [path, override, text] of [
    ["0.3", fields.topLineOverride, lowerThirdCopy(fields).top], ["0.4", fields.bottomLineOverride, lowerThirdCopy(fields).bottom],
  ]) {
    const checkbox = find(path + ".0.1.0");
    checkbox.setAttribute("type", "checkbox");
    // Both read "Override"; the tooltip says which line without changing the design's name.
    checkbox.setAttribute("title", path === "0.3" ? "Override top line" : "Override bottom line");
    checkbox.checked = override != null;
    const input = find(path + ".1");
    input.setAttribute("type", "text");
    input.setAttribute("data-z72-line", text.tone);
    input.value = text.text;
  }
  return root;
}

export function resizeLowerThirdPanel(root, viewport, template) {
  if (!Object.hasOwn(template.variants, viewport)) throw Error("Unknown Z72 viewport");
  root.setAttribute("data-df-variant", viewport);
  root.children[1].setAttribute("data-df-variant", viewport);
}

// Only the missing-template alert belongs to Z72's existing side slot.
// Floating dialogs are appended exclusively by the Z70 owner.
export function mountLowerThirdAlert(frame, sidePanel, fields, viewport) {
  if (!fields || fields.schemaStatus !== "revision-mismatch") return { dispose() {}, resize() {} };
  const template = lowerThirdTemplate(fields);
  if (frame.querySelector("[data-z72-template-missing]")) throw Error("Duplicate Z72 alert");
  const root = createLowerThirdPanel(frame.ownerDocument, fields, viewport, template);
  sidePanel.append(root);
  return {
    dispose() { root.remove(); },
    resize(size) {
      if (!Object.hasOwn(template.variants, size)) throw Error("Unknown Z72 viewport");
      // Z12 moves existing side children on resize; preserve the alert node.
      root.setAttribute("data-df-variant", size);
    },
  };
}
