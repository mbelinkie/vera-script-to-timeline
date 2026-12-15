import { assertUnique, verifyTemplate } from "./measure-region.mjs";
import { setupPending, verifyPending, restorePending } from "./z56-pending-fixture.mjs";

// Both captures open the real Sorting address. Only the test harness projects
// a pending note delta; the application has no pending query or trial action.
const prefix = "s03.dfz-z56-";
export const stateHook = {
  matches: region => region.id.startsWith(prefix),
  plan(region) {
    const pending = region.state === "s03.sorting-pending";
    if (!pending && region.state !== "s03.sorting") return null;
    if (pending && !["toolbar", "status"].some(part => region.id === prefix + part + ".sorting-pending")) return null;
    const suffix = pending ? "sorting-pending" : "sorting";
    return {
      query: { "z56-state": "sorting" },
      label: pending ? "synthetic pending presentation from authorized saved note delta" : "seeded Sorting list",
      ...(pending ? { setup: setupPending, restore: restorePending } : {}),
      async verify(args) {
        const { page } = args;
        const state = await page.locator("#next-sort-body").getAttribute("data-z56-state");
        if (state !== "sorting") throw new Error("wrong seeded state: " + state + " for " + region.id);
        const authorized = await page.evaluate(async () => {
          const { currentProject } = await import("/next/app.js");
          const { canSort } = await import("/next/z56-sort-bar-model.js");
          return canSort(currentProject());
        });
        if (!authorized) throw Error("wrong seeded state: Sorting requires an authorized receipt");
        await assertUnique(page, region.app.selector, "app");
        for (const part of ["toolbar", "status"]) {
          await verifyTemplate({ ...args, selector: "#next-sort-" + part, template: "z56-sort-" + part + "-" + suffix });
        }
        if (pending) await verifyPending(args);
      },
    };
  },
};
