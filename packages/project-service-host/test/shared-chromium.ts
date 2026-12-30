import { chromium, type Browser, type BrowserContext } from "playwright";
import { afterAll } from "vitest";

export type ContextBrowser = Pick<Browser, "newContext" | "close">;

/** One lazy Chromium per file. Each caller owns and closes only its own contexts. */
export function shareChromium(): () => Promise<ContextBrowser> {
  let opening: Promise<Browser> | undefined;
  afterAll(async () => {
    const browser = await opening;
    await browser?.close();
  });

  return async () => {
    opening ??= chromium.launch().then(browser => {
      browser.once("disconnected", () => { opening = undefined; });
      return browser;
    }, error => {
      opening = undefined;
      throw error;
    });
    const browser = await opening;
    const contexts = new Set<BrowserContext>();
    return {
      async newContext(options) {
        const context = await browser.newContext(options);
        contexts.add(context);
        context.once("close", () => contexts.delete(context));
        return context;
      },
      async close() {
        await Promise.all([...contexts].map(context => context.close()));
      },
    };
  };
}
