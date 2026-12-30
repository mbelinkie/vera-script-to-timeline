/* global URL */
// The r7 "Background behind images" card in the live gear panel, driven by its own controls.
// Every capture shares one seeded project, so no save may reach it: the page's own settings
// requests are answered here from the seed's real receipt, in the server's receipt shape.
// Roles are never projected. Editor and Viewer need their real account sessions.
const prefix = "tl1106.image-background.";
const selector = '#highlight-appearance-dialog [data-sub="bg"]';
const black = { mode: "black" }, blur = { mode: "blurred_copy" };
const solid = color => ({ mode: "solid", color });
const radio = value => async card => { await card.locator('input[type="radio"][value="' + value + '"]').click(); };
const reset = async card => { await card.locator('[data-ps-reset="bg"]').click(); };

// stored: the setting before the panel opens. act: the Producer's one action.
// answer: how the server treats that save. shows/on: the card's settled phase and choice.
const cases = Object.freeze({
  default: { stored: null, on: "black" },
  solid: { stored: solid("#2b3038"), on: "solid" },
  blurred: { stored: null, act: radio("blurred_copy"), on: "blurred_copy", saved: true },
  saved: { stored: null, act: radio("solid"), on: "solid", saved: true },
  reset: { stored: solid("#2b3038"), act: reset, on: "black", saved: true },
  failed: { stored: null, act: radio("solid"), answer: "unreachable", shows: "failed", on: "solid" },
  conflict: { stored: null, act: radio("solid"), answer: "conflict", shows: "conflict", on: "blurred_copy" },
  "role-editor": { role: "editor", stored: null, on: "black" },
  "role-viewer": { role: "viewer", stored: null, on: "black" },
});

const digest = revision => "sha256:" + revision.toString(16).padStart(64, "0");
async function answerSettings(page, { stored, answer }) {
  let base, revision, value = stored;
  const receipt = () => ({ ...base, settingsRevision: revision, digest: digest(revision),
    settings: { ...base.settings, imageBackground: value ?? undefined },
    effective: { ...base.effective, imageBackground: value ?? black } });
  await page.route(url => /^\/authoring\/projects\/[^/]+\/settings$/u.test(new URL(url).pathname), async route => {
    const request = route.request();
    if (request.method() === "GET") {
      if (!base) {
        // A replayed request drops the browser's own fetch-site header, which the host requires.
        const response = await route.fetch({ headers: { ...await request.allHeaders(), "sec-fetch-site": "same-origin" } });
        if (!response.ok()) return route.fulfill({ response });
        base = await response.json();
        revision = base.settingsRevision + 1;
      }
      return route.fulfill({ json: receipt() });
    }
    const patch = request.postDataJSON();
    if (request.method() !== "PATCH" || patch.setting !== "imageBackground") return route.abort();
    if (answer === "unreachable") return route.fulfill({ status: 503, json: { error: "unavailable" } });
    revision += 1;
    if (answer === "conflict") {
      value = blur;
      return route.fulfill({ status: 409, json: { error: "setting_conflict" } });
    }
    value = patch.value;
    return route.fulfill({ json: { projectId: base.projectId, clientMutationId: patch.clientMutationId,
      settingsRevision: revision, digest: digest(revision), setting: patch.setting, value, duplicateDelivery: false } });
  });
}

export const stateHook = {
  matches: region => region.id.startsWith(prefix) && region.state === region.id &&
    Object.hasOwn(cases, region.id.slice(prefix.length)) &&
    region.authority === "tl1106-settings-r7" && region.reference?.design === "tl1106-settings-r7" &&
    region.reference?.entry === "default" && region.design?.selector === '[data-sub="bg"]' &&
    region.app?.state === "next-project" && region.app?.selector === selector,
  plan(region, { role } = {}) {
    if (!this.matches(region)) return null;
    const wanted = cases[region.id.slice(prefix.length)];
    if (wanted.role && role !== wanted.role) return null;
    return {
      query: {}, label: "live settings card, " + region.id.slice(prefix.length),
      async setup({ page }) {
        await answerSettings(page, wanted);
        // The design's saves read 10:42. Show the same minute; no timers run.
        const at = new Date(await page.evaluate(() => Date.now()));
        at.setUTCMinutes(42, 0, 0);
        if (wanted.act) await page.clock.setSystemTime(at);
        await page.locator("[data-gear]").click();
        await page.locator('[data-set-nav="video"]').click();
        const card = page.locator(selector + '[data-phase="ready"]');
        await card.waitFor({ state: "visible" });
        if (wanted.act) {
          await wanted.act(card);
          await page.locator(selector + (wanted.saved ? ':has([data-ps-saved="bg"])' : '[data-phase="' + wanted.shows + '"]'))
            .waitFor({ state: "visible" });
        }
      },
      async verify({ page }) {
        const shown = await page.locator(selector).evaluate(card => ({
          phase: card.dataset.phase, on: card.querySelector("input:checked")?.value,
          saved: card.querySelector("[data-ps-saved]") !== null,
          disabled: [...card.querySelectorAll('input[type="radio"]')].every(input => input.disabled),
          reset: card.querySelector("[data-ps-reset]") !== null }));
        const readOnly = Boolean(wanted.role);
        if (shown.phase !== (wanted.shows ?? "ready") || shown.on !== wanted.on || shown.saved !== Boolean(wanted.saved) ||
            shown.disabled !== readOnly || shown.reset !== (!readOnly && wanted.on !== "black" && wanted.shows !== "failed")) {
          throw Error("wrong background card state for " + region.id + ": " + JSON.stringify(shown));
        }
        if (wanted.role) {
          const actual = await page.evaluate(async () => (await import("/next/app.js")).currentProject()?.headerContext);
          if (actual?.mode !== "account" || actual.role !== wanted.role) throw Error("needs a real " + wanted.role + " session");
        }
      },
    };
  },
};
