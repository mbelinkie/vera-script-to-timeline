import { rowLabel, rowSections } from "../row-model.js";
import { quoteUses, quoteUseTarget } from "./z42-quote-model.js";
import { flashScriptLocation } from "./z31-footage.js";
import { claimOverlay, releaseOverlay } from "./z64-overlays.js";

const sameUse = (a, b) => a.rowId === b.rowId && a.useId === b.useId;

export function quoteUseChoices(model, card) {
  const uses = quoteUses(model, card.projectId, card.itemId, card.allowLegacyUses === true);
  const rows = rowSections(model?.activeDraft?.blocks).flatMap(section => section.rows);
  const labels = new Map(rows.map((row, i) => [row.id, { number: i + 1, excerpt: rowLabel(row) }]));
  return uses.map((use, i) => {
    const row = labels.get(use.rowId);
    return { use, label: "Use " + (i + 1) + " · row " + row.number, excerpt: row.excerpt };
  });
}

export function jumpToQuoteUse(root, model, card, use, timers = globalThis) {
  const target = quoteUseTarget(model, card, use);
  if (!target || !root) return null;
  const row = [...root.querySelectorAll("[data-rowband]")].find(node => node.getAttribute("data-rowband") === target.rowId);
  if (!row) return null;
  const box = target.eventId && [...row.querySelectorAll("[data-z33-card]")]
    .find(node => node.getAttribute("data-z33-card") === target.eventId);
  const word = target.tokenId && [...row.querySelectorAll("[data-w]")]
    .find(node => node.getAttribute("data-w") === target.tokenId);
  return flashScriptLocation(box || word || row, timers);
}

// Navigation is read-only: it works for all roles, without the placement writer.
export function mountQuoteUses(ctx, list, current) {
  const { document, savedProject: saved } = ctx;
  const view = document.defaultView;
  if (!view || !document.addEventListener) return null;
  let active = null;
  const model = () => ctx.edits?.state()?.document ?? saved.head.document;
  const element = (tag, content) => {
    const node = document.createElement(tag);
    if (content !== undefined) node.textContent = content;
    return node;
  };
  function close(restore = false) {
    const old = active;
    active = null;
    old?.menu.remove();
    old?.button.setAttribute("aria-expanded", "false");
    releaseOverlay(document, close);
    if (restore && current() && old?.button.isConnected) old.button.focus({ preventScroll: true });
  }
  function announce(message) {
    if (!current()) return;
    const status = element("span", message);
    status.setAttribute("role", "status");
    status.setAttribute("data-z42-use-status", "");
    list.querySelector("[data-z42-use-status]")?.remove();
    list.append(status);
  }
  function valid(root, card, choices) {
    return current() && root.isConnected && list.contains(root) &&
      choices.length === card.uses.length && choices.every((choice, i) => sameUse(choice.use, card.uses[i]));
  }
  function jump(card, use) {
    if (!jumpToQuoteUse(ctx.slots.get("z20Root"), model(), card, use, view))
      announce("That use is no longer in the script.");
  }
  function open(root, button, card) {
    if (!current() || !list.contains(root)) return;
    if (active?.button === button) return close(true);
    close();
    list.querySelector("[data-z42-use-status]")?.remove();
    const choices = quoteUseChoices(model(), card);
    if (!valid(root, card, choices)) return announce("The uses changed. Open the Library again.");
    if (choices.length === 1) return jump(card, choices[0].use);
    if (!choices.length) return;
    const menu = element("div");
    menu.setAttribute("data-q30uselist", card.itemId);
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Script locations for " + card.title);
    const info = active = { menu, button };
    claimOverlay(document, close);
    for (const choice of choices) {
      const item = element("button");
      item.type = "button";
      item.setAttribute("role", "menuitem");
      item.setAttribute("data-q30useitem", choice.use.useId);
      item.append(element("span", choice.label), element("span", choice.excerpt));
      item.addEventListener("click", () => {
        if (active !== info) return;
        const still = quoteUseChoices(model(), card);
        close(true);
        if (valid(root, card, still)) jump(card, choice.use);
        else announce("The uses changed. Choose the location again.");
      });
      menu.append(item);
    }
    document.body.append(menu);
    const rect = button.getBoundingClientRect();
    Object.assign(menu.style, { left: Math.max(8, Math.min(rect.left, view.innerWidth - menu.offsetWidth - 8)) + "px",
      top: Math.max(8, rect.top - menu.offsetHeight - 6) + "px" });
    button.setAttribute("aria-expanded", "true");
    menu.querySelector("button")?.focus({ preventScroll: true });
  }
  function outside(event) {
    if (active && !active.menu.contains(event.target) && !active.button.contains(event.target)) close();
  }
  function keydown(event) {
    if (!active) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      close(true);
    } else if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
      const items = [...active.menu.querySelectorAll("button")], at = items.indexOf(document.activeElement);
      if (at < 0) return;
      event.preventDefault();
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
        (at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next]?.focus({ preventScroll: true });
    }
  }
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("focusin", outside, true);
  view.addEventListener("keydown", keydown, true);
  return { open, close, dispose() {
    close();
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("focusin", outside, true);
    view.removeEventListener("keydown", keydown, true);
    list.querySelector("[data-z42-use-status]")?.remove();
  } };
}
