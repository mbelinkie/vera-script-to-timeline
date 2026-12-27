import { parseHoldSeconds } from "../visual-only-actions.js";

// The edits session survives region redraws. Keep only unsaved textarea values.
const draftsBySession = new WeakMap();
export const wallControl = target => target?.closest?.('[data-z32-kind="wall-of-text"]');
export function wallEditing(document) {
  const active = document.activeElement;
  return !!document.querySelector('[data-wall-copy="editable"][open], [data-wall-draft]') ||
    !!(wallControl(active) && active.matches("input") && active.value !== active.defaultValue);
}

const wallSelector = id => `[data-z32-kind="wall-of-text"][data-z32-occurrence="${CSS.escape(id)}"]`;
export function wallFocus(target) {
  const card = wallControl(target);
  if (!card || !target.matches("summary, input, textarea[readonly]")) return null;
  const control = target.matches("input") ? "header input" : "[data-wall-copy] " + target.localName;
  return wallSelector(card.dataset.z32Occurrence) + " " + control;
}

export function holdWallReaders(document) {
  const readers = [...document.querySelectorAll('[data-wall-copy=""][open]')].map(details => {
    const field = details.querySelector("textarea");
    return { selector: wallFocus(field), start: field.selectionStart, end: field.selectionEnd,
      direction: field.selectionDirection, scrollTop: field.scrollTop };
  });
  return () => {
    for (const reader of readers) {
      const field = document.querySelector(reader.selector);
      if (!field?.readOnly) continue;
      field.closest("details").open = true;
      field.setSelectionRange(reader.start, reader.end, reader.direction);
      field.scrollTop = reader.scrollTop;
    }
  };
}

export function createWallOfTextCard(document, card, edits) {
  const { rowId, payloadId, copy, holdSeconds } = card;
  const make = (tag, text = "") => {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  };
  const root = make("article");
  root.dataset.z32Kind = "wall-of-text";
  root.dataset.z32Occurrence = payloadId;
  root.dataset.z32Row = rowId;
  root.dataset.z32Payload = payloadId;
  root.dataset.z32Placement = "standalone";
  root.setAttribute("aria-label", "Wall of Text");
  const header = make("header");
  header.append(make("strong", "Wall of Text"));
  root.append(header);
  if (holdSeconds !== null) {
    if (edits) {
      const label = make("label", "Hold ");
      const input = make("input");
      input.inputMode = "decimal";
      input.defaultValue = holdSeconds;
      input.addEventListener("change", () => {
        const seconds = parseHoldSeconds(input.value);
        if (seconds === null) {
          input.value = holdSeconds;
          input.setCustomValidity("Enter a positive hold in seconds with up to three decimal places.");
          input.reportValidity();
          input.setCustomValidity("");
        } else if (seconds !== Number(holdSeconds)) {
          void edits.visual(rowId, { kind: "set_visual_only_hold", rowId, payloadId, holdSeconds: seconds },
            "Change Wall of Text hold");
        }
      });
      label.append(input, " s");
      header.append(label);
    } else header.append(make("span", "Hold " + holdSeconds + " s"));
  }

  const details = make("details");
  details.dataset.wallCopy = "";
  details.append(make("summary", edits ? "Edit text" : "Read text"));
  const label = make("label", "Wall of Text copy");
  const input = make("textarea");
  input.value = copy;
  input.rows = 6;
  input.readOnly = !edits;
  label.append(input);
  details.append(label);
  root.append(details);
  if (!edits) return root;
  details.dataset.wallCopy = "editable";

  const original = input.value;
  let drafts = draftsBySession.get(edits);
  if (!drafts) draftsBySession.set(edits, drafts = new Map());
  const key = rowId + ":" + payloadId;
  let draft = drafts.get(key);
  if (draft?.text === original) {
    drafts.delete(key);
    draft = undefined;
  }
  if (draft) {
    input.value = draft.text;
    details.open = true;
  }
  details.toggleAttribute("data-wall-draft", !!draft);
  const save = make("button", "Save");
  const cancel = make("button", "Cancel");
  const status = make("span");
  const summary = details.querySelector("summary");
  const summaryFocus = { selector: wallFocus(summary), options: { preventScroll: true } };
  status.setAttribute("role", "status");
  save.type = cancel.type = "button";
  const stale = () => draft && draft.base !== copy;
  save.disabled = !draft || !!stale();
  if (stale()) status.textContent = "The saved copy changed. Copy your draft before choosing Cancel to load the current text.";
  input.addEventListener("input", () => {
    draft = { base: draft?.base ?? copy, text: input.value };
    if (input.value === original) {
      drafts.delete(key);
      draft = undefined;
      status.textContent = "";
    } else drafts.set(key, draft);
    details.toggleAttribute("data-wall-draft", !!draft);
    save.disabled = !draft || !!stale();
  });
  cancel.addEventListener("click", () => {
    drafts.delete(key);
    draft = undefined;
    details.removeAttribute("data-wall-draft");
    input.value = original;
    save.disabled = true;
    status.textContent = "";
    details.open = false;
    summary.focus({ preventScroll: true });
    void edits.refreshWallCopy(rowId, summaryFocus);
  });
  save.addEventListener("click", async () => {
    if (save.disabled || !root.isConnected) return;
    save.disabled = cancel.disabled = input.readOnly = true;
    status.textContent = "";
    const result = await edits.visual(rowId, { kind: "set_wall_of_text_copy", rowId, payloadId, text: input.value },
      "Edit Wall of Text copy",
      summaryFocus, copy, () => {
        if (drafts.get(key) === draft) drafts.delete(key);
      });
    if (!result.ok && root.isConnected) {
      status.textContent = result.message || "Copy could not be saved. Your draft is still here.";
      save.disabled = cancel.disabled = input.readOnly = false;
    }
  });
  details.append(save, cancel, status);
  return root;
}
