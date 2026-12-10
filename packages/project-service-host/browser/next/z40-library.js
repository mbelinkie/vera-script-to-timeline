import * as shell from "./z40-library-shell.generated.js";
import * as header from "./z40-library-header.generated.js";
import * as controls from "./z40-library-controls-default.generated.js";
import * as quotes from "./z40-library-quotes-list.generated.js";
import * as footage from "./z40-library-footage-list.generated.js";
import { row2Selected } from "./z11-row2-data.js";
import { renderLibraryControls, renderLibraryHeader, renderLibraryList } from "./z40-library-controls.js";

// The only authorized context here is the saved Script read by app.js, not
// the Research catalog. Keep the Library chrome inert and the count unknown.
export function shouldMountLibrary(ctx) {
  const selected = row2Selected(ctx.savedProject?.headerContext?.role, ctx.params?.get("z11-state"));
  return Boolean(ctx.savedProject) && selected !== "stash" && selected !== "comments";
}

export function mountLibrary(ctx) {
  if (!shouldMountLibrary(ctx)) return;
  let interior, title, filters, quoteList, footageList;
  const slots = [["libraryQuotes", () => quoteList], ["libraryFootage", () => footageList]];
  for (const [name] of slots) {
    if (ctx.slots.has(name)) throw new Error("Duplicate Library slot: " + name);
  }
  ctx.defer(() => {
    for (const [name, element] of slots) {
      if (ctx.slots.get(name) === element()) ctx.slots.delete(name);
    }
    title?.remove();
    interior?.remove();
  });
  function render() {
    const panel = ctx.requireSlot("sidePanel");
    const viewport = ctx.viewport();
    if (!interior) {
      interior = shell.instantiate(ctx.document, viewport, { "0:data-fpanel": "1" });
      quoteList = renderLibraryList(ctx.document, viewport, quotes, "Quotes");
      footageList = renderLibraryList(ctx.document, viewport, footage, "Project footage");
      for (const [name, element] of slots) ctx.slots.set(name, element());
    }
    // Z12 transfers children to a new panel when the breakpoint changes.
    // Preserve the owned Library root and the list nodes for later card owners.
    for (const node of [interior, quoteList, footageList]) node.setAttribute("data-df-variant", viewport);
    const nextFilters = renderLibraryControls(ctx.document, viewport, controls);
    if (filters) filters.replaceWith(nextFilters);
    else interior.append(nextFilters, quoteList, footageList);
    filters = nextFilters;
    // A shared panel owner may already supply the header; never duplicate it.
    const sharedClose = [...panel.children].some(child =>
      child !== title && child !== interior &&
      (child.hasAttribute("data-cmt-side-close") || child.querySelector("[data-cmt-side-close]")));
    if (sharedClose) {
      title?.remove();
      title = undefined;
    } else {
      const nextTitle = renderLibraryHeader(ctx.document, viewport, header);
      if (title) title.replaceWith(nextTitle);
      else panel.insertBefore(nextTitle, interior.parentNode === panel ? interior : null);
      title = nextTitle;
    }
    if (interior.parentNode !== panel) panel.append(interior);
  }
  render();
  ctx.onResize(render);
}
