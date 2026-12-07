import { cameraViewer, cameraTemplates, mountCamera } from "./z30-on-camera.js";

export default {
  id: "z30-on-camera",
  styleOrder: 70,
  styles: ["z30-oc-base.generated.css"],
  styleStates: ctx => cameraTemplates(cameraViewer(ctx.savedProject, ctx.params)),
  mount(ctx) {
    const mounted = mountCamera(ctx.requireSlot("z20Root"), ctx.savedProject.head.document,
      ctx.viewport(), cameraViewer(ctx.savedProject, ctx.params));
    ctx.defer(mounted.dispose);
    ctx.onResize(() => mounted.resize(ctx.viewport()));
  },
};
