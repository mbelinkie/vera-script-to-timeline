import { verifyTemplate } from "./measure-region.mjs";

const queries = { default: {}, "text-small": { text: "small" }, "thumbs-off": { thumbs: "0" } };
export const matchesZ34 = region => /^s03\.dfz-z34-overlay-(open|close)\./u.test(region.id);
// The registrations carry no `state`; the view variant is the id's last part.
export const z34Variant = region => region.id.split(".").at(-1);
export function z34Plan(region) {
  const match = /^s03\.dfz-z34-overlay-(open|close)\.(default|text-small|thumbs-off)$/u.exec(region.id);
  if (!match) return null;
  return {
    query: { ...queries[match[2]] },
    label: "live seeded Z34 " + match[2],
    verify: args => verifyTemplate({ ...args, selector: region.app.selector, template: "z34-overlay-" + match[1] + "-default" }),
  };
}
export const stateHook = { matches: matchesZ34, plan: z34Plan };
