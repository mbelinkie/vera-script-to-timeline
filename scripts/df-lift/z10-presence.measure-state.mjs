/* global document */
// The GET-only seed has no peers. Bind the design identity to the production
// status renderer without opening a session or altering the saved project.
const states = new Map([
  ["s03.dfz-z10.presence.recent", "s03.presence-jonah"],
  ["s03.dfz-z10.presence.live", "s03.presence-live"],
  ["s03.dfz-z10.presence.reveal", "s03.presence-reveal"],
]);

export const stateHook = {
  matches: region => states.has(region.id),
  plan(region) {
    if (states.get(region.id) !== region.state || region.authority !== "s03-r36") return null;
    const reveal = region.state === "s03.presence-reveal";
    const label = region.state === "s03.presence-live" ? "Jonah is editing row 1" : "Jonah edited row 1 · just now";
    return {
      query: {},
      label: "Synthetic r36 peer in Script",
      async setup({ page }) {
        await page.evaluate(async ({ label, reveal }) => {
          const { createPresenceStatus } = await import("/next/z10-presence.js");
          const host = document.getElementById("next-z10-header");
          const status = createPresenceStatus(host);
          status.update({ label, initials: "JP" });
          const chip = host.querySelector("[data-r32pres]");
          if (reveal) chip.focus();
          chip.clearFixture = status.clear;
        }, { label, reveal });
      },
      async verify({ page }) {
        const chip = page.locator("#next-z10-header [data-r32pres]");
        if (await chip.getAttribute("aria-label") !== label ||
            await chip.locator("[data-r36tip]").count() !== Number(reveal)) throw Error("wrong seeded state: presence");
      },
      async restore({ page }) {
        await page.locator("#next-z10-header [data-r32pres]").evaluate(chip => chip.clearFixture());
      },
    };
  },
};
