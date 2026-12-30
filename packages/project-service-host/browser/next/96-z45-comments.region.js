import { row2Tab, row2Selected, sidebarPanel } from "./z11-row2-data.js";
import { closeSidebar } from "./sidebar-navigation.js";
import { requestSortExit, sortingRequested } from "./z56-sorting.js";
import { renderComments } from "./z45-comments.js";
import { refreshComments } from "./comment-refresh.js";

export default {
  id: "z45-comments",
  styleOrder: 145,
  shouldLoadStyles: ctx => Boolean(ctx.savedProject) &&
    row2Tab(row2Selected(ctx.savedProject.headerContext?.role, sidebarPanel(ctx.params))) === "comments",
  styles: ["z45-comments-header.generated.css", "z45-comments-list.generated.css", "z45-comments.css"],
  async read(ctx, get, scope) {
    const { readCommentPanel } = await import("./z45-comments-model.js");
    const saved = ctx.savedProject;
    const showing = row2Tab(row2Selected(saved.headerContext?.role, sidebarPanel(ctx.params))) === "comments";
    // Row 2 always needs the authoritative active count, but hidden panels retain no snippets.
    saved.commentPanelView = await readCommentPanel(get, saved.head, saved.headerContext?.mode, scope, showing);
  },
  mount(ctx) {
    let refresh, reading = () => ({});
    const kept = ctx.carry?.(() => ({ ...reading(), due: refresh?.due() }));
    // A redraw can come just before the comments of its revision do: that must not end the refresh.
    if (ctx.savedProject.commentAccount?.active && (ctx.savedProject.commentPanelView || kept?.due !== undefined || ctx.savedProject.observeBuild)) {
      refresh = refreshComments(ctx, undefined, kept?.due);
      ctx.defer(refresh);
    }
    if (row2Tab(row2Selected(ctx.savedProject.headerContext?.role, sidebarPanel(ctx.params))) !== "comments") return;
    let owned, panel, originalLabel;
    // Orphaned and Resolved start collapsed (r36 `cmGrp`); opening one is view state only.
    const expanded = new Set();
    // A script redraw is not the panel opening: the reader's groups and place stay as they were.
    reading = () => ({ expanded: [...expanded], opened,
      place: owned?.some(node => node.contains(ctx.document.activeElement)) ? place : null });
    for (const key of kept?.expanded ?? []) expanded.add(key);
    const clear = () => {
      for (const node of owned ?? []) node.remove();
      owned = undefined;
      if (panel) {
        delete panel.dataset.z45CommentsPanel;
        if (originalLabel === null) panel.removeAttribute("aria-label");
        else panel.setAttribute("aria-label", originalLabel);
      }
    };
    // Z12 rebuilds the side panel on a resize before this region renders again,
    // so the reader's place is kept here, not read back from the old nodes.
    let place = null;
    // The focus the panel gives on opening is not the reader's own, so it shows
    // r36's focus ring but no "Not available yet" note until the reader moves.
    let opened = false;
    const placeOf = node => [["data-cmt-item"], ["data-cmt-grp"], ["data-cmt-side-close"]]
      .map(([name]) => [name, node.getAttribute?.(name)]).find(([, value]) => value != null) ?? null;
    const focusPlace = () => {
      const target = place && panel.querySelector(`[${place[0]}="${CSS.escape(place[1])}"]`);
      if (!target) return;
      if (opened) target.setAttribute("data-z45-opened", "");
      target.focus();
    };
    const focusin = event => { place = placeOf(event.target); };
    const focusout = event => {
      const left = event.target;
      const leave = () => {
        left.removeAttribute?.("data-z45-opened");
        opened = false;
      };
      if (event.relatedTarget) {
        leave();
        if (!owned?.some(node => node.contains(event.relatedTarget))) place = null;
        return;
      }
      // No new target: focus went to the page itself (a blank click), or Z12
      // removed the node while rebuilding the panel. Only the first leaves.
      queueMicrotask(() => {
        if (!left.isConnected) return;
        leave();
        place = null;
      });
    };
    const click = event => {
      if (event.target.closest?.("[data-cmt-side-close]")) {
        const go = () => closeSidebar(ctx, "comments");
        if (sortingRequested(ctx.params)) requestSortExit(ctx.document.defaultView, ctx.savedProject, go);
        else go();
        return;
      }
      const button = event.target.closest?.("[data-cmt-grp]");
      if (!button) return;
      const key = button.getAttribute("data-cmt-grp");
      if (expanded.has(key)) expanded.delete(key);
      else expanded.add(key);
      render();
      place = ["data-cmt-grp", key];
      focusPlace();
    };
    const render = () => {
      clear();
      panel = ctx.requireSlot("sidePanel");
      originalLabel = panel.getAttribute("aria-label");
      owned = renderComments(ctx.document, ctx.viewport(), ctx.savedProject.commentPanelView, expanded,
        ctx.savedProject.commentDiscussions?.openable);
      for (const node of owned) {
        node.addEventListener("click", click);
        node.addEventListener("focusin", focusin);
        node.addEventListener("focusout", focusout);
      }
      panel.dataset.z45CommentsPanel = "1";
      panel.setAttribute("aria-label", "Comments");
      // An open discussion (Z58) keeps its place under the title: moving it would take its focus.
      const discussion = panel.querySelector(":scope > [data-z58-discussion]");
      if (discussion) {
        discussion.before(owned[0]);
        discussion.after(...owned.slice(1));
        for (const list of owned.slice(1)) list.setAttribute("data-z58-hidden", "");
      } else panel.append(...owned);
    };
    render();
    ctx.defer(clear);
    // Z58 posts a reply and reads the saved comments again: list them anew.
    // An open page refreshes at any moment (#1075), so keep a keyboard reader on their thread.
    const changed = () => {
      const held = owned?.some(node => node.contains(ctx.document.activeElement));
      render();
      if (held) focusPlace();
    };
    ctx.frame.addEventListener("vera-comments-changed", changed);
    ctx.defer(() => ctx.frame.removeEventListener("vera-comments-changed", changed));
    ctx.onResize(() => {
      const active = ctx.document.activeElement;
      const lost = !active || active === ctx.document.body || owned?.some(node => node.contains(active));
      render();
      if (lost) focusPlace();
    });
    if (ctx.scriptRemountToken && !ctx.opensView?.("panel")) {
      const active = ctx.document.activeElement;
      if (kept?.place && (!active || active === ctx.document.body)) {
        ({ place, opened } = kept);
        focusPlace();
      }
      return;
    }
    // Opening the panel puts focus on its first thread or group, as r36's
    // cmToggleView does (`cmFocus("[data-cmt-item], [data-cmt-grp]")`).
    const first = panel.querySelector("[data-cmt-item], [data-cmt-grp]");
    if (first) {
      opened = true;
      place = placeOf(first);
      focusPlace();
    }
  },
};
