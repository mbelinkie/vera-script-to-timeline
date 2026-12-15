import { verifyTemplate } from "./measure-region.mjs";

export const z35RegionPrefix = "s03.dfz-z35-";

// Viewer crops require the authorized session as well as the read-only template.
// The type menu remains outside #1555.
export const stateHook = {
  matches: region => region.id.startsWith(z35RegionPrefix),
  plan(region) {
    const suffix = region.id.slice(z35RegionPrefix.length);
    const [kind, variant] = suffix.split(".");
    if (!["return", "addzone"].includes(kind)) return null;
    if (suffix === kind + ".default" && region.state === "s03.default") {
      return {
        query: {},
        label: "live seeded default",
        verify: args => verifyTemplate({ ...args, selector: region.app.selector, template: "z35-" + kind + "-default" }),
      };
    }
    if (variant !== "role-viewer" || suffix !== kind + ".role-viewer" || region.state !== "s03.role-viewer") return null;
    return {
      query: {},
      label: "live seeded Viewer",
      async verify(args) {
        const role = await args.page.evaluate(async () => (await import("/next/app.js")).currentProject()?.headerContext?.role ?? null);
        if (role !== "viewer") throw new Error("Z35 requires a real Viewer receipt");
        await verifyTemplate({ ...args, selector: region.app.selector, template: "z35-" + kind + "-viewer" });
      },
    };
  },
};
