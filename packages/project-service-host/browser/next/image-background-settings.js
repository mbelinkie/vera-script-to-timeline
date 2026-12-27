// The r7 "Background behind images" setting. Unbundled browser JS: mirror
// SettingsImageBackgroundV2, not the design's "blur" token.
import { createSettingController, displayedValue, settingKind } from "./setting-controller.js";
import { builder, card, cardHead, mountSetting, note } from "./settings-dom.js";

export const defaultImageBackground = Object.freeze({ mode: "black" });
export const displayedBackground = displayedValue;

export function validBackground(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value) || !Object.hasOwn(value, "mode")) return false;
  if (value.mode === "black" || value.mode === "blurred_copy") return Object.keys(value).length === 1;
  return value.mode === "solid" && Object.keys(value).length === 2 && Object.hasOwn(value, "color") &&
    typeof value.color === "string" && value.color.length === 7 && /^#[0-9a-f]{6}$/u.test(value.color);
}

export function backgroundLabel(value) {
  if (value?.mode === "solid") return "Solid color " + value.color;
  return value?.mode === "blurred_copy" ? "Blurred copy" : "Black";
}

const kind = settingKind({
  key: "imageBackground", defaultValue: defaultImageBackground, valid: validBackground, label: backgroundLabel,
  effective: true, note: " · applies from the next build",
});
export const sameBackground = (a, b) => (a === null || b === null || (validBackground(a) && validBackground(b))) && kind.same(a, b);
export const backgroundPatch = kind.patch;
export const readBackgroundView = kind.read;
const defaultColor = "#2f353e";

// The project stores a color only while Solid color is in effect. As in r7, the chosen one waits
// here behind Black and Blurred copy, for as long as this page is open, until a reset.
export function createImageBackgroundSettings(options) {
  const controller = createSettingController(kind, options);
  let color = defaultColor;
  let resetFromRevision = null;
  controller.subscribe(state => {
    if (state.phase === "saving") {
      resetFromRevision = state.intended === null ? state.current.revision : null;
    }
    const value = displayedValue(state);
    if (value?.mode === "solid") color = value.color;
    if (state.phase === "ready" && resetFromRevision !== null) {
      // Read current settings can confirm a Reset even after its response was lost.
      if (state.current?.stored === null && state.current.revision > resetFromRevision) color = defaultColor;
      resetFromRevision = null;
    }
  });
  return { ...controller, solidColor: () => color };
}

const optionLabels = { black: "Black (default)", blurred_copy: "Blurred copy of the image", solid: "Solid color" };

export function mountImageBackgroundCard(parent, controller) {
  const h = builder(parent.ownerDocument);
  const color = h("input", "ps-color", { type: "color", "data-ps-bgcolor": "1", "aria-label": "Solid background color" });
  const hex = h("span"), radios = {};
  const group = h("div", "ps-radios", { role: "radiogroup", "aria-label": "Background behind images" });
  for (const [mode, label] of Object.entries(optionLabels)) {
    const input = radios[mode] = h("input", "", { type: "radio", name: "ps-bg", value: mode });
    const item = h("label", "ps-choice", null, input, label);
    input.addEventListener("change", () => {
      if (!input.checked) return;
      controller.edit(mode === "solid" ? { mode, color: color.value } : { mode });
      void controller.save();
    });
    group.append(mode === "solid" ? h("span", "ps-inline", null, item, color, h("span", "ps-mono", null, hex)) : item);
  }
  color.addEventListener("change", () => {
    controller.edit({ mode: "solid", color: color.value });
    void controller.save();
  });
  const row = card(h, "bg", cardHead(h, "Background behind images"),
    note(h, "What fills the empty space when an image is shown whole."), group);
  parent.append(row);
  const setting = mountSetting(row, controller, {
    key: "bg", title: "Background behind images", label: backgroundLabel, isDefault: value => value.mode === "black",
    draw(_state, enabled, value) {
      for (const [mode, input] of Object.entries(radios)) {
        input.checked = value?.mode === mode;
        input.disabled = !enabled;
      }
      color.disabled = !enabled || value?.mode !== "solid";
      const next = value?.mode === "solid" ? value.color : controller.solidColor();
      if (color.value !== next) color.value = next;
      hex.textContent = next;
    },
  });
  void controller.open();
  return () => { setting.release(); row.remove(); };
}
