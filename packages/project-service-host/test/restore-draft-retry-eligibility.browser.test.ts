import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { expect, it } from "vitest";

it("#1193 The live connection only retries draft reads in the active eligible scope", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const source = readFileSync(new URL("../browser/live-authoring.js", import.meta.url), "utf8");
    await page.route("https://draft-retry.test/**", async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/live-authoring.js") await route.fulfill({ contentType: "text/javascript", body: source });
      else if (path === "/comment-model.js") await route.fulfill({ contentType: "text/javascript",
        body: readFileSync(new URL("../browser/comment-model.js", import.meta.url), "utf8") });
      else if (path === "/collaboration-client.js") await route.fulfill({ contentType: "text/javascript", body: `
        export function browserRestoreDraftStore() {}
        export const CLOSE_MEMBERSHIP_CHANGED = 4001;
        export class CollaborationClient {
          state = "offline";
          restoreDraftReadState = "failed";
          status = { materialization: "current" };
          hasUnsyncedChanges = false;
          lockedOut = false;
          roster = [];
          awareness = { getStates: () => new Map() };
          undoManager = { canUndo: () => false, canRedo: () => false };
          constructor() { window.client = this; }
          onChange() { return () => {}; }
          read() { return {}; }
          retryRestoreDraftLoad() { window.readRetries++; }
          retry() { window.writeRetries++; }
          destroy() {}
        }
        export async function connectBrowserCollaboration(client) {
          window.connections++;
          if (window.refuse) throw Object.assign(new Error("collaboration_unavailable"), { status: 503 });
          client.state = "synced";
          return { closed: new Promise(resolve => {
            window.endMembership = () => resolve({ code: CLOSE_MEMBERSHIP_CHANGED });
          }) };
        }
      ` });
      else await route.fulfill({ contentType: "text/html", body: "<html></html>" });
    });
    await page.goto("https://draft-retry.test/");
    const actual = await page.evaluate(`(async () => {
      const { openLiveAuthoring } = await import("/live-authoring.js");
      window.readRetries = window.writeRetries = window.connections = 0;
      Math.random = () => 0.9;
      const results = {};
      const create = async () => {
        const lifetime = new AbortController();
        const binding = await openLiveAuthoring({ projectId: "p", actorId: "a", role: "viewer" }, 1,
          { signal: lifetime.signal, onAccessEnded: () => {} });
        await Promise.resolve();
        return { binding, lifetime };
      };
      function probe(label, binding) {
        const before = window.readRetries, writes = window.writeRetries, connections = window.connections;
        const full = binding.read().canRetryRestoreDraftLoad, compact = binding.readState().canRetryRestoreDraftLoad;
        binding.retryRestoreDraftLoad();
        results[label] = [full, compact, window.readRetries - before, window.writeRetries - writes, window.connections - connections];
      }
      const { binding } = await create();
      try {
        probe("active viewer", binding);
        for (const [label, patch] of Object.entries({
          locked: { lockedOut: true },
          writeFailure: { failure: "service_unavailable" },
          unstorable: { status: { materialization: "unstorable" } },
          offlineUnsent: { state: "offline", hasUnsyncedChanges: true },
          loading: { restoreDraftReadState: "loading" },
          ready: { restoreDraftReadState: "ready" }
        })) {
          const previous = Object.fromEntries(Object.keys(patch).map(key => [key, window.client[key]]));
          Object.assign(window.client, patch);
          probe(label, binding);
          Object.assign(window.client, previous);
        }
        binding.pause();
        probe("paused", binding);
        binding.resume();
        probe("resumed", binding);
        window.endMembership();
        await Promise.resolve();
        if (!binding.readState().held) throw new Error("fixture did not end membership");
        probe("held", binding);
      } finally { binding.close(); }
      const fresh = await create();
      fresh.lifetime.abort();
      probe("aborted", fresh.binding);
      window.refuse = true;
      const refused = await create();
      try {
        if (refused.binding.read().state !== "sync failed") throw new Error("fixture did not refuse connection");
        probe("connectionRefused", refused.binding);
      } finally { refused.binding.close(); }
      return results;
    })()`);
    const allowed = [true, true, 1, 0, 0], denied = [false, false, 0, 0, 0];
    expect(actual).toEqual({
      "active viewer": allowed, locked: denied, writeFailure: denied, unstorable: denied,
      offlineUnsent: denied, loading: denied, ready: denied, paused: denied, resumed: allowed,
      held: denied, aborted: denied, connectionRefused: denied,
    });
  } finally { await browser.close(); }
}, 30_000);

it("#1193 Next live script does not forward draft recovery across access or save guards", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route("https://draft-retry.test/**", async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/live-authoring.js") await route.fulfill({ contentType: "text/javascript", body: `
        export async function openLiveAuthoring(_access, _generation, { onAccessEnded }) {
          const state = { ready: true, held: false, status: { materialization: "current",
            documentRevision: 1, documentDigest: "digest", liveSequence: 1 }, state: "synced",
            hasUnsyncedChanges: false, acknowledged: true, restoreDraftReadState: "failed",
            canRetryRestoreDraftLoad: true, lockRefusals: 0, refusedWords: [] };
          const listeners = new Set(), doc = window.fixtureDoc;
          window.fixtureBinding = { state, notify: () => listeners.forEach(fn => fn()),
            end: () => { state.held = true; onAccessEnded(false); } };
          return { readState: () => state, readDocument: () => doc,
            subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
            pause() {}, resume() {}, close() {}, readPresence() { return {}; }, setPresence() {},
            retryRestoreDraftLoad() { window.readRetries++; } };
        }
      ` });
      else if (path.endsWith(".js")) {
        const file = path.startsWith("/contracts/") ? "../.." + path : "../browser" + path;
        await route.fulfill({ contentType: "text/javascript", body: readFileSync(new URL(file, import.meta.url), "utf8") });
      }
      else await route.fulfill({ contentType: "text/html", body: "<html></html>" });
    });
    await page.goto("https://draft-retry.test/");
    const actual = await page.evaluate(`(async () => {
      const { openLiveScript } = await import("/next/live-script.js");
      window.readRetries = 0;
      window.fixtureDoc = { activeDraft: { blocks: [] } };
      const results = {};
      const access = { projectId: "p", role: "editor", membershipVersion: 1, admissionGeneration: 1 };
      const create = async () => {
        const project = { head: { document: window.fixtureDoc, revision: 1, digest: "digest" } };
        let port;
        await openLiveScript({ document, frame: document.body, access: { ...access }, project,
          headers: {}, get: async () => Response.json({}), params: new URLSearchParams(), mounted: () => project,
          opening: () => true, drawn: () => false, edits: { subscribe: () => () => {}, retain() {} },
          createWriter: ({ live }) => { port = live; return { refresh() {}, busy: () => false, read: () => ({}) }; } });
        return port;
      };
      function probe(label, port) {
        const before = window.readRetries, state = port.state();
        port.retryRestoreDraftLoad();
        results[label] = [state.draftReadRetry, window.readRetries - before, state.save];
      }
      const port = await create();
      try {
        probe("active", port);
        for (const [label, patch] of Object.entries({
          unsent: { hasUnsyncedChanges: true, state: "offline" },
          writeFailure: { failure: "service_unavailable" },
          unstorable: { status: { materialization: "unstorable" } },
          noEligibility: { canRetryRestoreDraftLoad: false },
          held: { held: true },
        })) {
          const state = window.fixtureBinding.state;
          const previous = Object.fromEntries(Object.keys(patch).map(key => [key, state[key]]));
          Object.assign(state, patch);
          probe(label, port);
          Object.assign(state, previous);
        }
        await port.openPresence(access, 1, { signal: new AbortController().signal, onAccessEnded() {} });
        window.fixtureBinding.end();
        probe("heldWhileRenewing", port);
        await port.openPresence({ ...access, role: "viewer", membershipVersion: 2 }, 2,
          { signal: new AbortController().signal, onAccessEnded() {} });
        probe("demoted", port);
      } finally { port.close(); }
      const fresh = await create();
      try {
        Object.assign(window.fixtureBinding.state, { ready: false, lockRefusals: 1,
          refusedWords: [{ rowId: "row", text: "kept" }] });
        window.fixtureBinding.notify();
        probe("unproven", fresh);
      } finally { fresh.close(); }
      const ended = await create();
      try {
        ended.openPresence.denied();
        probe("ended", ended);
      } finally { ended.close(); }
      const aborted = await create();
      aborted.close();
      probe("aborted", aborted);
      return results;
    })()`);
    const denied = [false, 0, "saved"], failed = [false, 0, "failed"];
    expect(actual).toEqual({ active: [true, 1, "saved"], unsent: failed, writeFailure: failed,
      unstorable: failed, noEligibility: denied, held: denied, heldWhileRenewing: denied,
      demoted: denied, unproven: failed, ended: denied, aborted: denied });
  } finally { await browser.close(); }
}, 30_000);
