import { requestedFloat } from "./z70-dark-panel.js";

const owners = new WeakSet();
export function mountZ62(ctx, load = () => import("./z62-history.js")) {
  const saved = ctx.savedProject;
  if (requestedFloat(ctx.params) !== "history" || !saved) return;
  const frame = ctx.frame;
  if (owners.has(frame) || frame.querySelector('[data-z62-history], [data-f="float"]')) {
    throw Error("Duplicate floating panel");
  }
  owners.add(frame);
  const controller = new AbortController();
  // Ownership is the mounted receipt, not the writer's evolving saved head.
  // The lazy panel independently pins each read and action to an acknowledged basis.
  // A script redraw takes the page's receipt away for a moment and gives it the next one.
  let receipt = saved;
  const { requestHeaders, membershipVersion, actorId } = saved;
  const role = saved.headerContext?.role, mode = saved.headerContext?.mode;
  ctx.onScriptRedraw?.(() => {
    receipt = ctx.savedProject;
    if (receipt && receipt.requestHeaders === requestHeaders && receipt.membershipVersion === membershipVersion &&
        receipt.actorId === actorId && receipt.headerContext?.role === role && receipt.headerContext?.mode === mode) return;
    // Renewed access: History reads again from the start with that, not the old one.
    dispose();
    void mountZ62(ctx, load);
  });
  const current = () => !controller.signal.aborted && (!!ctx.scriptRemountToken || ctx.savedProject === receipt) &&
    ctx.params.get("project") === saved.project.projectId && requestedFloat(ctx.params) === "history";
  // The runtime takes cleanup and resize registrations only during this call,
  // so claim both now and hand the lazy module a view that fills them later.
  const cleanups = [];
  let redraw, disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    controller.abort();
    owners.delete(frame);
    cleanups.splice(0).reverse().forEach(clean => clean());
  };
  ctx.defer(dispose);
  ctx.onResize?.(() => redraw?.());
  const late = Object.assign(Object.create(ctx), {
    defer: dispose => { if (controller.signal.aborted) dispose(); else cleanups.push(dispose); },
    onResize: render => { redraw = render; },
  });
  if (!current()) return;
  const reads = load().then(module => {
    if (current()) return module.mountHistory(late, saved, current, controller);
  });
  if (!ctx.readyAfter?.(reads)) return reads;
}

export default {
  id: "z62-history",
  // It follows the script by itself, so a redraw never closes it or drops what is in it.
  persistOnScriptRemount: true,
  view: "float",
  styleOrder: 162,
  shouldLoadStyles: ctx => Boolean(ctx.savedProject) && requestedFloat(ctx.params) === "history",
  styles: [
    "z62-history.generated.css",
    "z62-checkpoint-label.generated.css",
    "z62-checkpoint-controls.generated.css",
    "z62-history.css",
    "history-visual-compare.css",
  ],
  mount: mountZ62,
};
