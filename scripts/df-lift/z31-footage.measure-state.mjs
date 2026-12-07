import { verifyTemplate } from "./measure-region.mjs";

const queries = { default: {}, "thumbs-off": { thumbs: "0" }, "text-small": { text: "small" } };

// Regions with no `state` name their view variant in the id's last part.
export const footageVariant = region => region.id.split(".").at(-1);

export const stateHook = {
  matches: region => region.id.startsWith("s03.dfz-z31-"),
  plan(region) {
    const state = footageVariant(region);
    if (!Object.hasOwn(queries, state)) return null;
    const template = region.app.selector.includes('[data-z31-kind="primary"]')
      ? "z31-footage-narrated" : "z31-footage-wordless";
    return {
      query: { ...queries[state] },
      label: "live saved footage " + state,
      verify: args => verifyTemplate({ ...args, selector: region.app.selector, template }),
    };
  },
};
