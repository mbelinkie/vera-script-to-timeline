import { claimOverlay, releaseOverlay } from "./z64-overlays.js";

// Research normalizes label identity this way, but its canonical spelling
// belongs to the saved clip, not the browser's draft.
const key = value => value.trim().normalize("NFKC").toLocaleLowerCase("en-US");
export function labelDraft(value) {
  if (typeof value !== "string" || /[\p{Cc}\p{Surrogate}]/u.test(value)) return null;
  const label = value.replace(/\s+/gu, " ").trim();
  return label && label.length <= 80 ? label : null;
}
export function labelChoices(cards, card) {
  const used = new Set(card.labels.map(key)), choices = new Map();
  for (const item of cards) for (const label of item.labels) {
    if (!used.has(key(label)) && !choices.has(key(label))) choices.set(key(label), label);
  }
  return [...choices.values()];
}
export function labelIntent(card, action, value) {
  if (!card || (action !== "add" && action !== "remove")) return null;
  const label = value;
  if (typeof label !== "string" || label !== label.trim() || !label || label.length > 80 || /[\p{Cc}\p{Surrogate}]/u.test(label)) return null;
  const found = card.labels.find(name => key(name) === key(label));
  return action === "add" ? found === undefined && card.labels.length < 50 ? label : null
    : found === label ? label : null;
}

export function mountLibraryLabels(ctx, list, owned, colors) {
  const { document, edits } = ctx, saved = ctx.savedProject;
  if (!document.addEventListener || !list.addEventListener) return { close() {}, dispose() {} };
  let opening = null, busy = false, disposed = false;
  const catalog = () => ctx.savedProject === saved ? saved.libraryFootage : null;
  const current = card => !disposed && ctx.slots.get("libraryFootage") === list &&
    edits?.writable && catalog()?.status === "available" && catalog().labelWrites === true &&
    catalog().cards.some(item => item === card);
  const make = (tag, attrs, text) => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  function close(restore = false) {
    const old = opening;
    opening = null;
    if (!old) return;
    releaseOverlay(document, close);
    old.pop.remove();
    old.trigger.setAttribute("aria-expanded", "false");
    if (restore && old.trigger.isConnected) old.trigger.focus({ preventScroll: true });
    void old.release?.();
  }
  async function apply(card, action, value) {
    if (busy || !current(card)) return;
    const label = labelIntent(card, action, value);
    if (!label) return;
    busy = true;
    const focus = { selector: '[data-z41-card="' + card.clipId + '"] [data-flabadd]' };
    // Close before the page redraw, but keep the blur hold until the command
    // has been enqueued, so the captured card cannot be silently retargeted.
    const release = opening?.release;
    if (opening) opening.release = null;
    close(true);
    try {
      const pending = edits.editLibraryLabel(card, action, label, { current: () => current(card), focus });
      void release?.();
      await pending;
    } finally { busy = false; }
  }
  function open(root, trigger, card) {
    close();
    if (!current(card) || busy) return;
    // As with any open menu, someone else's change waits until this one closes.
    claimOverlay(document, close);
    const pop = make("div", { "data-flabpop": card.clipId, role: "group", "aria-label": "Add a label to " + card.title });
    const choices = labelChoices(catalog().cards, card);
    if (choices.length) {
      const row = make("div", { "data-flabchoices": "" });
      for (const label of choices) {
        const button = make("button", { type: "button", "data-flabpick": label });
        const dot = make("span", { "aria-hidden": "true", "data-flabdot": "" });
        dot.style.backgroundColor = colors.get(label) ?? "";
        button.append(dot, document.createTextNode(label));
        button.addEventListener("click", () => void apply(card, "add", label));
        row.append(button);
      }
      pop.append(row);
    }
    const entry = make("div", { "data-flabentry": "" });
    const input = make("input", { type: "text", "data-flabnew": card.clipId, maxlength: "80",
      placeholder: "New label", "aria-label": "New label name" });
    const create = make("button", { type: "button", "data-flabcreate": card.clipId, "aria-disabled": "true" }, "Create");
    const sync = () => create.setAttribute("aria-disabled", labelIntent(card, "add", labelDraft(input.value)) ? "false" : "true");
    input.addEventListener("input", sync);
    input.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); event.stopPropagation(); void apply(card, "add", labelDraft(input.value)); }
    });
    create.addEventListener("click", () => void apply(card, "add", labelDraft(input.value)));
    entry.append(input, create);
    pop.addEventListener("click", event => event.stopPropagation());
    pop.append(entry, make("span", {}, "Labels belong to the clip, so Research shows the same set."));
    opening = { pop, trigger, release: edits.holdBlurRefresh?.() };
    trigger.setAttribute("aria-expanded", "true");
    const header = root.firstElementChild;
    if (header) header.after(pop);
    else root.prepend(pop);
    (pop.querySelector("[data-flabpick]") ?? input).focus({ preventScroll: true });
    // Scroll only the Library panel, never the script/page ancestors.
    const panel = pop.closest("#next-side-panel");
    if (panel) {
      const top = panel.getBoundingClientRect().top + panel.clientTop;
      const bottom = top + panel.clientHeight;
      const rect = pop.getBoundingClientRect();
      if (rect.height > panel.clientHeight || rect.top < top) panel.scrollTop += rect.top - top;
      else if (rect.bottom > bottom) panel.scrollTop += rect.bottom - bottom;
    }
  }
  function click(event) {
    const button = event.target.closest?.("[data-flabadd],[data-flabrm]");
    if (!button || !list.contains(button)) return;
    const root = button.closest("[data-z41-card]"), card = owned(root);
    if (!card || !current(card)) return;
    event.preventDefault();
    event.stopPropagation();
    if (button.hasAttribute("data-flabrm")) void apply(card, "remove", button.getAttribute("data-flabrm"));
    else if (opening?.trigger === button) close(true);
    else open(root, button, card);
  }
  function outside(event) {
    if (opening && !opening.pop.contains(event.target) && !opening.trigger.contains(event.target)) close();
  }
  function escape(event) {
    if (opening && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); }
  }
  list.addEventListener("click", click);
  document.addEventListener("pointerdown", outside, true);
  list.addEventListener("keydown", escape);
  return { close, dispose() {
    disposed = true; close();
    list.removeEventListener("click", click);
    document.removeEventListener("pointerdown", outside, true);
    list.removeEventListener("keydown", escape);
  } };
}
