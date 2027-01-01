import { DEFAULT_GRAPHIC_BACKGROUND_APPEARANCE } from "../../../contracts/browser/graphic-background-effect.js";

// A slider gesture is one edit, not a stream of document writes.
export function graphicBackgroundControls(document, effect, change, writable = true) {
  const node = document.createElement("div");
  node.className = "graphic-background-controls";
  const label = document.createElement("label"), toggle = document.createElement("input");
  toggle.type = "checkbox";
  label.append(toggle, "Blur and darken the background");
  node.append(label);
  const fields = ["blur", "darken"].map(key => {
    const label = document.createElement("label"), input = document.createElement("input"), amount = document.createElement("span");
    const name = key === "blur" ? "Blur" : "Darken";
    input.type = "range"; input.min = "0"; input.step = "0.1";
    // Blur is a share of the frame height: 5% is already heavy, so the useful amounts get the whole slider.
    input.max = key === "blur" ? "5" : "100";
    input.setAttribute("aria-label", name);
    label.append(name, input, amount); node.append(label);
    input.addEventListener("input", () => { amount.textContent = input.value + "%"; });
    return { key, input, amount };
  });
  function update(value, enabled = writable) {
    writable = enabled;
    toggle.checked = value?.enabled ?? false;
    toggle.disabled = !enabled;
    for (const { key, input, amount } of fields) {
      input.value = String((value?.[key] ?? DEFAULT_GRAPHIC_BACKGROUND_APPEARANCE[key]) * 100);
      amount.textContent = input.value + "%";
      input.disabled = !enabled || !toggle.checked;
    }
  }
  function save() {
    if (!writable) return;
    const value = { enabled: toggle.checked, ...Object.fromEntries(fields.map(({ key, input }) => [key, Number(input.value) / 100])) };
    change(value);
  }
  toggle.addEventListener("change", save);
  for (const { input } of fields) input.addEventListener("change", save);
  update(effect);
  return { node, update };
}
