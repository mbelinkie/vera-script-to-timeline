import { footageFrameRequest, footageOccurrences } from "./z31-footage-model.js";
import { mountSortChrome, mountSorting, sortingRequested, z56Templates, sortingDetailTemplates, createSortInteraction } from "./z56-sorting.js";
import { canSort, trialBarDelta } from "./z56-sort-bar-model.js";
import { sortBarStyles } from "./z56-sort-bar.js";
import { measuredFonts } from "./z56-sort-model.js";

// DF-56 (#1163): Sort rows opens the Sorting list in place of the script page.
// Only an Editor or Producer sorts; a Viewer keeps the script page.
const active = ctx => sortingRequested(ctx.params) && canSort(ctx.savedProject);

// Footage frames come through the same research-media route as the footage
// cards (DF-31). Stills have no verified resolver on /next/ yet (DF-32).
async function loadPictures(savedProject, found, arrived) {
  const { head, project, pictures } = savedProject;
  if (!pictures) return;
  const cards = footageOccurrences(head.document);
  await Promise.all(cards.map(async card => {
    const body = footageFrameRequest(card, project?.projectId, head);
    // A failed optional picture read leaves the saved tile's empty look.
    let url;
    try { url = body ? await pictures.load("/authoring/research-media", body) : null; } catch { return; }
    if (!url) return;
    found.set(card.rowId + "\n" + card.payloadId, url);
    arrived();
  }));
}

// Whether the page's own Inter face for a font like "italic 500 12px" is there. fonts.check() cannot tell:
// where Inter is also installed on the computer it says yes, though the text is drawn in a stand-in.
const arrived = (fonts, font) => {
  const [, style = "normal", weight] = /^(italic)? ?(\d+)/u.exec(font);
  return [...fonts].some(face => face.family.replaceAll('"', "") === "Inter" && face.style === style &&
    face.weight === weight && face.status === "loaded");
};

export default {
  id: "z56-sorting",
  styleOrder: 156,
  styles: ["z56-sort-head-base.generated.css", "z56-sort-row-base.generated.css", "z56-sort-word-base.generated.css",
    "z56-sort-tile-base.generated.css", "z56-sort-tabpanel.generated.css", "z56-sort-page.generated.css",
    "z56-sort-body.generated.css", ...sortBarStyles, "z56-sorting.css", "z56-pending-stash.css"],
  styleStates: ctx => active(ctx) ? [...z56Templates, ...sortingDetailTemplates(ctx.savedProject.head.document)] : [],
  mount(ctx) {
    if (!active(ctx)) return undefined;
    const saved = ctx.savedProject;
    // The shell rebuilds the page on resize, so the script page is found afresh.
    const script = () => ctx.document.getElementById("next-script-panel");
    if (!ctx.document.getElementById("next-script-change") || !script()) throw Error("Missing the script page for Sorting");
    let mounted, chrome, measurable = false, cancelled = false;
    const found = new Map();
    const trial = saved.sortTrial;
    const document = ctx.document;
    const interaction = createSortInteraction(saved, document, () => render());
    const actions = trial ? {
      "data-omoveto": () => interaction.openRows(),
      "data-ostashsel": () => interaction.stashRows(),
      "data-oundo": interaction.undo,
      "data-ostatusundo": interaction.undo,
      "data-odiscard": interaction.discard,
    } : undefined;
    const focusMarkers = ["data-orow", "data-ogutter", "data-ohandle", "data-osechandle",
      "data-ocollapse", "data-omoveto", "data-oundo", "data-ostatusundo", "data-odiscard", "data-ostashsel"];
    const roots = () => [mounted?.panel, chrome?.toolbar, chrome?.status].filter(Boolean);
    let remembered;
    const remember = node => {
      if (!roots().some(root => root.contains?.(node))) return undefined;
      const marker = focusMarkers.find(key => node.hasAttribute?.(key));
      return marker ? [marker, node.getAttribute(marker)] : undefined;
    };
    const focusin = event => { remembered = remember(event.target); };
    document.addEventListener?.("focusin", focusin);
    ctx.defer(() => {
      cancelled = true;
      document.removeEventListener?.("focusin", focusin);
      document.querySelector?.("[data-z56-dialog]")?.remove();
      mounted?.dispose(); chrome?.dispose();
    });
    const pictures = beat => found.get(beat.rowId + "\n" + beat.payloadId) ?? null;
    const render = () => {
      if (cancelled) return;
      const active = document.activeElement;
      const focus = remember(active) ?? (active === document.body ? remembered : undefined);
      const scroller = document.getElementById("next-page-scroller");
      const scroll = scroller?.scrollTop;
      const collapsed = mounted?.collapsed;
      const previousWidth = mounted?.columnWidth();
      mounted?.dispose();
      mounted = undefined;
      chrome?.dispose();
      interaction.reconcile();
      chrome = mountSortChrome(document, ctx.viewport(), trialBarDelta(trial?.read(), interaction.selected()), actions);
      if (measurable) mounted = mountSorting(document.getElementById("next-script-change"), saved, ctx.viewport(), pictures, collapsed, interaction, previousWidth);
      if (scroller && scroll !== undefined) scroller.scrollTop = scroll;
      if (focus) {
        const [marker, value] = focus;
        const target = roots().flatMap(root => [...root.querySelectorAll("[" + marker + "]")])
          .find(node => node.getAttribute(marker) === value);
        target?.focus({ preventScroll: true });
      }
    };
    const keys = event => {
      if (!interaction.enabled() || document.querySelector("[data-z56-dialog]")) return;
      if (!roots().some(root => root.contains(event.target))) return;
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "z") {
        event.preventDefault();
        event.stopImmediatePropagation();
        interaction.undo();
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        const id = interaction.collapseSummary();
        if (id) {
          [...document.querySelectorAll("#next-sort-body [data-orow]")]
            .find(node => node.getAttribute("data-orow") === id)?.focus({ preventScroll: true });
        } else interaction.clear();
      }
    };
    if (trial) {
      document.addEventListener("keydown", keys, true);
      ctx.defer(() => document.removeEventListener("keydown", keys, true));
      ctx.defer(trial.subscribe(render));
    }
    // A view opened in place often has the page's fonts already: draw its rows at once.
    measurable = !!ctx.opensView?.("sorting") && measuredFonts.every(font => arrived(document.fonts, font));
    // Replace chrome immediately; the controller survives every redraw.
    render();
    ctx.onResize(render);
    // Refit the rows when a window change alters the list's width without changing the layout.
    const view = document.defaultView;
    let queued = 0;
    const refit = () => {
      if (queued) return;
      queued = view.requestAnimationFrame(() => { queued = 0; if (mounted?.stale()) render(); });
    };
    view?.addEventListener("resize", refit);
    ctx.defer(() => { view?.removeEventListener("resize", refit); if (queued) view.cancelAnimationFrame(queued); });
    // Text is measured in Inter; wait for every face it uses (r36 srtMeasure does the same).
    const fonts = Promise.all(measuredFonts.map(font => ctx.document.fonts.load(font + " Inter").catch(() => [])));
    // The list needs only the fonts. Pictures can be slow, so they fill in as they arrive (#1856);
    // the page still reports ready only once they have.
    const shown = fonts.then(() => {
      if (cancelled || measurable) return;
      measurable = true;
      render();
    });
    const reads = Promise.all([shown, loadPictures(saved, found, () => { if (!cancelled) mounted?.fillPictures(); })]);
    if (!ctx.readyAfter?.(reads)) return reads;
  },
};
