/* global document */
// Synthetic popup presentation only: no controller, account receipt or request.
import { verifyTemplate } from "./measure-region.mjs";
export function accountFixtureFor(region) {
  return region.id === "s03.dfz-z10.account-menu.default" &&
    region.state === "tl1104.account-menu" &&
    region.design.selector === '[data-pop="acct"]' &&
    region.app.selector === '#next-z10-header [data-pop="acct"]';
}
export async function setupAccount({ page, viewport }) {
  return page.evaluate(async viewport => {
    const { renderAccountPanel } = await import("/next/z10-account.js");
    const { headerAccount } = await import("/next/z10-header.js");
    const host = document.getElementById("next-z10-header");
    const wrap = host.querySelector('[data-popwrap="acct"]');
    headerAccount(host)?.detach();
    const panel = renderAccountPanel(document, viewport, {
      account: "Alex Rivera",
      accountEmail: "alex@harborlights.org",
      downtimeEditorPath: "/?plannedDowntime=edit",
      canSignOut: true,
    });
    panel.querySelector("[data-acct-signout]").setAttribute("aria-disabled", "true");
    wrap.append(panel);
  }, viewport);
}
export async function restoreAccount({ page, viewport }) {
  return page.evaluate(async viewport => {
    const { headerAccount } = await import("/next/z10-header.js");
    const host = document.getElementById("next-z10-header");
    const wrap = host.querySelector('[data-popwrap="acct"]');
    wrap.querySelector('[data-pop="acct"]')?.remove();
    headerAccount(host)?.attach(wrap, viewport);
  }, viewport);
}
export const stateHook = {
  matches: accountFixtureFor,
  plan(region) {
    if (!accountFixtureFor(region)) return null;
    return { query: {}, label: "synthetic Administrator account menu on saved seed",
      setup: setupAccount, restore: restoreAccount,
      verify: args => verifyTemplate({ ...args, selector: region.app.selector, template: "z10-account" }) };
  },
};
