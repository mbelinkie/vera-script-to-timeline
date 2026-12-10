import { footageFrameRequest, footageOccurrences } from "./z31-footage-model.js";
import { footageTemplate, jumpToFootage, mountFootage } from "./z31-footage.js";

export default {
  id: "z31-footage",
  styleOrder: 81,
  styles: ["z31-footage-base.generated.css", "z31-footage.css"],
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
    const root = ctx.requireSlot("z20Root");
    const mounted = mountFootage(root, head.document, ctx.viewport(), headerContext?.role, undefined, picture);
    ctx.defer(mounted.dispose);
    // The footage jump's landing (r36 r12Goto). A Library "Used N times" or previous/next use
    // control (DF-41) asks for it with { clipId, index }; index counts uses in script order.
    const document = root.ownerDocument;
    const jump = event => jumpToFootage(root, event.detail?.clipId, event.detail?.index);
    document.addEventListener("vera:footage-jump", jump);
    ctx.defer(() => document.removeEventListener("vera:footage-jump", jump));
    ctx.onResize(() => mounted.resize(ctx.viewport()));
  },
};
