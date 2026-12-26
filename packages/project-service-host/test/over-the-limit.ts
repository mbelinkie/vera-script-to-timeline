import type { Page } from "playwright";

/** What Research's front door answers a save over a person's usage limit (Research #890). */
export const overTheLimit = "You have made too many changes in a short time. This one was not saved. Try again in a minute.";
/** Refuse this page's next saves to `path` that way. `counts` picks among requests to one address. */
export const refuseOverTheLimit = (page: Page, path: string, counts: (body: { action?: string }) => boolean = () => true) =>
  page.route(path, async route => {
    const request = route.request();
    if (request.method() === "GET" || !counts((request.postDataJSON() ?? {}) as { action?: string })) return route.continue();
    await route.fulfill({ status: 429, contentType: "application/json", headers: { "Retry-After": "60" },
      body: JSON.stringify({ error: { code: "person_write_limit", message: overTheLimit, retryable: false } }) });
  });
