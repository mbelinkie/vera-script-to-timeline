import { createFloatingShell } from "./z70-floating-shell.js";
import * as fieldsTemplate from "./z72-fields-default.generated.js";
import * as unavailableTemplate from "./z72-fields-lookup-unavailable.generated.js";
import * as missingTemplate from "./z72-template-missing.generated.js";

export function lowerThirdTemplate(fields) {
  if (fields.schemaStatus === "revision-mismatch") return missingTemplate;
  return fields.lookupStatus === "available" ? fieldsTemplate : unavailableTemplate;
}

function fieldBindings(fields) {
  const prefix = "z72-" + fields.id;
  const values = {
    "0.0.0.0:text": fields.range ? "On the timeline: V4 over “" + fields.range + "”" : "Saved word range unavailable",
    "0.0.1.0:text": fields.schemaStatus === "matched" ? "EV24 Lower third · pinned revision" : "Saved template revision · metadata unavailable",
    "0.1.0.0:text": "Country", "0.1.0.1:data-f": "country", "0.1.0.1:data-val": fields.country,
    "0.1.1.0:text": fields.omitYear ? "Year (not applicable)" : "Year",
    "0.1.1.1:data-f": "year", "0.1.1.1:aria-describedby": prefix + "-lookup",
    "0.1.1.1:value": fields.year == null ? "" : String(fields.year),
    "0.2:id": prefix + "-lookup",
    "0.2.0.0:text": fields.omitYear ? "Year is not applicable to this country." : "Year is used for the automatic lookup.",
    "0.3.0.0.0.0:text": "Top line", "0.3.0.0.2.0.0:text": fields.topLineOverride != null ? "Override" : "Automatic",
    "0.3.0.1.0:data-f": "top-override", "0.3.0.1.1:text": "Override",
    "0.3.1:data-f": "top", "0.3.1:aria-label": "Top line", "0.3.1:value": fields.topText ?? "",
    "0.4.0.0.0.0:text": "Bottom line", "0.4.0.0.2.0.0:text": fields.bottomLineOverride != null ? "Override" : "Automatic",
    "0.4.0.1.0:data-f": "bottom-override", "0.4.0.1.1:text": "Override",
    "0.4.1:data-f": "bottom", "0.4.1:aria-label": "Bottom line", "0.4.1:value": fields.bottomText ?? "",
    "0.5:data-f": "lookupnote", "0.5.0.0:text": fields.lookupStatus === "available" ? "Automatic text available from the pinned lookup." : "Automatic text unavailable from the pinned lookup.",
    "0.6.0.0:text": "Badge",
    "0.6.1.0.0:text": fields.badgeOverrideAssetId != null ? "Saved custom badge · availability unknown" : "Built-in badge",
    "0.6.2.0:text": "Custom badges are unavailable in this read-only preview. Template installation not verified.",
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
    "0:data-f": "gmissing", "0.0.0:text": "Saved template revision unavailable",
    "0.1.0:text": "The host schema does not match " + fields.templateRevision + ". Installation is not verified.",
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
  country.setAttribute("aria-label", "Country");
  const year = find("0.1.1.1");
  year.setAttribute("type", "number");
  year.setAttribute("aria-label", "Year");
  if (Number.isSafeInteger(fields.yearMinimum)) year.setAttribute("min", String(fields.yearMinimum));
  if (Number.isSafeInteger(fields.yearMaximum)) year.setAttribute("max", String(fields.yearMaximum));
  year.value = fields.year == null ? "" : String(fields.year);
  for (const [path, override, text] of [
    ["0.3", fields.topLineOverride, fields.topText], ["0.4", fields.bottomLineOverride, fields.bottomText],
  ]) {
    const checkbox = find(path + ".0.1.0");
    checkbox.setAttribute("type", "checkbox");
    checkbox.setAttribute("aria-label", path === "0.3" ? "Override top line" : "Override bottom line");
    checkbox.checked = override != null;
    const input = find(path + ".1");
    input.setAttribute("type", "text");
    input.value = text ?? "";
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
