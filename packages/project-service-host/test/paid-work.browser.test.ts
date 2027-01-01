import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import { openPaid, paidCatalog } from "./paid-work-fixture.js";

// #1170 with Research #334: a paid job's estimate, a request for one, and a Producer's answer.
let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true, ...(process.platform === "darwin" ? { channel: "chrome" } : {}) });
});
afterAll(async () => { await browser?.close(); });

const requests = (page: Page) => page.locator('[data-sub="requests"]');
const approvals = (page: Page) => page.locator('[data-sub="approved"]');
const said = (page: Page) => page.locator("[data-paid-status]");
const job = (page: Page) => page.locator("[data-paid-job]");
const act = (page: Page, name: string) => job(page).locator(`[data-paid-act="${name}"]`);
const mode = async (page: Page, wanted: string) => { await job(page).locator(`[data-paid-mode="${wanted}"]`).waitFor(); };
async function choose(page: Page, title: string, service?: string) {
  await page.locator("[data-paid-source]:not(:disabled)").selectOption({ label: title });
  if (service) await page.locator("[data-paid-service]").selectOption(service);
}
async function using(page: Page, run: (page: Page) => Promise<void>) {
  try { await run(page); } finally { await page.context().close(); }
}

describe("asking for one paid job", () => {
  it("shows the estimate first, asks once, and starts only after a Producer approves", async () => {
    const fake = paidCatalog();
    await using(await fake.open(browser, "wren"), async page => {
      await openPaid(page);
      await expect.poll(() => page.locator('[data-sub="svc-asr"]').innerText()).toContain("For you: approval required.");
      await choose(page, "Ferry crew interview, Fogo");
      await mode(page, "ask");
      const text = await job(page).innerText();
      for (const part of ["Amazon Transcribe · about $1.44 per hour of audio · prices as of July 2026", "The audio track of this source (38:12)",
        "about $0.92", "Fits this project’s monthly limit"]) expect(text).toContain(part);
      expect(text).not.toMatch(/spent|\$50|\$36/u);
      expect(await job(page).getByRole("button", { name: /^Start/u }).count()).toBe(0);
      expect(fake.writes).toEqual([]);

      await act(page, "ask").click();
      const dialog = page.getByRole("dialog", { name: "Ask a Producer for online transcription" });
      expect(await dialog.innerText()).toContain("Up to $1.00, this job only.");
      await dialog.locator("textarea").fill("I need the harbor master’s quotes for row 14.");
      await page.keyboard.press("Escape");
      await expect.poll(() => dialog.count()).toBe(0);
      expect(await act(page, "ask").evaluate(node => node === document.activeElement)).toBe(true);
      await act(page, "ask").click();
      expect(await dialog.locator("textarea").inputValue()).toBe("I need the harbor master’s quotes for row 14.");

      // The request arrives but its answer is lost. Sending again can't ask twice.
      fake.state.fault = { path: /^POST \/paid-service-requests$/u, how: "drop" };
      await dialog.getByRole("button", { name: "Send request" }).click();
      await expect.poll(() => dialog.getByRole("alert").textContent()).toContain("can’t ask twice");
      await dialog.getByRole("button", { name: "Send request" }).click();
      await expect.poll(() => dialog.count()).toBe(0);
      await mode(page, "waiting");
      expect(fake.state.requests).toHaveLength(1);
      expect(fake.writes[0]!.body).toEqual(fake.writes[1]!.body);
      expect(fake.writes[0]!.body).toMatchObject({ service: "transcription", estimateMicros: 916_800, maximumMicros: 1_000_000, disclosureVersion: 1 });
      expect(await job(page).innerText()).toContain("Mira Chen or Alex Rivera can approve it");
      expect(await act(page, "withdraw").evaluate(node => node === document.activeElement)).toBe(true);
      // Nobody but a Producer sees requests, the count, or spending.
      expect(await page.locator('[data-sub="requests"], [data-gear-dot], [data-paid-spend]').count()).toBe(0);

      await using(await fake.open(browser, "mira"), async producer => {
        await expect.poll(() => producer.locator("[data-gear-dot]").textContent()).toBe("1");
        expect(await producer.locator("[data-gear]").getAttribute("aria-label")).toBe("Project settings, 1 request for paid services");
        await openPaid(producer);
        expect(await producer.getByRole("img", { name: "1 request waiting" }).textContent()).toBe("1");
        await expect.poll(() => requests(producer).innerText()).toContain("Wren Okafor · Researcher");
        expect(await requests(producer).innerText()).toContain("“I need the harbor master’s quotes for row 14.”");
        await requests(producer).getByRole("button", { name: /^Approve up to \$1\.00/u }).click();
        await expect.poll(() => said(producer).textContent()).toContain("Approved up to $1.00 for Wren’s online transcription of “Ferry crew interview, Fogo”. Wren starts it");
        expect(await said(producer).textContent()).toContain("until 31 Dec at 23:59");
        expect(await said(producer).evaluate(node => node === document.activeElement)).toBe(true);
        expect(await producer.locator("[data-gear-dot], [data-nav-badge], [data-sub=requests]").count()).toBe(0);
        await expect.poll(() => producer.locator("[data-paid-spend]").innerText()).toContain("$12.00 spent · $2.10 held · $35.90 available of $50");
        expect(await approvals(producer).innerText()).toContain("up to $1.00 reserved · expires 31 Dec at 23:59 if not started");
      });
      expect(fake.state.started).toEqual([]);

      await page.getByRole("button", { name: "Close", exact: true }).click();
      await openPaid(page);
      await mode(page, "approved");
      await expect.poll(() => job(page).innerText()).toContain("Sends the source’s audio to the provider, which deletes it afterwards. Choosing Start accepts this.");
      await job(page).getByRole("button", { name: "Start online transcription, about $0.92" }).click();
      await mode(page, "running");
      expect(await job(page).innerText()).toContain("Started 10:42 · Amazon Transcribe · about $0.92, held against this month’s limit");
      expect(fake.state.started).toHaveLength(1);
      expect(fake.writes.at(-1)!.body).toEqual({ expectedVersion: 2, estimateMicros: 916_800, disclosureVersion: 1, consentAccepted: true });
    });
  }, 40_000);

  it("withdraws a request, releases an approval, and shows a decline with its message", async () => {
    const fake = paidCatalog();
    const request = fake.request("jonah", "translation", 1);
    await using(await fake.open(browser, "jonah"), async page => {
      await openPaid(page);
      await choose(page, "Fogo fishing cooperative meeting", "translation");
      await mode(page, "waiting");
      await act(page, "withdraw").click();
      await mode(page, "ask");
      expect(await job(page).innerText()).toContain("You withdrew the request.");
      expect(request.state).toBe("withdrawn");

      Object.assign(request, { state: "declined", decisionMessage: "Read it together first?", decidedAt: request.updatedAt,
        decidedBy: { userId: fake.ids.mira, displayName: "Mira Chen" } });
      await page.evaluate(() => (window as unknown as { settings: { paidRequests: { refresh(): Promise<void> } } }).settings.paidRequests.refresh());
      await mode(page, "declined");
      expect(await job(page).innerText()).toContain("Mira Chen declined it at 10:42: “Read it together first?” Nothing was sent or charged.");

      Object.assign(request, fake.approval());
      await page.evaluate(() => (window as unknown as { settings: { paidRequests: { refresh(): Promise<void> } } }).settings.paidRequests.refresh());
      await mode(page, "approved");
      await act(page, "release").click();
      await mode(page, "released");
      expect(request.state).toBe("released");
      expect(await act(page, "ask").textContent()).toBe("Ask again…");
    });
  }, 30_000);

  it("shows the new Producer response after an eligible stopped job", async () => {
    const fake = paidCatalog();
    fake.request("wren", "transcription", 0, fake.approval());
    await using(await fake.open(browser, "wren"), async page => {
      await openPaid(page);
      await choose(page, "Ferry crew interview, Fogo");
      await mode(page, "approved");
      await expect.poll(() => job(page).innerText()).toContain("Choosing Start accepts this.");
      await act(page, "start").click();
      await mode(page, "running");
      const first = fake.state.started[0]!;
      fake.batches.set(first, { state: "canceled", blocksStart: false });
      await page.reload();
      await openPaid(page);
      await choose(page, "Ferry crew interview, Fogo");
      await mode(page, "stopped");
      await act(page, "ask").click();
      await page.getByRole("dialog", { name: "Ask again for online transcription" }).getByRole("button", { name: "Send request" }).click();
      await mode(page, "waiting");
      await using(await fake.open(browser, "mira"), async producer => {
        await openPaid(producer);
        await producer.getByRole("button", { name: "Decline Wren Okafor’s request" }).click();
        await requests(producer).locator("textarea").fill("Use the original instead.");
        await requests(producer).locator("[data-req-decline-go]").click();
        await expect.poll(() => said(producer).textContent()).toContain("Declined Wren’s request");
      });
      await page.evaluate(() => (window as unknown as { settings: { paidRequests: { refresh(): Promise<void> } } }).settings.paidRequests.refresh());
      await mode(page, "declined");
      expect(await job(page).innerText()).toContain("Use the original instead.");
      expect(await act(page, "start").count()).toBe(0);
      expect(await act(page, "ask").textContent()).toBe("Ask again…");
      await page.reload();
      await openPaid(page);
      await choose(page, "Ferry crew interview, Fogo");
      await mode(page, "declined");
      expect(await job(page).innerText()).toContain("Use the original instead.");
      expect(fake.state.started).toEqual([first]);
      expect(fake.state.charges).toHaveLength(1);

      // An existing blocking receipt still wins, even over this newer answer.
      fake.batches.set(first, { state: "failed", blocksStart: true });
      await page.reload();
      await openPaid(page);
      await choose(page, "Ferry crew interview, Fogo");
      await mode(page, "stopped");
      expect(await job(page).innerText()).toContain("Recover the existing paid work in Research");
      expect(await act(page, "start").count()).toBe(0);
      expect(fake.state.charges).toHaveLength(1);
    });
  }, 30_000);

  it("never starts a revoked approval, and asks again when the estimate rises", async () => {
    const fake = paidCatalog();
    const request = fake.request("wren", "transcription", 0, fake.approval());
    await using(await fake.open(browser, "wren"), async page => {
      await openPaid(page);
      await choose(page, "Ferry crew interview, Fogo");
      await mode(page, "approved");
      Object.assign(request, { state: "revoked", version: 2 });
      await act(page, "start").click();
      await mode(page, "revoked");
      expect(await job(page).getByRole("alert").textContent()).toContain("Someone else got to this request first");
      expect(await act(page, "start").count()).toBe(0);

      Object.assign(request, { ...fake.approval(), version: 3 });
      await page.evaluate(() => (window as unknown as { settings: { paidRequests: { refresh(): Promise<void> } } }).settings.paidRequests.refresh());
      await mode(page, "approved");
      fake.state.price = 1.4;
      await act(page, "start").click();
      await mode(page, "estimate_rose");
      expect(await job(page).getByRole("alert").textContent()).toContain("The estimate is now about $1.28, above the $1.00 asked for.");
      await act(page, "ask").click();
      expect(await page.getByRole("dialog", { name: "Ask again for online transcription" }).innerText()).toContain("Up to $1.40");
      expect(fake.state.started).toEqual([]);
    });
  }, 30_000);
});

describe("starting one paid job directly", () => {
  it("shows the estimate and the provider's terms before Start, and one lost answer never pays twice", async () => {
    const fake = paidCatalog();
    fake.state.policies.transcription = "producers_and_editors";
    await using(await fake.open(browser, "jonah"), async page => {
      await openPaid(page);
      await choose(page, "Ferry crew interview, Fogo");
      await mode(page, "can");
      expect(await act(page, "start").count()).toBe(0);
      await act(page, "online").click();
      await mode(page, "confirm");
      expect(await job(page).locator("[data-paid-facts]").evaluate(node => node === document.activeElement)).toBe(true);
      expect(await job(page).innerText()).toContain("Choosing Start accepts this.");
      expect(await act(page, "start").textContent()).toBe("Start · about $0.92");
      await act(page, "cancel").click();
      await mode(page, "can");
      expect(fake.writes).toEqual([]);

      await act(page, "online").click();
      fake.state.fault = { path: /^POST \/transcription-batches$/u, how: "drop" };
      await act(page, "start").click();
      await mode(page, "running");
      expect(await job(page).innerText()).toContain("Recovered the existing job");
      expect(fake.state.started).toHaveLength(1);
      expect(fake.state.charges).toHaveLength(1);
      expect(fake.writes).toHaveLength(1);
      expect(await act(page, "start").count()).toBe(0);
      expect(fake.writes[0]!.body).toMatchObject({ inputs: [fake.videos[0]!.canonicalUrl], acceptedEstimateMicros: 916_800, sourcePolicy: "force-generate",
        transcriptionConsent: { providerId: "fixture-transcription", service: "transcription", disclosureVersion: 1, consentAccepted: true } });

      fake.batches.set(fake.state.started[0]!, { state: "ready_for_review" });
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await openPaid(page);
      await mode(page, "done");

      // A failed publication can still have a successful paid operation: no new Start.
      fake.batches.set(fake.state.started[0]!, { state: "failed", blocksStart: true });
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await openPaid(page);
      await mode(page, "stopped");
      expect(await act(page, "again").count()).toBe(0);
      expect(await act(page, "start").count()).toBe(0);
      expect(await job(page).innerText()).toContain("Recover the existing paid work in Research");

      // An eligible terminal unpaid failure can be priced and started again, never by itself.
      fake.batches.set(fake.state.started[0]!, { state: "failed", blocksStart: false });
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await openPaid(page);
      await mode(page, "stopped");
      await act(page, "again").click();
      await mode(page, "can");
      expect(fake.state.started).toHaveLength(1);
      await act(page, "online").click();
      await mode(page, "confirm");
      await act(page, "start").click();
      await mode(page, "running");
      expect(fake.state.started).toHaveLength(2);
      expect(fake.state.charges).toHaveLength(2);
    });
  }, 30_000);

  it.each(["received", "dropped"] as const)("recovers the same paid job after a %s response, reload and newer other service", async outcome => {
    const fake = paidCatalog();
    Object.assign(fake.state.policies, { transcription: "producers_and_editors", translation: "producers_and_editors" });
    await using(await fake.open(browser, "jonah"), async page => {
      await openPaid(page);
      await choose(page, "Ferry crew interview, Fogo", "transcription");
      await mode(page, "can");
      await act(page, "online").click();
      await mode(page, "confirm");
      if (outcome === "dropped") {
        fake.state.fault = { path: /^POST \/transcription-batches$/u, how: "drop" };
        // Prevent even same-page recovery: the next lookup fails, then the page is reloaded.
        await page.route("**/paid-service-jobs?*", route => route.fulfill({ status: 503, json: { error: { code: "internal_error" } } }), { times: 1 });
      }
      await act(page, "start").click();
      await mode(page, outcome === "dropped" ? "lookup-error" : "running");
      expect(await act(page, "start").count()).toBe(0);
      const first = fake.state.started[0]!;
      expect(fake.state.charges).toEqual([{ batchId: first, sourceId: fake.videos[0]!.id, service: "transcription" }]);

      await page.reload();
      await openPaid(page);
      await choose(page, "Ferry crew interview, Fogo", "transcription");
      await mode(page, "running");
      expect(await job(page).innerText()).toContain("existing paid job");
      expect(await act(page, "start").count()).toBe(0);
      expect(fake.state.started).toEqual([first]);

      // A separate service is legitimately startable; its newer receipt must not hide the first.
      await choose(page, "Ferry crew interview, Fogo", "translation");
      await mode(page, "can");
      await act(page, "online").click();
      await mode(page, "confirm");
      await act(page, "start").click();
      await mode(page, "running");
      expect(fake.state.started).toHaveLength(2);
      const second = fake.state.started[1]!;
      expect(fake.state.charges).toEqual([
        { batchId: first, sourceId: fake.videos[0]!.id, service: "transcription" },
        { batchId: second, sourceId: fake.videos[0]!.id, service: "translation" },
      ]);

      await page.reload();
      await openPaid(page);
      await choose(page, "Ferry crew interview, Fogo", "transcription");
      await mode(page, "running");
      expect(await job(page).innerText()).toContain("Transcribing online");
      expect(await job(page).innerText()).toContain("existing paid job");
      expect(await act(page, "online").count()).toBe(0);
      expect(await act(page, "start").count()).toBe(0);
      expect(fake.state.started).toEqual([first, second]);
      expect(fake.state.charges.filter(charge => charge.service === "transcription")).toHaveLength(1);
      expect(fake.writes.filter(write => write.path === "/transcription-batches")).toHaveLength(2);

      await choose(page, "Ferry crew interview, Fogo", "translation");
      await mode(page, "running");
      expect(await job(page).innerText()).toContain("Translating online");
      expect(await act(page, "start").count()).toBe(0);
      await choose(page, "Fogo fishing cooperative meeting", "transcription");
      await mode(page, "can");
    });
  }, 30_000);

  it("fails closed on an unavailable or malformed lookup and rechecks after another tab starts", async () => {
    const fake = paidCatalog();
    fake.state.policies.transcription = "producers_and_editors";
    await using(await fake.open(browser, "jonah"), async page => {
      await openPaid(page);
      fake.state.fault = { path: /^GET \/paid-service-jobs$/u, how: "refuse" };
      await choose(page, "Ferry crew interview, Fogo");
      await mode(page, "lookup-error");
      expect(await act(page, "start").count()).toBe(0);
      expect(await act(page, "online").count()).toBe(0);
      await page.route("**/paid-service-jobs?*", route => route.fulfill({ json: { job: null, blocksStart: true } }), { times: 1 });
      await act(page, "lookup").click();
      await mode(page, "lookup-error");
      expect(await act(page, "start").count()).toBe(0);
      await act(page, "lookup").click();
      await mode(page, "can");
      await act(page, "online").click();
      await mode(page, "confirm");

      await using(await fake.open(browser, "jonah"), async other => {
        await openPaid(other);
        await choose(other, "Ferry crew interview, Fogo");
        await mode(other, "can");
        await act(other, "online").click();
        await mode(other, "confirm");
        await act(other, "start").click();
        await mode(other, "running");
      });
      // The original page had a stale negative lookup. Server guard rejects its new ID.
      await act(page, "start").click();
      await mode(page, "running");
      expect(await act(page, "start").count()).toBe(0);
      expect(fake.state.started).toHaveLength(1);
      expect(fake.state.charges).toHaveLength(1);
      expect(fake.writes.filter(write => write.path === "/transcription-batches")).toHaveLength(2);
    });
  }, 30_000);

  it("starts nothing without an estimate, over the limit, or before the rights basis", async () => {
    const fake = paidCatalog();
    Object.assign(fake.state.policies, { transcription: "producers_and_editors", translation: "off" });
    fake.state.limit = 13_500_000;
    await using(await fake.open(browser, "jonah"), async page => {
      await openPaid(page);
      await expect.poll(() => page.locator("[data-paid-service] option").allTextContents()).toEqual(["Online transcription"]);
      await choose(page, "Harbor pilots radio log");
      await mode(page, "unpriced");
      expect(await job(page).getByRole("button").allTextContents()).toEqual(["Try again"]);
      await choose(page, "Ferry crew interview, Fogo");
      await mode(page, "over");
      expect(await job(page).innerText()).toContain("More than this project has left under its monthly limit this month.");
      expect(await job(page).innerText()).not.toMatch(/spent|held/u);
      expect(await act(page, "start").count()).toBe(0);
      expect(await act(page, "ask").count()).toBe(1);
      fake.state.rights = false;
      await page.reload();
      await openPaid(page);
      await choose(page, "Ferry crew interview, Fogo");
      await mode(page, "rights");
      expect(await job(page).innerText()).toContain("Mira Chen or Alex Rivera (Producers) can confirm it");
      expect(await job(page).getByRole("button").count()).toBe(0);
      expect(fake.writes).toEqual([]);
    });
  }, 30_000);

  it.each(["raise", "remove"] as const)("reads a fresh estimate after Producers %s the monthly limit", async change => {
    const fake = paidCatalog();
    fake.state.policies.transcription = "producers";
    fake.state.limit = 13_500_000;
    await using(await fake.open(browser, "mira"), async page => {
      await openPaid(page);
      await choose(page, "Ferry crew interview, Fogo");
      await mode(page, "over");
      const freshEstimate = page.waitForResponse(response =>
        response.url().endsWith("/paid-service-requests/estimate") && response.request().method() === "POST" && response.ok());
      if (change === "raise") {
        await page.getByRole("textbox", { name: "Monthly limit in dollars" }).fill("50");
        await page.getByRole("button", { name: "Save limit" }).click();
      } else {
        await page.getByRole("radio", { name: "No limit" }).click();
      }
      expect(await (await freshEstimate).json()).toMatchObject({ fits: true });
      await mode(page, "can");
      await act(page, "online").click();
      await mode(page, "confirm");
      expect(await act(page, "start").isEnabled()).toBe(true);
      expect(fake.state.started).toEqual([]);
    });
  }, 30_000);

  it("offers no paid job to a Viewer, in an archived project, or where no provider is set up", async () => {
    const fake = paidCatalog();
    fake.request("wren", "transcription", 0);
    await using(await fake.open(browser, "dana"), async page => {
      await openPaid(page);
      await expect.poll(() => page.locator('[data-sub="svc-asr"]').innerText()).toContain("Viewers never use paid services.");
      expect(await page.locator('[data-sub="one-job"], [data-sub="requests"]').count()).toBe(0);
    });
    await using(await fake.open(browser, "mira", { archived: true }), async page => {
      await openPaid(page);
      await requests(page).waitFor();
      expect(await requests(page).getByRole("button").count()).toBe(0);
      expect(await page.locator('[data-sub="one-job"]').count()).toBe(0);
    });
    fake.state.providers = false;
    await using(await fake.open(browser, "jonah"), async page => {
      await openPaid(page);
      await expect.poll(() => page.locator('[data-sub="svc-mt"]').innerText()).toContain("No provider is set up for online translation on this VERA host");
      expect(await page.locator('[data-sub="one-job"]').count()).toBe(0);
    });
  }, 30_000);
});

describe("a Producer's answer", () => {
  it("declines with a message, keeps typed words while the list changes, and revokes an approval", async () => {
    const fake = paidCatalog();
    fake.request("jonah", "translation", 1, fake.approval());
    fake.request("jonah", "translation", 0);
    const request = fake.request("wren", "transcription", 0);
    await using(await fake.open(browser, "mira"), async page => {
      await openPaid(page);
      await expect.poll(() => requests(page).locator("[data-req]").count()).toBe(2);
      expect(await page.locator("[data-gear-dot]").textContent()).toBe("2");
      const decline = page.getByRole("button", { name: "Decline Wren Okafor’s request" }), message = requests(page).locator("textarea");
      await decline.click();
      await page.keyboard.press("Escape");
      expect(await message.count()).toBe(0);
      expect(await decline.evaluate(node => node === document.activeElement)).toBe(true);
      await decline.click();
      await message.fill("Can you read it together first?");
      fake.state.requests = fake.state.requests.filter(({ service, state }) => service === "transcription" || state !== "pending");
      await page.evaluate(() => (window as unknown as { settings: { paidRequests: { refresh(): Promise<void> } } }).settings.paidRequests.refresh());
      await expect.poll(() => requests(page).locator("[data-req]").count()).toBe(1);
      expect(await message.inputValue()).toBe("Can you read it together first?");
      expect(await message.evaluate(node => node === document.activeElement)).toBe(true);
      await requests(page).locator("[data-req-decline-go]").click();
      await expect.poll(() => said(page).textContent()).toBe("Declined Wren’s request for “Ferry crew interview, Fogo”. Your message goes with it. Nothing was charged.");
      expect(request).toMatchObject({ state: "declined", decisionMessage: "Can you read it together first?" });

      await approvals(page).getByRole("button", { name: /^Revoke Jonah’s approval/u }).click();
      await expect.poll(() => said(page).textContent()).toContain("Revoked Jonah’s approval");
      await expect.poll(() => page.locator("[data-paid-spend]").innerText()).toContain("$1.10 held");
      expect(await approvals(page).count()).toBe(0);
    });
  }, 30_000);

  it("can't approve what won't fit or before the rights basis, and reports another Producer's earlier answer", async () => {
    const fake = paidCatalog();
    const request = fake.request("wren", "transcription", 0);
    fake.state.limit = 14_000_000;
    await using(await fake.open(browser, "alex"), async page => {
      await openPaid(page);
      const approve = requests(page).locator("[data-req-approve]"), blocked = requests(page).locator("[data-req-block]");
      await expect.poll(() => blocked.textContent()).toContain("Up to $1.00 won’t fit: $0.90 is left this month");
      expect(await approve.isDisabled()).toBe(true);
      expect(await page.locator("[data-paid-close]").innerText()).toContain("93% of this month’s limit is spent or held");
      fake.state.limit = 50_000_000;
      fake.state.rights = false;
      await page.reload();
      await openPaid(page);
      await expect.poll(() => blocked.textContent()).toContain("Waits for the rights basis.");
      expect(await approve.isDisabled()).toBe(true);
      await page.locator("[data-paid-go-rights]").click();
      expect(await page.locator('[data-set-nav="general"]').getAttribute("aria-current")).toBe("true");
      fake.state.rights = true;
      await page.reload();
      await openPaid(page);
      await expect.poll(() => approve.isEnabled()).toBe(true);
      await page.route("**/paid-service-requests/" + request.id + "/decision", async route => {
        Object.assign(request, { ...fake.approval("mira"), version: 2 });
        await route.fallback();
      }, { times: 1 });
      await approve.click();
      await expect.poll(() => said(page).textContent()).toBe("Nothing was changed. Someone else got to this request first. What you see now is up to date.");
      expect(await approvals(page).innerText()).toContain("Approved by Mira Chen");
    });
  }, 30_000);
});
