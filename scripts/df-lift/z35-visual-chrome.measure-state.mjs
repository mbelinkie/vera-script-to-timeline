import { verifyTemplate } from "./measure-region.mjs";

export const z35RegionPrefix = "s03.dfz-z35-";

// State selection changes presentation only; no fixture write or DOM replacement.
export const stateHook = {
  matches: region => region.id.startsWith(z35RegionPrefix),
  plan(region) {
    const kind = region.id.slice(z35RegionPrefix.length).split(".")[0];
    const state = region.state.slice("s03.".length);
    if (!["return", "addzone"].includes(kind)) return null;
    const row = /\[data-rowid="([^"]+)"\]/u.exec(region.app.selector)?.[1];
    if (!row) throw Error("Z35 measurement requires a saved row selector");
    if (!["default", "role-viewer", "add-visual"].includes(state) ||
        (state === "add-visual" && kind !== "addzone")) return null;
    const variant = state === "role-viewer" ? "viewer" : state;
    return {
      query: state === "role-viewer" ? { "z35-state": "viewer" } :
        state === "add-visual" ? { "z35-state": state, "z35-row": row } : {},
      label: state === "role-viewer" ? "saved seed, reduced viewer presentation" :
        state === "add-visual" ? "saved seed, inert highlighted trigger" : "live seeded default",
      verify: args => verifyTemplate({ ...args, selector: region.app.selector,
        template: "z35-" + kind + "-" + variant }),
    };
  },
};
