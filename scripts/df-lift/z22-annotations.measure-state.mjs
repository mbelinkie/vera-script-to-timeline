import { verifyTemplate } from "./measure-region.mjs";
const queries = { default: {}, "text-small": { text: "small" }, "thumbs-off": { thumbs: "0" } };
export const stateHook = {
  matches: region => region.id.startsWith("s03.dfz-z22-"),
  plan(region) {
    const state = region.state.slice(4);
    // The seeded local host has no account comment view/Viewer role. Do not
    // fake the state or measure a default page as an authorized comment page.
    if (!Object.hasOwn(queries,state)) return null;
    return {
      query: {...queries[state]},
      label: "saved primary range annotations " + state,
      async verify(args) {
        await verifyTemplate({...args,selector:region.app.selector,template:"z21-prose-"+state});
        const caps = args.page.locator(region.app.selector+" [data-z22-cap]");
        if (await caps.count() < 2) throw new Error("missing actual saved range endpoints");
      },
    };
  },
};
