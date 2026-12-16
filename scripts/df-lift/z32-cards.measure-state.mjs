import { assertUnique } from "./measure-region.mjs";

// Only exact reference states and the first saved still occurrence of the named
// row. Prototype type changes are not live seeded measurement fixtures.
const cases = new Map([
  ["s03.dfz-z32-still.default", { state: "s03.default", detail: "Harbor entrance overview", selected: true }],
  ["s03.dfz-z32-still.role-viewer", { state: "s03.role-viewer", detail: "Harbor entrance overview", selected: true }],
  ["s03.dfz-z32-unpicked.default", { detail: "Blank slate sign", selected: false }],
  ["s03.dfz-z32-hold.default", { detail: "Harbor door", selected: true, hold: true }],
]);

export function isZ32StillViewer(region) {
  return region?.id === "s03.dfz-z32-still.role-viewer" && region.state === "s03.role-viewer";
}

export const stateHook = {
  matches: region => region.id.startsWith("s03.dfz-z32-"),
  plan(region, { role } = {}) {
    const entry = cases.get(region.id);
    if (!entry || region.state !== entry.state) return null;
    const viewer = isZ32StillViewer(region);
    if (viewer ? role !== "viewer" : role === "viewer") return null;
    const { detail, selected, hold } = entry;
    return {
      query: {},
      label: viewer ? "saved first still in real Viewer account"
        : "live seeded still: " + detail + (hold ? " (blank narration is not standalone Hold evidence)" : ""),
      async verify({ page, viewport }) {
        await assertUnique(page, region.app.selector, "app");
        const expectedRow = /^#z20-script > \[data-z20-block="([^"]+)"\] > \[data-z20-mount="right"\]/u
          .exec(region.app.selector)?.[1];
        const result = await page.locator(region.app.selector).evaluate(async (element) => {
          const { currentProject } = await import("/next/app.js");
          const { z32Rows } = await import("/next/z32-card-model.js");
          const { z32Template } = await import("/next/z32-card-renderer.js");
          const receipt = currentProject();
          const occurrence = element.getAttribute("data-z32-occurrence");
          const rowId = element.getAttribute("data-z32-row");
          const row = z32Rows(receipt.head.document).find(row => row.id === rowId);
          const matches = row?.cards.filter(c => c.occurrenceId === occurrence) ?? [];
          const card = matches.length === 1 ? matches[0] : null;
          const right = element.parentElement;
          const block = right?.parentElement;
          return {
            card, occurrence, rowId, rowType: row?.type ?? null,
            firstOccurrence: row?.cards.find(c => c.kind === "still")?.occurrenceId,
            payload: element.getAttribute("data-z32-payload"),
            slot: element.getAttribute("data-slot"),
            row: right?.getAttribute("data-rowid"),
            mount: right?.getAttribute("data-z20-mount"),
            block: block?.getAttribute("data-z20-block"),
            blockType: block?.getAttribute("data-z20-row-kind"),
            placement: element.getAttribute("data-z32-placement"),
            kind: element.getAttribute("data-z32-kind"),
            order: element.getAttribute("data-z32-order"),
            pending: element.getAttribute("data-z32-pending"),
            selected: element.getAttribute("data-z32-selected"),
            variant: element.getAttribute("data-df-variant"),
            template: element.getAttribute("data-df-lift"),
            expectedTemplate: card ? z32Template(card, receipt.headerContext?.role).name : null,
            mode: receipt.headerContext?.mode ?? null,
            role: receipt.headerContext?.role ?? null,
            controls: element.querySelectorAll("button,input,select,[data-vmore],[data-reselect]").length,
          };
        });
        const { card } = result;
        if (viewer && (result.mode !== "account" || result.role !== "viewer" || result.controls !== 0)) {
          throw Error("Z32 measurement requires a real Viewer receipt and no edit controls: " + region.id);
        }
        // A real Hold has explicit saved timing. The original c2 is blank
        // narration; allow its pending comparison as evidence of the gap only.
        const standalone = hold && result.rowType === "visual_only" && card?.placement === "standalone" &&
          Number.isFinite(Number(card.holdSeconds)) && Number(card.holdSeconds) > 0;
        const narration = result.rowType === "narration" && card?.placement === "content" &&
          (!hold || (!card.rowWords && card.holdSeconds === null && region.status === "pending"));
        const template = viewer ? "z32-still-viewer" : standalone ? "z32-still-standalone" : "z32-still-default";
        if (!expectedRow || !card || card.kind !== "still" || result.kind !== "still" || card.detail !== detail ||
            card.selected !== selected || card.pending !== !selected ||
            result.selected !== String(selected) || result.pending !== String(!selected) ||
            result.occurrence !== card.occurrenceId || result.occurrence !== result.firstOccurrence ||
            result.payload !== card.payloadId || result.slot !== result.occurrence ||
            card.rowId !== expectedRow || result.rowId !== expectedRow || result.row !== expectedRow ||
            result.block !== expectedRow || result.mount !== "right" || result.blockType !== result.rowType ||
            result.placement !== card.placement || result.order !== String(card.ordinal) ||
            !(standalone || narration) || result.variant !== viewport ||
            result.template !== template || result.template !== result.expectedTemplate) {
          throw Error("Z32 measurement did not resolve the expected saved occurrence: " + region.id);
        }
      },
    };
  },
};
