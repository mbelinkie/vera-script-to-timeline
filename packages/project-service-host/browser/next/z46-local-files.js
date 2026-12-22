// #85: "+ Add file" in the Library, its steps, and the added files' cards.
// The S03 design names the button but draws none of this. The parts reuse the Library's
// card and button look, D156's "Find original…" and DF-57's "Place in script" dialog.
import { fileFacts, fileUses, localFileChooser, localFileRow, shownFiles } from "./z46-local-files-model.js";
import { renderPlacementDialog } from "./z57-stash-placement.js";

function element(document, tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}
const button = (document, name, text, attributes = {}) =>
  element(document, "button", { type: "button", ["data-z46-" + name]: "", ...attributes }, text);

export function mountLocalFiles({ ctx, store, researchProjectId }) {
  const { document, frame, edits } = ctx;
  const library = ctx.slots.get("libraryFootage")?.parentNode, quotes = ctx.slots.get("libraryQuotes");
  if (!library || !quotes) return;
  const add = button(document, "add", "+ Add file");
  const cancel = button(document, "cancel", "Cancel"), confirm = button(document, "confirm", "Add to Library");
  const name = element(document, "strong", { "data-z46-name": "" }), facts = element(document, "span", { "data-z46-facts": "" });
  const message = element(document, "p", { "data-z46-message": "", role: "status" });
  const promise = element(document, "p", { "data-z46-promise": "" },
    "The original stays where it is on this Mac and isn’t uploaded or changed. Teammates can see its name and a small preview.");
  const panel = element(document, "div", { "data-z46-panel": "", role: "group", "aria-label": "Add a file from this Mac" },
    name, facts, message, promise, element(document, "div", { "data-z46-actions": "" }, cancel, confirm));
  const bar = element(document, "div", { "data-z46-bar": "" }, add, panel);
  const list = element(document, "div", { "data-z46-list": "", role: "group", "aria-label": "Files from this Mac" });
  library.prepend(bar);
  quotes.before(list);
  let modal = null, disposed = false, shownPhase = store.read().phase;

  const script = () => edits.state()?.document ?? ctx.savedProject?.head?.document;
  const filters = () => ({
    kind: library.querySelector('[data-q30kind][aria-checked="true"]')?.getAttribute("data-q30kind") ?? "all",
    use: library.querySelector('[data-fp-use][aria-checked="true"]')?.getAttribute("data-fp-use") ?? "all",
    query: library.querySelector("[data-fp-q]")?.value ?? "",
  });
  function card(file, busy) {
    const uses = fileUses(script(), file.fileId);
    const thumb = element(document, "span", { "data-z46-thumb": "", "aria-hidden": "true" }, file.hasPicture ? "" : "♪");
    if (file.hasPicture) void store.picture(file.fileId).then(url => {
      if (url && !disposed) thumb.style.backgroundImage = "url(" + JSON.stringify(url) + ")";
    });
    const text = element(document, "div", { "data-z46-text": "" }, element(document, "strong", {}, file.name),
      element(document, "span", {}, fileFacts(file) + (uses ? " · Used " + (uses === 1 ? "once" : uses + " times") : "")));
    const node = element(document, "article", { "data-z46-file": file.fileId, "aria-label": file.name }, thumb, text);
    if (file.original === "checking") {
      text.append(element(document, "span", { "data-z46-note": "" }, "Checking the original…"));
    } else if (file.original !== "available") {
      text.append(element(document, "span", { "data-z46-missing": "" }, "Original not found on this Mac"));
      const find = button(document, "find", "Find original…", { "aria-label": "Find the original of " + file.name });
      find.disabled = busy;
      find.addEventListener("click", () => void store.find(file.fileId));
      text.append(find);
    } else if (file.kind === "sound") {
      text.append(element(document, "span", { "data-z46-note": "" }, "Sound files can’t be placed in the script yet."));
    } else {
      const place = button(document, "place", "Place in script…", { "aria-label": "Place " + file.name + " in the script…" });
      place.addEventListener("click", () => void openPlacement(file.fileId));
      text.append(place);
    }
    return node;
  }
  // Rebuilding the list must not drop a keyboard user's place in it.
  function keepFocus(work) {
    const held = document.activeElement, owner = held?.closest?.("[data-z46-file]")?.getAttribute("data-z46-file");
    const inside = list.contains(held);
    work();
    if (inside) (list.querySelector('[data-z46-file="' + owner + '"] button') ?? add).focus();
  }
  function render() {
    const state = store.read(), { phase, chosen } = state, busy = phase !== "idle";
    add.disabled = busy;
    panel.hidden = !busy && !state.message;
    panel.toggleAttribute("data-z46-alert", state.tone === "alert");
    name.textContent = chosen?.name ?? "";
    facts.textContent = ["ready", "adding"].includes(phase) ? fileFacts(chosen) : "";
    name.hidden = !name.textContent;
    facts.hidden = !facts.textContent;
    if (message.textContent !== state.message) message.textContent = state.message;
    promise.hidden = !["ready", "adding"].includes(phase);
    confirm.hidden = !["ready", "adding"].includes(phase);
    confirm.disabled = phase === "adding";
    cancel.hidden = !busy;
    cancel.disabled = phase === "adding";
    keepFocus(() => list.replaceChildren(...shownFiles(state.files, script(), filters()).map(file => card(file, busy))));
    library.toggleAttribute("data-z46-has-files", state.files.length > 0);
    // Move with the steps only while the person is still here, never out of the script.
    if (phase !== shownPhase) {
      const here = bar.contains(document.activeElement) || document.activeElement === document.body;
      if (here && phase === "ready") confirm.focus();
      else if (here && phase === "idle") add.focus();
      else if (here && busy && !cancel.disabled) cancel.focus();
      shownPhase = phase;
    }
  }

  function closePlacement(focus = true) {
    if (!modal) return;
    const { ui, background, fileId } = modal;
    modal = null;
    ui.scrim.remove();
    for (const [node, inert] of background) node.inert = inert;
    if (focus) list.querySelector('[data-z46-file="' + fileId + '"] button')?.focus();
  }
  async function openPlacement(fileId) {
    if (modal || !edits.writable) return;
    // Ask now, not at page load: the original may have been moved since.
    const file = (await store.refresh()).find(item => item.fileId === fileId);
    if (disposed || modal) return;
    if (file?.original !== "available") { store.say("The original has moved or changed, so nothing was placed."); return; }
    if (!edits.writable) return;
    const ui = renderPlacementDialog(document, ctx.viewport(), localFileChooser(script(), file));
    const background = [...frame.children].map(node => [node, node.inert]);
    for (const [node] of background) node.inert = true;
    frame.append(ui.scrim);
    modal = { ui, background, fileId };
    ui.cancel.addEventListener("click", () => closePlacement());
    ui.go.addEventListener("click", async () => {
      const destination = ui.intent();
      const row = destination && localFileRow(file, () => crypto.randomUUID());
      if (!row) return;
      ui.setBusy(true);
      const result = await edits.action({ kind: "create_row", row, destination }, "Place “" + file.name + "”", {
        undoFocus: { selector: '[data-z46-file="' + fileId + '"] button' },
        after: { selector: '[data-rowmenu="' + row.id + '"]' },
      });
      if (modal?.ui === ui) closePlacement(!result?.ok);
      if (!result?.ok) store.say(result?.message || "The file couldn’t be placed. Nothing changed.");
    });
    ui.focus();
  }
  function keydown(event) {
    if (!modal) return;
    if (event.key === "Escape") {
      event.preventDefault(); event.stopImmediatePropagation();
      if (!modal.ui.dialog.hasAttribute("aria-busy") || modal.ui.dialog.getAttribute("aria-busy") === "false") closePlacement();
    } else if (event.key === "Tab") {
      const nodes = [...modal.ui.dialog.querySelectorAll("input, button")].filter(node => !node.disabled);
      const at = nodes.indexOf(document.activeElement);
      if (nodes.length && (at < 0 || at === (event.shiftKey ? 0 : nodes.length - 1))) {
        event.preventDefault();
        nodes[event.shiftKey ? nodes.length - 1 : 0].focus();
      }
    } else if ((event.ctrlKey || event.metaKey) && ["z", "y"].includes(event.key.toLowerCase())) event.stopImmediatePropagation();
  }

  add.addEventListener("click", () => {
    if (!researchProjectId) store.say("This script isn’t matched to one Research project yet, so there is no Library to add to.");
    else void store.choose();
  });
  confirm.addEventListener("click", () => void store.add(researchProjectId));
  cancel.addEventListener("click", () => store.cancel());
  bar.addEventListener("keydown", event => {
    if (event.key === "Escape" && !cancel.hidden && !cancel.disabled) { event.preventDefault(); store.cancel(); }
  });
  // Z40 applies its own change first: these run as the same event reaches the Library.
  for (const type of ["click", "input", "keydown"]) library.addEventListener(type, filtered);
  function filtered(event) {
    if (event.target.closest?.("[data-q30kind], [data-fp-use], [data-fp-q]")) render();
  }
  const view = document.defaultView;
  view.addEventListener("keydown", keydown, true);
  const unsubscribe = store.subscribe(render);
  ctx.defer(() => {
    disposed = true;
    closePlacement(false);
    unsubscribe();
    view.removeEventListener("keydown", keydown, true);
    for (const type of ["click", "input", "keydown"]) library.removeEventListener(type, filtered);
    library.removeAttribute("data-z46-has-files");
    bar.remove();
    list.remove();
  });
  render();
}
