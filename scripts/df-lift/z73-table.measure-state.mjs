import { states, prepareState, verifyState, provisionNew, provisionSaved, provisionUnticked, provisionPlaced } from "./z73-table-fixture.mjs";

// Each approved screen, and parts of it compared on their own.
const named = /^table-card\.(?:r3|dfz-z73)\.([a-z]+)(?:\.|$)/u;
export const stateHook = {
  matches: region => named.test(region.id),
  plan(region) {
    const state = named.exec(region.id)[1];
    if (!states.includes(state)) return null;
    return {
      query: {}, label: "isolated real Table fixture · " + state,
      provisionFixture: state === "unticked" ? provisionUnticked : state === "saved" ? provisionPlaced :
        ["main", "paste", "groups", "refuse"].includes(state) ? provisionNew : provisionSaved,
      async setup({ page }) {
        const saved = await page.evaluate(async () => (await import("/next/app.js")).currentProject().head);
        await prepareState(page, state, saved);
      },
      async verify({ page }) { await verifyState(page, state); },
    };
  },
};
