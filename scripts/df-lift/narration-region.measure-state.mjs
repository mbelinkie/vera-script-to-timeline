import { verifyTemplate } from "./measure-region.mjs";

const queries = { default: {}, "text-small": { text: "small" }, "thumbs-off": { thumbs: "0" } };
export const stateHook = {
  matches: region => /^#next-narration \[data-prose="[^"]+"\]$/.test(region.app.selector),
  plan(region) {
    const state = region.state.startsWith("s03.") ? region.state.slice(4) : "";
    if (!Object.hasOwn(queries, state)) return null;
    return {
      query: { ...queries[state] },
      label: "seeded read-only narration " + state,
      verify: args => verifyTemplate({ ...args, selector: region.app.selector, template: "z21-prose-" + state }),
    };
  },
};
