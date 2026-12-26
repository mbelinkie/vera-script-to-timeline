import { parseHoldSeconds } from "../visual-only-actions.js";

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
  root.setAttribute("aria-label", "Wall of Text");
  const header = make("header");
  header.append(make("strong", "Wall of Text"));
  root.append(header);
  if (holdSeconds !== null) {
    if (edits) {
      const label = make("label", "Hold ");
      const input = make("input");
      input.inputMode = "decimal";
      input.value = holdSeconds;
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

  const original = input.value;
  const save = make("button", "Save");
  const cancel = make("button", "Cancel");
  const status = make("span");
  status.setAttribute("role", "status");
  save.type = cancel.type = "button";
  save.disabled = true;
  input.addEventListener("input", () => { save.disabled = input.value === original; });
  cancel.addEventListener("click", () => {
    input.value = original;
    save.disabled = true;
    status.textContent = "";
    details.open = false;
    details.querySelector("summary").focus();
  });
  save.addEventListener("click", async () => {
    if (save.disabled || !root.isConnected) return;
    save.disabled = cancel.disabled = input.readOnly = true;
    status.textContent = "";
    const result = await edits.visual(rowId, { kind: "set_wall_of_text_copy", rowId, payloadId, text: input.value },
      "Edit Wall of Text copy",
      { selector: '[data-rowid="' + CSS.escape(rowId) + '"] [data-wall-copy] summary' }, copy);
    if (!result.ok && root.isConnected) {
      status.textContent = result.message || "Copy could not be saved. Your draft is still here.";
      save.disabled = cancel.disabled = input.readOnly = false;
    }
  });
  details.append(save, cancel, status);
  return root;
}
