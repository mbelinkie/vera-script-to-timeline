import { capTemplates, mountConnectors, zoneHeight } from "./z34-connectors.js";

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
  styleStates: ctx => capTemplates(ctx.savedProject.headerContext?.role),
  mount(ctx) {
    const root = ctx.requireSlot("z20Root");
    const mounted = mountConnectors(root, ctx.savedProject.head.document,
      ctx.viewport(), ctx.savedProject.headerContext?.role, { zone: zoneHeight(ctx.params) });
    ctx.defer(mounted.dispose);
    ctx.onResize(() => mounted.resize(ctx.viewport()));
    // All sibling mounts and loaded fonts must settle before measuring.
    const view = ctx.document.defaultView;
    let disposed = false;
    let frame;
    const schedule = () => {
      if (disposed) return;
      view.cancelAnimationFrame(frame);
      frame = view.requestAnimationFrame(() => { if (!disposed) mounted.resize(ctx.viewport()); });
    };
    schedule();
    ctx.document.fonts.ready.then(schedule);
    view.addEventListener("resize", schedule);
    ctx.defer(() => {
      disposed = true;
      view.cancelAnimationFrame(frame);
      view.removeEventListener("resize", schedule);
    });
  },
};
