// TL1104 r3 account surface for the verified session.
import * as template from "./z10-account.generated.js";
import { accountSignOutHeaders, headerModel } from "./z10-header-model.js";

export const ACCOUNT_SIGN_OUT_PATH = "/authoring/account/sign-out";

export function renderAccountPanel(document, viewport, model) {
  const email = model.accountEmail ?? "";
  const panel = template.instantiate(document, viewport, {
    "0:aria-label": model.account, "0:data-pop": "acct",
    "0.0.0:data-trunc": "1", "0.0.0:title": model.account, "0.0.0.0.0:text": model.account,
    "0.0.1:data-trunc": "1", "0.0.1:title": email, "0.0.1.0:text": email, "0.0.1.1.0:text": "",
    "0.1:data-acct-downtime": "1", "0.1.0.0:text": "Planned downtime notice…", "0.1.1.0.0:text": "Shown to everyone in VERA. Only you see this item.",
    "0.2:data-acct-signout": "1", "0.2.0.0:text": "Sign out",
    "0.2.1.0:text": "Signs you out of VERA in this browser.",
  });
  if (!email) panel.querySelector('[data-df-node="0.0.1"]').remove();
  if (!model.downtimeEditorPath) panel.querySelector("[data-acct-downtime]").remove();
  panel.id = "tl-account";
  if (model.canOpenYourSettings) {
    const settings = document.createElement("button");
    settings.type = "button";
    settings.setAttribute("role", "menuitem");
    settings.setAttribute("data-acct-settings", "1");
    settings.setAttribute("aria-haspopup", "dialog");
    settings.textContent = "Your settings";
    panel.querySelector('[data-df-node="0.0"]').after(settings);
  }
  if (!model.canSignOut) {
    panel.querySelector("[data-acct-signout]").remove();
    if (!model.canOpenYourSettings) {
      panel.setAttribute("role", "group");
      panel.querySelector('[data-df-node="0.0"]').style.borderBottom = "none";
    }
  }
  return panel;
}

/** One controller per live header mount; resize only changes its attachment. */
export function createAccountController({ document, receipt, request = fetch,
  navigate = path => globalThis.location.assign(path) }) {
  let wrap = null, viewport = "1280x800", open = false, busy = false, failed = false;
  let disposed = false, ended = false, pending = null, held = null;
  const button = () => wrap?.querySelector("[data-acct-btn]");
  const panel = () => wrap?.querySelector('[data-pop="acct"]');
  const item = () => panel()?.querySelector("[data-acct-signout]");
  const downtimeItem = () => panel()?.querySelector("[data-acct-downtime]");
  const settingsItem = () => panel()?.querySelector("[data-acct-settings]");
  const menuItems = () => [settingsItem(), downtimeItem(), item()].filter(element => element && !element.disabled);
  const canSignOut = () => !ended && accountSignOutHeaders(receipt()) !== null;

  function draw() {
    if (!wrap) return;
    const trigger = button();
    trigger.setAttribute("aria-expanded", String(open));
    if (!open) { panel()?.remove(); return; }
    if (!panel()) wrap.append(renderAccountPanel(document, viewport,
      { ...headerModel(receipt()), canSignOut: canSignOut() }));
    const signout = item();
    if (signout) {
      signout.disabled = busy;
      signout.setAttribute("aria-busy", String(busy));
      signout.querySelector('[data-df-node="0.2.0"]').textContent = busy ? "Signing out…" : "Sign out";
    }
    let feedback = panel().querySelector("[data-acct-error]");
    if (failed && !feedback) {
      feedback = document.createElement("div");
      feedback.setAttribute("data-acct-error", "1");
      feedback.setAttribute("role", "status");
      feedback.textContent = "Couldn’t sign out. Try again.";
      feedback.style.padding = "8px";
      panel().append(feedback);
    } else if (!failed) feedback?.remove();
  }
  function close(returnFocus = false) {
    open = false;
    draw();
    if (returnFocus) button()?.focus();
  }
  function show() {
    if (disposed || ended) return;
    open = true;
    draw();
    (menuItems()[0] ?? button())?.focus();
  }
  async function signOut() {
    const headers = accountSignOutHeaders(receipt());
    if (disposed || ended || busy || !open || !headers) return;
    busy = true;
    failed = false;
    const controller = new AbortController();
    pending = controller;
    draw();
    if (open) button()?.focus();
    let ok = false;
    try {
      const response = await request(ACCOUNT_SIGN_OUT_PATH, {
        method: "POST", headers, credentials: "same-origin", cache: "no-store",
        redirect: "error", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
      });
      ok = response.ok && !response.redirected;
    } catch { /* A refused or failed request leaves the session and retry intact. */ }
    if (disposed || pending !== controller) return;
    pending = null;
    busy = false;
    if (!ok) {
      failed = true;
      draw();
      if (open && wrap?.contains(document.activeElement)) item()?.focus();
      return;
    }
    // Even if navigation is delayed, this mount can never send a second request.
    ended = true;
    receipt().youtubeCommentsSettings?.dispose();
    close();
    navigate("/");
  }
  const handlers = {
    click(event) {
      if (event.target.closest("[data-acct-btn]")) {
        if (open) close(true); else show();
      } else if (event.target.closest("[data-acct-signout]")) void signOut();
      else if (event.target.closest("[data-acct-settings]")) {
        const settings = receipt().youtubeCommentsSettings;
        if (!open || !settings?.available()) return;
        close(true);
        settings.open(button);
      } else if (event.target.closest("[data-acct-downtime]")) {
        const { downtimeEditorPath } = headerModel(receipt());
        if (!open || !downtimeEditorPath) return;
        close(true);
        document.defaultView.open(downtimeEditorPath, "_blank", "noopener");
      }
    },
    keydown(event) {
      if (event.key === "Escape" && open) {
        event.preventDefault(); event.stopPropagation(); close(true);
      } else if (event.key === "Tab" && open) {
        // Resume normal row tab order from the trigger, not a removed menuitem.
        close(event.target !== button());
      } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) &&
          (open || event.target.closest("[data-acct-btn]"))) {
        event.preventDefault();
        if (!open) show();
        const items = menuItems();
        const current = items.indexOf(event.target);
        if (event.key === "Home") items[0]?.focus();
        else if (event.key === "End") items.at(-1)?.focus();
        else if (event.key === "ArrowDown") (items[current + 1] ?? items[0])?.focus();
        else (items[current - 1] ?? items.at(-1))?.focus();
      }
    },
  };
  const outside = event => { if (open && wrap && !wrap.contains(event.target)) close(); };
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("focusin", outside, true);

  function detach() {
    if (!wrap) return;
    const active = document.activeElement;
    held = wrap.contains(active) ?
      (active === button() ? "button" : active === settingsItem() ? "settings" : active === downtimeItem() ? "downtime" : "signout") : null;
    for (const [name, handler] of Object.entries(handlers)) wrap.removeEventListener(name, handler);
    panel()?.remove();
    wrap = null;
  }
  return {
    attach(element, size) {
      if (disposed) return;
      detach();
      wrap = element;
      viewport = size;
      const trigger = button();
      trigger.removeAttribute("aria-disabled");
      trigger.setAttribute("aria-controls", "tl-account");
      if (canSignOut() || headerModel(receipt()).canOpenYourSettings) trigger.setAttribute("aria-haspopup", "menu");
      else trigger.removeAttribute("aria-haspopup");
      for (const [name, handler] of Object.entries(handlers)) wrap.addEventListener(name, handler);
      draw();
      const focus = held;
      held = null;
      const restore = focus === "settings" ? settingsItem() : focus === "downtime" ? downtimeItem() : focus === "signout" ? item() : null;
      if (focus) (restore && !restore.disabled ? restore : trigger).focus();
    },
    detach,
    dispose() {
      if (disposed) return;
      disposed = true;
      pending?.abort();
      pending = null;
      detach();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    },
  };
}
