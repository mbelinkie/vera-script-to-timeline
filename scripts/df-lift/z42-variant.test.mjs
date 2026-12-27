import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { quotePictureFixtures, QUOTE_VARIANTS, researchBearer } from "../seed-design-research.mjs";
import { quoteSeedProjectId, seedId, placeGazetteVariant } from "../seed-design-script.mjs";
import { ResearchStandin } from "../design-research-standin.mjs";
import { stateHook } from "./z42-quotes.measure-state.mjs";
import { savedUses, expectedQuoteStates } from "./99-z42-quotes.seed-check.mjs";
import { groupSeedPairs } from "./measure-seed.mjs";
import { resolveState } from "./measure-region.mjs";

const seed = JSON.parse(await readFile(new URL("../../design/fidelity/seed/harbor-lights.json", import.meta.url)));
const regions = JSON.parse(await readFile(new URL("../../design/fidelity/regions/z42.json", import.meta.url))).regions;
const id = name => seedId("variant-test", name);
const library = { projectId: id("research"), quotes: Object.fromEntries(seed.library.quotes.map(q =>
  [q.id, { id: id(q.id), version: 1, sourceId: id(q.art) }])) };

test("default seed IDs and content remain unchanged, variants are separate real fixture identities", () => {
  const before = JSON.stringify(seed);
  assert.equal(quoteSeedProjectId(seed.design.id, "run"), seedId("project", seed.design.id, "run"));
  assert.equal(new Set(QUOTE_VARIANTS.map(v => quoteSeedProjectId(seed.design.id, "run", v))).size, 3);
  assert.throws(() => quoteSeedProjectId(seed.design.id, "run", "bogus"), /Unknown/);
  assert.deepEqual([...quotePictureFixtures(seed)], [["src-hlg-0903", "quotes/q30art.png"], ["src-keeper", "footage/horizon.png"]]);
  assert.equal(JSON.stringify(seed), before);
});

test("retained source assets are project scoped, verified bytes, denied only in the unavailable fixture", async () => {
  const standin = new ResearchStandin();
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X8xkAAAAASUVORK5CYII=", "base64");
  const request = (method, bearer = researchBearer("alex")) => ({ method, headers: { authorization: "Bearer " + bearer } });
  const call = (method, path, body = {}, bearer) => standin.route(request(method, bearer), new URL(path, "http://127.0.0.1"), Buffer.from(JSON.stringify(body)));
  const create = async unavailable => {
    const { body: project } = await call("POST", "/api/projects", { name: "Fixture" });
    const base = "/api/projects/" + project.id;
    const { body: source } = await call("POST", base + "/sources", { kind: "web_page" });
    standin.keepQuotePicture(project.id, source.id, bytes, unavailable);
    return { base, source: source.id, path: base + "/library-reference-pictures/source/" + source.id };
  };
  const normal = await create(false), denied = await create(true);
  const manifest = await call("GET", normal.path);
  assert.equal(manifest.status, 200);
  assert.equal(manifest.body.assets.thumbnail.sha256, createHash("sha256").update(bytes).digest("hex"));
  assert.deepEqual((await call("GET", normal.path + "/thumbnail")).bytes, bytes);
  assert.equal((await call("GET", denied.path + "/thumbnail")).status, 403);
  assert.equal((await call("GET", normal.path + "/thumbnail")).status, 200);
  assert.equal((await call("GET", denied.base + "/library-reference-pictures/source/" + normal.source)).status, 404);
  await assert.rejects(call("GET", normal.path, {}, researchBearer("jun")), /Project not found/);
});

test("Gazette variant uses two actual versioned placements, each on the fresh saved gap", async () => {
  const calls = [], blocks = [{ id: id("row"), type: "narration" }];
  const writer = { document: { activeDraft: { blocks } }, gapAfter: afterRowId => ({ afterRowId, beforeRowId: null, sectionId: null }),
    async research(route, body) { calls.push({ route, body }); blocks.push({ id: id("placed" + calls.length), type: "narration" }); return { ok: true }; } };
  await placeGazetteVariant(writer, library);
  assert.deepEqual(calls.map(c => [c.route, c.body.researchProjectId, c.body.quoteId, c.body.quoteVersion, c.body.placement.destination.afterRowId]),
    [["research-quote-insert", library.projectId, library.quotes["Q-0031"].id, 1, id("row")],
      ["research-quote-insert", library.projectId, library.quotes["Q-0032"].id, 1, id("placed1")]]);
  await assert.rejects(placeGazetteVariant({ ...writer, research: async () => ({ ok: false }) }, library), /refused/);
});

test("state plans separate data fixtures, keep default and filter together, and refuse caret/select", () => {
  const pairs = regions.map(region => ({ region, viewport: "1280x800" }));
  const groups = groupSeedPairs(pairs, [stateHook]);
  assert.deepEqual([...groups].map(([v, entries]) => [v, entries.length]),
    [["default", 7], ["quote-gazette", 2], ["library-unavailable", 2]]);
  for (const region of regions) {
    const plan = resolveState(region, [stateHook]);
    if (/quote-(caret|select)$/.test(region.id)) assert.equal(plan, null);
    else assert.deepEqual(plan.query, {});
  }
});

test("measurement rejects wrong receipt, identity, media, use and filter rather than measuring a false state", async () => {
  const region = regions.find(r => r.id.endsWith("article-used.quote-gazette"));
  const report = { projectId: id("timeline"), research: library, quoteVariant: "quote-gazette" };
  const identities = expectedQuoteStates(report);
  const saved = { document: { projectId: report.projectId, activeDraft: { blocks: identities.filter(q => q.uses).map(q =>
    ({ type: "narration", id: id(q.id), tokens: [{ researchQuoteProvenance: { researchProjectId: library.projectId,
      researchQuoteId: q.id, useId: id(q.id) } }], overlayEvents: [] })) } } };
  const root = identities[0];
  assert.equal(savedUses(saved, { researchProjectId: library.projectId, itemId: root.id }), 1);
  assert.deepEqual(expectedQuoteStates({ ...report, quoteVariant: "default" }).map(q => q.uses), [0, 0, 0, 0]);
  const verify = ({ patch = {}, receipt = report, head = saved, filter = "true" } = {}) => stateHook.plan(region).verify({
    viewport: "1280x800", report: receipt, saved: head, page: { locator(selector) {
      const q = identities.find(q => selector === '[data-z42-card="' + q.id + '"]') ?? root;
      const attrs = { "data-z42-card": q.id, "data-z42-project": library.projectId, "data-z42-source": q.sourceId,
        "data-z42-version": String(q.version), "data-z42-use-count": String(q.uses), "data-z42-picture": q.picture,
        "data-df-variant": "1280x800", "aria-checked": filter, ...(q === root ? patch : {}) };
      return { count: async () => 1, waitFor: async () => {}, getAttribute: async key => attrs[key] };
    } } });
  await verify();
  for (const patch of [{ "data-z42-project": id("foreign") }, { "data-z42-version": "2" },
    { "data-z42-picture": "missing" }, { "data-z42-use-count": "0" }, { "data-df-variant": "1024x768" }]) {
    await assert.rejects(verify({ patch }));
  }
  await assert.rejects(verify({ receipt: { ...report, quoteVariant: "default" } }));
  await assert.rejects(verify({ head: { document: { ...saved.document, activeDraft: { blocks: [] } } } }));
  await assert.rejects(verify({ filter: "false" }));
});
