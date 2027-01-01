import { applyThumbnailLaneLayout } from "./view-thumbnails.js";
import { scriptPageRole } from "./authoring-role.js";
import { capTemplates, mountConnectors } from "./z34-connectors.js";

export default {
  id: "z34-connectors",
  styleOrder: 84,
  styles: [
    "z34-lane-primary.generated.css",
    "z34-lane-footage.generated.css",
    "z34-lane-overlay.generated.css",
    "z34-overlay-open-base.generated.css",
    "z34-overlay-close-base.generated.css",
    "z34-connectors.css",
  ],
  styleStates: ctx => capTemplates(scriptPageRole(ctx.savedProject)),
  mount(ctx) {
    const root = ctx.requireSlot("z20Root");
    const geometry = () => {
      if (ctx.viewPreferences) applyThumbnailLaneLayout(root, ctx.viewport() === "1024x768");
    };
    geometry();
    const mounted = mountConnectors(root, ctx.savedProject.head.document,
      ctx.viewport(), scriptPageRole(ctx.savedProject));
    ctx.defer(mounted.dispose);
    // r36 enter and focusCard: the card the pointer or the keyboard reached last lights its own
    // connector, so focus moves the light while the pointer still rests on another card (#1529).
    const slotOf = card => card?.getAttribute("data-next-card-slot") ?? null;
    let hovered = null, focused = null, chosen = null;
    const light = () => {
      const slot = "[data-next-card-slot]";
      const over = slotOf(root.querySelector(slot + ":hover"));
      const held = ctx.document.activeElement?.closest?.(slot);
      const focus = held && root.contains(held) ? slotOf(held) : null;
      if (over !== hovered) chosen = over ?? focus;
      if (focus !== focused) chosen = focus ?? over;
      hovered = over;
      focused = focus;
      mounted.light(chosen);
    };
    const lightEvents = ["pointerover", "pointerleave", "focusin", "focusout"];
    for (const name of lightEvents) ctx.frame?.addEventListener(name, light);
    ctx.defer(() => {
      for (const name of lightEvents) ctx.frame?.removeEventListener(name, light);
    });
    const refresh = () => { geometry(); mounted.resize(ctx.viewport()); light(); };
    ctx.onResize(refresh);
    // All sibling mounts and loaded fonts must settle before measuring.
    const view = ctx.document.defaultView;
    let disposed = false;
    let frame;
    const schedule = () => {
      if (disposed) return;
      view.cancelAnimationFrame(frame);
      frame = view.requestAnimationFrame(() => { if (!disposed) refresh(); });
    };
    schedule();
    // For a card that grows or shrinks without a redraw (an open quote box, #2461).
    ctx.slots.set("measureConnectors", schedule);
    ctx.defer(() => ctx.slots.delete("measureConnectors"));
    if (ctx.viewPreferences) ctx.defer(ctx.viewPreferences.subscribe(schedule));
    ctx.document.fonts.ready.then(schedule);
    // A script redraw gives the reader's scroll position back next, so the cards must
    // already have their final heights: a frame later the page would move under them.
    // Fonts still loading schedule their own measurement.
    ctx.onRedrawSettled?.(() => {
      view.cancelAnimationFrame(frame);
      refresh();
    });
    view.addEventListener("resize", schedule);
    // Show contributions tags cards, which makes them taller.
    ctx.frame?.addEventListener("vera-contributions-drawn", schedule);
    ctx.defer(() => {
      disposed = true;
      ctx.frame?.removeEventListener("vera-contributions-drawn", schedule);
      view.cancelAnimationFrame(frame);
      view.removeEventListener("resize", schedule);
    });
  },
};
