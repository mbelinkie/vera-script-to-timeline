import { syncStashSize } from "./view-preferences.js";
import { restoreExtra, duplicateExtra, deleteExtra } from "./z57-stash-placement.js";
import { renderZ68, viewAddress, z68Template, renderExtraMenu } from "./z68-extras.js";
import * as header from "./z40-library-header.generated.js";
import { renderSidePanelHeader } from "./z40-library-controls.js";
import { closeSidebar, openAddress } from "./sidebar-navigation.js";
import { requestSortExit, sortingRequested, sortingAddress, chooseExtraDestination } from "./z56-sorting.js";

import { resolveExtraSource } from "./z68-research.js";
import { captureExtraRestore, sameExtraSource } from "./z68-extras-model.js";

// DF-68 (#1171): Stash's From the script view (TL1107 r4), on the Stash tab when
// the address says `stash-view=script`. Z44 draws the rest of Stash.
export default {
  id: "z68-extras",
  styleOrder: 168,
  shouldLoadStyles: ctx => Boolean(z68Template(ctx.savedProject, ctx.params)),
  styles: ["z68-extras-base.generated.css", "z68-extras.css"],
  sharedStyles: ["z40-library-header.generated.css", "z40-library.css"],
  styleStates(ctx) {
    const template = z68Template(ctx.savedProject, ctx.params);
    return template ? [template] : [];
  },
  mount(ctx) {
    if (!z68Template(ctx.savedProject, ctx.params)) return;
    const view = ctx.document.defaultView;
    // The section filter is view state only; it survives a resize and a script redraw, not a reload.
    let title, root, viewport, section = "all", focusFilter = false;
    section = ctx.carry?.(() => section) ?? section;
    const preferences = ctx.viewPreferences;
    const unsubscribe = preferences?.subscribe(values => { if (root) syncStashSize(root, values); });
    const trial = ctx.savedProject.sortTrial;
    let openedMenu, trigger, working = false, disposed = false;
    const dismiss = (focus = false) => {
      openedMenu?.remove();
      trigger?.setAttribute("aria-expanded", "false");
      trigger?.closest("[data-sitem]")?.removeAttribute("data-z57-menu-open");
      if (focus) trigger?.focus();
      openedMenu = trigger = undefined;
    };
    const outside = event => {
      if (openedMenu && !openedMenu.contains(event.target) && !trigger.contains(event.target)) dismiss();
    };
    const escape = event => { if (event.key === "Escape" && openedMenu) { event.preventDefault(); dismiss(true); } };
    ctx.document.addEventListener?.("pointerdown", outside);
    ctx.document.addEventListener?.("keydown", escape);
    ctx.defer(() => {
      disposed = true; unsubscribe?.(); dismiss(); title?.remove(); root?.remove();
      ctx.document.removeEventListener?.("pointerdown", outside);
      ctx.document.removeEventListener?.("keydown", escape);
    });
    const report = message => { if (message) view.alert?.(message); };
    const dispatch = async (key, intent, item, source, basis) => {
      if (working || disposed || !source) return;
      working = true;
      try {
        if (trial) {
          const state = trial.read();
          if (!state.writable || state.busy) return;
          if (key === "cancel-extra") {
            const result = await trial.cancelExtra(source.id);
            if (!result.ok) report(result.message);
            return;
          }
          if (key === "choose") {
            const held = state.held.find(entry => entry.id === source.id);
            if (held) chooseExtraDestination(ctx.document, trial, held);
            return;
          }
          if (key !== "add-extra" || !sameExtraSource(state.document, source)) return;
        } else {
          if (!ctx.edits?.writable || !sameExtraSource(ctx.edits.state()?.document, source)) return;
          if (key === "duplicate-extra") {
            const result = await duplicateExtra(ctx.edits, source, basis);
            if (!result?.ok) report(result?.message || "The saved item could not be duplicated.");
            return;
          }
          if (key === "delete") {
            if (view.confirm("Delete this saved item? This can be undone.") && !await deleteExtra(ctx.edits, source, basis))
              report("The saved item could not be deleted.");
            return;
          }
        }
        if (!["restore-extra", "elsewhere", "add-extra"].includes(key)) return;
        // Keep the exact displayed destination before any trusted range write.
        if (intent && !trial) {
          const fresh = captureExtraRestore(ctx.edits.state()?.document, source.id);
          // The live writer already rebases the Draft snapshot over peer prose,
          // but still verifies the exact saved source and chosen gap. Do not
          // reject that same choice just because the visible anchor was edited.
          const comparable = value => value && JSON.stringify(ctx.edits.live
            ? { ...value, draftSnapshot: null } : value);
          if (!fresh || comparable(fresh) !== comparable(intent)) {
            report("The saved item or destination changed. Choose it again."); return;
          }
        }
        const research = await resolveExtraSource(view, ctx.savedProject, source, Boolean(trial));
        if (!research.ok) { report(research.message); return; }
        if (disposed && !research.updated) return;
        source = research.source;
        if (!sameExtraSource(trial?.read().document ?? ctx.edits.state()?.document, source)) {
          report("The saved item changed. Choose it again."); return;
        }
        if (!trial && key === "restore-extra" && intent) {
          if (research.updated) {
            const fresh = captureExtraRestore(research.document, source.id);
            const exact = value => value && JSON.stringify([value.kind, value.rowIds, value.groupId, value.destination, value.draftSnapshot]);
            if (!fresh || exact(fresh) !== exact(intent)) {
              report("The range was updated, but the original place changed. The item stays in Stash."); return;
            }
            intent = fresh;
          }
          const result = await restoreExtra(ctx.edits, intent, item);
          if (!result?.ok) report(result?.message || "The item could not be restored.");
          return;
        }
        let active = trial ?? ctx.savedProject.scriptActions?.sortingTrial();
        if (!active && ctx.edits?.writable && ctx.savedProject.openView) {
          const url = new URL(sortingAddress(view.location.href));
          url.searchParams.set("panel", "stash");
          url.searchParams.set("stash-view", "script");
          if (await ctx.savedProject.openView(url.href)) active = ctx.savedProject.scriptActions?.sortingTrial();
        }
        if (!active?.holdExtra(source)) active = null;
        if (active) chooseExtraDestination(ctx.document, active, source);
        else report("Sorting could not hold this saved item. Choose it again.");
      } catch (error) { report(error?.message || "The saved item could not be changed."); }
      finally { working = false; }
    };
    const showMenu = (control, actions, item, source, basis) => {
      if (working || !actions.length) return;
      if (control === trigger) { dismiss(true); return; }
      dismiss();
      trigger = control;
      openedMenu = renderExtraMenu(ctx.document, control, actions);
      control.closest("[data-sitem]").after(openedMenu);
      control.closest("[data-sitem]").setAttribute("data-z57-menu-open", "");
      control.setAttribute("aria-expanded", "true");
      for (const button of openedMenu.querySelectorAll("[data-sact]")) {
        button.addEventListener("click", () => {
          const action = actions.find(action => action.key === button.getAttribute("data-sact"));
          if (!action?.wired) return;
          dismiss(true);
          void dispatch(action.key, captureExtraRestore(basis, item.id), item, source, basis);
        });
      }
      openedMenu.addEventListener("keydown", event => {
        const buttons = [...openedMenu.querySelectorAll("[data-sact]")];
        const index = buttons.indexOf(event.target);
        const next = { ArrowDown: buttons[(index + 1) % buttons.length],
          ArrowUp: buttons[(index + buttons.length - 1) % buttons.length],
          Home: buttons[0], End: buttons.at(-1) }[event.key];
        if (next) { event.preventDefault(); next.focus(); }
      });
      openedMenu.querySelector("[data-sact]")?.focus();
    };
    const close = () => {
      const go = () => closeSidebar(ctx, "stash");
      if (sortingRequested(ctx.params)) requestSortExit(view, ctx.savedProject, go);
      else go();
    };
    const render = () => {
      dismiss();
      const size = ctx.viewport();
      const state = trial?.read();
      const sliderFocused = Boolean(root) && root.querySelectorAll("[data-strel]")[0] === ctx.document.activeElement;
      const scrollTop = root?.scrollTop;
      const next = renderZ68(ctx.document, size, ctx.savedProject, {
        section, preferences,
        writable: trial ? state.writable && !state.busy : Boolean(ctx.edits?.writable),
        trial: state,
        menu: showMenu,
        restore: (intent, item, source, basis) => dispatch(
          state?.placed.includes(item.id) ? "cancel-extra" : state?.held.some(entry => entry.id === item.id) ? "choose" :
            trial ? "add-extra" : "restore-extra", intent, item, source, basis),
        pick: picked => { if (picked !== "script") openAddress(ctx.savedProject, view, viewAddress(view.location.href, picked)); },
        filter: key => { section = key; focusFilter = true; render(); },
      });
      const slot = ctx.requireSlot("sidePanel");
      if (!title || viewport !== size) {
        const nextTitle = renderSidePanelHeader(ctx.document, size, header, "Stash");
        nextTitle.querySelector("[data-cmt-side-close]").addEventListener("click", close);
        title?.remove();
        slot.append(nextTitle);
        title = nextTitle;
        viewport = size;
      }
      root?.remove();
      slot.append(next);
      root = next;
      if (scrollTop !== undefined && !focusFilter) root.scrollTop = scrollTop;
      if (sliderFocused) root.querySelectorAll("[data-strel]")[0].focus({ preventScroll: true });
      if (focusFilter) { focusFilter = false; next.querySelector("[data-xsec]")?.focus(); }
    };
    render();
    ctx.onResize(render);
    if (trial) ctx.defer(trial.subscribe(render));
  },
};
