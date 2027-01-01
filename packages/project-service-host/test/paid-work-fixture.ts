import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { Browser, Page, Route } from "playwright";
import type { PaidEstimate, PaidRequest, PaidService } from "../browser/next/paid-requests.js";

// A stand-in for the shared catalog's paid-service routes (Research #334). No provider is ever
// called and nothing is spent. It follows the real routes' roles, versions, codes and receipts.
export type Who = "mira" | "alex" | "jonah" | "wren" | "dana";
type Role = "owner" | "administrator" | "editor" | "researcher" | "viewer";
const people: Record<Who, { name: string; role: Role }> = {
  mira: { name: "Mira Chen", role: "administrator" }, alex: { name: "Alex Rivera", role: "owner" },
  jonah: { name: "Jonah Lee", role: "editor" }, wren: { name: "Wren Okafor", role: "researcher" }, dana: { name: "Dana Ruiz", role: "viewer" },
};
export const origin = "http://localhost:4173";
export const now = new Date("2026-12-07T10:42:00.000Z");
const monthEnd = "2027-01-01T00:00:00.000Z";
const terms = { transcription: "Sends the source’s audio to the provider, which deletes it afterwards.", translation: "Sends the transcript’s text to the provider." };
const provider = (service: PaidService, version: number) => ({ id: "fixture-" + service, service,
  displayName: service === "transcription" ? "Amazon Transcribe" : "Amazon Translate",
  disclosure: { version, title: "What is sent", summary: terms[service], dataCategories: [], publishedAt: "2026-07-01T00:00:00.000Z" },
  pricing: service === "transcription" ? { currency: "USD", unit: "audio_seconds", amountMicros: 400, quantity: 1, effectiveAt: "2026-07-01T00:00:00.000Z" } :
    { currency: "USD", unit: "characters", amountMicros: 15, quantity: 1, effectiveAt: "2026-07-01T00:00:00.000Z" } });

export function paidCatalog() {
  const projectId = randomUUID();
  const ids = Object.fromEntries(Object.keys(people).map(who => [who, randomUUID()])) as Record<Who, string>;
  const producer = (who: Who) => ["owner", "administrator"].includes(people[who].role);
  const videos = [
    { id: randomUUID(), title: "Ferry crew interview, Fogo", durationMs: 2_292_000, sourceLanguage: "kea" },
    { id: randomUUID(), title: "Fogo fishing cooperative meeting", durationMs: 3_150_000, sourceLanguage: "kea" },
    { id: randomUUID(), title: "Harbor pilots radio log", sourceLanguage: "pt" },
  ].map((video, index) => ({ ...video, youtubeVideoId: "Fixture000" + index, canonicalUrl: "https://www.youtube.com/watch?v=Fixture000" + index }));
  const state = {
    policies: { transcription: "approval_required", translation: "approval_required" } as Record<PaidService, string>,
    providers: true, terms: 1, limit: 50_000_000 as number | null, limitVersion: 1,
    spent: { transcription: 11_620_000, translation: 0, narration: 380_000 },
    running: 1_100_000, rights: true, price: 1, requests: [] as PaidRequest[], started: [] as string[],
    // Synthetic dispatch/charge ledger: only admission of a new job adds a record.
    charges: [] as { batchId: string; sourceId: string; service: PaidService }[],
    /** "refuse": 503 before anything happens. "drop": it happens and the reply is lost. */
    fault: undefined as { path: RegExp; how: "refuse" | "drop" } | undefined,
  };
  const writes: { who: Who; path: string; body: Record<string, unknown> }[] = [];
  const keys = new Map<string, unknown>();
  const batches = new Map<string, { state: string; blocksStart?: boolean }>();
  const receipts = new Map<string, { id: string; batchId: string; catalogVideoId: string; service: PaidService; createdAt: string }>();
  function lookup(sourceId: string, service: PaidService) {
    const matching = [...receipts.values()].reverse().filter(item => item.catalogVideoId === sourceId && item.service === service);
    const blocks = (item: typeof matching[number]) => {
      const batch = batches.get(item.batchId)!;
      return batch.blocksStart ?? !["failed", "blocked", "canceled"].includes(batch.state);
    };
    const item = matching.find(blocks) ?? matching[0];
    if (!item) return { job: null, blocksStart: false };
    const { id, batchId, catalogVideoId, createdAt } = item;
    return { job: { id, batchId, catalogVideoId, createdAt, status: "ready", state: batches.get(batchId)!.state }, blocksStart: blocks(item) };
  }
  const held = () => state.running + state.requests.filter(({ state }) => state === "approved").reduce((sum, { maximumMicros }) => sum + maximumMicros, 0);
  const spent = () => state.spent.transcription + state.spent.translation + state.spent.narration;
  const left = () => state.limit === null ? null : state.limit - spent() - held();
  const forYou = (who: Who, service: PaidService) => {
    const { role } = people[who], policy = state.policies[service];
    if (role === "viewer") return "not_for_viewers";
    if (!state.providers) return "not_set_up";
    if (policy === "off" || policy === "approval_required") return policy;
    return producer(who) || role === "editor" && policy !== "producers" || policy === "everyone_except_viewers" ? "allowed" : "approval_required";
  };
  const estimate = (sourceId: unknown, service: PaidService): PaidEstimate => {
    const seconds = (videos.find(({ id }) => id === sourceId)?.durationMs ?? 0) / 1000;
    const { id, displayName, disclosure } = provider(service, state.terms);
    const characters = Math.ceil(seconds * 25);
    const amount = Math.round((service === "transcription" ? seconds * 400 : characters * 15) * state.price);
    const maximum = Math.ceil(amount * 1.02 / 100_000) * 100_000, room = left();
    return { provider: { id, displayName }, disclosureVersion: disclosure.version, currency: "USD",
      sent: !seconds ? null : service === "transcription" ? { kind: "audio", seconds } : { kind: "transcript_text", estimatedCharacters: characters },
      estimateMicros: seconds ? amount : null, maximumMicros: seconds ? maximum : null, fits: !!seconds && (room === null || maximum <= room) };
  };
  const refuse = (route: Route, status: number, code: string, extra = {}) => route.fulfill({ status, json: { error: { code, message: code, retryable: false, ...extra } } });
  const move = (request: PaidRequest, next: Partial<PaidRequest>) => Object.assign(request, next, { version: request.version + 1, updatedAt: now.toISOString() });
  function request(who: Who, service: PaidService, index: number, next: Partial<PaidRequest> = {}) {
    const shown = estimate(videos[index]!.id, service);
    const row: PaidRequest = { id: randomUUID(), projectId, source: { id: videos[index]!.id, title: videos[index]!.title }, service,
      provider: shown.provider, disclosureVersion: shown.disclosureVersion, targetLanguage: "en", fallback: "local", sent: shown.sent!, currency: "USD",
      estimateMicros: shown.estimateMicros!, maximumMicros: shown.maximumMicros!, requestedBy: { userId: ids[who], displayName: people[who].name },
      message: null, state: "pending", decidedBy: null, decidedAt: null, decisionMessage: null, expiresAt: null, batchId: null, version: 1,
      createdAt: "2026-12-07T10:31:00.000Z", updatedAt: "2026-12-07T10:31:00.000Z", ...next };
    state.requests.unshift(row);
    return row;
  }
  const decided = (who: Who) => ({ decidedBy: { userId: ids[who], displayName: people[who].name }, decidedAt: now.toISOString() });
  const approval = (who: Who = "mira") => ({ state: "approved" as const, ...decided(who), expiresAt: monthEnd });
  function begin(route: Route, sourceId: string, service: PaidService, status = 201) {
    const id = randomUUID();
    batches.set(id, { state: "queued" });
    receipts.set(id, { id: randomUUID(), batchId: id, catalogVideoId: sourceId, service, createdAt: now.toISOString() });
    state.started.push(id);
    state.charges.push({ batchId: id, sourceId, service });
    return { id, reply: () => route.fulfill({ status, json: { batch: { id }, items: [{ status: "ready", state: "queued" }] } }) };
  }

  async function answer(route: Route, who: Who) {
    const call = route.request(), path = new URL(call.url()).pathname.slice(("/api/projects/" + projectId).length), method = call.method();
    const lost = state.fault?.path.test(method + " " + path) ? state.fault : undefined;
    if (lost) state.fault = undefined;
    if (lost?.how === "refuse") return refuse(route, 503, "internal_error");
    const done = (json: unknown, status = 200) => lost ? route.abort() : route.fulfill({ status, json });
    if (path === "/members") return done(Object.entries(people).map(([name, { role, name: displayName }]) => ({ projectId, userId: ids[name as Who], role, displayName, version: 1 })));
    if (path === "/invitations") return done([]);
    if (path === "/rights-basis") return done(state.rights ? { projectId, state: "confirmed", version: 1, basis: "fair_use", exportsCovered: 0,
      confirmedBy: { userId: ids.alex, displayName: people.alex.name }, confirmedAt: "2026-08-12T09:00:00.000Z" } : { projectId, state: "not_confirmed", version: 0, exportsCovered: 0 });
    if (path === "/settings/source-captions") return done({ preferred: true, version: 1 });
    if (path === "/videos") return done(videos);
    if (method === "GET" && path === "/paid-service-jobs") {
      const query = new URL(call.url()).searchParams, sourceId = query.get("sourceId"), service = query.get("service");
      if (!videos.some(video => video.id === sourceId) || (service !== "transcription" && service !== "translation")) {
        return refuse(route, 404, "not_found");
      }
      return done(lookup(sourceId!, service));
    }
    const pending = state.requests.filter(({ state }) => state === "pending").length;
    const monthlyLimit = () => ({ limitMicros: state.limit, currency: "USD", version: state.limitVersion, canEdit: producer(who) });
    if (path === "/paid-services") {
      const amounts = (service: keyof typeof state.spent) => ({ spentMicros: state.spent[service], heldMicros: service === "transcription" ? held() : 0 });
      return done({ canEdit: producer(who), monthlyLimit: monthlyLimit(),
        services: [...(["transcription", "translation"] as const).map(service => ({ service, policy: state.policies[service], version: 1,
          provider: state.providers ? provider(service, state.terms) : null, forYou: forYou(who, service) })),
        { service: "narration", policy: "producers_and_editors", version: 0, provider: null, forYou: "allowed" }],
        ...(producer(who) && { pendingRequestCount: pending, spending: { spentMicros: spent(), heldMicros: held(), limitMicros: state.limit, remainingMicros: left(), warning: false,
          byService: { transcription: amounts("transcription"), translation: amounts("translation"), narration: amounts("narration") } } }) });
    }
    if (method === "GET" && path === "/paid-service-requests") {
      const mine = state.requests.filter(({ requestedBy }) => producer(who) || requestedBy.userId === ids[who]);
      return done({ requests: mine, ...(producer(who) && { pendingRequestCount: pending }) });
    }
    const batch = /^\/transcription-batches\/([\w-]+)$/u.exec(path)?.[1];
    if (batch) return batches.has(batch) ? done({ batch: { id: batch }, items: [{ status: "ready", ...batches.get(batch) }] }) : refuse(route, 404, "not_found");
    if (method === "PUT" && path === "/paid-service-limit") {
      if (!producer(who) || call.headers()["x-vera-csrf"] !== "synthetic-catalog-csrf") return refuse(route, 403, "forbidden");
      const body = call.postDataJSON() as { limitMicros: number | null; expectedVersion: number };
      if (body.expectedVersion !== state.limitVersion) return refuse(route, 409, "version_conflict");
      state.limit = body.limitMicros;
      state.limitVersion++;
      writes.push({ who, path, body });
      return done(monthlyLimit());
    }
    if (method !== "POST") return refuse(route, 404, "not_found");
    const body = call.postDataJSON() as Record<string, unknown>;
    if (call.headers()["x-vera-csrf"] !== "synthetic-catalog-csrf") return refuse(route, 403, "forbidden");
    if (path === "/paid-service-requests/estimate") return done(estimate(body.sourceId, body.service as PaidService));
    writes.push({ who, path, body });
    if (path === "/paid-service-requests") {
      const prior = keys.get(String(body.idempotencyKey));
      if (prior) return done(prior, 201);
      const service = body.service as PaidService, current = estimate(body.sourceId, service);
      if (!["allowed", "approval_required"].includes(forYou(who, service))) return refuse(route, 403, "paid_service_not_allowed");
      if (current.estimateMicros! > Number(body.estimateMicros)) return refuse(route, 409, "paid_estimate_changed");
      const row = request(who, service, videos.findIndex(({ id }) => id === body.sourceId), { message: (body.message as string | undefined) ?? null, createdAt: now.toISOString(), updatedAt: now.toISOString() });
      keys.set(String(body.idempotencyKey), row);
      return done(row, 201);
    }
    if (path === "/transcription-batches") {
      const prior = keys.get(String(body.submissionId)) as string | undefined;
      if (prior) return done({ batch: { id: prior }, items: [{ status: "ready", state: batches.get(prior)!.state }] }, 201);
      const service = body.translationConsent ? "translation" : "transcription";
      const sourceId = videos.find(({ canonicalUrl }) => canonicalUrl === (body.inputs as string[])[0])!.id;
      const current = estimate(sourceId, service);
      if (forYou(who, service) !== "allowed") return refuse(route, 403, "paid_service_not_allowed");
      if (!state.rights) return refuse(route, 409, "rights_basis_required");
      if (current.estimateMicros! > Number(body.acceptedEstimateMicros)) return refuse(route, 409, "paid_estimate_changed");
      if (lookup(sourceId, service).blocksStart) return refuse(route, 409, "paid_job_already_exists");
      const run = begin(route, sourceId, service);
      keys.set(String(body.submissionId), run.id);
      return lost ? route.abort() : run.reply();
    }
    const [, id, action] = /^\/paid-service-requests\/([\w-]+)\/(decision|withdraw|release|start)$/u.exec(path) ?? [];
    const row = state.requests.find(entry => entry.id === id);
    if (!row || !action || (action !== "decision" && row.requestedBy.userId !== ids[who])) return refuse(route, 404, "not_found");
    if (action === "decision" && !producer(who)) return refuse(route, 403, "forbidden");
    const wanted = action === "withdraw" || action === "decision" && body.action !== "revoke" ? "pending" : "approved";
    if (row.state !== wanted || row.version !== body.expectedVersion) return refuse(route, 409, "paid_request_not_open", { details: { state: row.state } });
    if (action === "start") {
      if (body.consentAccepted !== true || body.disclosureVersion !== row.disclosureVersion) return refuse(route, 409, "paid_estimate_changed");
      const current = estimate(row.source.id, row.service);
      if (current.estimateMicros! > row.maximumMicros) {
        move(row, { state: "estimate_rose" });
        return refuse(route, 409, "paid_estimate_rose", { details: { estimateMicros: current.estimateMicros, maximumMicros: row.maximumMicros } });
      }
      const run = begin(route, row.source.id, row.service);
      move(row, { state: "started", batchId: run.id });
      return lost ? route.abort() : run.reply();
    }
    if (body.action === "approve") {
      if (!state.rights) return refuse(route, 409, "rights_basis_required");
      const room = left();
      if (room !== null && row.maximumMicros > room) return refuse(route, 409, "monthly_limit_reached");
      return done(move(row, approval(who)));
    }
    return done(move(row, action !== "decision" ? { state: action === "withdraw" ? "withdrawn" : "released" } :
      { state: body.action === "revoke" ? "revoked" : "declined", ...decided(who), decisionMessage: (body.message as string | undefined) ?? null }));
  }

  /** The real panel under a bare gear, signed in as one person. */
  async function open(browser: Browser, who: Who, options: { viewport?: { width: number; height: number }; archived?: boolean; deviceScaleFactor?: number } = {}) {
    const page = await browser.newPage({ timezoneId: "UTC", viewport: options.viewport ?? { width: 1280, height: 800 },
      ...(options.deviceScaleFactor && { deviceScaleFactor: options.deviceScaleFactor }) });
    page.setDefaultTimeout(10_000);
    try {
      await page.clock.setFixedTime(now);
      await page.route(origin + "/**", route => route.fulfill({ status: 404, json: {} }));
      await page.route(origin + "/", route => route.fulfill({ contentType: "text/html", body: `
        <!doctype html><html lang="en"><link rel="stylesheet" href="/next/font.css"><link rel="stylesheet" href="/next/project-settings.css">
        <body style="margin:0;background:#0f1116"><div id="header" style="position:relative;width:max-content;margin:8px"><button data-gear aria-label="Project settings">Settings</button></div>
        <script type="module">
          import { createProjectSettings } from "/next/project-settings.js";
          import { attachSettingsGear } from "/next/project-settings-panel.js";
          window.settings = createProjectSettings(${JSON.stringify({ projectId, actorId: ids[who], role: producer(who) ? "producer" : people[who].role,
            sharedCatalog: true, signedIn: true, archived: options.archived === true })});
          attachSettingsGear(document.querySelector("#header"), window.settings, { title: "Harbor lights", actorId: ${JSON.stringify(ids[who])} });
        </script>` }));
      await page.route(url => url.origin === origin && (/^\/(?:member-controls|spellcheck-[\w-]+|plain-research-card)\.js$/u.test(url.pathname) || /^\/next\/[\w.-]+\.(?:js|css|woff2)$/u.test(url.pathname)),
        route => route.fulfill({ path: fileURLToPath(new URL("../browser" + new URL(route.request().url()).pathname, import.meta.url)) }));
      await page.route(url => url.origin === origin && /^\/contracts\/browser\/[\w-]+\.js$/u.test(url.pathname),
        route => route.fulfill({ path: fileURLToPath(new URL("../.." + new URL(route.request().url()).pathname, import.meta.url)) }));
      await page.route("**/api/session", route => route.fulfill({ json: { authenticated: true, user: { id: ids[who] }, csrfToken: "synthetic-catalog-csrf" } }));
      await page.route("**/api/projects", route => route.fulfill({ json: [{ id: projectId, name: "Harbor lights", version: 1, currentUserRole: people[who].role }] }));
      await page.route(url => url.pathname.startsWith("/api/projects/" + projectId + "/"), route => answer(route, who));
      await page.goto(origin);
      return page;
    } catch (error) { await page.context().close(); throw error; }
  }
  return { projectId, ids, videos, state, writes, batches, request, approval, open };
}

export async function openPaid(page: Page) {
  await page.locator("[data-gear]").click();
  await page.locator('[data-set-nav="paid"]').click();
}
