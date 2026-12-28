import { markUnavailable } from "./unavailable-control.js";
// The approved r7 Project settings building blocks (docs/prototypes/issue-1106): one card per
// setting, and the saved / failed / conflict lines every card shares.
import { displayedValue } from "./setting-controller.js";

/** h(tag, class, attributes, ...children). Text is always text, never markup. */
export function builder(doc) {
  return (tag, className, attrs, ...children) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    for (const [name, value] of Object.entries(attrs ?? {})) {
      if (value === true) node.setAttribute(name, "");
      else if (value !== false && value !== null && value !== undefined) node.setAttribute(name, value);
    }
    node.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false)
      .map(child => typeof child === "string" ? doc.createTextNode(child) : child));
    return node;
  };
}

export const note = (h, text, extra = "") => h("span", "ps-note" + extra, null, text);
export const cardTitle = (h, text) => h("span", "ps-title", null, text);
export function cardHead(h, title, ...right) {
  return h("div", "ps-head", null, cardTitle(h, title), ...right);
}
export function card(h, sub, ...children) {
  return h("div", "ps-card", { "data-sub": sub, tabindex: "-1" }, ...children);
}
export const button = (h, text, look = "", attrs = {}) => h("button", "ps-btn" + look, { type: "button", ...attrs }, text);

/** A control with no data behind it yet: it looks as designed, does nothing, and says so on hover or focus. */
export function unwired(node, readOnly, identity) {
  if (readOnly) { node.disabled = true; return node; }
  markUnavailable(node, "data-ps-na", identity);
  node.setAttribute("aria-disabled", "true");
  if (["INPUT", "TEXTAREA"].includes(node.tagName)) node.readOnly = true;
  return node;
}

export const show = (node, on, into) => { if (!on) node.remove(); else if (node.parentNode !== into) into.append(node); };

/** Saving disables or removes the control in use; keep keyboard focus in the card. */
export function keepFocus(row) {
  const doc = row.ownerDocument;
  let focused = null;
  return {
    before() { if (row.contains(doc.activeElement)) focused = doc.activeElement; },
    after(busy) {
      if (!focused || busy) return;
      const now = doc.activeElement;
      if (!now || now === doc.body || now.disabled || !now.offsetParent) {
        (row.contains(focused) && !focused.disabled && focused.offsetParent ? focused : row).focus({ preventScroll: true });
      }
      focused = null;
    },
  };
}

/**
 * Connect one setting's controller to its card. draw(state, enabled) updates the card's own
 * controls. The result can also show why typed text cannot be saved.
 */
export function mountSetting(row, controller, { key, label, isDefault, title, draw }) {
  const doc = row.ownerDocument, h = builder(doc);
  const act = (text, attr, look, action) => {
    const node = button(h, text, look, { [attr]: key });
    node.addEventListener("click", action);
    return node;
  };
  const reset = isDefault && act("Reset to default", "data-ps-reset", " ps-btn-small", () => { invalid(""); void controller.save(true); });
  reset?.setAttribute("aria-label", "Reset " + title + " to default");
  const status = h("span", "ps-saved", { role: "status" });
  const check = h("span", "ps-check", { "aria-hidden": "true" }, "✓"), statusText = h("span");
  status.append(statusText);
  const failureText = h("span"), recover = h("div", "ps-actions");
  const failure = h("div", "ps-failed", { "data-ps-failed": key, role: "alert" }, h("span", "", null, failureText), recover);
  const retry = act("Try again", "data-ps-retry", "", () => void controller.retry());
  const reread = act("Read current settings", "data-ps-read", "", () => void controller.reload());
  const refusalText = h("span");
  const refusal = h("div", "ps-failed", { id: "ps-invalid-" + key, "data-ps-invalid": key, role: "alert" }, refusalText);
  const conflictTitle = h("span"), conflictText = h("span"), reapplyText = h("span"), keepText = h("span");
  const reapply = act("", "data-ps-reapply", " ps-btn-gold", () => void controller.resolveConflict(true));
  const keep = act("", "data-ps-keep", "", () => void controller.resolveConflict(false));
  reapply.append(reapplyText); keep.append(keepText);
  const conflict = h("div", "ps-conflict", { "data-ps-conflict": key, role: "alert" },
    h("span", "ps-conflict-title", null, conflictTitle),
    h("span", "", null, conflictText), h("div", "ps-actions ps-wrap", null, reapply, keep));
  const focus = keepFocus(row);
  function invalid(message, input) {
    if (refusalText.textContent !== message) refusalText.textContent = message;
    show(refusal, !!message, row);
    for (const field of row.querySelectorAll("[aria-invalid]")) {
      field.removeAttribute("aria-invalid"); field.removeAttribute("aria-describedby");
    }
    if (message && input) {
      input.setAttribute("aria-invalid", "true"); input.setAttribute("aria-describedby", refusal.id);
      refusal.scrollIntoView({ block: "nearest" });
    }
  }
  const unsubscribe = controller.subscribe(s => {
    focus.before();
    row.setAttribute("data-phase", s.phase);
    const enabled = s.writable && ["ready", "failed", "conflict"].includes(s.phase);
    draw(s, enabled, displayedValue(s));
    if (reset) {
      show(reset, s.writable && !!s.current && !isDefault(s.current.value), row.querySelector(".ps-head"));
      reset.disabled = !enabled;
    }
    const saved = s.phase === "ready" && !!s.message;
    if (saved) { status.prepend(check); status.setAttribute("data-ps-saved", key); }
    else { check.remove(); status.removeAttribute("data-ps-saved"); }
    statusText.textContent = saved || s.phase === "saving" ? s.message : "";
    show(status, !!statusText.textContent, row);
    show(retry, s.writable && ["uncertain", "failed"].includes(s.phase), recover);
    show(reread, s.phase !== "failed", recover);
    failureText.textContent = s.message;
    show(failure, ["unavailable", "uncertain", "failed"].includes(s.phase), row);
    if (s.phase === "conflict") {
      conflictTitle.textContent = s.conflictName ? s.conflictName + " changed this while you had settings open" :
        "This changed while you had settings open";
      conflictText.textContent = s.message;
      reapplyText.textContent = "Apply " + label(s.intended) + " again";
      keepText.textContent = "Keep " + label(s.current.value);
    }
    show(conflict, s.phase === "conflict", row);
    focus.after(["loading", "saving"].includes(s.phase));
  });
  return { invalid, release() { unsubscribe(); controller.close(); } };
}

/**
 * A typed value, saved on Enter or on leaving the field. parse returns { value } or { error }.
 * The typed text stays on show until it is saved or fixed. It is kept in drafts[key], so
 * release(true) can hand it to the field that replaces this one after a live role change.
 */
export function typedField(input, { parse, save, invalid, drafts, key }) {
  let released = false;
  const commit = () => {
    if (drafts[key] === undefined || released) return;
    const result = parse(input);
    if (result.error) { invalid(result.error, input); return; }
    drafts[key] = undefined;
    save(result.value);
  };
  input.addEventListener("input", () => { drafts[key] = input.value; invalid(""); });
  input.addEventListener("change", commit);
  // After a resize moves the panel, the browser no longer reports the earlier edit as a change.
  input.addEventListener("blur", commit);
  input.addEventListener("keydown", event => {
    if (event.key === "Enter") { event.preventDefault(); commit(); }
  });
  return {
    draw(text, writable) {
      const shown = writable ? drafts[key] ?? text : text;
      if (input.value !== shown) input.value = shown;
    },
    release(keep = false) { released = true; if (!keep) drafts[key] = undefined; },
  };
}
