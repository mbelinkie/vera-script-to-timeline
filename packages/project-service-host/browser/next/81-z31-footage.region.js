import { footageFrameRequest, footageOccurrences } from "./z31-footage-model.js";
import { footageTemplate, mountFootage } from "./z31-footage.js";

export default {
  id: "z31-footage",
  styleOrder: 81,
  styles: ["z31-footage-base.generated.css"],
  styleStates(ctx) {
    const { head, headerContext } = ctx.savedProject;
    return [...new Set(footageOccurrences(head.document).map(card => footageTemplate(card, headerContext?.role)))];
  },
  mount(ctx) {
    const { head, headerContext, project, pictures } = ctx.savedProject;
    // The first selected source frame through the existing research-media route.
    const picture = pictures && (card => {
      const body = footageFrameRequest(card, project?.projectId, head);
      return body ? pictures.load("/authoring/research-media", body) : null;
    });
    const mounted = mountFootage(ctx.requireSlot("z20Root"), head.document, ctx.viewport(), headerContext?.role,
      undefined, picture);
    ctx.defer(mounted.dispose);
    ctx.onResize(() => mounted.resize(ctx.viewport()));
  },
};
