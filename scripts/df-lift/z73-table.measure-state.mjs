import { states, prepareState, verifyState, provisionNew, provisionSaved, provisionUnticked } from "./z73-table-fixture.mjs";

const prefix = "table-card.r3.";
export const stateHook = {
  matches: region => region.id.startsWith(prefix),
  plan(region) {
    const state = region.id.slice(prefix.length);
    if (!states.includes(state)) return null;
    return {
      query: {}, label: "isolated real Table fixture · " + state,
      provisionFixture: state === "unticked" ? provisionUnticked :
        ["main", "paste", "groups", "refuse"].includes(state) ? provisionNew : provisionSaved,
      async setup({ page }) {
        const saved = await page.evaluate(async () => (await import("/next/app.js")).currentProject().head);
        await prepareState(page, state, saved);
      },
      async verify({ page }) { await verifyState(page, state); },
    };
  },
};
