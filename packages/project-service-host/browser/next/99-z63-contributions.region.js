import { mountContributionsPanel } from "./contributions-panel.js";
import { mountContributionAnnotations } from "./contributions-annotations.js";
import { locateContributionTarget, scrollContributionTarget } from "./z63-contribution-targets.js";
import { isAuthoringRole } from "./authoring-role.js";
import { sortingRequested } from "./z56-sorting.js";
import { canSort } from "./z56-sort-bar-model.js";
import { stashItemAddress } from "./sidebar-navigation.js";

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
    let panel, annotations, latest, pendingReveal, disposed = false, expanded = false;
    const trigger = () => frame.querySelector("#next-z11-row2 [data-cxbtn]");
    const sorting = () => canSort(saved) && sortingRequested(ctx.params);
    const synchronizeTrigger = () => {
      const button = trigger();
      if (!button) return;
      if (panel && connection.state.projection && !sorting()) {
        button.removeAttribute("data-z11-unwired");
        button.setAttribute("aria-expanded", String(expanded));
      } else {
        button.setAttribute("data-z11-unwired", "");
        button.removeAttribute("aria-expanded");
      }
    };
    const clear = () => {
      panel?.destroy(); panel = undefined;
      annotations?.destroy(); annotations = undefined;
      latest = null; pendingReveal = null; expanded = false;
      synchronizeTrigger();
    };
    const locate = (kind, id, part) => locateContributionTarget(frame, kind, id, part);
    const reveal = async (kind, id, part) => {
      if (disposed || !connection.state.projection || sorting()) return;
      pendingReveal = null;
      if (scrollContributionTarget(locate(kind, id, part))) return;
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
        if (scrollContributionTarget(locate(kind, id, part))) pendingReveal = null;
        annotations?.refresh();
      }
    };
    const onTrail = ({ projection, active, sorting: paused, actorId, showRemoved }) => {
      expanded = !!root.querySelector("[data-cxbar]");
      synchronizeTrigger();
      if (!annotations) return;
      if (!active || paused || pendingReveal && !projection.visibleReferences.some(ref => ref.actorId === actorId && ref.parts.includes(pendingReveal.part))) pendingReveal = null;
      // The authorized filter controls the trail. On the way to a new
      // projection, narrow the already authorized references, never infer
      // evidence from a DOM diff or paint another person's references.
      const visibleReferences = active ? projection.visibleReferences.filter(ref => ref.actorId === actorId)
        .map(ref => showRemoved ? ref : { ...ref, parts: ref.parts.filter(part => part.state !== "removed") }) : [];
      annotations.update({ active, sorting: paused, projection: {
        ...projection, visibleReferences,
        removedSummaries: active && showRemoved ? projection.removedSummaries.filter(ref => ref.actorId === actorId) : [],
        overwrittenSummaries: active ? projection.overwrittenSummaries.filter(ref => ref.actorId === actorId) : [],
      } });
    };
    const apply = () => {
      if (disposed) return;
      const { projection } = connection.state;
      // A refused or ended read clears personal evidence and in-flight filters.
      if (!projection || !isAuthoringRole(saved.headerContext?.role)) { clear(); return; }
      if (!panel) {
        annotations = mountContributionAnnotations({ root, projection, active: false, embedded: true,
          locateTarget: locate, revealTarget: reveal });
        panel = mountContributionsPanel({ root, projection, role: saved.headerContext.archived ? "viewer" : saved.headerContext.role, sorting: sorting(),
          externalTrigger: trigger, onTrail,
          setFilter: filter => connection.setFilter(filter),
          acknowledge: token => connection.acknowledge(token),
          focusTarget: reference => annotations?.focusReference(reference),
        });
      } else {
        panel.update({ ...(latest !== projection && { projection }), role: saved.headerContext.archived ? "viewer" : saved.headerContext.role, sorting: sorting() });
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
      if (records.some(record => !root.contains(record.target))) {
        synchronizeTrigger();
        if (pendingReveal && !sorting() && scrollContributionTarget(locate(pendingReveal.kind, pendingReveal.id, pendingReveal.part))) pendingReveal = null;
        annotations?.refresh();
      }
    });
    observer.observe(frame, { childList: true, subtree: true, characterData: true });
    const unsubscribe = connection.subscribe(apply);
    ctx.onScriptRedraw(() => { saved = ctx.savedProject; apply(); annotations?.refresh(); });
    ctx.onRedrawSettled(() => { synchronizeTrigger(); annotations?.refresh(); });
    ctx.onResize(() => { synchronizeTrigger(); annotations?.refresh(); });
    ctx.defer(() => {
      disposed = true; observer.disconnect(); unsubscribe();
      frame.removeEventListener("click", click);
      clear(); root.remove();
    });
    apply();
  },
};
