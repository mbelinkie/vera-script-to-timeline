// On its own so that small modules can use it without loading the connectors.
// r36 text-small zooms the script (k = 0.8). offsetWidth is a whole number, so
// the ratio alone would skew every rounding; Chromium reports the zoom itself.
export const cssZoom = (element, box) => typeof element.currentCSSZoom === "number" && element.currentCSSZoom > 0
  ? element.currentCSSZoom : Math.round(box.width / element.offsetWidth * 100) / 100;
