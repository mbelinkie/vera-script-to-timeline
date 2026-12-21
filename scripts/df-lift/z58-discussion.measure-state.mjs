// Real account seed: open a saved discussion, never synthesize messages or
// change the seeded comment head merely to measure a visual state.
const prefix = "s03.dfz-z58-discussion.";
const states = new Set(["open", "reply", "resolved"]);
export const stateHook = {
  matches: region => region.id.startsWith(prefix),
  plan(region) {
    const state = region.id.slice(prefix.length);
    if (!states.has(state)) return null;
    const group = state === "resolved" ? "res" : "active";
    const draft = "Agreed.";
    return {
      signedIn: true, query: {panel: "comments"}, label: "saved account discussion " + state,
      async setup({page}) {
        if (state === "resolved") await page.locator('[data-cmt-grp="res"]').click();
        await page.locator('[data-cmt-group="' + group + '"] [data-cmt-item]').first().click();
        await page.locator("[data-z58-discussion]").waitFor();
        if (state === "reply") {
          await page.locator("[data-cmt-composer]").fill(draft);
          await page.locator("[data-cmt-msgs]").click();
        }
      },
      async verify({page}) {
        const panel = page.locator("[data-z58-discussion]");
        if (await panel.locator("[data-cmt-resolve]").innerText() !== (state === "resolved" ? "Reopen" : "Resolve"))
          throw Error("wrong seeded state: saved discussion status");
        if (await panel.locator("[data-cmt-composer]").inputValue() !== (state === "reply" ? draft : ""))
          throw Error("wrong seeded state: discussion draft");
        if (state !== "reply") {
          const control = state === "resolved" ? "[data-cmt-resolve]" : "[data-cmt-composer]";
          if (!await panel.locator(control).evaluate(element => element === element.ownerDocument.activeElement))
            throw Error("wrong seeded state: natural discussion focus " + control);
        }
      },
      async restore({page}) {
        if (state === "reply") await page.locator("[data-cmt-discard]").click();
        await page.locator("[data-cmt-close]").click();
      },
    };
  },
};
