import { createViewPreferences, fixtureViewValues, viewRanges } from "./view-preferences.js";
import * as template from "./z64-view-settings.generated.js";
import { claimOverlay, releaseOverlay, dismissOverlay } from "./z64-overlays.js";

// Retained capture endpoint labels; ordinary mounts read personal preferences.
export function viewValues(params) {
  const { size, thumbs } = fixtureViewValues(params);
  return { size: String(size), thumbs: String(thumbs) };
}

export function renderViewSettings(document, viewport, params, preferences, recordingWarnings) {
  const values = preferences?.get();
  const { size, thumbs } = values ? { size: String(values.size), thumbs: String(values.thumbs) } : viewValues(params);
  const panel = template.instantiate(document, viewport, {
    "0:id": "r33-view", "0:aria-label": "View settings", "0:data-r33view-pop": "1",
    "0.0.0:text": "Only changes your view. Others don’t see it.",
    "0.1.0.0:text": "Authoring size", "0.1.0.1.0.0:text": size + "%",
    "0.1.1:data-topaa": "1", "0.1.1:aria-label": "Authoring size, percent of default",
    "0.1.1:value": size, "0.1.2.0:text": "Script and sidebar text. Double-click resets.",
    "0.2.0.0:text": "Thumbnails", "0.2.0.1:data-thumbval": "1",
    "0.2.0.1.0.0:text": thumbs === "0" ? "off" : thumbs + "%", "0.2.1:data-topthumb": "1",
    "0.2.1:aria-label": "Thumbnail size. 0% shows words only", "0.2.1:value": thumbs,
    "0.2.2.0:text": "At 0% only the words show; hover a visual to preview it.",
  });
  for (const input of panel.querySelectorAll("input")) {
    const key = input.hasAttribute("data-topaa") ? "size" : "thumbs";
    input.removeAttribute("disabled");
    input.setAttribute("step", String(viewRanges[key].step));
  }
  syncRanges(panel, { size: Number(size), thumbs: Number(thumbs) });
  if (recordingWarnings?.personal) {
    const label = document.createElement("label");
    label.className = "recording-warning-setting";
    const checkbox = document.createElement("input");
    checkbox.setAttribute("type", "checkbox");
    checkbox.setAttribute("data-recording-warnings", "");
    checkbox.checked = recordingWarnings.enabled;
    const words = document.createElement("span");
    words.textContent = "Warn before changing a recorded sentence";
    label.append(checkbox, words);
    panel.append(label);
  }
  return panel;
}

function syncRanges(panel, values) {
  for (const [key, marker, labelPath] of [
    ["size", "[data-topaa]", "0.1.0.1.0"],
    ["thumbs", "[data-topthumb]", "0.2.0.1.0"],
  ]) {
    const input = panel.querySelector(marker);
    const value = String(values[key]), label = key === "thumbs" && value === "0" ? "off" : value + "%";
    if (input.value !== value) input.value = value;
    if (input.getAttribute("value") !== value) input.setAttribute("value", value);
    if (input.getAttribute("aria-valuetext") !== label) input.setAttribute("aria-valuetext", label);
    const leaf = [...panel.querySelectorAll("[data-df-node]")].find(node => node.getAttribute("data-df-node") === labelPath);
    if (leaf && leaf.textContent !== label) leaf.textContent = label;
  }
}

// A page's header can be replaced on a breakpoint or a writer remount. Retain
// only the open state and logical focus target; never retain detached DOM.
export function createViewSettings({ document, params, preferences = createViewPreferences({ params }), recordingWarnings, reportOpen = () => false }) {
  let wrap, row, button, panel, viewport, unsubscribe, unsubscribeWarnings, open = false, held = null;
  const focusKey = node => node === button ? "button" :
    node?.hasAttribute?.("data-recording-warnings") ? "warnings" : node?.hasAttribute?.("data-topaa") ? "size" : node?.hasAttribute?.("data-topthumb") ? "thumbs" : null;
  const focus = key => (key === "button" ? button :
    panel?.querySelector(key === "warnings" ? "[data-recording-warnings]" : key === "thumbs" ? "[data-topthumb]" : "[data-topaa]"))?.focus();
  function draw() {
    if (!button) return;
    button.setAttribute("aria-expanded", String(open));
    button.lastElementChild.textContent = open ? "▴" : "▾";
    if (open && !panel) {
      panel = renderViewSettings(document, viewport, params, preferences, recordingWarnings);
      wrap.append(panel);
    } else if (!open && panel) { panel.remove(); panel = null; }
  }
  function close(restore) {
    releaseOverlay(document, close);
    open = false;
    held = null;
    draw();
    if (restore) focus("button");
  }
  function show() {
    if (reportOpen()) return;
    claimOverlay(document, close);
    open = true;
    draw();
    focus("size");
  }
  const inside = target => wrap?.contains(target);
  const rangeKey = target => panel?.contains(target) && (target?.hasAttribute?.("data-topaa") ? "size" :
    target?.hasAttribute?.("data-topthumb") ? "thumbs" : null);
  const handlers = {
    click(event) {
      if (button.contains(event.target)) { if (open) close(true); else show(); }
    },
    mousedown(event) {
      // A narration blur can replace the header before its click arrives.
      if (button.contains(event.target)) event.preventDefault();
    },
    input(event) {
      const key = rangeKey(event.target);
      if (!key) return;
      if (!preferences.set(key, Number(event.target.value))) syncRanges(panel, preferences.get());
    },
    change(event) {
      if (event.target?.hasAttribute?.("data-recording-warnings")) recordingWarnings?.set(event.target.checked);
      else handlers.input(event);
    },
    dblclick(event) {
      const key = rangeKey(event.target);
      if (key) preferences.reset(key);
    },
  };
  // View is nonmodal: focus can leave the panel while it is still open.
  // Capture Escape before the focused control handles it.
  const escape = event => {
    if (!wrap || !open || event.key !== "Escape") return;
    // A separately focused overlay still owns its own Escape and focus return.
    // Close View without intercepting that event or stranding its controls.
    const owner = event.target.closest?.("[data-popwrap]");
    const kind = owner?.getAttribute("data-popwrap");
    const trigger = kind === "settings" ? "[data-gear]" : kind === "acct" ? "[data-acct-btn]" : null;
    if (event.defaultPrevented || event.target.closest?.("[data-cmt-toast]") ||
        (trigger && owner.querySelector(trigger)?.getAttribute("aria-expanded") === "true")) {
      close(false); return;
    }
    event.preventDefault(); event.stopImmediatePropagation(); close(true);
  };
  const outside = event => { if (open && !inside(event.target)) close(false); };
  const reportClick = event => { if (event.target.closest?.("[data-report]")) dismissOverlay(document); };
  return {
    attach(element, size) {
      wrap = element;
      row = wrap.parentElement;
      viewport = size;
      button = wrap.querySelector("[data-vs-btn]");
      button.removeAttribute("aria-disabled");
      button.setAttribute("aria-controls", "r33-view");
      for (const [name, fn] of Object.entries(handlers)) wrap.addEventListener(name, fn);
      document.addEventListener("pointerdown", outside, true);
      document.addEventListener("keydown", escape, true);
      row.addEventListener("click", reportClick, true);
      if (open && !reportOpen()) claimOverlay(document, close);
      else if (reportOpen()) { open = false; held = null; }
      draw();
      unsubscribe = preferences.subscribe(values => { if (panel) syncRanges(panel, values); });
      unsubscribeWarnings = recordingWarnings?.subscribe(() => {
        const checkbox = panel?.querySelector("[data-recording-warnings]");
        if (checkbox) checkbox.checked = recordingWarnings.enabled;
      });
      if (held) focus(held);
      held = null;
    },
    detach() {
      if (!wrap) return;
      unsubscribe?.();
      unsubscribe = undefined;
      unsubscribeWarnings?.();
      unsubscribeWarnings = undefined;
      held = inside(document.activeElement) ? focusKey(document.activeElement) : null;
      releaseOverlay(document, close);
      for (const [name, fn] of Object.entries(handlers)) wrap.removeEventListener(name, fn);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
      row.removeEventListener("click", reportClick, true);
      panel?.remove();
      panel = wrap = row = button = null;
    },
    dispose() { this.detach(); open = false; held = null; },
  };
}
