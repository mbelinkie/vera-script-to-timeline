import { mountContributionsPanel } from "./contributions-panel.js";
import { mountContributionAnnotations } from "./contributions-annotations.js";
import { locateContributionTarget, scrollContributionTarget } from "./z63-contribution-targets.js";
import { condition, markUnavailable } from "./unavailable-control.js";
import { isAuthoringRole } from "./authoring-role.js";
import { sortingRequested } from "./z56-sorting.js";
import { canSort } from "./z56-sort-bar-model.js";
import { stashItemAddress } from "./sidebar-navigation.js";
import { contributionOrder, contributionPlace, contributorName, mountContributionTrail, onlyNotes, personName, replacedLine } from "./z63-contribution-trail.js";

// DF-63 / r36 option B. The signed-in page owns the authorized connection;
// this region owns only presentation, filters and the exact displayed review
// boundary. There is deliberately no enablement or alternate data source here.
export default {
  id: "z63-contributions",
  styleOrder: 163,
  styles: ["contributions-panel.css", "contributions-annotations.css", "z63-contributions.css"],
  persistOnScriptRemount: true,
  mount(ctx) {
    let saved = ctx.savedProject;
    const connection = saved.catchUp;
    if (!connection || !isAuthoringRole(saved.headerContext?.role)) return;
    const { document, frame } = ctx;
    const root = document.createElement("div");
    root.id = "next-contributions";
    frame.append(root);
    const view = document.defaultView;
    let panel, annotations, trail, shown, latest, lastStatus, pendingReveal, disposed = false, expanded = false, barHeight = 0;
    const trigger = () => frame.querySelector("#next-z11-row2 [data-cxbtn]");
    const sorting = () => canSort(saved) && sortingRequested(ctx.params);
    const synchronizeTrigger = () => {
      const button = trigger();
      if (!button) return;
      if (panel && connection.state.projection && !sorting()) {
        button.removeAttribute("data-z11-unwired");
        button.setAttribute("data-audit-controller", "true");
        button.setAttribute("aria-expanded", String(expanded));
      } else {
        markUnavailable(button, "data-z11-unwired", condition("header.toolbar.contributions.not-ready"));
        button.setAttribute("data-audit-controller", "false");
        button.setAttribute("aria-expanded", "false");
      }
      const label = button.getAttribute("aria-label"), said = label.replace(/(?:Shows|Hides)(?= the contributions bar\.$)/u,
        button.getAttribute("aria-expanded") === "true" ? "Hides" : "Shows");
      if (said !== label) button.setAttribute("aria-label", said);
    };
    const clear = () => {
      panel?.destroy(); panel = undefined;
      annotations?.destroy(); annotations = undefined;
      trail?.dispose(); trail = undefined; shown = null;
      place();
      latest = null; pendingReveal = null; expanded = false;
      synchronizeTrigger();
    };
    // Above the footer, as r36 draws it above the bottom of the script. Toasts and the clip player
    // keep clear of it, and the pills say how many of the changes are out of sight.
    const pill = (name, label) => {
      const button = document.createElement("button");
      button.type = "button"; button.hidden = true; button.className = "contribution-pill";
      button.dataset["cx" + name] = "1"; button.setAttribute("aria-label", label);
      root.append(button);
      return button;
    };
    const above = pill("above", "Changes above the visible script: go to the nearest one");
    const below = pill("below", "Changes below the visible script: go to the nearest one");
    let hiddenNotes = { above: [], below: [] };
    above.addEventListener("click", () => panel?.goTo(hiddenNotes.above.at(-1) ?? []));
    below.addEventListener("click", () => panel?.goTo(hiddenNotes.below[0] ?? []));
    function place() {
      const box = frame.getBoundingClientRect(), bar = root.querySelector("[data-cxbar]");
      const footer = document.getElementById("next-footer")?.getBoundingClientRect();
      root.style.setProperty("--contributions-bottom", 16 + Math.max(0, Math.round(box.bottom - (footer?.top ?? box.bottom))) + "px");
      const height = bar?.offsetHeight ?? 0, lift = height ? height + 8 + (footer?.height ?? 0) : 0;
      frame.style.setProperty("--contributions-lift", lift + "px");
      if (height !== barHeight) { barHeight = height; frame.dispatchEvent(new view.Event("vera-contributions-bar")); }
      const scroller = frame.querySelector("[data-scroller]")?.getBoundingClientRect();
      hiddenNotes = { above: [], below: [] };
      if (scroller && expanded) for (const { node, reference } of trail?.inScript() ?? []) {
        const at = node.getBoundingClientRect();
        if (at.bottom < scroller.top + 4) hiddenNotes.above.push([reference]);
        else if (at.top > scroller.bottom - 4) hiddenNotes.below.push([reference]);
      }
      for (const [button, list, words] of [[above, hiddenNotes.above, "↑ " + hiddenNotes.above.length + " above"], [below, hiddenNotes.below, "↓ " + hiddenNotes.below.length + " below"]]) {
        if (!list.length && document.activeElement === button) root.querySelector('[data-contribution-control="next"]')?.focus({ preventScroll: true });
        button.hidden = !list.length;
        if (button.textContent !== words) button.textContent = words;
        if (scroller) button.style.right = Math.round(box.right - scroller.right + 26) + "px";
      }
      if (scroller) above.style.top = Math.round(scroller.top - box.top + 10) + "px";
    }
    let frameRequest = 0;
    const placeSoon = () => { frameRequest ||= view.requestAnimationFrame(() => { frameRequest = 0; if (!disposed) place(); }); };
    const sizes = new view.ResizeObserver(placeSoon);
    const scriptRow = id => [...frame.querySelectorAll("#z20-script > [data-z20-block]")].findIndex(node => node.getAttribute("data-z20-block") === id);
    const rowText = id => [...frame.querySelectorAll("#z20-script [data-prose], #z20-script [data-section]")]
      .find(node => (node.getAttribute("data-prose") ?? node.getAttribute("data-section")) === id)?.textContent ?? "";
    const locate = (kind, id, part) => locateContributionTarget(frame, kind, id, part);
    // Most card properties have no element of their own, so go to the card, or a changed word's row. Only the tint needs the exact place.
    const goTo = (kind, id, part) => scrollContributionTarget(locate(kind, id, part)) ||
      kind !== "comment" && scrollContributionTarget(locate(kind, id, { ...part, part: "entity", interval: null }));
    const reveal = async (kind, id, part) => {
      if (disposed || !connection.state.projection || sorting()) return;
      pendingReveal = null;
      if (goTo(kind, id, part)) return;
      const request = pendingReveal = { kind, id, part };
      // Open only the existing authorized surface, without changing the script
      // or a discussion. Message operations navigate by their thread identity.
      try {
        if (kind === "stash" && saved.openView) {
          await saved.openView(stashItemAddress(document.defaultView.location.href));
        } else if (kind === "comment") {
          if (!saved.openComment?.(undefined, part.semanticId)) pendingReveal = null;
        }
      } catch { if (pendingReveal === request) pendingReveal = null; return; }
      if (!disposed && connection.state.projection && !sorting() && pendingReveal === request) {
        if (goTo(kind, id, part)) pendingReveal = null;
        annotations?.refresh();
      }
    };
    const onTrail = ({ projection, active, sorting: paused, actorId, showRemoved }) => {
      expanded = !!root.querySelector("[data-cxbar]");
      synchronizeTrigger();
      const bar = root.querySelector("[data-cxbar]");
      sizes.disconnect();
      if (bar) sizes.observe(bar);
      if (!annotations) return;
      if (!active || paused || pendingReveal && !projection.visibleReferences.some(ref => ref.actorId === actorId && ref.parts.includes(pendingReveal.part))) pendingReveal = null;
      // The authorized filter controls the trail. On the way to a new
      // projection, narrow the already authorized references, never infer
      // evidence from a DOM diff or paint another person's references.
      const visibleReferences = active ? projection.visibleReferences.filter(ref => ref.actorId === actorId)
        .map(ref => showRemoved ? ref : { ...ref, parts: ref.parts.filter(part => part.state !== "removed") }) : [];
      const drawn = active && !paused ? visibleReferences : null;
      // Every press redraws the bar, but its notes change only with what it shows.
      const same = drawn && shown && drawn.length === shown.length && drawn.every((ref, i) => ref.referenceId === shown[i].referenceId && ref.parts === shown[i].parts);
      if (!same && (drawn || shown)) { shown = drawn; trail.update(drawn && { ...projection, visibleReferences: drawn }); }
      placeSoon();
      annotations.update({ active, sorting: paused, projection: {
        ...projection, visibleReferences,
        removedSummaries: active && showRemoved ? projection.removedSummaries.filter(ref => ref.actorId === actorId) : [],
        overwrittenSummaries: active ? projection.overwrittenSummaries.filter(ref => ref.actorId === actorId) : [],
      } });
    };
    const apply = () => {
      if (disposed) return;
      const { projection, status } = connection.state;
      // Back from a lost or failed read, maybe with nothing new: the panel still has to read again.
      const recovered = status === "ready" && lastStatus !== "ready";
      lastStatus = status;
      // A refused or ended read clears personal evidence and in-flight filters.
      if (!projection || !isAuthoringRole(saved.headerContext?.role)) { clear(); return; }
      if (!panel) {
        trail = mountContributionTrail({ frame, locateTarget: locate,
          changed: () => { frame.dispatchEvent(new view.Event("vera-contributions-drawn")); placeSoon(); } });
        annotations = mountContributionAnnotations({ root, projection, active: false, embedded: true,
          locateTarget: locate, revealTarget: reveal });
        panel = mountContributionsPanel({ root, projection, role: saved.headerContext.archived ? "viewer" : saved.headerContext.role, sorting: sorting(),
          externalTrigger: trigger, onTrail,
          setFilter: filter => connection.setFilter(filter),
          acknowledge: token => connection.acknowledge(token),
          focusTarget: reference => {
            // A removed row or word has no place of its own any more: go to the note that says so.
            const note = !reference.parts.some(part => part.state === "current") && trail?.noteOf(reference.referenceId);
            if (note) { pendingReveal = null; note.scrollIntoView({ block: "center", inline: "nearest" }); }
            else annotations?.focusReference(reference);
          },
          placeOf: ref => contributionPlace(ref, rowText), orderOf: ref => contributionOrder(ref, scriptRow),
          replacedOf: actorId => replacedLine(connection.state.projection, actorId, rowText),
          firstName: person => person.displayName === person.actorId ? personName(person) : person.displayName.trim().split(/\s+/u)[0],
          nameOf: actorId => contributorName(connection.state.projection, actorId),
        });
      } else {
        panel.update({ ...((latest !== projection || recovered) && { projection }), role: saved.headerContext.archived ? "viewer" : saved.headerContext.role, sorting: sorting() });
      }
      latest = projection;
      synchronizeTrigger();
    };
    const click = event => {
      if (!event.target.closest?.("#next-z11-row2 [data-cxbtn]") || !panel || sorting()) return;
      panel.toggle();
    };
    frame.addEventListener("click", click);
    // Mount order/resize/count redraw may replace the toolbar. Highlight
    // geometry can also change when a sidebar or footage picture arrives.
    // Ignore the overlay's own DOM writes, or it could repaint itself forever.
    const observer = new document.defaultView.MutationObserver(records => {
      if (records.some(record => !root.contains(record.target) && !onlyNotes(record))) {
        synchronizeTrigger();
        if (pendingReveal && !sorting() && goTo(pendingReveal.kind, pendingReveal.id, pendingReveal.part)) pendingReveal = null;
        trail?.refresh();
        placeSoon();
        annotations?.refresh();
      }
    });
    frame.addEventListener("scroll", placeSoon, true);
    observer.observe(frame, { childList: true, subtree: true, characterData: true });
    const unsubscribe = connection.subscribe(apply);
    ctx.onScriptRedraw(() => { saved = ctx.savedProject; apply(); annotations?.refresh(); });
    ctx.onRedrawSettled(() => { synchronizeTrigger(); trail?.refresh(); annotations?.refresh(); placeSoon(); });
    ctx.onResize(() => { synchronizeTrigger(); annotations?.refresh(); placeSoon(); });
    view.addEventListener("resize", placeSoon);
    ctx.defer(() => {
      disposed = true; observer.disconnect(); sizes.disconnect(); unsubscribe();
      view.cancelAnimationFrame(frameRequest);
      view.removeEventListener("resize", placeSoon);
      frame.removeEventListener("scroll", placeSoon, true);
      frame.removeEventListener("click", click);
      clear(); root.remove();
      frame.style.removeProperty("--contributions-lift");
    });
    apply();
  },
};
