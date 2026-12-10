import { verifyTemplate } from "./measure-region.mjs";

const queries = { default: {}, "text-small": { text: "small" }, "thumbs-off": { thumbs: "0" } };
const pattern = /^s03\.dfz-z34-(overlay-open|overlay-close|lane-primary|lane-overlay|lane-footage)\.(default|text-small|thumbs-off)$/u;
export const matchesZ34 = region => pattern.test(region.id);
// The registrations carry no `state`; the view variant is the id's last part.
export const z34Variant = region => region.id.split(".").at(-1);
export function z34Plan(region) {
  const match = pattern.exec(region.id);
  if (!match) return null;
  const [, part, variant] = match;
  // A lane's pin is its second part; the lifted root carries the template marks.
  const lane = part.startsWith("lane-");
  const selector = lane ? region.app.selector.replace(/ > \[data-df-node="0\.1"\]$/u, "") : region.app.selector;
  const template = lane ? "z34-" + part : "z34-" + part + "-default";
  return {
    query: { ...queries[variant] },
    label: "live seeded Z34 " + variant,
    verify: args => verifyTemplate({ ...args, selector, template }),
  };
}
export const stateHook = { matches: matchesZ34, plan: z34Plan };
