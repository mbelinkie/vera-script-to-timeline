import * as header from "./z40-library-header.generated.js";
import { renderSidePanelHeader } from "./z40-library-controls.js";
import { sidebarPanel } from "./z11-row2-data.js";
import { projectZ44, stashPictureRequest } from "./z44-stash-model.js";
import { paintZ44Picture, renderZ44Shell, z44Template } from "./z44-stash.js";

// Stash's From the script view is DF-68's region (98-z68-extras.region.js).
const selected = ctx => ctx.params.get("stash-view") === "script" ? null :
  z44Template(ctx.savedProject, sidebarPanel(ctx.params));
const mounted = new WeakSet();
const foldsByOwner = new WeakMap();

export default {
  id: "z44-stash",
  styleOrder: 144,
  shouldLoadStyles: ctx => Boolean(selected(ctx)),
  styles: ["z44-stash-base.generated.css", "z44-stash.css"],
  // Main now mounts the shared Z40 header in Stash, without mounting Library.
  sharedStyles: ["z40-library-header.generated.css", "z40-library.css"],
  styleStates(ctx) {
    const template = selected(ctx);
    return template ? [template] : [];
  },
  mount(ctx) {
    const template = selected(ctx);
    if (!template) return;
    const firstMount = !mounted.has(ctx);
    mounted.add(ctx);
    const saved = ctx.savedProject;
    const pictures = new Map();
    const owner = ctx.edits ?? ctx;
    const key = saved.head.document.projectId + ":" + saved.head.document.id;
    let foldState = foldsByOwner.get(owner);
    if (foldState?.key !== key) {
      foldState = { key, folded: new Set() };
      foldsByOwner.set(owner, foldState);
    }
    const folding = { folded: foldState.folded, toggle(id) {
      if (foldState.folded.has(id)) foldState.folded.delete(id);
      else foldState.folded.add(id);
      render();
      [...root.querySelectorAll("[data-z44-group-fold]")]
        .find(node => node.getAttribute("data-z44-group-fold") === id)?.focus();
    } };
    let title, root, viewport, disposed = false;
    ctx.defer(() => {
      disposed = true;
      title?.remove();
      root?.remove();
    });
    const render = () => {
      if (disposed) return;
      viewport = ctx.viewport();
      const next = renderZ44Shell(ctx.document, viewport, saved, template, Boolean(ctx.edits?.writable), pictures, folding);
      const nextTitle = renderSidePanelHeader(ctx.document, viewport, header, "Stash");
      nextTitle.querySelectorAll("button")[0].setAttribute("data-z40-unwired", "");
      ctx.requireSlot("sidePanel").append(nextTitle, next);
      title?.remove();
      root?.remove();
      title = nextTitle;
      root = next;
    };
    render();
    ctx.onResize(render);
    if (!saved.pictures?.loadClipPicture) return;
    const reads = new Map();
    for (const section of projectZ44(saved.head.document).sections) {
      for (const entry of section.entries) {
        const row = entry.kind === "clip" ? entry.row : entry.attachment?.row;
        const path = stashPictureRequest(row, saved.project?.projectId);
        if (!path) continue;
        if (!reads.has(path)) reads.set(path, []);
        reads.get(path).push(row.id);
      }
    }
    const settled = Promise.allSettled([...reads].map(async ([path, rowIds]) => {
      const picture = await saved.pictures.loadClipPicture(path);
      if (disposed || !picture) return;
      for (const rowId of rowIds) {
        pictures.set(rowId, picture);
        paintZ44Picture(ctx.document, viewport, root, rowId, picture);
      }
    }));
    // Initial readiness includes pictures, but script redraws must not hold the
    // editing queue or focus restoration while a new pin's picture is pending.
    if (firstMount) return settled;
    ctx.readyAfter?.(settled);
  },
};
