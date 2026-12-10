import { verifyTemplate } from "./measure-region.mjs";
const queries = { default: {}, "text-small": { text: "small" }, "thumbs-off": { thumbs: "0" } };
// A bracket region measures one lifted cap; an annotations region the whole prose.
const capTemplates = { "open-cap": "open", "close-cap": "clip-cap-close" };
export const stateHook = {
  matches: region => region.id.startsWith("s03.dfz-z22-"),
  plan(region) {
    const state = region.state.slice(4);
    // The seeded local host has no account comment view/Viewer role. Do not
    // fake the state or measure a default page as an authorized comment page.
    if (!Object.hasOwn(queries,state)) return null;
    const cap = capTemplates[region.id.split(".")[1].replace("dfz-z22-", "")];
    return {
      query: {...queries[state]},
      label: "saved primary range annotations " + state,
      async verify(args) {
        if (cap) {
          await verifyTemplate({...args,selector:region.app.selector,template:"z22-"+(cap === "open" ? "cap-open" : cap)+"-"+state});
          return;
        }
        await verifyTemplate({...args,selector:region.app.selector,template:"z21-prose-"+state});
        const caps = args.page.locator(region.app.selector+" [data-z22-cap]");
        if (await caps.count() < 2) throw new Error("missing actual saved range endpoints");
      },
    };
  },
};
