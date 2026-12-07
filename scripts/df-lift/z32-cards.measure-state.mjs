import { assertUnique } from "./measure-region.mjs";

// Only named locked states and actual saved seed occurrences. Synthetic
// prototype type changes and unavailable authorized viewer access are not
// live seeded measurement fixtures.
const cases = new Map([
  ["s03.dfz-z32-still.default", ["still", "Harbor entrance overview"]],
  ["s03.dfz-z32-unpicked.default", ["need-to-find", "Blank slate sign"]],
  ["s03.dfz-z32-hold.default", ["still", "Harbor door"]],
]);

// The manifest includes cards far below the first visible row. Navigate the
// real scroller instead of screenshotting clipped/offscreen content. No DOM,
// style, viewport or crop changes; an unreachable whole card still fails.
export async function revealWholeCard(page, selector, scrollerSelector) {
  await assertUnique(page, selector, "card");
  return page.locator(selector).evaluate((element, scrollerSelector) => {
    const scroller = element.closest(scrollerSelector);
    if (!scroller) throw Error("Missing card scroller: " + scrollerSelector);
    const original = scroller.scrollTop;
    const visible = () => {
      const box = element.getBoundingClientRect();
      const bounds = scroller.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.top >= bounds.top &&
        box.bottom <= bounds.bottom && box.left >= bounds.left && box.right <= bounds.right;
    };
    if (!visible()) {
      const box = element.getBoundingClientRect();
      const bounds = scroller.getBoundingClientRect();
      scroller.scrollTo({ top: original + (box.top + box.bottom - bounds.top - bounds.bottom) / 2,
        behavior: "instant" });
    }
    if (!visible()) {
      scroller.scrollTo({ top: original, behavior: "instant" });
      throw Error("Whole card outside scroller: " + scrollerSelector);
    }
    return original;
  }, scrollerSelector);
}

// Some registrations carry no `state`: the gate must scroll the card into view for
// its design self-capture, so the view variant is read from the id.
export const withState = region => region.state ? region : { ...region, state: "s03." + region.id.split(".").at(-1) };

export const stateHook = {
  matches: region => region.id.startsWith("s03.dfz-z32-"),
  plan(registered) {
    const region = withState(registered);
    const entry = cases.get(region.id);
    if (!entry || region.state !== "s03.default") return null;
    const [kind, detail] = entry;
    let originalScroll;
    return {
      query: {},
      label: "live seeded " + kind + ": " + detail,
      async setup({ page }) {
        originalScroll = await revealWholeCard(page, region.app.selector, "#next-page-scroller");
      },
      async prepareDesign({ page }) {
        await revealWholeCard(page, region.design.selector, "[data-scroller]");
      },
      async restore({ page }) {
        if (originalScroll === undefined) return;
        await page.locator("#next-page-scroller").evaluate((element, top) => {
          element.scrollTo({ top, behavior: "instant" });
        }, originalScroll);
        originalScroll = undefined;
      },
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
