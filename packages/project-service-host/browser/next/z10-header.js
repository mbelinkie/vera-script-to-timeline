import * as normal from "./z10-header-default.generated.js";
import * as producer from "./z10-header-role-producer.generated.js";
import * as viewer from "./z10-header-role-viewer.generated.js";
import * as offline from "./z10-header-sync-offline.generated.js";
import * as hold from "./z10-header-sync-hold.generated.js";
import * as presence from "./z10-header-presence-jonah.generated.js";
import * as longTitle from "./z10-header-long-title.generated.js";
import * as madeViewer from "./z10-header-made-viewer.generated.js";
import { headerLabels, headerModel } from "./z10-header-model.js";

const templates = {
  default: normal, "role-producer": producer, "role-viewer": viewer,
  "sync-offline": offline, "sync-hold": hold, "presence-jonah": presence,
  "long-title": longTitle, "made-viewer": madeViewer,
};

// Explicit state selection is for synthetic measurement callers only. The live
// mount derives its variant exclusively from the authorized saved receipt.
export function headerState(model) {
  return model.role === "producer" ? "role-producer" : model.role === "viewer" ? "role-viewer" : "default";
}
export function headerTemplate(state) {
  if (!Object.hasOwn(templates, state)) throw new Error("Unknown header state");
  return templates[state];
}
// The live mount's template, so the region loads exactly the delta it will render.
export function headerStyleStates(receipt) { return [headerTemplate(headerState(headerModel(receipt)))]; }

export function renderHeader(document, viewport, model, state = headerState(model)) {
  const template = headerTemplate(state);
  const labels = headerLabels(model, viewport);
  const text = {
    "0.0.0:aria-haspopup": "menu",
    "0.0.0:aria-label": "VERA apps. Current: Script to Timeline",
    "0.0.0.0.0:text": "VERA",
    "0.0.0.1.0.0:text": "Script to Timeline",
    "0.0.0.2.0:text": "▾",
    "0.2.0:aria-haspopup": "menu",
    "0.2.0:aria-label": labels.projectLabel,
    "0.2.0.0.0.0:text": model.title,
    "0.2.0.1.0:text": "▾",
    "0.2.0.2.0.0:text": labels.context,
    "0.3:aria-label": "Status",
    "0.3.0:aria-label": labels.roleLabel,
    "0.3.0.0.0:text": labels.role,
    "0.3.1.1:aria-label": labels.saveLabel,
    "0.3.1.1.0.0:text": model.saveStatus,
    "0.3.2:aria-label": model.presence?.label,
    "0.3.2.0.0.0:text": model.presence?.initials,
    "0.3.2.0.1.0.0:text": model.presence?.label,
    "0.5.0:aria-label": "Project settings",
    "0.5.0:title": "Project settings",
    "0.5.0:aria-haspopup": "dialog",
    "0.5.0:aria-controls": "",
    "0.5.0.0.0:text": "⚙",
    "0.5.0.1.0:text": "Project settings",
    "0.6.0:aria-haspopup": "dialog",
    "0.6.0:aria-controls": "",
    "0.6.0.0:text": "View settings",
    "0.6.0.1.0.0:text": "▾",
    "0.7.0:aria-label": model.account,
    "0.7.0:title": model.account,
    "0.7.0.0.0:text": model.accountInitials,
    "0.7.0.1.0:text": model.account,
    "0.7.0.2.0:text": "▾",
  };
  const markers = new Set([
    "0:data-topline1", "0.0:data-r35suite", "0.0.0:data-r35suite-btn",
    "0.2:data-r35proj", "0.2.0:data-r35proj-btn", "0.2.0.0:data-toptitle",
    "0.3:data-topstatus", "0.3.0:data-r32chip", "0.3.1.1:data-r32sync",
    "0.3.2:data-r32pres", "0.3.2.0.1:data-r35pres-label",
    "0.5:data-r34ps", "0.5.0:data-r34ps-btn", "0.5.0.1:data-r35ps-label",
    "0.6:data-r33view", "0.6.0:data-r33view-btn",
    "0.7:data-r35acct", "0.7.0:data-r35acct-btn",
  ]);
  const values = Object.fromEntries(template.variants[viewport].slots.map(({ key }) =>
    [key, markers.has(key) ? "1" : text[key]]));
  const root = template.instantiate(document, viewport, values);
  // No dialog targets or actions exist in this draft. Keep the visual chrome
  // without implying that a click will actually open a menu.
  for (const button of root.querySelectorAll("button")) {
    button.removeAttribute("aria-controls");
    button.setAttribute("aria-disabled", "true");
  }
  return root;
}

export function mountHeader(host, receipt, media = matchMedia("(max-width: 1024px)")) {
  const model = headerModel(receipt);
  const render = () => host.replaceChildren(renderHeader(host.ownerDocument,
    media.matches ? "1024x768" : "1280x800", model));
  render();
  media.addEventListener("change", render);
  return () => { media.removeEventListener("change", render); host.replaceChildren(); };
}
