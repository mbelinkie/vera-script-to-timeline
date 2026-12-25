export const lowerThirdTitle = "EV24 Lower Third";
const revisionLabel = "Revision 2 · pinned";
const templateKey = "ev24-lower-third";

function element(document, tag, text = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function option(document, value, label) {
  const item = element(document, "option", label);
  item.value = value;
  return item;
}

function countryLabel(pinned, value) {
  const index = pinned?.values.properties.country.enum.indexOf(value);
  const label = pinned?.automatic?.countries[index];
  if (label) return label;
  if (value === "turkiye") return "Türkiye";
  return value.split("-").map((word) => word === "and" ? word : word[0].toUpperCase() + word.slice(1)).join(" ");
}

function automaticText(pinned, field, country, year) {
  if (!country) return "";
  const table = pinned?.automatic?.[field];
  if (country === "otis") return table?.otis ?? "";
  return table?.entries[`${year}|${countryLabel(pinned, country)}`] ?? "";
}

function lineSummary(pinned, override, field, values) {
  if (override) return override;
  const automatic = automaticText(pinned, field, values.country, values.year);
  return automatic ? `${automatic} (automatic)` : `Automatic ${field} line`;
}

export function lowerThirdRange(row, timing) {
  const first = row.tokens.find(({ id }) => id === timing.start?.anchor?.tokenId);
  const last = row.tokens.find(({ id }) => id === timing.end?.anchor?.tokenId);
  return first && last && first.startOffset <= last.endOffset
    ? `V4 over “${row.text.slice(first.startOffset, last.endOffset)}”`
    : "Select the narration words again.";
}

// Keep the native input's edit history and the existing explicit form save.
// setRangeText or assigning value would bypass Chromium's native Undo.
export function replaceLowerThirdSpelling(input, hit, edit) {
  if (!input.isConnected || input.disabled || input.readOnly || input.value !== hit.text ||
      input.ownerDocument.activeElement !== input) return false;
  input.setSelectionRange(edit.start, edit.end);
  try { return input.ownerDocument.execCommand("insertText", false, edit.text) && input.value === edit.after; }
  catch { return false; }
}

export function lowerThirdForm(document, { pinned, current, anchor, save, submitText, preferred = false }) {
  const form = element(document, "form");
  form.className = "lower-third-fields";
  form.noValidate = true;
  const picker = element(document, "select");
  picker.required = true;
  picker.append(option(document, "", "Choose a graphic…"), option(document, templateKey, lowerThirdTitle));
  const id = crypto.randomUUID();
  const pickerLabel = element(document, "label", "Graphic template");
  picker.id = pickerLabel.htmlFor = `${id}-template`;
  const fields = element(document, "div");
  fields.className = "lower-third-fields";
  const revision = element(document, "p", revisionLabel);
  revision.title = pinned.revision;
  const status = element(document, "p");
  status.setAttribute("role", "alert");
  const submit = element(document, "button", submitText);
  const inputs = new Map();
  const labels = {
    country: "Country", year: "Year", topLineOverride: "Top Line", bottomLineOverride: "Bottom Line",
    badgeOverrideAssetId: "Badge Override",
  };
  for (const [key, specification] of Object.entries(pinned.values.properties)) {
    const choices = specification.enum;
    const badge = key === "badgeOverrideAssetId";
    const input = element(document, choices || badge ? "select" : "input");
    const field = element(document, "div");
    const label = element(document, "label", labels[key]);
    input.id = label.htmlFor = `${id}-${key}`;
    field.append(label, input);
    fields.append(field);
    inputs.set(key, { input, field });
    if (choices) {
      input.append(option(document, "", "Choose a country…"), ...choices.map(id => option(document, id, countryLabel(pinned, id))));
    } else if (badge) {
      const custom = option(document, "custom", "Custom badge — unavailable");
      custom.disabled = true;
      input.append(option(document, "", "Built-in badge"), custom);
    } else if (specification.type === "integer") {
      input.type = "number";
      input.min = String(specification.minimum);
      input.max = String(specification.maximum);
      input.step = "1";
    } else {
      input.type = "text";
      input.placeholder = "Automatic";
      if (key === "topLineOverride" || key === "bottomLineOverride") {
        input.spellcheck = false;
        input.dataset.veraSpelling = "lower-third";
        input.addEventListener("vera-spelling-prepare", event => {
          const hit = event.detail?.hit;
          if (hit?.field !== input || event.detail.adapter) return;
          const valid = () => input.isConnected && !input.disabled && !input.readOnly &&
            !fields.hidden && input.value === hit.text;
          if (valid()) event.detail.adapter = { valid,
            replace: edit => valid() && replaceLowerThirdSpelling(input, hit, edit) };
        });
      }
    }
    input.value = badge ? (current?.values[key] ? "custom" : "") : current?.values[key] ?? "";
    input.required = choices !== undefined && pinned.values.required.includes(key);
  }
  fields.append(element(document, "p", "Leave Top Line or Bottom Line blank to use the template’s automatic text."));
  const country = inputs.get("country").input;
  const year = inputs.get("year");
  const badge = inputs.get("badgeOverrideAssetId").input;
  const missing = current && current.templateRevision !== pinned.revision;
  picker.value = preferred || current?.templateRevision === pinned.revision ? templateKey : "";
  const update = () => {
    fields.hidden = revision.hidden = !picker.value;
    const omitYear = country.value === pinned.values.if.properties.country.const;
    year.field.hidden = omitYear;
    year.input.disabled = omitYear;
    year.input.required = !omitYear && pinned.values.else.required.includes("year");
    status.textContent = !picker.value && missing
      ? "Build blocked. Select the approved EV24 Lower Third revision, or remove this graphic."
      : badge.value ? "Build blocked. Choose the built-in badge to replace the unavailable custom badge." : "";
    if (!badge.value) badge.removeAttribute("aria-invalid");
    for (const [field, key] of [["top", "topLineOverride"], ["bottom", "bottomLineOverride"]]) {
      inputs.get(key).input.placeholder = automaticText(pinned, field, country.value, year.input.valueAsNumber) || "Automatic";
    }
  };
  picker.addEventListener("change", update);
  country.addEventListener("change", update);
  year.input.addEventListener("input", update);
  badge.addEventListener("change", update);
  form.append(pickerLabel, picker, revision, element(document, "p", anchor),
    element(document, "p", `Minimum ${pinned.minimumFrames} frames. Resolve checks the measured range and installed template at build time.`),
    fields, status, submit);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    for (const { input } of inputs.values()) input.removeAttribute("aria-invalid");
    picker.removeAttribute("aria-invalid");
    const invalid = (input, message) => {
      input.setAttribute("aria-invalid", "true");
      status.textContent = message;
      input.focus();
    };
    if (!picker.value) return invalid(picker, "Choose the approved EV24 Lower Third.");
    if (!country.value) return invalid(country, "Choose a Country.");
    if (year.input.required && (!year.input.value || !year.input.validity.valid)) {
      return invalid(year.input, "Enter a positive whole Year.");
    }
    if (badge.value) return invalid(badge, "Choose the built-in badge to continue.");
    const values = { country: country.value, badgeOverrideAssetId: null };
    if (!year.input.disabled) values.year = year.input.valueAsNumber;
    for (const key of ["topLineOverride", "bottomLineOverride"]) {
      const value = inputs.get(key).input.value;
      values[key] = value.trim() ? value : null;
    }
    submit.disabled = true;
    try {
      if (!await save({ templateRevision: pinned.revision, values })) {
        status.textContent = "The graphic could not be saved. Check the script status and try again.";
      }
    } finally {
      submit.disabled = false;
    }
  });
  update();
  return form;
}

export function lowerThirdCard(document, { row, event, pinned, edit }) {
  const { lowerThird } = event;
  const { values } = lowerThird;
  const card = element(document, "figure");
  card.className = "visual-card visual-card--lower-third";
  card.dataset.overlayId = card.dataset.slotId = event.id;
  card.dataset.kind = "graphic";
  card.tabIndex = 0;
  card.setAttribute("aria-label", lowerThirdTitle);
  const meta = element(document, "figcaption");
  meta.className = "visual-card__meta";
  const heading = element(document, "strong", lowerThirdTitle);
  const anchor = lowerThirdRange(row, event.timing);
  const revision = pinned
    ? lowerThird.templateRevision === pinned.revision ? revisionLabel : "Build blocked · template revision unavailable"
    : "Pinned template";
  meta.append(heading, element(document, "span", anchor), element(document, "span", revision),
    element(document, "span", [countryLabel(pinned, values.country), values.year,
      lineSummary(pinned, values.topLineOverride, "top", values), lineSummary(pinned, values.bottomLineOverride, "bottom", values)]
      .filter(Boolean).join(" · ")),
    element(document, "span", values.badgeOverrideAssetId ? "Build blocked · custom badge unavailable" : "Built-in badge"));
  if (edit && pinned) {
    const fields = element(document, "details");
    fields.append(element(document, "summary", "Edit graphic fields"),
      lowerThirdForm(document, { pinned, current: lowerThird, anchor, submitText: "Save fields",
        save: (value) => edit(row, event, { value }) }));
    const range = element(document, "button", "Set range to selected words");
    range.type = "button";
    range.addEventListener("click", () => { void edit(row, event, { range: true }); });
    const remove = element(document, "button", "Remove graphic");
    remove.type = "button";
    remove.addEventListener("click", () => { void edit(row, event, { remove: true }); });
    fields.append(range, remove);
    meta.append(fields);
  }
  card.append(meta);
  return card;
}
