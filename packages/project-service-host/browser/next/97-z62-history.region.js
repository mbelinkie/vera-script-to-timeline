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
  const current = () => {
    const state = ctx.edits?.state();
    return !controller.signal.aborted && ctx.savedProject === saved &&
      ctx.params.get("project") === saved.project.projectId && requestedFloat(ctx.params) === "history" &&
      (!state || (state.revision === saved.head.revision && state.digest === saved.head.digest &&
        state.document?.projectId === saved.project.projectId &&
        state.document?.id === saved.head.document?.id));
  };
  ctx.defer(() => {
    controller.abort();
    owners.delete(frame);
  });
  if (!current()) return;
  return load().then(module => {
    if (current()) return module.mountHistory(ctx, saved, current, controller);
  });
}

export default {
  id: "z62-history",
  styleOrder: 162,
  styles: [
    "z62-history.generated.css",
    "z62-checkpoint-label.generated.css",
    "z62-checkpoint-controls.generated.css",
    "z62-history.css",
  ],
  mount: mountZ62,
};
