import { assertUnique } from "./measure-region.mjs";

// Only named locked states and actual saved seed occurrences. Synthetic
// prototype type changes and unavailable authorized viewer access are not
// live seeded measurement fixtures.
const cases = new Map([
  ["s03.dfz-z32-still.default", ["still", "Harbor entrance overview"]],
  ["s03.dfz-z32-unpicked.default", ["need-to-find", "Blank slate sign"]],
  ["s03.dfz-z32-hold.default", ["still", "Harbor door"]],
]);
export const stateHook = {
  matches: region => region.id.startsWith("s03.dfz-z32-"),
  plan(region) {
    const entry = cases.get(region.id);
    if (!entry || region.state !== "s03.default") return null;
    const [kind, detail] = entry;
    return {
      query: {},
      label: "live seeded " + kind + ": " + detail,
      async verify({ page, viewport }) {
        await assertUnique(page, region.app.selector, "app");
        const result = await page.locator(region.app.selector).evaluate(async (element) => {
          const { currentProject } = await import("/next/app.js");
          const { z32Rows } = await import("/next/z32-card-model.js");
          const { z32Template } = await import("/next/z32-card-renderer.js");
          const receipt = currentProject();
          const rowId = element.getAttribute("data-z32-row");
          const row = z32Rows(receipt.head.document).find(row => row.id === rowId);
          const card = row?.cards.find(c => c.kind === element.getAttribute("data-z32-kind"));
          return {
            card, occurrence: element.getAttribute("data-z32-occurrence"),
            payload: element.getAttribute("data-z32-payload"),
            slot: element.getAttribute("data-slot"),
            row: element.parentElement?.getAttribute("data-rowid"),
            rowId, variant: element.getAttribute("data-df-variant"),
            template: element.getAttribute("data-df-lift"),
            expectedTemplate: card ? z32Template(card, receipt.headerContext?.role).name : null,
          };
        });
        if (!result.card || result.card.kind !== kind || result.card.detail !== detail ||
            result.occurrence !== result.card.occurrenceId || result.payload !== result.card.payloadId ||
            result.slot !== result.occurrence || result.row !== result.rowId ||
            result.variant !== viewport || result.template !== result.expectedTemplate) {
          throw Error("Z32 measurement did not resolve the expected saved occurrence: " + region.id);
        }
      },
    };
  },
};
