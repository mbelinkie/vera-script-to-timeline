import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { ProjectAuthError, type ProjectAuthorizationService } from "@vera/project-authorization";
import { effectiveSettings, type ProjectDocumentService } from "@vera/project-documents";
import { describe, expect, it, vi } from "vitest";
import { createCountdownAuthoringHandler, isCountdownBrowserRoute } from "../src/countdown-authoring.js";
import { CountdownStore, COUNTDOWN_CHUNK_BYTES } from "../src/countdown-store.js";
import { createAuthoringHandler } from "../src/authoring.js";
import { createAccountAuthoringHandler } from "../src/account-session.js";
import { accountFixture } from "./account-fixture.js";

describe("countdown authoring gateway", () => {
  it("accepts and retains a countdown across host restart with no configured storage root", async () => {
    const h = await accountFixture();
    try {
      const base = "/authoring/projects/" + h.projectId + "/countdown";
      const started = await h.request(base + "/uploads", "owner", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ folderName: "default-root", frameCount: 1 }),
      });
      expect(started.status).toBe(201);
      const { assetId } = await started.json() as { assetId: string };
      const upload = base + "/uploads/" + assetId;
      const png = PNG.sync.write(new PNG({ width: 16, height: 9 }));
      expect((await h.request(upload + "/frames/1", "owner", {
        method: "PUT", headers: { "content-type": "application/octet-stream", "x-vera-frame-name": "f1.png",
          "x-vera-frame-length": String(png.length), "x-vera-frame-offset": "0" },
        body: new Uint8Array(png),
      })).status).toBe(200);
      const finished = await h.request(upload + "/finish", "owner", { method: "POST" });
      expect(finished.status).toBe(200);
      expect(await finished.json()).toMatchObject({ assetId, frameCount: 1, folderName: "default-root" });
      await h.restart();
      const preview = await h.request(base + "/assets/" + assetId + "/frames/1", "viewer");
      expect(preview.status).toBe(200);
      expect(Buffer.from(await preview.arrayBuffer())).toEqual(png);
    } finally { await h.stop(); }
  }, 30_000);

  it("answers an over-limit frame with the size refusal and drops the upload", async () => {
    const root = mkdtempSync(join(tmpdir(), "countdown-limit-"));
    try {
      const projectId = randomUUID(), actorId = randomUUID();
      const auth = {
        authenticateRequest: () => Promise.resolve({ principalKind: "user", principalId: actorId }),
        authorizeRequest: () => Promise.resolve(),
        withAuthorizedMutation: (_id: string, _p: unknown, _action: string,
          operation: (db: unknown, actor: string) => Promise<Response>) => operation(null, actorId),
      };
      const route = createCountdownAuthoringHandler(auth as unknown as ProjectAuthorizationService,
        { authenticate: () => Promise.resolve({ issuer: "test", subject: "test" }) },
        {} as unknown as ProjectDocumentService, new CountdownStore(root, [], 10));
      const uploads = "http://127.0.0.1:3000/v1/projects/" + projectId + "/countdown/uploads";
      const started = await route(new Request(uploads, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ folderName: "frames", frameCount: 2 }) }));
      const { assetId } = await started!.json() as { assetId: string };
      const put = (ordinal: number, size: number) => route(new Request(uploads + "/" + assetId + "/frames/" + ordinal, {
        method: "PUT", body: new Uint8Array(size), headers: { "content-type": "application/octet-stream",
          "x-vera-frame-name": "f" + ordinal + ".png", "x-vera-frame-length": String(size), "x-vera-frame-offset": "0" } }));
      expect((await put(1, 5))?.status).toBe(200);
      const refused = await put(2, 6);
      expect(refused?.status).toBe(422);
      expect(await refused!.json()).toMatchObject({ error: "too_large" });
      expect((await put(2, 5))?.status).toBe(404);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("requires the current role on every operation, preserves the ordinary body boundary, and scopes previews", async () => {
    const root = mkdtempSync(join(tmpdir(), "countdown-route-"));
    try {
      const projectId = randomUUID(), actorId = randomUUID();
      const base = "/projects/" + projectId + "/countdown";
      const principal = { principalKind: "user" as const, principalId: actorId };
      let role = "producer";
      const auth = {
        authenticateRequest: vi.fn((request: Request) => {
          if (request.headers.get("authorization") !== "Bearer private") throw new ProjectAuthError("authentication_required", 401);
          return Promise.resolve(principal);
        }),
        authorizeRequest: vi.fn((id: string, _principal: unknown, action: string) => {
          if (id !== projectId || (action === "manage_settings" && role !== "producer")) throw new ProjectAuthError("action_not_allowed", 403);
          return Promise.resolve();
        }),
        withAuthorizedMutation: vi.fn(async (id: string, p: unknown, action: string, operation: (db: unknown, actor: string) => Promise<Response>) => {
          await auth.authorizeRequest(id, p, action);
          return operation(null, actorId);
        }),
      };
      const docs = { getSettings: vi.fn(() => Promise.resolve({ effective: effectiveSettings(null) })) };
      const route = createCountdownAuthoringHandler(auth as unknown as ProjectAuthorizationService,
        { authenticate: () => Promise.resolve({ issuer: "test", subject: "test" }) },
        docs as unknown as ProjectDocumentService, new CountdownStore(root));
      const origin = "http://127.0.0.1:3000";
      const gateway = createAuthoringHandler(origin, "Bearer private",
        async request => (await route(request)) ?? new Response(null, { status: 404 }));
      const browser = (path: string, method: string, extra: RequestInit = {}, proof?: string) => gateway.handle(new Request(origin + "/authoring" + path, {
        ...extra, method, headers: { "x-vera-authoring": "1", "sec-fetch-site": "same-origin", origin,
          ...(proof ? { "x-vera-session": proof } : {}), ...extra.headers },
      }));
      expect(isCountdownBrowserRoute(base + "/uploads", "POST")).toBe(true);
      expect(isCountdownBrowserRoute(base + "/uploads", "PATCH")).toBe(false);
      const enrolled = await browser("/session", "POST", { headers: { "x-vera-launch": gateway.launchCode } });
      expect(enrolled?.status).toBe(200);
      const { sessionProof } = await enrolled!.json() as { sessionProof: string };
      const begin = { headers: { "content-type": "application/json" }, body: JSON.stringify({ folderName: "frames", frameCount: 1 }) };
      expect((await browser(base + "/uploads", "POST", begin))?.status).toBe(401);
      expect((await browser(base + "/uploads", "POST", begin, sessionProof))?.status).toBe(201);
      const started = await browser(base + "/uploads", "POST", begin, sessionProof);
      const { assetId } = await started!.json() as { assetId: string };
      const upload = base + "/uploads/" + assetId;
      const png = PNG.sync.write(new PNG({ width: 16, height: 9 }));
      const chunk = { headers: { "content-type": "application/octet-stream", "x-vera-frame-name": "f1.png",
        "x-vera-frame-length": String(png.length), "x-vera-frame-offset": "0" }, body: new Uint8Array(png) };
      role = "editor";
      expect((await browser(upload + "/frames/1", "PUT", chunk, sessionProof))?.status).toBe(403);
      expect((await browser(upload + "/finish", "POST", {}, sessionProof))?.status).toBe(403);
      role = "producer";
      expect((await browser(upload + "/frames/1", "PUT", { ...chunk, body: new Uint8Array(COUNTDOWN_CHUNK_BYTES + 1) }, sessionProof))?.status).toBe(413);
      expect((await browser(upload + "/finish", "POST", {}, sessionProof))?.status).toBe(409);
      expect((await browser(upload + "/frames/1", "PUT", chunk, sessionProof))?.status).toBe(200);
      const done = await browser(upload + "/finish", "POST", {}, sessionProof);
      expect(done?.status).toBe(200);
      expect(await done!.json()).toMatchObject({ assetId, frameCount: 1 });
      role = "viewer";
      expect((await browser(upload + "/finish", "POST", {}, sessionProof))?.status).toBe(403);
      const path = base + "/assets/" + assetId + "/frames/1";
      const preview = await browser(path, "GET", {}, sessionProof);
      expect(preview?.headers.get("content-type")).toBe("image/png");
      expect(Buffer.from(await preview!.arrayBuffer())).toEqual(png);
      expect((await browser(path.replace(projectId, randomUUID()), "GET", {}, sessionProof))?.status).toBe(403);
      expect((await route(new Request(origin + "/v1" + path)))?.status).toBe(401);
      const csrfToken = "synthetic-csrf".padEnd(64, "x");
      const account = createAccountAuthoringHandler(origin, {
        identity: { authenticate: () => Promise.resolve({ issuer: "test", subject: "test" }) },
        sessions: {
          session: () => Promise.resolve({ sessionId: "synthetic", authorization: "Bearer private", csrfToken }),
          signIn: () => Promise.resolve(new Response(null, { status: 204 })),
          signOut: () => Promise.resolve(new Response(null, { status: 204 })),
        },
      }, auth as unknown as ProjectAuthorizationService,
      async request => (await route(request)) ?? new Response(null, { status: 404 }));
      const accountRequest = (routePath: string, method: string, extra: RequestInit = {}, csrf = csrfToken) =>
        account.handle(new Request(origin + "/authoring" + routePath, { ...extra, method,
          headers: { "x-vera-authoring": "1", "sec-fetch-site": "same-origin", origin,
            "x-vera-csrf": csrf, ...extra.headers } }));
      expect((await accountRequest(base + "/uploads", "POST", begin, "wrong"))?.status).toBe(403);
      expect((await accountRequest(base + "/uploads", "POST", begin))?.status).toBe(403);
      expect((await accountRequest(path, "GET"))?.status).toBe(200);
      role = "producer";
      const accountStarted = await accountRequest(base + "/uploads", "POST", begin);
      expect(accountStarted?.status).toBe(201);
      const accountId = (await accountStarted!.json() as { assetId: string }).assetId;
      expect((await accountRequest(base + "/uploads/" + accountId + "/frames/1", "PUT", chunk))?.status).toBe(200);
      expect((await accountRequest(base + "/uploads/" + accountId + "/finish", "POST"))?.status).toBe(200);

    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
