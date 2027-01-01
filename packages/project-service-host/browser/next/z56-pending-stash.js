import { plainResearchCard } from "../plain-research-card.js";

// TL1107 r4: outgoing rows belong to the verified private trial, never to
// the saved Stash model. Native drag authority stays in this page's memory.
const drags = new WeakMap();
const ns = "http://www.w3.org/1999/xhtml";
const make = (document, tag, attrs, text) => {
  const node = document.createElementNS(ns, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (text) node.append(document.createTextNode(text));
  return node;
};
export function beginStashDrag(trial, ids, valid, drop) {
  clearStashDrag(trial);
  if (trial && ids.length) drags.set(trial, { ids: [...ids], valid, drop });
}
export function clearStashDrag(trial) {
  if (trial) { drags.get(trial)?.reset?.(); drags.delete(trial); }
}
export function pendingStashRows(state) {
  return (state?.pendingOut ?? []).flatMap(entry => {
    const bundle = state.document?.stash?.find(bundle => bundle.id === entry.bundleId);
    return entry.rowIds.flatMap(id => {
      const row = bundle?.rows.find(row => row.id === id);
      if (!row) return [];
      const plain = plainResearchCard(row.researchClip);
      const text = plain ? [plain.title, plain.range, plain.words].filter(Boolean).join(" · ") :
        row.text || row.researchClip?.video?.title || row.payload?.displayName || "Visual-only row";
      return [{ id, sectionId: entry.sectionId ?? null, text }];
    });
  });
}
export function sortingStashWritable(saved, state) {
  return ["producer", "editor"].includes(saved.headerContext?.role) && state?.writable === true && !state.busy;
}
export function pendingStashActions(state, id, writable) {
  return writable && pendingStashRows(state).some(row => row.id === id)
    ? [{ key: "put-back", label: "Put back in the list", wired: true }] : [];
}
export function renderStashDrop(document, saved, state, trial = saved.sortTrial) {
  if (!trial || !sortingStashWritable(saved, state)) return null;
  const label = "Drop here to stash · pending";
  const zone = make(document, "div", { "data-ostashdrop": "" }, label);
  const reset = () => { zone.removeAttribute("data-z56-drop-active"); zone.textContent = label; };
  const current = () => {
    const drag = drags.get(trial);
    return sortingStashWritable(saved, trial.read()) && drag?.valid() ? drag : null;
  };
  zone.addEventListener("dragover", event => {
    const drag = current();
    if (!drag) { reset(); return; }
    drag.reset = reset;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    zone.setAttribute("data-z56-drop-active", "");
    zone.textContent = "Drop to stash " + drag.ids.length + (drag.ids.length === 1 ? " row" : " rows") + " · pending";
  });
  zone.addEventListener("dragleave", reset);
  zone.addEventListener("drop", event => {
    const drag = current();
    reset();
    if (!drag) return;
    event.preventDefault();
    clearStashDrag(trial);
    void drag.drop();
  });
  return zone;
}
export function renderPendingStash(document, state, writable, putBack) {
  const rows = pendingStashRows(state);
  if (!rows.length) return null;
  const group = make(document, "div", { "data-z56-pending-stash": "", role: "group", "aria-label": "Pending rows" });
  for (const row of rows) {
    const card = make(document, "div", { "data-sitem": row.id, "data-z56-pending-out": row.id, role: "treeitem", "aria-label": row.text });
    card.append(make(document, "span", { "data-z56-pending-label": "" }, "Pending · stashed in Sorting"));
    card.append(make(document, "div", { "data-z56-pending-text": "" }, row.text));
    card.append(make(document, "div", { "data-z56-pending-why": "" }, "Leaves the script when you accept"));
    if (pendingStashActions(state, row.id, writable).length && putBack) {
      const more = make(document, "button", { type: "button", "data-more": row.id, "data-z56-pending-more": "",
        "aria-haspopup": "menu", "aria-expanded": "false", "aria-label": "Actions for " + row.text }, "⋯");
      let menu;
      const close = (focus = false) => {
        // Removing the focused menu fires focusout synchronously. Retire its
        // reference first so that handler cannot recursively remove it.
        const closing = menu;
        menu = undefined;
        closing?.remove();
        more.setAttribute("aria-expanded", "false");
        if (focus) more.focus();
      };
      more.addEventListener("click", () => {
        if (menu) { close(true); return; }
        // Only this card has an action; saved-item editing is not wired here.
        menu = make(document, "div", { role: "menu", "data-smenu": row.id, "data-z56-pending-menu": "" });
        const action = make(document, "button", { type: "button", role: "menuitem", "data-sact": "put-back" }, "Put back in the list");
        action.addEventListener("click", () => { close(true); void putBack(row.id); });
        menu.append(action);
        card.append(menu);
        more.setAttribute("aria-expanded", "true");
        action.focus();
      });
      card.addEventListener("keydown", event => {
        if (event.key === "Escape" && menu) { event.preventDefault(); event.stopPropagation(); close(true); }
      });
      card.addEventListener("focusout", event => {
        if (menu && !card.contains(event.relatedTarget)) close();
      });
      card.append(more);
    }
    group.append(card);
  }
  return group;
}
export async function putPendingRowBack(document, saved, id) {
  const trial = saved.sortTrial, state = trial?.read();
  if (!pendingStashActions(state, id, sortingStashWritable(saved, state)).length) return;
  const result = await trial.putBack(id);
  if (result.ok) {
    const target = [...(document.getElementById("next-sort-body")?.querySelectorAll("[data-orow]") ?? [])]
      .find(node => node.getAttribute("data-orow") === result.restoredRowIds?.[0]);
    (target ?? document.getElementById("next-sort-toolbar")?.querySelector("[data-ostashsel]"))?.focus();
  } else {
    [...(document.querySelectorAll("[data-z56-pending-more]") ?? [])]
      .find(node => node.getAttribute("data-more") === id)?.focus();
  }
  return result;
}
