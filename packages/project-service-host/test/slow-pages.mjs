// Throwaway (#2108): slows every page's CPU. Loaded with NODE_OPTIONS=--import.
import { appendFileSync } from "node:fs";
import { chromium } from "playwright";
const rate = Number(process.env.SLOW), launch = chromium.launch.bind(chromium);
chromium.launch = async (...args) => {
  const browser = await launch(...args), newContext = browser.newContext.bind(browser);
  browser.newContext = async (...options) => {
    const context = await newContext(...options), newPage = context.newPage.bind(context);
    context.newPage = async () => {
      const page = await newPage();
      await (await context.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate });
      appendFileSync(process.env.SLOW_LOG, "page\n");
      return page;
    };
    return context;
  };
  return browser;
};
