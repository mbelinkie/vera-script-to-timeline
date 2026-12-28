import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { AGENT_PROTOCOL_VERSION } from "@vera/project-builds";
import { chromium, type Page } from "playwright";
import { expect, it, vi } from "vitest";
import type { ResolveCheckPort, ResolveCheckReceipt } from "../src/resolve-check.js";
import { accountFixture } from "./account-fixture.js";

const sizes = [{ width: 1280, height: 800 }, { width: 1024, height: 768 }];
it.each(sizes)("checks Resolve from all three real settings rows without saving at $width x $height (#2431)", async size => {
  const permits = vi.fn<ResolveCheckPort["permits"]>(() => false);
  const check = vi.fn<ResolveCheckPort["check"]>();
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    false, undefined, undefined, { resolveCheck: { permits, check } });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let release: (() => void) | undefined;
  const pending = () => new Promise<void>(done => { release = done; });
  const result = (outcome: "checked" | "not_running"): ResolveCheckReceipt => ({
    projectId: h.projectId, computer: "synthetic-edit-bay", checkedAt: new Date().toISOString(),
    ...(outcome === "checked" ? { outcome, edition: "studio", version: "21.2.0.6" } : { outcome }),
  });
  try {
    permits.mockImplementation((id, p) => id === h.projectId && p.principalId === h.actors.editor!.principalId);
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "producer");
    // Seed a genuine paired inventory through its independent authenticated report route.
    const api = (path: string, body: unknown, authorization?: string, extra = {}) => fetch(h.origin + "/v1" + path, { method: "POST",
      headers: { "content-type": "application/json", ...(authorization && { authorization }), ...extra }, body: JSON.stringify(body) });
    const offer = await api("/projects/" + h.projectId + "/agent-pairing-offers",
      { agentLabel: "previous-mac", protocolVersion: AGENT_PROTOCOL_VERSION }, h.bearers.owner);
    expect(offer.status).toBe(201);
    const { offerToken } = await offer.json() as { offerToken: string };
    const paired = await api("/agent-pairing/consume", { projectId: h.projectId, offerToken,
      protocolVersion: AGENT_PROTOCOL_VERSION, capabilities: ["studio_readback_v1"] });
    expect(paired.status).toBe(201);
    const { agentToken } = await paired.json() as { agentToken: string };
    const list = { status: "complete", reason: null };
    const report = await api("/agent/projects/" + h.projectId + "/resolve-inventory", {
      schemaVersion: "vera-resolve-inventory/v1", checkId: randomUUID(), checkedAt: new Date(Date.now() - 86_400_000).toISOString(),
      outcome: "checked", resolve: { edition: "studio", version: "19.1.3.1" },
      lists: { builtin_transition: { status: "partial", reason: "no_enumeration" }, fusion_transition: list, title_template: list, render_preset: list }, items: [],
    }, "Bearer " + agentToken, { "x-agent-credential-version": "1" });
    expect(report.status, await report.clone().text()).toBe(200);
    browser = await chromium.launch({ headless: true, ...(process.platform === "darwin" ? { channel: "chrome" } : {}) });
    const open = async (who: string) => {
      const context = await browser!.newContext({ viewport: size, timezoneId: "UTC" });
      await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
      const page = await context.newPage();
      // Exercise the normal product entry, not the draft-only /next alias.
      await page.goto(h.origin + "/?project=" + h.projectId);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      expect(new URL(page.url()).pathname).toBe("/");
      await page.locator("[data-gear]").click();
      return page;
    };
    const go = async (page: Page, sub: string) => { await page.locator('[data-set-sub="' + sub + '"]').click(); };
    const row = (page: Page, sub: string) => page.locator('[data-set-body] [data-sub="' + sub + '"]');
    const button = (page: Page, sub: string) => row(page, sub).getByRole("button", { name: "Check Resolve again", exact: true });
    const line = (page: Page, sub: string) => row(page, sub).locator("[data-res-line]");
    const capture = async (page: Page, name: string) => {
      const dir = process.env.VERA_DESIGN_EVIDENCE_DIR;
      if (dir) { await mkdir(dir, { recursive: true }); await page.screenshot({ path: join(dir, `resolve-check-${size.width}x${size.height}-${name}.png`) }); }
    };
    const snapshot = async () => Promise.all(["stt_project_settings", "stt_settings_revisions", "stt_document_heads",
      "stt_document_revisions", "stt_build_submissions", "stt_build_requests", "stt_resolve_checks", "stt_resolve_computers", "stt_resolve_items"]
      .map(async table => (await h.db.query(`SELECT * FROM ${table}`)).rows));
    const page = await open("editor");
    const writes: string[] = [], errors: string[] = [];
    page.on("request", req => { if (["PATCH", "PUT", "DELETE"].includes(req.method()) ||
      (req.method() === "POST" && /\/(?:settings|document|build-requests)(?:\?|$)/u.test(req.url()))) writes.push(req.url()); });
    page.on("pageerror", err => errors.push(err.message));
    await go(page, "trlist");
    // Baseline must fail on the actual dead click, not on a candidate-only selector.
    check.mockImplementationOnce(async () => { await pending(); return result("checked"); });
    const before = await snapshot();
    await button(page, "trlist").click();
    await expect.poll(() => check.mock.calls.length).toBe(1);
    expect(await row(page, "trlist").locator("[data-ps-na]").filter({ hasText: "Check Resolve again" }).count()).toBe(0);
    expect(await line(page, "trlist").innerText()).toBe("Checking Resolve…");
    expect(await line(page, "tpl").innerText()).toBe("Checking Resolve…");
    expect(await row(page, "tpl").locator("[data-res-check]").getAttribute("aria-disabled")).toBe("true");
    await row(page, "tpl").locator("[data-res-check]").evaluate((el: HTMLElement) => el.click());
    await go(page, "presets");
    expect(await line(page, "presets").innerText()).toBe("Checking Resolve…");
    release!();
    await expect.poll(() => line(page, "presets").innerText()).toContain("synthetic-edit-bay · DaVinci Resolve Studio 21.2.0.6");
    await capture(page, "delivery-checked");
    await go(page, "trlist");
    expect(await line(page, "trlist").innerText()).toBe(await line(page, "tpl").innerText());
    expect(check).toHaveBeenCalledTimes(1);
    await capture(page, "video-checked");

    check.mockImplementationOnce(() => Promise.resolve(result("not_running")));
    await go(page, "tpl"); await button(page, "tpl").click();
    await expect.poll(() => line(page, "tpl").innerText()).toBe("DaVinci Resolve isn’t running on synthetic-edit-bay");
    expect(await line(page, "trlist").innerText()).toBe(await line(page, "tpl").innerText());
    await capture(page, "video-closed");
    await go(page, "presets");
    expect(await line(page, "presets").innerText()).toContain("isn’t running");
    await capture(page, "delivery-closed");
    check.mockRejectedValueOnce(new Error("unavailable"));
    await button(page, "presets").click();
    await expect.poll(() => line(page, "presets").innerText()).toContain("Could not make a fresh Resolve check");
    expect(await row(page, "presets").innerText()).toContain("Previous result: DaVinci Resolve isn’t running on synthetic-edit-bay");
    check.mockImplementationOnce(() => Promise.resolve(result("checked")));
    await button(page, "presets").click();
    await expect.poll(() => line(page, "presets").innerText()).toContain("DaVinci Resolve Studio");

    // A real role downgrade while the diagnostic is pending cannot publish its late receipt.
    check.mockImplementationOnce(async () => { await pending(); return result("not_running"); });
    await button(page, "presets").click();
    await expect.poll(() => check.mock.calls.length).toBe(5);
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "editor");
    await expect.poll(() => page.locator(".ps-role").innerText()).toBe("You: Editor");
    release!();
    await expect.poll(() => line(page, "presets").innerText()).toContain("DaVinci Resolve Studio");
    expect(await row(page, "presets").locator("[data-res-check]").count()).toBe(0);
    await go(page, "trlist");
    expect(await row(page, "trlist").locator("[data-res-check]").count()).toBe(0);
    expect(await row(page, "tpl").locator("[data-res-check]").count()).toBe(0);
    await capture(page, "video-readonly");
    const viewer = await open("viewer");
    await go(viewer, "presets");
    await expect.poll(() => line(viewer, "presets").innerText()).toContain("previous-mac · DaVinci Resolve Studio 19.1.3.1");
    expect(await row(viewer, "presets").locator("[data-res-check]").count()).toBe(0);
    expect(check).toHaveBeenCalledTimes(5);
    expect(await snapshot()).toEqual(before);
    expect(writes).toEqual([]); expect(errors).toEqual([]);
  } finally { release?.(); await browser?.close(); await h.stop(); }
}, 90_000);
