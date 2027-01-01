import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request as nodeRequest, Server } from "node:http";
import { createConnection } from "node:net";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MAX_PROJECT_API_BODY_BYTES, MAX_SCRIPT_SAVE_BODY_BYTES, createProjectApiHandler, type DocumentView } from "@vera/project-documents";

import { transitionUseSnapshotsV2 } from "@vera/contracts/authoring-v2";
import { CROSS_DISSOLVE_MENU_ID as cross, EDGE_WIPE_MENU_ID as wipe } from "@vera/contracts/transition-menu-v2";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { harness, longDocumentFor } from "../../project-documents/test/helpers.js";
import { PREVIEW_ROUTE, PreviewRefusal, type ScriptPreviewPort } from "../src/script-preview-http.js";
import { previewKey, type VerifiedPreviewSource } from "../src/script-preview-media.js";
import { createAuthoringHandler } from "../src/authoring.js";
import { prepareTransitionFixture, transitionEvidenceFixture, transitionTargetFixture } from "./transition-evidence-fixture.js";
import { HttpMaintenanceDrain, listenQaHttp, QaHttpRefusal } from "../src/http.js";
import { SharedAdmissionGate, type AdmissionIdentity } from "../src/shared-admission-fence.js";
import { unusedLoopbackPort } from "./loopback-port.js";

const closers: Array<() => Promise<void>> = [];

async function listener(handler: (request: Request) => Promise<Response>,
  canReadLargeBody?: (request: Request) => boolean | Promise<boolean>) {
  const port = await unusedLoopbackPort();
  const server = await listenQaHttp("127.0.0.1", port, handler, undefined, canReadLargeBody);
  closers.push(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); });
  return { port, server, base: `http://127.0.0.1:${port}` };
}

async function rawRequest(port: number, path: string, chunks: readonly Buffer[] = [],
  headers: Record<string, string> = {}, method = "POST") {
  return await new Promise<{ status: number; text: string; headers: Record<string, string | string[] | undefined> }>(
    (resolve, reject) => {
      const req = nodeRequest({ hostname: "127.0.0.1", port, path, method, headers }, (res) => {
        const result: Buffer[] = [];
        res.on("data", (part: Buffer) => { result.push(part); });
        res.on("end", () => { resolve({ status: res.statusCode ?? 0,
          text: Buffer.concat(result).toString("utf8"), headers: res.headers }); });
      });
      req.on("error", reject);
      if (chunks.length === 0 && headers["Content-Length"]) {
        req.setTimeout(10_000, () => req.destroy(new Error("HTTP refusal/response timed out")));
      }
      for (const part of chunks) req.write(part);
      req.end();
    },
  );
}
afterEach(async () => { for (const close of closers.splice(0)) await close(); });

it("reports a request timeout when a valid request arrives on an expired idle connection", async () => {
  const handler = vi.fn(() => Promise.resolve(new Response("ok")));
  const listen = Reflect.get(Server.prototype, "listen") as Server["listen"];
  // Node schedules its timeout scan when the server starts listening.
  const configure = vi.spyOn(Server.prototype, "listen").mockImplementation(function (this: Server, ...args: unknown[]) {
    Object.assign(this, { connectionsCheckingInterval: 20 });
    return Reflect.apply(listen, this, args) as Server;
  });
  const { port, server, base } = await listener(handler).finally(() => configure.mockRestore());
  const headersTimeout = server.headersTimeout;
  server.headersTimeout = 50;
  const socket = createConnection({ host: "127.0.0.1", port, allowHalfOpen: true });
  const signal = AbortSignal.timeout(3_000);
  signal.addEventListener("abort", () => socket.destroy(), { once: true });
  try {
    await once(socket, "connect", { signal });
    const errors: unknown[] = await once(server, "clientError", { signal });
    expect(errors[0]).toHaveProperty("code", "ERR_HTTP_REQUEST_TIMEOUT");
    socket.end(`GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
    let response = "";
    for await (const chunk of socket.setEncoding("ascii")) response += chunk;
    expect(response).toMatch(/^HTTP\/1\.1 408 Request Timeout\r\n/u);
    expect(handler).not.toHaveBeenCalled();
    server.headersTimeout = headersTimeout;
    expect(await (await fetch(base)).text()).toBe("ok");
  } finally {
    socket.destroy();
  }
});

it("still refuses malformed HTTP with a 400", async () => {
  const handler = vi.fn(() => Promise.resolve(new Response("ok")));
  const { port } = await listener(handler);
  const socket = createConnection({ host: "127.0.0.1", port });
  try {
    await once(socket, "connect");
    socket.write("INVALID / HTTP/1.1\r\n\r\n");
    let response = "";
    for await (const chunk of socket.setEncoding("ascii")) response += chunk;
    expect(response).toMatch(/^HTTP\/1\.1 400 Bad Request\r\n/u);
    expect(handler).not.toHaveBeenCalled();
  } finally {
    socket.destroy();
  }
});

describe("restricted Node HTTP to Web Request bridge: saved transitions", () => {
  let h: Awaited<ReturnType<typeof harness>>;
  // PGlite startup and migrations are fixture setup, not the HTTP behavior
  // being exercised. Keep the default five-second budget for the test itself.
  beforeEach(async () => { h = await harness(); }, 120_000);
  it("#617 admits only current saved transition commands over real HTTP and persists explicit menu replacement", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vera-617-transition-http-"));
    try {
      const { document } = JSON.parse(readFileSync(new URL(
        "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2 };
      const first = document.activeDraft.blocks[0]!;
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
      document.activeDraft.blocks.push({ type: "section", id: randomUUID(), title: "Act two", orderKey: "a5", version: 1 }, second);
      document.scriptSettings = { transitionMenu: [cross, wipe] };
      prepareTransitionFixture(document);
      const port = await unusedLoopbackPort();
      const base = `http://127.0.0.1:${port}`;
      const bearer = "Bearer synthetic-617";
      const projects = createProjectApiHandler({
        identity: { authenticate: request => {
          expect(request.headers.get("authorization")).toBe(bearer);
          return Promise.resolve({ issuer: "https://trusted.suite.test", subject: "owner" });
        } }, authorization: h.auth, documents: h.service,
      });
      const host = createAuthoringHandler(base, bearer, projects, undefined, false, undefined, undefined, undefined,
        { projectId: document.projectId, preparedInputs: dir, resolveTarget: transitionTargetFixture });
      const server = await listenQaHttp("127.0.0.1", port, async request => await host.handle(request) ?? new Response(null, { status: 404 }),
        undefined, host.canReadLargeBody);
      const close = async () => { await new Promise<void>(resolve => server.close(() => resolve())); };
      closers.push(close);
      const headers = { "x-vera-authoring": "1", "sec-fetch-site": "same-origin", origin: base, "content-type": "application/json" };
      const enrolled = await fetch(base + "/authoring/session", { method: "POST", headers: { ...headers, "x-vera-launch": host.launchCode }, body: "{}" });
      expect(enrolled.status).toBe(200);
      const { sessionProof } = await enrolled.json() as { sessionProof: string };
      const send = (path: string, method: string, body?: unknown) => fetch(base + "/authoring" + path, {
        method, headers: { ...headers, "x-vera-session": sessionProof }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const route = "/projects/" + document.projectId + "/document";
      const created = await send("/projects", "POST", { projectId: document.projectId, title: document.title, document, clientRequestId: randomUUID() });
      expect(created.status, await created.clone().text()).toBe(201);
      const read = async () => {
        const response = await send(route, "GET");
        expect(response.status).toBe(200);
        return await response.json() as DocumentView;
      };
      const command = async (head: DocumentView, edit: unknown) => {
        const response = await send("/command", "POST", { document: head.document, expectedRowEditRevision: head.document.rowEditRevision ?? 0, command: edit });
        expect(response.status, await response.clone().text()).toBe(200);
        return await response.json() as { ok: boolean; document: ScriptDocumentV2; diagnostics: unknown[] };
      };
      const save = async (head: DocumentView, candidate: ScriptDocumentV2) => {
        const response = await send(route, "PUT", { document: candidate, expectedRevision: head.revision, clientMutationId: randomUUID() });
        expect(response.status, await response.clone().text()).toBe(200);
        const next = await read();
        expect(next.revision).toBe(head.revision + 1);
        expect(next.document).toEqual(candidate);
        return next;
      };
      const initial = await read();
      expect(initial.revision).toBe(0);
      const evidencePath = join(dir, "compiler-dependencies.json");
      const pair = { transitionId: randomUUID(), fromRowId: first.id, toRowId: second.id,
        expectedFromVersion: first.version, expectedToVersion: second.version };
      const add = { kind: "add_row_transition", ...pair, choice: { menuId: cross, settings: { durationFrames: 24, alignment: "center" } } };
      // Creation is revision zero; frozen compiler inputs require a positive
      // storage revision. Prepare evidence only after a real document save.
      await writeFile(evidencePath, JSON.stringify(transitionEvidenceFixture(initial.document, initial.revision)));
      expect(await command(initial, add)).toMatchObject({ ok: false, document: initial.document,
        diagnostics: [{ code: "ROW_TRANSITION_UNAVAILABLE" }] });
      const original = await save(initial, { ...initial.document, title: "Prepared transition script" });
      expect(original.revision).toBe(1);
      await writeFile(evidencePath, JSON.stringify(transitionEvidenceFixture(original.document, original.revision)));
      const unsupported = await command(original, { ...add, choice: { ...add.choice, settings: { durationFrames: 12, alignment: "center" } } });
      expect(unsupported).toMatchObject({ ok: false, document: original.document, diagnostics: [{ code: "ROW_TRANSITION_UNAVAILABLE" }] });
      const added = await command(original, add);
      expect(added.ok, JSON.stringify(added.diagnostics)).toBe(true);
      expect(await read()).toEqual(original);
      const saved = await save(original, added.document);
      const opening = { kind: "add_row_transition", transitionId: randomUUID(), toRowId: first.id,
        expectedToVersion: first.version, choice: { menuId: cross, settings: { durationFrames: 24, alignment: "right" } } };
      const withOpening = await command(saved, opening);
      expect(withOpening.ok, JSON.stringify(withOpening.diagnostics)).toBe(true);
      expect(withOpening.document.rowTransitions?.at(-1)).toMatchObject({ id: opening.transitionId, toRowId: first.id, settings: opening.choice.settings });
      expect(withOpening.document.rowTransitions?.at(-1)).not.toHaveProperty("fromRowId");
      // Do not save the opening candidate: it must not participate in the replacement of the saved occurrence.
      const removal = { kind: "set_transition_menu", expectedMenu: [cross, wipe], menu: [wipe],
        removals: [{ menuId: cross, expectedUses: transitionUseSnapshotsV2(saved.document, cross),
          actions: [{ kind: "replace", transitionId: pair.transitionId, menuId: wipe, settings: { durationFrames: 24, alignment: "center", angle: 180 } }] }] };
      expect(await command(original, removal)).toMatchObject({ ok: false, document: original.document, diagnostics: [{ code: "ROW_TRANSITION_UNAVAILABLE" }] });
      const replaced = await command(saved, removal);
      expect(replaced.ok, JSON.stringify(replaced.diagnostics)).toBe(true);
      expect(await read()).toEqual(saved);
      const final = await save(saved, replaced.document);
      expect(final.document.scriptSettings?.transitionMenu).toEqual([wipe]);
      expect(final.document.rowTransitions).toEqual([{ id: pair.transitionId, fromRowId: first.id, toRowId: second.id,
        effect: "Edge Wipe", state: "active", settings: { durationFrames: 24, alignment: "center", angle: 180 } }]);
      expect(final.document.activeDraft).toEqual(original.document.activeDraft);
      expect(await command(saved, removal)).toMatchObject({ ok: false, document: saved.document });
      expect((await send(route, "PUT", { document: saved.document, expectedRevision: saved.revision, clientMutationId: randomUUID() })).status).toBe(409);
      expect(await read()).toEqual(final);
    } finally {
      for (const close of closers.splice(0)) await close();
      await h.db.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("long script saves over authenticated HTTP", () => {
  it("saves a real 300-row, 4500-word document above the default request ceiling", async () => {
    const h = await harness();
    try {
      const document = longDocumentFor(randomUUID());
      const initial = { ...document, activeDraft: { ...document.activeDraft, blocks: document.activeDraft.blocks.slice(0, 1) } };
      const port = await unusedLoopbackPort();
      const base = `http://127.0.0.1:${port}`;
      const bearer = "Bearer synthetic-1534";
      const projects = createProjectApiHandler({
        identity: { authenticate: request => {
          expect(request.headers.get("authorization")).toBe(bearer);
          return Promise.resolve({ issuer: "https://trusted.suite.test", subject: "owner" });
        } }, authorization: h.auth, documents: h.service,
      });
      const host = createAuthoringHandler(base, bearer, projects, undefined, false);
      const server = await listenQaHttp("127.0.0.1", port, async request => await host.handle(request) ?? new Response(null, { status: 404 }),
        undefined, host.canReadLargeBody);
      closers.push(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });
      const headers = { "x-vera-authoring": "1", "sec-fetch-site": "same-origin", origin: base, "content-type": "application/json" };
      const enrolled = await fetch(base + "/authoring/session", { method: "POST", headers: { ...headers, "x-vera-launch": host.launchCode }, body: "{}" });
      expect(enrolled.status).toBe(200);
      const { sessionProof } = await enrolled.json() as { sessionProof: string };
      const send = (path: string, method: string, payload?: string) => fetch(base + "/authoring" + path, {
        method, headers: { ...headers, "x-vera-session": sessionProof }, ...(payload === undefined ? {} : { body: payload }),
      });
      const created = await send("/projects", "POST", JSON.stringify({
        projectId: document.projectId, title: document.title, document: initial, clientRequestId: randomUUID(),
      }));
      expect(created.status, await created.clone().text()).toBe(201);
      const route = "/projects/" + document.projectId + "/document";
      const payload = JSON.stringify({ document, expectedRevision: 0, clientMutationId: randomUUID() });
      const bytes = Buffer.byteLength(payload);
      expect(document.activeDraft.blocks).toHaveLength(300);
      expect(document.activeDraft.blocks.reduce((count, row) => count + (row.type === "narration" ? row.tokens.length : 0), 0)).toBe(4500);
      expect(bytes).toBeGreaterThan(MAX_PROJECT_API_BODY_BYTES);
      expect(bytes).toBeLessThan(MAX_SCRIPT_SAVE_BODY_BYTES);
      const saved = await send(route, "PUT", payload);
      expect(saved.status, `long PUT (${bytes} bytes): ${await saved.clone().text()}`).toBe(200);
      const receipt = await saved.json() as { revision: number; digest: string };
      expect(receipt.revision).toBe(1);
      const read = await send(route, "GET");
      expect(read.status).toBe(200);
      const head = await read.json() as DocumentView;
      expect(head).toMatchObject({ revision: 1, digest: receipt.digest, document });
      const row = head.document.activeDraft.blocks[0];
      if (row?.type !== "narration") throw new Error("Expected narration fixture");
      const command = { kind: "edit_narration_text", rowId: row.id, startOffset: row.text.length,
        endOffset: row.text.length, insertedText: " edited", editId: randomUUID() };
      // Match z50-script-writer's ordinary narration command envelope.
      const commandPayload = JSON.stringify({ document: head.document, command });
      expect(Buffer.byteLength(commandPayload)).toBeGreaterThan(MAX_PROJECT_API_BODY_BYTES);
      const edited = await send("/command", "POST", commandPayload);
      expect(edited.status, await edited.clone().text()).toBe(200);
      const result = await edited.json() as { ok: boolean; document: ScriptDocumentV2; diagnostics: unknown[] };
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      expect(result.document.activeDraft.blocks[0]).toMatchObject({ id: row.id, text: row.text + " edited" });
      // The command is a candidate, not a persistent write.
      expect(await (await send(route, "GET")).json()).toEqual(head);
      const editPayload = JSON.stringify({ document: result.document, expectedRevision: head.revision, clientMutationId: randomUUID() });
      expect(Buffer.byteLength(editPayload)).toBeGreaterThan(MAX_PROJECT_API_BODY_BYTES);
      // Exercise a real chunked document save as well as the declared initial save.
      const editSave = await rawRequest(port, "/authoring" + route, [Buffer.from(editPayload)],
        { ...headers, "x-vera-session": sessionProof, "Transfer-Encoding": "chunked" }, "PUT");
      expect(editSave.status, editSave.text).toBe(200);
      const editReceipt = JSON.parse(editSave.text) as { revision: number; digest: string };
      expect(editReceipt.revision).toBe(2);
      const final = await send(route, "GET");
      expect(final.status).toBe(200);
      expect(await final.json()).toMatchObject({ revision: 2, digest: editReceipt.digest, document: result.document });
    } finally {
      for (const close of closers.splice(0)) await close();
      await h.db.close();
    }
  }, 120_000);
});

describe("restricted Node HTTP to Web Request bridge", () => {
  it("preserves raw method, path, body and response status/headers without trusting forwarded URL", async () => {
    const called = vi.fn((req: Request) => Promise.resolve(new Response("{\"ok\":true}", {
      status: 207, headers: { "x-service-result": "retained", "x-seen-method": req.method, "Cache-Control": "no-store" },
    })));
    const { port, base } = await listener(called);
    const result = await fetch(`${base}/v1/projects?probe=1`, {
      method: "POST", headers: { "content-type": "application/json",
        "x-forwarded-host": "evil.example", "x-test-suite-identity": "root" },
      body: JSON.stringify({ answer: 42 }),
    });
    expect(result.status).toBe(207);
    expect(result.headers.get("x-service-result")).toBe("retained");
    expect(result.headers.get("Cache-Control")).toBe("no-store");
    expect(result.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await result.json()).toEqual({ ok: true });
    const req = called.mock.calls[0]![0];
    expect(req.url).toBe(`http://127.0.0.1:${port}/v1/projects?probe=1`);
    expect(req.method).toBe("POST");
    expect(req.signal.aborted).toBe(false);
    expect(await req.text()).toBe('{"answer":42}');
    expect(req.headers.get("X-Forwarded-Host")).toBe("evil.example");
  });

  it("aborts an in-flight handler when its real HTTP client disconnects", async () => {
    let started!: (request: Request) => void;
    let release!: () => void;
    const received = new Promise<Request>(resolve => { started = resolve; });
    const finish = new Promise<void>(resolve => { release = resolve; });
    const cancelled = vi.fn();
    const handler = vi.fn(async (request: Request) => {
      started(request);
      await finish;
      return new Response(new ReadableStream({ cancel: cancelled }));
    });
    const { port } = await listener(handler);
    const client = nodeRequest({ hostname: "127.0.0.1", port, path: "/v1/projects", method: "POST" });
    client.on("error", () => undefined);
    client.end("{}");
    try {
      const request = await received;
      expect(request.signal.aborted).toBe(false);
      expect(await request.text()).toBe("{}");
      const aborted = vi.fn();
      request.signal.addEventListener("abort", aborted, { once: true });
      client.destroy();
      await vi.waitFor(() => {
        expect(request.signal.aborted).toBe(true);
        expect(aborted).toHaveBeenCalledTimes(1);
      });
      release();
      await vi.waitFor(() => expect(cancelled).toHaveBeenCalledTimes(1));
      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      release();
      client.destroy();
    }
  });

  it("does not abort a completed response when its connection closes", async () => {
    const handler = vi.fn<(request: Request) => Promise<Response>>(() => Promise.resolve(new Response("ok")));
    const { port } = await listener(handler);
    const result = await rawRequest(port, "/v1/projects", [], { Connection: "close" });
    expect(result.text).toBe("ok");
    // Wait for server shutdown, including completion of the connection lifecycle.
    for (const close of closers.splice(0)) await close();
    expect(handler.mock.calls[0]![0].signal.aborted).toBe(false);
  });

  it("refuses malformed request targets and forged Host before reaching the handler", async () => {
    const handler = vi.fn(() => Promise.resolve(new Response("ok")));
    const { port } = await listener(handler);
    for (const path of ["http://evil.test/v1/projects", "//evil.test/v1/projects",
      "/v1/%2fprojects", "/v1/../admin", "/v1/%2e%2e/admin"]) {
      const response = await rawRequest(port, path);
      expect(response.status).toBe(400);
    }
    const forged = await rawRequest(port, "/v1/projects", [], { Host: "attacker.test" });
    expect(forged.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });

  it("refuses large declared and streamed bodies before API access", async () => {
    const handler = vi.fn(() => Promise.resolve(new Response("ok")));
    const { port } = await listener(handler);
    const declared = await rawRequest(port, "/v1/projects", [], {
      "Content-Length": String(MAX_PROJECT_API_BODY_BYTES + 1),
    });
    expect(declared.status).toBe(413);
    const chunks = [Buffer.alloc(256 * 1024), Buffer.alloc(256 * 1024), Buffer.alloc(12)];
    const streamed = await rawRequest(port, "/v1/projects", chunks);
    expect(streamed.status).toBe(413);
    expect(streamed.text).toContain("request_too_large");
    expect(handler).not.toHaveBeenCalled();
  });

  const projectId = "12345678-1234-1234-1234-123456789abc";
  const documentPath = "/authoring/projects/" + projectId + "/document";
  it("keeps unauthenticated and cross-origin save bodies at the default ceiling before handler access", async () => {
    const port = await unusedLoopbackPort();
    const base = `http://127.0.0.1:${port}`;
    const host = createAuthoringHandler(base, "Bearer synthetic-1534-admission",
      () => Promise.resolve(new Response(null, { status: 404 })));
    const handler = vi.fn(async (request: Request) => await host.handle(request) ?? new Response(null, { status: 404 }));
    const server = await listenQaHttp("127.0.0.1", port, handler, undefined, host.canReadLargeBody);
    closers.push(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });
    const sameOrigin = { "x-vera-authoring": "1", "sec-fetch-site": "same-origin", origin: base, "content-type": "application/json" };
    const enrollment = await fetch(base + "/authoring/session", { method: "POST", headers: { ...sameOrigin, "x-vera-launch": host.launchCode }, body: "{}" });
    expect(enrollment.status).toBe(200);
    const { sessionProof } = await enrollment.json() as { sessionProof: string };
    handler.mockClear();
    const oversized = Buffer.alloc(MAX_PROJECT_API_BODY_BYTES + 1);
    for (const [method, path] of [
      ["POST", "/authoring/command"], ["POST", "/authoring/research-insert"], ["PUT", documentPath],
    ] as const) {
      for (const headers of [sameOrigin, { ...sameOrigin, "x-vera-session": "0".repeat(64) },
        { ...sameOrigin, "x-vera-session": sessionProof, origin: "http://127.0.0.1:1" }]) {
        expect(await rawRequest(port, path, [oversized], { ...headers, "Transfer-Encoding": "chunked" }, method))
          .toMatchObject({ status: 413, text: '{"error":"request_too_large"}' });
        expect(await rawRequest(port, path, [], { ...headers, "Content-Length": String(oversized.length) }, method))
          .toMatchObject({ status: 413, text: '{"error":"request_too_large"}' });
      }
    }
    expect(handler).not.toHaveBeenCalled();
    // Small requests still reach the original authorization boundary.
    expect((await rawRequest(port, "/authoring/command", [Buffer.from("{}")], sameOrigin)).status).toBe(401);
    expect(handler).toHaveBeenCalledOnce();
  }, 120_000);

  it.each([["POST", "/authoring/command"], ["POST", "/authoring/research-insert"], ["PUT", documentPath]])(
    "enforces the inclusive script document ceiling on %s %s before handler access", async (method, path) => {
      const handler = vi.fn(async (request: Request) =>
        Response.json({ bytes: (await request.arrayBuffer()).byteLength }));
      const { port } = await listener(handler, () => true);
      const max = MAX_SCRIPT_SAVE_BODY_BYTES;
      const declared = await rawRequest(port, path, [], { "Content-Length": String(max + 1) }, method);
      expect(declared).toMatchObject({ status: 413, text: '{"error":"request_too_large"}' });
      const chunk = Buffer.alloc(1024 * 1024);
      const chunks = [...Array<Buffer>(Math.floor(max / chunk.length)).fill(chunk), Buffer.alloc(max % chunk.length)];
      const streamed = await rawRequest(port, path, [...chunks, Buffer.alloc(1)], { "Transfer-Encoding": "chunked" }, method);
      expect(streamed).toMatchObject({ status: 413, text: '{"error":"request_too_large"}' });
      expect(handler).not.toHaveBeenCalled();
      for (const headers of [{ "Content-Length": String(max) }, { "Transfer-Encoding": "chunked" }] as Record<string, string>[]) {
        const boundary = await rawRequest(port, path, chunks, headers, method);
        expect(boundary.status).toBe(200);
        expect(JSON.parse(boundary.text)).toEqual({ bytes: max });
      }
      expect(handler).toHaveBeenCalledTimes(2);
    }, 120_000);

  it("bounds concurrent enlarged saves across routes without blocking ordinary small requests", async () => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const handler = vi.fn(async (request: Request) => {
      if (request.headers.get("x-test-hold")) await held;
      if (request.headers.get("x-test-fail")) throw new Error("synthetic handler failure");
      return Response.json({ bytes: (await request.arrayBuffer()).byteLength });
    });
    const { port } = await listener(handler, () => true);
    const payload = Buffer.alloc(MAX_PROJECT_API_BODY_BYTES + 1);
    const declared = { "Content-Length": String(payload.length) };
    const chunked = { "Transfer-Encoding": "chunked" };
    const active = [
      rawRequest(port, "/authoring/command", [payload], { ...declared, "x-test-hold": "1" }),
      rawRequest(port, documentPath, [payload], { ...chunked, "x-test-hold": "1" }, "PUT"),
    ];
    try {
      await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(2));
      for (const headers of [declared, chunked]) {
        expect(await rawRequest(port, "/authoring/command", [payload], headers))
          .toMatchObject({ status: 503, text: '{"error":"service_unavailable"}' });
        expect(await rawRequest(port, "/authoring/research-insert", [payload], headers))
          .toMatchObject({ status: 503, text: '{"error":"service_unavailable"}' });
      }
      expect(handler).toHaveBeenCalledTimes(2);
      expect((await rawRequest(port, "/authoring/command", [Buffer.from("{}")],
        { "Content-Length": "2" })).status).toBe(200);
      expect((await rawRequest(port, documentPath, [Buffer.from("{}")], chunked, "PUT")).status).toBe(200);
    } finally {
      release();
      await Promise.all(active);
    }
    expect((await rawRequest(port, "/authoring/command", [payload],
      { ...declared, "x-test-fail": "1" })).status).toBe(503);
    expect((await rawRequest(port, documentPath, [payload], declared, "PUT")).status).toBe(200);
    expect((await rawRequest(port, "/authoring/command", [payload], chunked)).status).toBe(200);
    expect((await rawRequest(port, "/authoring/research-insert", [payload], chunked)).status).toBe(200);
  }, 120_000);

  it("retains the default ceiling for all non-exact script save methods and targets", async () => {
    const handler = vi.fn(() => Promise.resolve(new Response("unexpected")));
    const { port } = await listener(handler, () => true);
    const oversized = Buffer.alloc(MAX_PROJECT_API_BODY_BYTES + 1);
    const cases = [
      ["POST", "/authoring/projects"], ["PUT", "/v1/projects/" + projectId + "/document"],
      ["POST", "/authoring/visual-command"], ["POST", "/authoring/projection"],
      ["PUT", "/authoring/projects/" + projectId + "/settings"],
      ["POST", "/authoring/command/"], ["POST", "/authoring/command?x=1"], ["POST", "/authoring/command?"],
      ["POST", "/authoring/command-extra"], ["POST", "/authoring/%63ommand"], ["POST", "/authoring/Command"],
      ["PUT", "/authoring/command"], ["POST", documentPath], ["PATCH", documentPath],
      ["PUT", "/authoring/research-insert"], ["POST", "/authoring/research-insert?x=1"],
      ["POST", "/authoring/research-insert/"], ["POST", "/authoring/research-insert-extra"],
      ["POST", "/authoring/research-still-insert"],
      ["PUT", documentPath + "/extras"], ["PUT", documentPath + "?x=1"], ["PUT", documentPath + "/"],
      ["PUT", "/authoring/projects/not-a-uuid/document"],
      ...["", "/analyses/", "/analyses?x=1", "/analyses/" + projectId, "/readings"].map((end) =>
        ["POST", "/v1/projects/" + projectId + "/presenter-recordings" + end]),
      ["PUT", "/v1/projects/" + projectId + "/presenter-recordings/analyses"],
      ["POST", "/authoring/projects/" + projectId + "/presenter-recordings/analyses"],
      ["POST", "/v1/projects/not-a-uuid/presenter-recordings/analyses"],
      ["PUT", "/authoring/projects/" + projectId.toUpperCase() + "/document"],
    ];
    for (const [method, path] of cases) {
      if (!method || !path) throw new Error("Expected method and path");
      const streamed = await rawRequest(port, path, [oversized], { "Transfer-Encoding": "chunked" }, method);
      expect(streamed, method + " " + path).toMatchObject({ status: 413, text: '{"error":"request_too_large"}' });
      const declared = await rawRequest(port, path, [], { "Content-Length": String(oversized.length) }, method);
      expect(declared, method + " " + path).toMatchObject({ status: 413, text: '{"error":"request_too_large"}' });
    }
    expect(handler).not.toHaveBeenCalled();
  }, 120_000);

  it("redacts unexpected handler failures and refuses unsafe listeners", async () => {
    const secret = "secret-db-credential-159";
    const { base } = await listener(() => Promise.reject(new Error(secret)));
    const response = await fetch(`${base}/v1/projects`);
    expect(response.status).toBe(503);
    expect(await response.text()).toBe('{"error":"service_unavailable"}');
    for (const [host, port] of [["0.0.0.0", await unusedLoopbackPort()],
      ["localhost", await unusedLoopbackPort()], ["127.0.0.1", 0]] as const) {
      let unexpected: Awaited<ReturnType<typeof listenQaHttp>> | undefined;
      try {
        unexpected = await listenQaHttp(host, port, () => Promise.resolve(new Response()));
        throw new Error("unsafe listener unexpectedly accepted");
      } catch (error) {
        expect(error).toBeInstanceOf(QaHttpRefusal);
      } finally {
        if (unexpected) {
          await new Promise<void>((resolve) => { unexpected!.close(() => resolve()); });
        }
      }
    }
  });
});

it("maintenance drain waits for work after client disconnect and refuses new requests", async () => {
  const port = await unusedLoopbackPort();
  const drain = new HttpMaintenanceDrain();
  let enter!: () => void;
  let finish!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const finishing = new Promise<void>(resolve => { finish = resolve; });
  const server = await listenQaHttp("127.0.0.1", port, async () => {
    enter();
    await finishing;
    return new Response("done");
  }, undefined, undefined, drain);
  const req = nodeRequest({ hostname: "127.0.0.1", port, path: "/", method: "POST" });
  req.on("error", () => undefined);
  req.end();
  try {
    await entered;
    req.destroy();
    drain.stopAccepting();
    let settled = false;
    const draining = drain.settled().then(() => { settled = true; });
    expect((await rawRequest(port, "/")).status).toBe(503);
    expect(settled).toBe(false);
    finish();
    await draining;
    expect(settled).toBe(true);
  } finally {
    finish();
    await drain.settled();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it("maintenance gate refuses new HTTP before local stop and holds the disconnected request lease", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "shared-http-listener-"));
  const gate = new SharedAdmissionGate(root);
  const identity: AdmissionIdentity = {
    deployment: randomUUID(),
    database: { systemIdentifier: "76543212345", databaseOid: "17890", databaseName: "synthetic" },
    epoch: 1,
  };
  let finish!: () => void;
  let enter!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const finishing = new Promise<void>(resolve => { finish = resolve; });
  const drain = new HttpMaintenanceDrain(() => gate.admit(identity, "authoring", "http"));
  let server: Awaited<ReturnType<typeof listenQaHttp>> | undefined;
  try {
    const initial = await gate.initializeClosed(identity, randomUUID());
    await gate.openVerified(initial, () => Promise.resolve("a".repeat(64)));
    const port = await unusedLoopbackPort();
    let calls = 0;
    server = await listenQaHttp("127.0.0.1", port, async () => {
      calls++;
      enter();
      await finishing;
      return new Response("done");
    }, undefined, undefined, drain);
    const req = nodeRequest({ hostname: "127.0.0.1", port, path: "/", method: "POST" });
    req.on("error", () => undefined);
    req.end();
    await entered;
    req.destroy();
    const closed = await gate.close(identity, randomUUID());
    expect(drain.isAccepting).toBe(true);
    expect((await rawRequest(port, "/")).status).toBe(503);
    expect(calls).toBe(1);
    await expect(gate.assertDrained(closed)).rejects.toThrow();
    drain.stopAccepting();
    finish();
    await drain.settled();
    await gate.assertDrained(closed);
  } finally {
    finish();
    drain.stopAccepting();
    await drain.settled();
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

describe("script preview native HTTP media", () => {
  it("enrolls only through the header gate and serves exact ranges to the bound session, rechecking every read", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vera-preview-http-"));
    const projectId = randomUUID(), payloadId = randomUUID(), path = join(dir, "original.png");
    const body = "0123456789";
    const artifact = { path, contentHash: "sha256:" + createHash("sha256").update(body).digest("hex"), sizeBytes: body.length };
    const source: VerifiedPreviewSource = { kind: "photo", original: artifact, proof: {}, mime: "image/png" };
    let allowed = true, stale = false, revokeOnLease = false;
    const release = vi.fn(() => Promise.resolve());
    const verify = vi.fn((basis: Parameters<ScriptPreviewPort["verify"]>[0]) => {
      if (!allowed) return Promise.reject(new PreviewRefusal(403, "preview_access_unavailable"));
      if (stale || basis.payloadId !== payloadId) return Promise.reject(new PreviewRefusal(409, "preview_document_changed"));
      return Promise.resolve(source);
    });
    const port: ScriptPreviewPort = { projectId, verify,
      lookup: () => Promise.resolve({ key: previewKey(source), artifacts: { "photo.webp": artifact } }),
      prepare: () => Promise.reject(new Error("Unexpected encoding")),
      lease: () => {
        if (revokeOnLease) allowed = false;
        return Promise.resolve({ artifact, release });
      },
    };
    const { base, port: httpPort } = await listener(async request => await host.handle(request) ?? new Response(null, { status: 404 }));
    const host = createAuthoringHandler(base, "Bearer preview-test", () => Promise.resolve(new Response(null, { status: 404 })),
      undefined, false, undefined, undefined, undefined, undefined, undefined, undefined, port);
    try {
      await writeFile(path, body);
      const headers = { "x-vera-authoring": "1", "sec-fetch-site": "same-origin", origin: base, "content-type": "application/json" };
      const enrollment = await fetch(base + "/authoring/session", { method: "POST", headers: { ...headers, "x-vera-launch": host.launchCode }, body: "{}" });
      expect(enrollment.status).toBe(200);
      const { sessionProof } = await enrollment.json() as { sessionProof: string };
      const command = { action: "prepare", timelineProjectId: projectId, payloadId, expectedRevision: 1,
        expectedDigest: "sha256:" + "a".repeat(64), expectedRowEditRevision: 0, distanceFrames: 0 };
      const post = (value: unknown, cookie?: string, proof = sessionProof) => fetch(base + PREVIEW_ROUTE, {
        method: "POST", headers: { ...headers, "x-vera-session": proof, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(value),
      });
      expect((await post(command, undefined, "bad")).status).toBe(401);
      expect((await post({ ...command, timelineProjectId: randomUUID() })).status).toBe(404);
      expect((await post({ ...command, path })).status).toBe(400);
      expect(verify).not.toHaveBeenCalled();
      const prepare = await post(command);
      expect(prepare.status).toBe(200);
      const setCookie = prepare.headers.get("set-cookie")!;
      expect(setCookie).toContain("HttpOnly; SameSite=Strict");
      expect(setCookie).toContain("Path=" + PREVIEW_ROUTE);
      const cookie = setCookie.split(";")[0]!;
      const handle = await prepare.json() as { handle: string; originalUrl: string };
      expect(JSON.stringify(handle)).not.toContain(dir);
      const mediaHeaders = { "sec-fetch-site": "same-origin", "sec-fetch-dest": "image", "sec-fetch-mode": "no-cors", cookie };
      const get = (range?: string, method = "GET", url = handle.originalUrl, h = mediaHeaders) =>
        rawRequest(httpPort, url, [], { ...h, ...(range ? { range } : {}) }, method);
      expect((await get(undefined, "GET", handle.originalUrl, { ...mediaHeaders, cookie: "" })).status).toBe(404);
      expect((await get(undefined, "GET", handle.originalUrl, { ...mediaHeaders, cookie: "vera-preview-session=" + "0".repeat(64) })).status).toBe(404);
      expect((await get(undefined, "GET", handle.originalUrl, { ...mediaHeaders, "sec-fetch-site": "cross-site" })).status).toBe(403);
      expect((await get(undefined, "GET", handle.originalUrl, { ...mediaHeaders, "sec-fetch-mode": "navigate" })).status).toBe(403);
      expect((await get(undefined, "GET", handle.originalUrl + "?path=x")).status).toBe(404);
      const full = await get();
      expect(full.status).toBe(200);
      expect(full.text).toBe(body);
      expect(full.headers["accept-ranges"]).toBe("bytes");
      expect(full.headers["content-length"]).toBe("10");
      expect(full.headers["cache-control"]).toBe("no-store");
      for (const [range, expected, contentRange] of [["bytes=2-4", "234", "bytes 2-4/10"],
        ["bytes=8-", "89", "bytes 8-9/10"], ["bytes=-3", "789", "bytes 7-9/10"]]) {
        const response = await get(range);
        expect(response.status).toBe(206);
        expect(response.text).toBe(expected);
        expect(response.headers["content-range"]).toBe(contentRange);
      }
      const head = await get("bytes=2-4", "HEAD");
      expect(head.status).toBe(206);
      expect(head.text).toBe("");
      expect(head.headers["content-length"]).toBe("3");
      const invalid = await get("bytes=10-");
      expect(invalid.status).toBe(416);
      expect(invalid.headers["content-range"]).toBe("bytes */10");
      expect(invalid.text).toBe("");
      let readyUrl = "";
      await vi.waitFor(async () => {
        const response = await post({ action: "describe", handle: handle.handle }, cookie);
        expect(response.status).toBe(200);
        const described = await response.json() as { status: string; photoUrl: string };
        expect(described.status).toBe("ready");
        readyUrl = described.photoUrl;
      });
      expect((await get("bytes=1-2", "GET", readyUrl)).text).toBe("12");
      allowed = false;
      expect((await get("bytes=1-2", "GET", readyUrl)).status).toBe(403);
      allowed = true; stale = true;
      expect((await get()).status).toBe(409);
      stale = false; revokeOnLease = true;
      expect((await get()).status).toBe(403);
      expect(release).toHaveBeenCalledTimes(8);
      allowed = true; revokeOnLease = false;
      await writeFile(path, "abcdefghij");
      expect((await get()).status).toBe(503);
      expect((await post({ action: "cancel", handle: handle.handle }, cookie)).status).toBe(200);
      expect((await get()).status).toBe(404);
      // The media cookie cannot authorize an ordinary authoring endpoint.
      const ordinary = await fetch(base + "/authoring/projects/" + projectId + "/document", { headers: { ...headers, cookie } });
      expect(ordinary.status).toBe(401);
    } finally {
      host.closePreview();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
