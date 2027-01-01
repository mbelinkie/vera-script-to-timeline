import { markUnavailable, identifyUnavailable, debt, condition } from "./unavailable-control.js";
import * as editor from "./z10-header-authoring-editor.generated.js";
import * as producer from "./z10-header-authoring-producer.generated.js";
import * as viewer from "./z10-header-authoring-viewer.generated.js";
import * as researcher from "./z10-header-authoring-researcher.generated.js";
import * as offline from "./z10-header-signin-unavailable-in-app.generated.js";
import * as checking from "./z10-header-signin-reconnect-checking.generated.js";
import * as longTitle from "./z10-header-authoring-long-name.generated.js";
import * as gated from "./z10-header-authoring-not-available.generated.js";
import * as demoted from "./z10-header-other-demoted.generated.js";
import { headerLabels, headerModel } from "./z10-header-model.js";
import { createReportController, reportTemplates } from "./z10-report.js";
import { createAccountController } from "./z10-account.js";
import { createSaveStatus } from "./z10-save-status.js";
import { wireRowTips } from "./z10-row1-tips.js";
import { connectResearch, researchAddress } from "./open-research.js";

import { attachSettingsGear } from "./project-settings-panel.js";

const templates = {
  "authoring-editor": editor, "authoring-producer": producer,
  "authoring-viewer": viewer, "authoring-researcher": researcher,
  "signin-unavailable-in-app": offline, "signin-reconnect-checking": checking,
  "authoring-long-name": longTitle, "other-demoted": demoted,
  "authoring-not-available": gated,
};

// Explicit state selection is for synthetic measurement callers only. The live
// mount derives its variant exclusively from the authorized saved receipt.
export function headerState(model) {
  if (model.authoringUnavailable === true) return "authoring-not-available";
  switch (model.role) {
    case "producer": return "authoring-producer";
    case "editor": return "authoring-editor";
    case "researcher": return "authoring-researcher";
    default: return "authoring-viewer";
  }
}
export function headerTemplate(state) {
  if (!Object.hasOwn(templates, state)) throw new Error("Unknown header state");
  return templates[state];
}
// Load exactly the state delta the live mount will use.
export function headerStyleStates(receipt) {
  return [headerTemplate(headerState(headerModel(receipt))), ...reportTemplates];
}

export function renderHeader(document, viewport, model, state = headerState(model)) {
  const template = headerTemplate(state);
  const labels = headerLabels(model);
  const presence = model.presence;
  if (presence != null && (!presence.label || typeof presence.label !== "string" ||
      !presence.initials || typeof presence.initials !== "string")) {
    throw new Error("Missing presence label or initials");
  }
  const wide = viewport === "1280x800";
  // All eight r3 captures share these paths. Only the wide presence label and
  // account name slots differ at 1024. Diagnostic media-href slots are NOT
  // instantiated: no captured prototype URL ever enters the app.
  const values = {
    "0:data-topline1": "1",
    "0.0:data-vera-home": "1",
    "0.0:aria-label": "VERA home",
    "0.2:data-toptitle": "1",
    "0.2:data-trunc": "1",
    "0.2:title": model.title,
    "0.2.0.0:text": model.title,
    "0.3:data-modeswitch": "1",
    "0.3:aria-label": "Mode",
    "0.3.0:data-mode": "research",
    "0.3.0.0:text": "Research",
    "0.3.1:data-mode": "authoring",
    ...(state === "authoring-not-available" ? { "0.3.1:aria-describedby": "" } : {}),
    "0.3.1.0:text": "Authoring",
    "0.4:data-topstatus": "1",
    "0.4:aria-label": "Status",
    "0.4.0:data-chip": "1",
    "0.4.0:aria-label": labels.roleLabel,
    "0.4.0.0.0:text": labels.role,
    "0.4.1.1:data-sync": "1",
    "0.4.1.1.0.0:text": model.saveStatus,
    "0.4.2:data-pres": "1",
    "0.4.2:aria-label": presence?.label ?? "",
    "0.4.2:title": presence?.label ?? "",
    "0.4.2.0.0.0:text": presence?.initials ?? "",
    "0.4.2.1.0.0:text": presence?.label ?? "",
    "0.4.3:data-chip-pad": "1",
    "0.6:data-popwrap": "report",
    "0.6.0:data-report": "1",
    "0.6.0:aria-label": "Report a problem",
    "0.6.0:aria-haspopup": "dialog",
    "0.6.0:aria-controls": "tl-report",
    "0.6.0.0:data-report-icon": "1",
    "0.7:data-popwrap": "settings",
    "0.7.0:data-gear": "1",
    "0.7.0:aria-label": "Project settings",
    "0.7.0:aria-haspopup": "dialog",
    "0.7.0:aria-controls": "",
    "0.7.0.0.0:text": "⚙",
    "0.8:data-popwrap": "vs",
    "0.8.0:data-vs-btn": "1",
    "0.8.0:aria-haspopup": "dialog",
    "0.8.0:aria-controls": "",
    "0.8.0.0:text": "View settings",
    "0.8.0.1.0:text": "▾",
    "0.9:data-popwrap": "acct",
    "0.9.0:data-acct-btn": "1",
    "0.9.0:aria-haspopup": "menu",
    "0.9.0:aria-label": model.account,
    "0.9.0:title": model.account,
    "0.9.0.0.0.0:text": model.accountInitials,
    ...(wide ? {
      "0.9.0.1:data-trunc": "1",
      "0.9.0.1:title": model.account,
      "0.9.0.1.0.0:text": model.account,
      "0.9.0.2.0:text": "▾",
    } : { "0.9.0.1.0:text": "▾" }),
  };
  const root = template.instantiate(document, viewport, values);
  // An explicit failed presentation must not inherit the healthy lifted dot.
  // This is presentation only; retry authority remains with createSaveStatus.
  if (model.saveStatus === "Sync failed") {
    root.querySelector("[data-sync]").parentNode.setAttribute("data-save-tone", "failed");
  }
  // There is no live presence feed. Remove the sample slot rather than invent
  // a participant. A supplied synthetic fixture retains the lifted avatar.
  if (!presence) root.querySelector("[data-pres]").remove();
  // Report a problem is live (#1396); the other controls stay inert until their tickets.
  for (const control of root.querySelectorAll("a,button:not([data-report])")) {
    control.removeAttribute("aria-controls");
    control.removeAttribute("aria-describedby");
    control.setAttribute("aria-disabled", "true");
    if (control.hasAttribute("aria-expanded")) control.setAttribute("aria-expanded", "false");
  }
  for (const link of root.querySelectorAll("a")) {
    link.removeAttribute("href");
    link.setAttribute("role", "link");
    link.setAttribute("tabindex", "0");
  }
  identifyUnavailable(root.querySelector("[data-vera-home]"), debt("header.home"));
  identifyUnavailable(root.querySelector("[data-vs-btn]"), condition("header.view-settings.no-controller"));
  // The approved invited-person row has neither mode selected. The marker
  // is presentation-only, and is never derived from a URL or live receipt.
  root.setAttribute("data-audit-header-state", state);
  if (state === "authoring-not-available") {
    markUnavailable(root.querySelector('[data-mode="authoring"]'), "data-authoring-unavailable", condition("header.authoring.rollout"), "1");
  }
  const account = root.querySelector("[data-acct-btn]");
  // Live mounts attach the menu controller; pure/synthetic rows remain inert until then.
  if (!model.canSignOut && !model.canOpenYourSettings) account.removeAttribute("aria-haspopup");
  root.querySelector("[data-gear]").setAttribute("title", "Project settings");
  return root;
}

// One Report a problem controller per header host for the life of the page. A script
// remount (leaving a narration row) or a viewport switch replaces the row, never the
// report: its open panel, typed text, focus and any send in flight carry over.
const reports = new WeakMap();
/** The mounted header's Report a problem controller (measurement and tests). */
export function headerReport(host) { return reports.get(host)?.report; }
/** The live account attachment, kept separate from synthetic presentation fixtures. */
export function headerAccount(host) { return reports.get(host)?.account; }
/** The live View settings attachment, separate from synthetic presentation fixtures. */
export function headerView(host) { return reports.get(host)?.view; }
/** The live gear attachment, kept separate from synthetic presentation fixtures. */
export function headerGear(host) { return reports.get(host)?.gear; }
/** Row tooltip listeners must follow the rendered row, including fixture restoration. */
export function headerRowTips(host) { return reports.get(host)?.tips; }

/** Live save-status attachment, separate from synthetic measurement rows. */
export function headerSaveStatus(host) { return reports.get(host)?.saveStatus; }

// Use the existing mount's row replacement, not a second mount/listener.
export function refreshHeader(host) { reports.get(host)?.render?.(); }

export function mountHeader(host, receipt, media = matchMedia("(max-width: 1151px)"), projectSettings, viewFactory, edits, saved = () => receipt) {
  const model = headerModel(receipt);
  let entry = reports.get(host);
  if (!entry) {
    entry = { receipt };
    // Report a problem sends with the verified project read's own headers.
    entry.report = createReportController({ document: host.ownerDocument,
      context: () => ({ projectId: entry.receipt.project.projectId, headers: entry.receipt.requestHeaders ?? {} }) });
    reports.set(host, entry);
    entry.view = viewFactory?.(() => entry.report.state().open);
  }
  entry.receipt = receipt;
  entry.saveStatus?.dispose();
  const writes = role => role === "producer" || role === "editor";
  const saveStatus = edits && (edits.live || receipt.headerContext?.mode === "local" && writes(model.role))
    ? createSaveStatus(edits, model.saveStatus) : undefined;
  entry.saveStatus = saveStatus;
  const { report } = entry;
  entry.account?.dispose();
  const account = createAccountController({ document: host.ownerDocument, receipt: () => receipt });
  entry.account = account;
  let detachGear;
  const gear = {
    detach() { detachGear?.(); detachGear = undefined; },
    attach(wrap) {
      gear.detach();
      const settings = receipt.projectSettings ?? projectSettings;
      if (!settings) return;
      const detachPanel = attachSettingsGear(wrap, settings,
        { title: receipt.project.title, role: receipt.headerContext?.role, actorId: receipt.actorId });
      // A name saved in the panel shows here at once; the page keeps it for later rows.
      const stopTitle = settings.title?.subscribe(({ current }) => {
        const heading = current && host.querySelector("[data-toptitle]");
        if (!heading || heading.textContent === current.value) return;
        let text = heading;
        while (text.firstElementChild) text = text.firstElementChild;
        text.textContent = current.value;
        heading.setAttribute("title", current.value);
      });
      detachGear = () => { stopTitle?.(); detachPanel(); };
    },
  };
  entry.gear = gear;
  let unwireTips;
  const tips = {
    detach() { unwireTips?.(); unwireTips = undefined; },
    attach(row, viewport) {
      tips.detach();
      unwireTips = wireRowTips({ document: host.ownerDocument, host, row, viewport });
    },
  };
  entry.tips = tips;
  const render = () => {
    saveStatus?.detach();
    gear.detach();
    const viewport = media.matches ? "1024x768" : "1280x800";
    tips.detach();
    report.detach();
    account.detach();
    entry.view?.detach();
    const row = renderHeader(host.ownerDocument, viewport, headerModel(receipt));
    host.replaceChildren(row);
    // The standalone production entry owns the existing local chooser. The
    // shared VERA home remains with the front-door rollout.
    if (host.ownerDocument.defaultView?.location.pathname === "/") {
      const home = row.querySelector("[data-vera-home]");
      if (home) {
        home.setAttribute("href", `/?open=${encodeURIComponent(receipt.project.projectId)}`);
        home.removeAttribute("aria-disabled");
      }
    }
    const research = researchAddress(host.ownerDocument.defaultView?.location.href, receipt.project.projectId);
    if (research) {
      connectResearch(row.querySelector('[data-mode="research"]'), { address: research, edits, saved });
    }
    // A signed-in person's role can change while the header stays.
    // Someone who only reads has no save state, just the retry for drafts kept in this browser (#1193).
    saveStatus?.attach(row, viewport, { draftReadsOnly: !!edits?.live && !writes(headerModel(receipt).role) });
    report.attach(host.querySelector('[data-popwrap="report"]'), viewport);
    account.attach(host.querySelector('[data-popwrap="acct"]'), viewport);
    entry.view?.attach(host.querySelector('[data-popwrap="vs"]'), viewport);
    gear.attach(host.querySelector('[data-popwrap="settings"]'));
    tips.attach(row, viewport);
  };
  entry.render = render;
  render();
  report.start();
  media.addEventListener("change", render);
  return () => {
    if (entry.render === render) delete entry.render;
    media.removeEventListener("change", render);
    saveStatus?.dispose();
    tips.detach();
    report.detach();
    entry.view?.detach();
    gear.detach();
    account.dispose();
    host.replaceChildren();
  };
}

/**
 * A real teardown (the page's load-error path), not a remount: end Report a problem
 * for this host, cancelling any send in flight and releasing its page listeners.
 */
export function releaseHeader(host) {
  const entry = reports.get(host);
  entry?.saveStatus?.dispose();
  entry?.tips?.detach();
  entry?.gear?.detach();
  entry?.report.dispose();
  entry?.account?.dispose();
  entry?.view?.dispose();
  reports.delete(host);
  host.replaceChildren();
}
