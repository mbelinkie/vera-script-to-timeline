import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { transitionUseSnapshotsV2 } from "@vera/contracts/authoring-v2-rows";
import { CROSS_DISSOLVE_MENU_ID as cross, EDGE_WIPE_MENU_ID as wipe } from "@vera/contracts/transition-menu-v2";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { AGENT_PROTOCOL_VERSION, ProjectResolveInventoryService } from "@vera/project-builds";
import type { DocumentView } from "@vera/project-documents";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { TransitionEvidenceConfig } from "../src/authoring.js";
import type { ResearchMediaConfig } from "../src/research-media-authoring.js";
import { accountFixture } from "./account-fixture.js";
import { prepareTransitionFixture, transitionEvidenceFixture, transitionTargetFixture } from "./transition-evidence-fixture.js";

vi.setConfig({ testTimeout: 90_000 });

const V = "21.2.0.6";
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

interface MenuEntry { id: string; availability: { available: boolean; reason?: string };
  choices: { availability: { available: boolean; reason?: string } }[]; recoveries: unknown[] }
interface Menu { transitionMenu: { inMenu: MenuEntry[]; outsideMenu: MenuEntry[] }; legacyTransitionDefault?: unknown }
interface Edit { ok: boolean; document: ScriptDocumentV2; diagnostics: { code: string; message: string }[] }
type Outcome = "passed" | "failed" | "untested";

/** The production host over HTTP with a real (in-process) database. Only the
 * prepared timing is a fixture. No Resolve is involved: the checks are invented. */
async function app(resolveTarget?: TransitionEvidenceConfig["resolveTarget"], menu?: string[], account = false) {
  const dir = await mkdtemp(join(tmpdir(), "vera-1317-menu-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const { document: seed } = JSON.parse(readFileSync(new URL(
    "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2 };
  const first = seed.activeDraft.blocks[0]!;
  if (first.type !== "narration" || !first.primaryVisualSequence) throw new Error("Expected a full-row picture");
  const second = structuredClone(first);
  second.id = randomUUID();
  second.orderKey = "b0";
  second.tokens = second.tokens.map(token => ({ ...token, id: randomUUID() }));
  second.primaryVisualSequence!.id = randomUUID();
  const slot = second.primaryVisualSequence!.slots[0]!;
  if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected clip");
  slot.id = randomUUID();
  slot.payload.payloadId = randomUUID();
  seed.activeDraft.blocks.push({ type: "section", id: randomUUID(), title: "Act two", orderKey: "a5", version: 1 }, second);
  if (menu) seed.scriptSettings = { transitionMenu: menu };
  prepareTransitionFixture(seed);

  const media: ResearchMediaConfig & TransitionEvidenceConfig = { projectId: seed.projectId, preparedInputs: dir,
    mediaRoot: dir, python: "unused", cwd: dir, ...(resolveTarget && { resolveTarget }) };
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, !account,
    undefined, undefined, { researchMedia: media }, seed);
  cleanups.push(() => h.stop());
  const headers = { "x-vera-authoring": "1", "sec-fetch-site": "same-origin", origin: h.origin, "content-type": "application/json" };
  const proof: Record<string, string> = {};
  if (account) {
    proof.cookie = h.cookies.editor!;
    proof["x-vera-csrf"] = h.sessions.get(h.cookies.editor!)!.csrfToken;
    const lease = await h.request(`/authoring/projects/${h.projectId}/write-session`, "editor", { method: "POST",
      headers: { "content-type": "application/json" }, body: "{}" });
    expect(lease.status, await lease.clone().text()).toBe(200);
    proof["x-vera-write-session"] = (await lease.json() as { writeSessionId: string }).writeSessionId;
  } else {
    const enrolled = await fetch(h.origin + "/authoring/session", { method: "POST", body: "{}",
      headers: { ...headers, "x-vera-launch": h.host.authoringLaunchCode! } });
    expect(enrolled.status).toBe(200);
    proof["x-vera-session"] = (await enrolled.json() as { sessionProof: string }).sessionProof;
  }
  const send = async (path: string, method: string, body?: unknown) => {
    const response = await fetch(h.origin + "/authoring" + path, { method,
      headers: { ...headers, ...proof }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    expect(response.status, await response.clone().text()).toBe(200);
    return await response.json() as unknown;
  };
  const route = `/projects/${h.projectId}/document`;
  const head = async () => await send(route, "GET") as DocumentView;
  const save = async (document: ScriptDocumentV2) => {
    const write = { document, expectedRevision: (await head()).revision, clientMutationId: randomUUID() };
    // A signed-in browser saves through its live-editing room, which isn't tested here.
    if (account) await h.documents.putDocument(h.projectId, h.actors.editor!, { ...write,
      writeSessionId: proof["x-vera-write-session"]! });
    else await send(route, "PUT", write);
    const saved = await head();
    await writeFile(join(dir, "compiler-dependencies.json"), JSON.stringify(transitionEvidenceFixture(saved.document, saved.revision)));
    return saved.document;
  };
  // Compiler inputs need a positive storage revision, so save once first.
  const document = await save({ ...(await head()).document, title: "Prepared" });
  const pair = { transitionId: randomUUID(), fromRowId: first.id, toRowId: second.id };
  const versions = { expectedFromVersion: first.version, expectedToVersion: second.version };

  const pairMac = async (label = "Edit bay Mac") => {
    const api = (path: string, who: string | undefined, body: unknown) => fetch(h.origin + "/v1" + path, { method: "POST",
      headers: { "content-type": "application/json", ...(who && { authorization: h.bearers[who]! }) }, body: JSON.stringify(body) });
    const offer = await api(`/projects/${h.projectId}/agent-pairing-offers`, "owner",
      { agentLabel: label, protocolVersion: AGENT_PROTOCOL_VERSION });
    expect(offer.status, await offer.clone().text()).toBe(201);
    const { offerToken } = await offer.json() as { offerToken: string };
    const paired = await api("/agent-pairing/consume", undefined, { projectId: h.projectId, offerToken,
      protocolVersion: AGENT_PROTOCOL_VERSION, capabilities: ["studio_readback_v1"] });
    expect(paired.status).toBe(201);
    const { agentToken } = await paired.json() as { agentToken: string };
    let minutesAgo = 60;
    const report = async (body: Record<string, unknown>) => {
      const response = await fetch(`${h.origin}/v1/agent/projects/${h.projectId}/resolve-inventory`, { method: "POST",
        headers: { authorization: `Bearer ${agentToken}`, "x-agent-credential-version": "1", "content-type": "application/json" },
        body: JSON.stringify({ schemaVersion: "vera-resolve-inventory/v1", checkId: randomUUID(), ...body }) });
      expect(response.status, await response.clone().text()).toBe(200);
    };
    return {
      check: async (outcome: Outcome, version = V) => {
        const at = new Date(Date.now() - minutesAgo-- * 60_000).toISOString();
        const list = (reason: string | null = null) => ({ status: reason ? "partial" : "complete", reason });
        await report({ checkedAt: at, outcome: "checked", resolve: { edition: "studio", version },
          lists: { builtin_transition: list("no_enumeration"), fusion_transition: list(), title_template: list(), render_preset: list() },
          items: [{ id: cross, kind: "builtin_transition", name: "Cross Dissolve", fingerprint: null, unsupported: null,
            test: outcome === "untested" ? null : { outcome, reason: outcome === "passed" ? null : "not_accepted",
              testedAt: at, resolveVersion: version, fingerprint: null } }] });
      },
      closed: async () => report({ checkedAt: new Date(Date.now() - minutesAgo-- * 60_000).toISOString(),
        outcome: "not_running", resolve: null, lists: null, items: null }),
    };
  };
  const readMenu = async (current = document) => await send("/projection", "POST",
    { document: current, includeTransitionMenu: true, transitionDivider: pair }) as Menu;
  const entry = (from: Menu, id = cross) =>
    [...from.transitionMenu.inMenu, ...from.transitionMenu.outsideMenu].find(item => item.id === id)!;
  const command = async (edit: Record<string, unknown>, current = document) => await send("/command", "POST",
    { document: current, expectedRowEditRevision: current.rowEditRevision ?? 0, command: edit }) as Edit;
  const add = { kind: "add_row_transition", ...pair, ...versions };
  return { h, document, pair, versions, add, save, pairMac, readMenu, entry, command };
}

const REFUSED = "Edit bay Mac: Resolve refused to apply it.";
const refusal = (document: ScriptDocumentV2, message: string) =>
  ({ ok: false, document, diagnostics: [{ code: "ROW_TRANSITION_UNAVAILABLE", message }] });

describe("a computer's Resolve check decides which transitions can be selected (#1317)", () => {
  it("offers and saves Cross Dissolve after it passed, and refuses both with the server's reason after it failed", async () => {
    const t = await app();
    // Nobody has paired, then checked: exactly as before this feature.
    const before = await t.readMenu();
    expect(before.legacyTransitionDefault).toBeDefined();
    expect((await t.command(t.add)).ok).toBe(true);
    const mac = await t.pairMac();
    await mac.closed();
    expect(await t.readMenu()).toEqual(before);
    expect((await t.command(t.add)).ok).toBe(true);

    await mac.check("failed");
    const failed = await t.readMenu();
    expect(failed.legacyTransitionDefault).toBeUndefined();
    expect(t.entry(failed).availability).toEqual({ available: false, reason: REFUSED });
    expect(await t.command(t.add)).toMatchObject(refusal(t.document, REFUSED));

    await mac.check("untested");
    expect(await t.command(t.add)).toMatchObject(refusal(t.document, "Edit bay Mac: Not tested on this computer yet."));

    await mac.check("passed");
    const passed = await t.readMenu();
    expect(passed.legacyTransitionDefault).toEqual(before.legacyTransitionDefault);
    expect(t.entry(passed)).toEqual(t.entry(before));
    const added = await t.command(t.add);
    expect(added.ok, JSON.stringify(added.diagnostics)).toBe(true);
    const saved = await t.save(added.document);
    expect(saved.rowTransitions).toMatchObject([{ id: t.pair.transitionId, effect: "Cross Dissolve", state: "active" }]);

    // A later failure keeps what is saved, but offers and accepts no new choice for it.
    expect(t.entry(await t.readMenu(saved)).recoveries.length).toBeGreaterThan(0);
    await mac.check("failed");
    expect(t.entry(await t.readMenu(saved)).recoveries).toEqual([]);
    const edit = { ...t.add, kind: "edit_row_transition", settings: { durationFrames: 6, alignment: "center" } };
    expect(await t.command(edit, saved)).toMatchObject(refusal(saved, REFUSED));
    expect((await t.command({ ...t.add, kind: "remove_row_transition" }, saved)).ok).toBe(true);
  });

  it("applies to explicit choices, menu changes and replacements on a qualified Build target", async () => {
    const t = await app(transitionTargetFixture, [cross]);
    const choice = { menuId: cross, settings: { durationFrames: 24, alignment: "center" } };
    const before = await t.readMenu();
    expect(t.entry(before).availability).toEqual({ available: true });
    const mac = await t.pairMac();
    await mac.check("failed");
    const failed = t.entry(await t.readMenu());
    for (const { availability } of [failed, ...failed.choices]) expect(availability).toEqual({ available: false, reason: REFUSED });
    expect(await t.command({ ...t.add, choice })).toMatchObject(refusal(t.document, REFUSED));

    await mac.check("passed");
    const passed = await t.readMenu();
    expect(t.entry(passed)).toEqual(t.entry(before));
    // This check didn't list Edge Wipe at all, so nothing says it works here.
    const untested = "Edit bay Mac: Not tested on this computer yet.";
    expect(t.entry(passed, wipe).availability).toEqual({ available: false, reason: untested });
    expect(await t.command({ kind: "set_transition_menu", expectedMenu: [cross], menu: [cross, wipe], removals: [] }))
      .toMatchObject(refusal(t.document, untested));
    const added = await t.command({ ...t.add, choice });
    expect(added.ok, JSON.stringify(added.diagnostics)).toBe(true);
    const saved = await t.save(added.document);
    // Taking a failed effect off the menu, or cutting its uses, is always allowed.
    await mac.check("failed");
    const removal = await t.command({ kind: "set_transition_menu", expectedMenu: [cross], menu: [], removals: [{ menuId: cross,
      expectedUses: transitionUseSnapshotsV2(saved, cross), actions: [{ kind: "cut", transitionId: t.pair.transitionId }] }] }, saved);
    expect(removal.ok, JSON.stringify(removal.diagnostics)).toBe(true);
  });

  it("needs every paired computer that has checked to accept it, because any of them can take the Build", async () => {
    const t = await app();
    const [edit, laptop] = [await t.pairMac(), await t.pairMac("Laptop")];
    await edit.check("passed");
    // The laptop has never completed a check, so it says nothing either way.
    expect((await t.command(t.add)).ok).toBe(true);
    await laptop.check("failed");
    const reason = "Laptop: Resolve refused to apply it.";
    expect(t.entry(await t.readMenu()).availability).toEqual({ available: false, reason });
    expect(await t.command(t.add)).toMatchObject(refusal(t.document, reason));
    await laptop.check("passed");
    expect((await t.command(t.add)).ok).toBe(true);
  });

  it("holds for a signed-in editor too", async () => {
    const t = await app(undefined, undefined, true);
    expect((await t.command(t.add)).ok).toBe(true);
    const mac = await t.pairMac();
    await mac.check("failed");
    expect(t.entry(await t.readMenu()).availability).toEqual({ available: false, reason: REFUSED });
    expect(await t.command(t.add)).toMatchObject(refusal(t.document, REFUSED));
    await mac.check("passed");
    expect((await t.command(t.add)).ok).toBe(true);
  });

  it("counts only checks of the Resolve that the host says will build", async () => {
    const t = await app(transitionTargetFixture, [cross]);
    const mac = await t.pairMac();
    await mac.check("passed", "21.1.1.10");
    expect(t.entry(await t.readMenu()).availability)
      .toEqual({ available: false, reason: `No paired computer has checked Resolve ${V} yet.` });
    await (await t.pairMac("Laptop")).check("passed");
    expect(t.entry(await t.readMenu()).availability).toEqual({ available: true });
  });

  it("refuses when the stored checks can't be read", async () => {
    const t = await app();
    const view = vi.spyOn(ProjectResolveInventoryService.prototype, "view").mockRejectedValue(new Error("database"));
    try {
      const reason = "VERA couldn't read which transitions passed their test. Try again.";
      expect(t.entry(await t.readMenu()).availability).toEqual({ available: false, reason });
      expect(await t.command(t.add)).toMatchObject(refusal(t.document, reason));
    } finally { view.mockRestore(); }
  });
});
