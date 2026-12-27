import { verifyTemplate } from "./measure-region.mjs";

const queries = { default: {}, "text-small": { text: "small" }, "thumbs-off": { thumbs: "0" } };
export const stateHook = {
  matches: region => /^#next-narration \[data-prose="[^"]+"\]$/.test(region.app.selector),
  plan(region) {
    if (region.id === "s03.dfz-z21-prose.role-viewer") {
      if (region.state !== "s03.role-viewer") return null;
      return {
        query: {},
        label: "live seeded Viewer prose",
        async verify(args) {
          const context = await args.page.evaluate(async () =>
            (await import("/next/app.js")).currentProject()?.headerContext ?? null);
          if (context?.mode !== "account" || context.role !== "viewer")
            throw new Error("Z21 requires a real Viewer receipt");
          await verifyTemplate({ ...args, selector: region.app.selector, template: "z21-prose-default" });
        },
      };
    }
    const state = region.state.startsWith("s03.") ? region.state.slice(4) : "";
    if (!Object.hasOwn(queries, state)) return null;
    return {
      query: { ...queries[state] },
      label: "seeded read-only narration " + state,
      verify: args => verifyTemplate({ ...args, selector: region.app.selector, template: "z21-prose-" + state }),
    };
  },
};
