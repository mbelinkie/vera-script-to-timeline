import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { transitionUseSnapshotsV2 } from "@vera/contracts/authoring-v2-rows";
import { CROSS_DISSOLVE_MENU_ID as cross, EDGE_WIPE_MENU_ID as wipe, SWISH_MENU_ID as swish } from "@vera/contracts/transition-menu-v2";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { AGENT_PROTOCOL_VERSION, ProjectResolveInventoryService } from "@vera/project-builds";
import type { DocumentView } from "@vera/project-documents";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AuthoringResearchCatalog, TransitionEvidenceConfig } from "../src/authoring.js";
import type { ResearchMediaConfig } from "../src/research-media-authoring.js";
import { accountFixture } from "./account-fixture.js";
import { prepareTransitionFixture, transitionEvidenceFixture, transitionTargetFixture } from "./transition-evidence-fixture.js";

vi.setConfig({ testTimeout: 90_000 });

const V = "21.2.0.6";
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

interface Edit { ok: boolean; document: ScriptDocumentV2; diagnostics: { code: string; message: string }[] }
interface Inventory { computers: { name: string; items: { id: string; selectable: boolean; reason: { code: string } | null }[] }[] }
type Outcome = "passed" | "failed" | "untested";
const noResearch: AuthoringResearchCatalog = { projects: () => Promise.resolve([]),
  clips: () => Promise.reject(new Error("unused")), clip: () => Promise.reject(new Error("unused")) };

/** The production host over HTTP with a real (in-process) database. Only the
 * prepared timing is a fixture. No Resolve is involved: the checks are invented. */
async function app(resolveTarget?: TransitionEvidenceConfig["resolveTarget"], menu?: string[], account = false, onCamera?: 0 | 1) {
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
  if (onCamera !== undefined) {
    const root = [first, second][onCamera]!.primaryVisualSequence!.slots[0]!;
    if (root.kind === "content") root.payload = { kind: "on_camera", presenterChoiceId: null };
  }

  const media: ResearchMediaConfig & TransitionEvidenceConfig = { projectId: seed.projectId, preparedInputs: dir,
    mediaRoot: dir, python: "unused", cwd: dir, ...(resolveTarget && { resolveTarget }) };
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, !account,
    undefined, undefined, { researchMedia: media,
      // A signed-in host reads the prepared timing only when the account has Research.
      ...(account && { accountResearchCatalog: () => noResearch }) }, seed);
  cleanups.push(() => h.stop());
  // The local launch credential belongs to the fixture's editor. Give it the
  // Producer role when exercising legacy menu curation.
  if (menu) await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "producer");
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
    { document: current, includeTransitionMenu: true, transitionDivider: pair });
  const command = async (edit: Record<string, unknown>, current = document) => await send("/command", "POST",
    { document: current, expectedRowEditRevision: current.rowEditRevision ?? 0, command: edit }) as Edit;
  const add = { kind: "add_row_transition", ...pair, ...versions };
  const stored = async () => Object.fromEntries((await send(`/projects/${h.projectId}/resolve-inventory`, "GET") as Inventory)
    .computers.map(({ name, items }) => [name, items.find(({ id }) => id === cross)?.reason?.code ?? (items.length ? "selectable" : "none")]));
  /** The project's own list, saved by its Producer through the ordinary settings route. */
  const saveList = async (entries: { id: string; startingDurationFrames: number }[]) => {
    const path = `/projects/${h.projectId}/settings`;
    const read = async () => (await (account ? h.request("/authoring" + path).then(r => r.json()) : send(path, "GET"))) as { settingsRevision: number };
    // The local launch credential is the fixture's editor, who needs the Producer role here.
    if (!account) await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "producer");
    const body = { baseSettingsRevision: (await read()).settingsRevision, clientMutationId: randomUUID(), setting: "transitions",
      value: { entries, defaults: { presenterToBroll: null, brollToPresenter: null, brollToBroll: null } } };
    if (!account) { await send(path, "PATCH", body); return; }
    const saved = await h.request("/authoring" + path, "owner", { method: "PATCH",
      headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect(saved.status, await saved.clone().text()).toBe(200);
  };
  return { document, pair, add, save, head, pairMac, readMenu, command, stored, saveList };
}

describe("a stored Resolve check changes nothing about choosing or saving a transition (#1317)", () => {
  it.each([
    { host: "a local host", account: false, qualified: false },
    { host: "a local host that knows its Build computer", account: false, qualified: true },
    { host: "a signed-in host", account: true, qualified: false },
  ])("$host gives the same menu, answers and saved script whatever was stored", async ({ account, qualified }) => {
    const t = await app(qualified ? transitionTargetFixture : undefined, qualified ? [cross, wipe] : undefined, account);
    const settings = { durationFrames: 24, alignment: "center" };
    const add = qualified ? { ...t.add, choice: { menuId: cross, settings } } : t.add;
    const mac = await t.pairMac();
    // A second paired computer, so one that can't take the Build is covered too.
    const laptop = await t.pairMac("Laptop");
    const sameForEveryCheck = async <T>(observe: () => Promise<T>): Promise<T> => {
      const before = await observe();
      const states: [string, () => Promise<void>, string][] = [
        ["closed", mac.closed, "none"],
        ["untested", () => mac.check("untested"), "not_tested"],
        ["passed", () => mac.check("passed"), "selectable"],
        ["another version", () => mac.check("passed", "21.3.0.2"), "build_not_cleared"],
        ["second computer untested", () => laptop.check("untested"), "build_not_cleared"],
        ["failed", () => mac.check("failed"), "not_accepted"],
      ];
      const hadCheck = (await t.stored())["Edit bay Mac"] !== "none";
      for (const [name, change, stored] of states) {
        await change();
        // The check really was stored and can be read back. It just has no say here.
        if (name !== "closed" || !hadCheck) expect((await t.stored())["Edit bay Mac"], name).toBe(stored);
        expect(await observe(), name).toEqual(before);
      }
      const view = vi.spyOn(ProjectResolveInventoryService.prototype, "view").mockRejectedValue(new Error("database"));
      try { expect(await observe(), "unreadable").toEqual(before); } finally { view.mockRestore(); }
      return before;
    };
    const ok = (edit: Edit) => { expect(edit.ok, JSON.stringify(edit.diagnostics)).toBe(true); return edit.document; };

    // The first reading is with no check at all; the last leaves a failed one stored.
    const unsaved = await sameForEveryCheck(async () => ({ menu: await t.readMenu(), add: await t.command(add), script: await t.head() }));
    const saved = await t.save(ok(unsaved.add));
    expect(saved.rowTransitions).toMatchObject([{ id: t.pair.transitionId, effect: "Cross Dissolve", state: "active" }]);

    const change = (action: Record<string, unknown>) => ({ kind: "set_transition_menu", expectedMenu: [cross, wipe], menu: [wipe],
      removals: [{ menuId: cross, expectedUses: transitionUseSnapshotsV2(saved, cross),
        actions: [{ transitionId: t.pair.transitionId, ...action }] }] });
    const after = await sameForEveryCheck(async () => ({ menu: await t.readMenu(saved), script: await t.head(),
      edit: await t.command({ ...t.add, kind: "edit_row_transition", settings: { durationFrames: 6, alignment: "center" } }, saved),
      ...(qualified && {
        replace: await t.command(change({ kind: "replace", menuId: wipe, settings: { ...settings, angle: 180 } }), saved),
        cut: await t.command(change({ kind: "cut" }), saved),
      }) }));
    expect(after.script.document).toEqual(saved);
    // A known Studio 21.2 Build takes only its one Cross Dissolve length, so replace there and edit elsewhere.
    if (after.cut) ok(after.cut);
    const changed = await t.save(ok(after.replace ?? after.edit));
    expect(changed.rowTransitions).toMatchObject([{ state: "active",
      ...(qualified ? { effect: "Edge Wipe" } : { id: t.pair.transitionId, settings: { durationFrames: 6 } }) }]);
  });
});

describe("Transition intent on a host with no Resolve target (#2611)", () => {
  interface Choice { placement: string; settings: { durationFrames: number; alignment: string }; availability: { available: boolean; reason?: string } }
  interface Menu { transitionMenu: { inMenu: { id: string; choices: Choice[] }[] }; legacyTransitionDefault?: unknown }
  const adjacent = (menu: Menu, id = cross) => menu.transitionMenu.inMenu.find(entry => entry.id === id)!.choices
    .filter(({ placement }) => placement === "adjacent");

  it.each([{ host: "a local host", account: false }, { host: "a signed-in host", account: true }])(
    "$host still offers and saves it after the project saves its transition list", async ({ account }) => {
      const t = await app(undefined, undefined, account);
      // Before the list is saved, timing alone decides.
      expect(await t.readMenu()).toMatchObject({ legacyTransitionDefault: { durationFrames: 12, alignment: "center" } });
      expect((await t.command(t.add)).ok).toBe(true);

      await t.saveList([{ id: cross, startingDurationFrames: 16 }, { id: wipe, startingDurationFrames: 24 }]);
      const menu = await t.readMenu() as Menu;
      const settings = { durationFrames: 16, alignment: "center" };
      expect(adjacent(menu)[0]).toEqual({ placement: "adjacent", settings, availability: { available: true } });
      // Edge Wipe can be authored; the native route is checked at Build.
      expect(adjacent(menu, wipe).some(({ availability }) => availability.available)).toBe(true);
      const added = await t.command({ ...t.add, choice: { menuId: cross, settings } });
      expect(added.ok, JSON.stringify(added.diagnostics)).toBe(true);
      expect(added.document.rowTransitions).toEqual([{ id: t.pair.transitionId, fromRowId: t.pair.fromRowId, toRowId: t.pair.toRowId,
        effect: "Cross Dissolve", state: "active", settings }]);

      const refused = async (choice: unknown) => expect(await t.command({ ...t.add, choice })).toMatchObject({ ok: false, document: t.document });
      await refused({ menuId: cross, settings: { durationFrames: 2000, alignment: "center" } });
      await refused({ menuId: cross, settings: { durationFrames: 24, alignment: "center", angle: 180 } });
      expect((await t.command({ ...t.add, choice: { menuId: wipe, settings: { durationFrames: 24, alignment: "center", angle: 180 } } })).ok).toBe(true);
      await t.saveList([{ id: wipe, startingDurationFrames: 24 }]);
      await refused({ menuId: cross, settings });
    });

  it.each([
    { host: "a local host", account: false, rows: "two clips" },
    { host: "a signed-in host", account: true, rows: "two clips" },
    { host: "a local host", account: false, rows: "On Camera and a clip", onCamera: 0 as const },
    { host: "a signed-in host", account: true, rows: "a clip and On Camera", onCamera: 1 as const },
  ])("$host offers, saves, reloads and removes Swish between $rows (#2557)", async ({ account, onCamera }) => {
      const t = await app(undefined, undefined, account, onCamera);
      await t.saveList([{ id: cross, startingDurationFrames: 16 }, { id: swish, startingDurationFrames: 16 }]);
      const settings = { durationFrames: 16, alignment: "center" };
      const menu = await t.readMenu() as Menu;
      expect(adjacent(menu, swish)).toEqual([16, 6].map(durationFrames =>
        ({ placement: "adjacent", settings: { ...settings, durationFrames }, availability: { available: true } })));
      const choose = async (chosen: unknown) => await t.command({ ...t.add, choice: { menuId: swish, settings: chosen } });
      for (const bad of [{ ...settings, durationFrames: 24 }, { ...settings, alignment: "left" }]) {
        expect(await choose(bad)).toMatchObject({ ok: false, document: t.document });
      }
      const added = await choose(settings);
      expect(added.ok, JSON.stringify(added.diagnostics)).toBe(true);
      const saved = await t.save(added.document);
      expect(saved.rowTransitions).toEqual([{ id: t.pair.transitionId, fromRowId: t.pair.fromRowId, toRowId: t.pair.toRowId,
        effect: "Swish", state: "active", settings }]);
      const removed = await t.command({ ...t.add, kind: "remove_row_transition" }, saved);
      expect(removed.ok, JSON.stringify(removed.diagnostics)).toBe(true);
      expect(removed.document.rowTransitions).toBeUndefined();
    });
});
