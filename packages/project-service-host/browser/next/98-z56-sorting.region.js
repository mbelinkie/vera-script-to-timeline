import { footageFrameRequest, footageOccurrences } from "./z31-footage-model.js";
import { mountSortChrome, mountSorting, sortingRequested, z56Templates } from "./z56-sorting.js";
import { canSort } from "./z56-sort-bar-model.js";
import { sortBarStyles } from "./z56-sort-bar.js";
import { measuredFonts } from "./z56-sort-model.js";

// DF-56 (#1163): Sort rows opens the Sorting list in place of the script page.
// Only an Editor or Producer sorts; a Viewer keeps the script page.
const active = ctx => sortingRequested(ctx.params) && canSort(ctx.savedProject);

// Footage frames come through the same research-media route as the footage
// cards (DF-31). Stills have no verified resolver on /next/ yet (DF-32).
async function loadPictures(savedProject) {
  const { head, project, pictures } = savedProject;
  const found = new Map();
  if (!pictures) return found;
  const cards = footageOccurrences(head.document);
  await Promise.all(cards.map(async card => {
    const body = footageFrameRequest(card, project?.projectId, head);
    // A failed optional picture read leaves the saved tile's empty look.
    let url;
    try { url = body ? await pictures.load("/authoring/research-media", body) : null; } catch { return; }
    if (url) found.set(card.rowId + "\n" + card.payloadId, url);
  }));
  return found;
}

export default {
  id: "z56-sorting",
  styleOrder: 156,
  styles: ["z56-sort-head-base.generated.css", "z56-sort-row-base.generated.css", "z56-sort-word-base.generated.css",
    "z56-sort-tile-base.generated.css", "z56-sort-tabpanel.generated.css", "z56-sort-page.generated.css",
    "z56-sort-body.generated.css", ...sortBarStyles, "z56-sorting.css"],
  styleStates: ctx => active(ctx) ? z56Templates : [],
  mount(ctx) {
    if (!active(ctx)) return undefined;
    const saved = ctx.savedProject;
    // The shell rebuilds the page on resize, so the script page is found afresh.
    const script = () => ctx.document.getElementById("next-script-panel");
    if (!ctx.document.getElementById("next-script-change") || !script()) throw Error("Missing the script page for Sorting");
    let mounted, chrome, found, cancelled = false;
    ctx.defer(() => { cancelled = true; mounted?.dispose(); chrome?.dispose(); });
    const pictures = beat => found?.get(beat.rowId + "\n" + beat.payloadId) ?? null;
    const renderList = () => {
      if (!found) return;
      const collapsed = mounted?.collapsed;
      mounted?.dispose();
      mounted = mountSorting(ctx.document.getElementById("next-script-change"), saved, ctx.viewport(), pictures, collapsed);
    };
    const render = () => {
      chrome?.dispose();
      chrome = mountSortChrome(ctx.document, ctx.viewport());
      renderList();
    };
    // Replace the normal frame immediately, even while optional pictures and
    // font measurement are pending. Resize must also replace the new shell.
    render();
    ctx.onResize(render);
    // Text is measured in Inter; wait for every face it uses (r36 srtMeasure does the same).
    const fonts = Promise.all(measuredFonts.map(font => ctx.document.fonts.load(font + " Inter").catch(() => [])));
    return Promise.all([loadPictures(saved), fonts]).then(([loaded]) => {
      if (cancelled) return;
      found = loaded;
      renderList();
    });
  },
};
