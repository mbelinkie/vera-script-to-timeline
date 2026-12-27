import { button } from "./settings-dom.js";

// An inline question in the existing settings card. Escape backs out to the
// control that opened the question before the panel handles Escape itself.
export function catalogConfirmation(h, row, { text, label, onCancel, onConfirm }) {
  const cancel = button(h, "Cancel"), confirm = button(h, label, " ps-btn-gold");
  const question = h("div", "ps-conflict", null, h("span", "", null, text),
    h("div", "ps-actions ps-wrap", null, cancel, confirm));
  cancel.addEventListener("click", onCancel);
  confirm.addEventListener("click", onConfirm);
  question.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    onCancel();
  });
  row.append(question);
  cancel.focus();
  return question;
}
