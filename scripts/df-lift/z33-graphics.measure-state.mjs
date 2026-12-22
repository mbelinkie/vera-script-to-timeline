import { verifyTemplate } from "./measure-region.mjs";

const prefix = "s03.dfz-z33-graphic.";
const occurrenceSelector = /^#z20-script > \[data-z20-block="([^"]+)"\] > \[data-z20-mount="right"\] > \[data-z33-card="([^"]+)"\]$/u;

// These two manifest entries are standalone: a named state would discard
// their region-local reference replay. Only the exact Viewer tuple is enrolled.
export function isZ33GraphicViewer(region) {
  return region?.id === prefix + "role-viewer" && region.state === undefined;
}

async function verifyGraphicOccurrence(page, selector, rowId, occurrenceId, viewer) {
  const result = await page.locator(selector).evaluate(async el => {
    const { currentProject } = await import("/next/app.js");
    const receipt = currentProject();
    const right = el.parentElement, block = right?.parentElement;
    const rowId = block?.getAttribute("data-z20-block");
    const rows = receipt?.head?.document?.activeDraft?.blocks?.filter(b => b.id === rowId) ?? [];
    const row = rows.length === 1 ? rows[0] : null;
    const occurrenceId = el.getAttribute("data-z33-card");
    const events = (row?.overlayEvents ?? []).filter(e => e.id === occurrenceId);
    return {
      mode: receipt?.headerContext?.mode ?? null, role: receipt?.headerContext?.role ?? null,
      rowId, rowType: row?.type, rightId: right?.getAttribute("data-rowid"),
      mount: right?.getAttribute("data-z20-mount"),
      occurrenceId, slot: el.getAttribute("data-slot"),
      payload: el.getAttribute("data-z33-payload"), graphic: el.getAttribute("data-z33-graphic"),
      revision: el.getAttribute("data-z33-revision"), templateRevision: el.getAttribute("data-z33-template-revision"),
      kind: el.getAttribute("data-z33-kind"), event: events.length === 1 ? events[0] : null,
      controls: [...el.querySelectorAll("*")].filter(node =>
        node.matches("button,input,select,textarea,a[href],area[href],summary,[tabindex],[role='button'],[role='link'],[role='menuitem'],[data-vmore],[data-reselect]") ||
        node.isContentEditable || node.tabIndex >= 0).length,
      editable: el.isContentEditable,
    };
  });
  if (viewer && (result.mode !== "account" || result.role !== "viewer" ||
      result.controls !== 0 || result.editable)) {
    throw Error("Z33 capture requires a real Viewer receipt and no edit controls");
  }
  if (!viewer && result.role === "viewer") throw Error("Z33 default cannot capture Viewer");
  const e = result.event;
  if (result.rowId !== rowId || result.rowType !== "narration" ||
      result.rightId !== rowId || result.mount !== "right" ||
      result.occurrenceId !== occurrenceId || result.slot !== occurrenceId ||
      result.kind !== "overlay" || !e || e.id !== occurrenceId ||
      e.payload?.kind !== "visual" || e.payload.pictureKind !== "graphic" ||
      e.payload.source?.kind !== "graphic_revision" ||
      !e.payload.payloadId || !e.payload.source.graphicId || !e.payload.source.revisionId ||
      !e.lowerThird?.templateRevision ||
      result.payload !== e.payload.payloadId || result.graphic !== e.payload.source.graphicId ||
      result.revision !== e.payload.source.revisionId ||
      result.templateRevision !== e.lowerThird.templateRevision) {
    throw Error("Z33 capture did not resolve the expected saved overlay occurrence");
  }
}

export const stateHook = {
  matches: region => region.id.startsWith(prefix),
  plan(region, { role } = {}) {
    const viewer = isZ33GraphicViewer(region);
    const normal = region.id === prefix + "default" && region.state === undefined;
    if (!viewer && !normal) return null;
    if (viewer ? role !== "viewer" : role === "viewer") return null;
    const selector = region.app?.selector;
    const match = occurrenceSelector.exec(selector ?? "");
    if (!match) return null;
    const [, rowId, occurrenceId] = match;
    return {
      query: {},
      label: viewer ? "saved c3 graphic in real Viewer account" : "saved c3 graphic",
      // The standalone gate already replays app.setup. The seeded CLI and seed
      // evidence use this plan instead; replay the same real pointer and focus steps,
      // not a CSS override or a different row state. Repeating them in the gate is inert.
      ...(!viewer && region.app.setup?.length ? {
        async setup({ page, viewport }) {
          const { runStep } = await import("../visual-fidelity-capture.mjs");
          for (const step of region.app.setup) await runStep(page, step, "app", viewport);
        },
      } : {}),
      async verify(args) {
        await verifyTemplate({ ...args, selector, template: viewer ? "z33-graphic-viewer" : "z33-graphic-default" });
        await verifyGraphicOccurrence(args.page, selector, rowId, occurrenceId, viewer);
      },
    };
  },
};
