// Test-only response variants of the actual authorized Library routes.
// Keep the default seed, saved document, enrollment and all other reads intact.
const json = (body, status = 200) => route => route.fulfill({
  status, contentType: "application/json", body: JSON.stringify(body),
});
const failed = status => json({ error: status === 403 ? "research_project_forbidden" :
  status === 404 ? "research_quote_picture_unavailable" : "research_unavailable" }, status);

export const variants = {
  empty: { clips: json({ clips: [] }), quotes: json({ quotes: [], nextOffset: null }) },
  media: { picture: failed(503) },
  missing: { picture: failed(404) },
  denied: { clips: failed(403), quotes: failed(403), picture: failed(403) },
  pictureDenied: { picture: failed(403) },
  partial: { clips: json({ clips: [] }), quotes: json({ quotes: [], nextOffset: 50 }) },
  quoteFailed: { clips: json({ clips: [] }), quotes: failed(503) },
  clipsFailed: { clips: failed(503), quotes: json({ quotes: [], nextOffset: null }) },
  noClips: { clips: json({ clips: [] }) },
  noQuotes: { quotes: json({ quotes: [], nextOffset: null }) },
};

export function fixtureRoutes(origin, timelineId, researchId, variant) {
  const base = "/authoring/research/" + timelineId.toLowerCase() + "/projects/" + researchId.toLowerCase();
  const match = predicate => url => url.origin === origin && predicate(url);
  const routes = {
    clips: match(url => url.pathname === base + "/clips" && !url.search),
    quotes: match(url => url.pathname === base + "/quotes" &&
      (!url.search || /^\?offset=\d+$/u.test(url.search))),
    picture: match(url => url.pathname.startsWith(base + "/quotes/") &&
      /^[^/]+\/thumbnail$/u.test(url.pathname.slice((base + "/quotes/").length)) &&
      /^\?version=\d+$/u.test(url.search)),
  };
  if (!Object.hasOwn(variants, variant)) throw new Error("Unknown Z43 fixture: " + variant);
  return Object.entries(variants[variant]).map(([kind, handler]) => [routes[kind], handler]);
}

export const receiptOf = page => page.evaluate(async () => (await import("/next/app.js")).currentProject());

export async function ready(page) {
  await page.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 30_000 });
  await page.locator('#next-side-panel [data-z42-state]:not([data-z42-state="loading"])')
    .waitFor({ state: "attached", timeout: 30_000 });
}
