import { spawn, type ChildProcess } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, request as nodeRequest } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { ProjectAuthorizationService } from "@vera/project-authorization";
import { ProjectDocumentService, type DocumentView } from "@vera/project-documents";
import { createResearchClipOccurrenceV2, snapshotResearchCandidateV2 } from "@vera/contracts/authoring-v2";
import { researchCandidate, researchOccurrence } from "../../contracts/test/issue-367-fixture.js";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { PreviewPlanV2 } from "@vera/contracts/preview-plan-v2";
import { PREVIEW_ROUTE } from "../src/script-preview-http.js";
import { FRONT_DOOR_HEADER, signHandover } from "../src/front-door.js";
import { createSharedCatalogPgPool } from "../src/pg-pool.js";
import { RESEARCH_CREDENTIAL_PATH } from "../src/shared-research.js";
import { makeResearchBindingProofMedia, writeReplacementWorker } from "./research-binding-proof-media.js";
import { protectedCheckoutRoots } from "../src/serve.js";
import { builtRelease, nodeProblem, prepareSharedStart } from "../src/serve-shared.js";
import { createPageAuthoringPort } from "../src/page-authoring.js";
import { SharedAdmissionGate, type AdmissionIdentity } from "../src/shared-admission-fence.js";
import { hasPostgres, startDisposablePostgres, type DisposablePostgres } from "./disposable-postgres.js";
import { unusedLoopbackPort } from "./loopback-port.js";
import { migrateShared, ownAuthoringSchema, provisionCatalog, seedPerson } from "./shared-postgres-fixture.js";

vi.setConfig({ testTimeout: 40_000, hookTimeout: 120_000 });
const command = fileURLToPath(new URL("../src/serve-shared.ts", import.meta.url));
const secret = randomBytes(32).toString("base64url"), password = "synthetic-" + randomBytes(16).toString("hex");

it("takes a built folder's commit from its manifest, and needs no Git there", async () => {
  const root = await mkdtemp("/tmp/vera-release-");
  try {
    expect(() => protectedCheckoutRoots(root)).toThrow();
    await writeFile(join(root, ".pilot-release.json"), JSON.stringify({ commit: "c".repeat(40) }));
    expect(protectedCheckoutRoots(root)).toEqual([root]);
    expect(builtRelease(root).commit).toBe("c".repeat(40));
    await writeFile(join(root, ".pilot-release.json"), JSON.stringify({ commit: "main" }));
    expect(() => builtRelease(root)).toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("names the Node version it needs", () => {
  for (const right of ["24.19.0", "24.20.1"]) expect(nodeProblem(undefined, right)).toBeUndefined();
  for (const wrong of ["22.24.0", "24.18.9", "25.0.0"]) expect(nodeProblem(undefined, wrong)).toContain(wrong);
});

/** Research #287: the real `serve:shared` process on real PostgreSQL, as Research's host starts it. */
describe.skipIf(!hasPostgres)("Authoring's shared start command", () => {
  let postgres: DisposablePostgres, admin: pg.Client, root: string, port: number, identity: AdmissionIdentity, env: Record<string, string>;
  const children: ChildProcess[] = [];
  const at = (name: string) => join(root, name);
  beforeAll(async () => {
    postgres = await startDisposablePostgres();
    root = await mkdtemp("/tmp/vera-serve-shared-");
    const database = "vera_catalog_synthetic";
    const bootstrap = new pg.Client({ connectionString: postgres.url("operator", "postgres") });
    await bootstrap.connect(); await bootstrap.query(`CREATE DATABASE ${database}`); await bootstrap.end();
    admin = new pg.Client({ connectionString: postgres.url("operator", database) });
    await admin.connect();
    const target = await provisionCatalog(admin, database);
    await ownAuthoringSchema(admin); await migrateShared(postgres, target);
    for (const name of ["gate", "countdowns"]) await mkdir(at(name), { mode: 0o700 });
    await writeFile(at("authoring.password"), password + "\n", { mode: 0o600 });
    await writeFile(at("front-door.secret"), secret + "\n", { mode: 0o600 });
    identity = { deployment: randomUUID(), database: target, epoch: 1 };
    const gate = new SharedAdmissionGate(at("gate"));
    await gate.openVerified(await gate.initializeClosed(identity, randomUUID()), () => Promise.resolve("b".repeat(64)));
    port = await unusedLoopbackPort();
    env = { PATH: process.env.PATH!, VERA_STT_MODE: "shared-catalog", VERA_STT_SHARED_HOST: "127.0.0.1", VERA_STT_SHARED_PORT: String(port),
      VERA_STT_SOURCE_SHA: builtRelease().commit, VERA_STT_SHARED_CONTRACT: "1",
      VERA_STT_SHARED_DATABASE_PORT: new URL(postgres.url("operator", database)).port,
      VERA_STT_SHARED_PASSWORD_FILE: at("authoring.password"), VERA_STT_SHARED_FRONT_DOOR_SECRET_FILE: at("front-door.secret"),
      VERA_STT_SHARED_COUNTDOWN_ROOT: at("countdowns"), VERA_STT_SHARED_ADMISSION_ROOT: at("gate"),
      VERA_STT_SHARED_IDENTITY: JSON.stringify(identity), VERA_STT_SHARED_PENDING_FILE: at("pending") };
  });
  afterEach(() => { for (const child of children.splice(0)) if (child.exitCode === null) child.kill("SIGKILL"); });
  afterAll(async () => { await admin?.end(); postgres?.stop(); await rm(root, { recursive: true, force: true }); });

  const start = (change: Record<string, string | undefined> = {}) => {
    const child = spawn(process.execPath, ["--import", "tsx", command], { env: { ...env, ...change }, stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    const exited = once(child, "exit").then(([code]) => code as number | null);
    return { child, exited, output: () => output };
  };
  /** Every refusal ends the process, names the piece, repeats no secret and leaves no lease. */
  const refused = async (change: Record<string, string | undefined>, ...named: string[]) => {
    const run = start(change);
    expect(await run.exited, run.output()).toBe(1);
    for (const text of named) expect(run.output()).toContain(text);
    expect(run.output()).not.toContain(password); expect(run.output()).not.toContain(secret);
    expect(await readdir(join(root, "gate", "leases"))).toEqual([]);
  };
  const ask = (path: string, headers: Record<string, string> = {}, method = "GET") => new Promise<number>((done, fail) => {
    const outgoing = nodeRequest({ host: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } },
      response => { response.resume(); done(response.statusCode!); }).on("error", fail);
    outgoing.end();
  });
  const signed = (path: string) => ({ [FRONT_DOOR_HEADER]: signHandover(secret, { kind: "asset", method: "GET", path, issuedAt: Date.now(),
    sessionId: "s".repeat(43), expiresAt: Date.now() + 60_000 }) });

  it("retains the explicitly supplied Page authority after ordinary shared startup checks", async () => {
    const port = createPageAuthoringPort({});
    const pictures = at("retained-quote-pictures");
    await mkdir(pictures, { mode: 0o700 });
    const prepared = await prepareSharedStart({ ...env, VERA_SHARED_PICTURES_ROOT: pictures },
      undefined, { pageAuthoringPort: port });
    expect(prepared.infrastructure.pageAuthoringPort).toBe(port);
    expect(prepared.infrastructure.retainedPicturesRoot).toBe(pictures);
    expect(prepared.infrastructure.admission.identity).toEqual(identity);
    // #1186: Show contributions is on in the shared app.
    expect(prepared.infrastructure.contributions).toBe(true);
    const previousLauncher = (await prepareSharedStart(env)).infrastructure;
    expect(previousLauncher.pageAuthoringPort).toBeUndefined();
    expect(previousLauncher.retainedPicturesRoot).toBeUndefined();
  });

  it("starts, serves only the front door, keeps agents out until committed, and drains on SIGTERM", async () => {
    await writeFile(at("pending"), "");
    const run = start();
    await vi.waitFor(() => { expect(run.output()).toContain("listening"); }, 30_000);
    expect(await ask("/next/app.js", signed("/next/app.js"))).toBe(200);
    expect(await ask("/next/app.js")).toBe(403);
    // The build agent's own address: closed while pending, then left to its own credential.
    expect(await ask("/v1/agent-pairing/consume", {}, "POST")).toBe(403);
    await rm(at("pending"));
    expect(await ask("/v1/agent-pairing/consume", {}, "POST")).not.toBe(403);
    // A tunnel aimed at this port, even with a right statement or the right Host.
    for (const header of ["cf-connecting-ip", "cf-access-jwt-assertion", "x-forwarded-for", "forwarded", "via"]) {
      expect(await ask("/v1/agent-pairing/consume", { [header]: "203.0.113.9" }, "POST"), header).toBe(403);
      expect(await ask("/next/app.js", { ...signed("/next/app.js"), [header]: "203.0.113.9" }), header).toBe(403);
    }
    // Nothing secret where another program can list it.
    expect(await readFile(`/proc/${run.child.pid}/cmdline`, "utf8").catch(() => "")).not.toContain(password);
    run.child.kill("SIGTERM");
    expect(await run.exited, run.output()).toBe(0);
    expect(await readdir(join(root, "gate", "leases"))).toEqual([]);
    expect(run.output()).not.toContain(password);
  });

  it("serves the saved preview plan through the shipped shared start without granting project access", async () => {
    const personId = await seedPerson(admin, "preview-plan-member");
    const project = randomUUID(), outsider = randomUUID();
    for (const id of [project, outsider]) {
      await admin.query("INSERT INTO public.projects(id,name) VALUES($1,'Synthetic Preview')", [id]);
    }
    await admin.query("INSERT INTO public.project_members VALUES($1,$2,'viewer',1)", [project, personId]);
    const run = start();
    await vi.waitFor(() => { expect(run.output()).toContain("listening"); }, 30_000);
    const origin = `http://127.0.0.1:${port}`;
    const session = { sessionId: randomBytes(32).toString("base64url"), csrfToken: randomBytes(32).toString("base64url") };
    const call = (path: string, method = "GET", csrf = session.csrfToken) => fetch(origin + path, {
      method, headers: { origin, "sec-fetch-site": "same-origin", "x-vera-authoring": "1", "x-vera-csrf": csrf,
        "content-type": "application/json",
        [FRONT_DOOR_HEADER]: signHandover(secret, { kind: "http", method, path, issuedAt: Date.now(),
          expiresAt: Date.now() + 60_000, personId, ...session }) },
      ...(method === "POST" && { body: "{}" }),
    });
    const base = `/authoring/projects/${project}`;
    expect((await call(base + "/open", "POST")).status).toBe(201);
    const saved = await (await call(base + "/document")).json() as DocumentView;
    const check = async (suffix: string) => {
      const response = await call(base + suffix);
      expect(response.status, await response.clone().text()).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toMatchObject({ revision: saved.revision, digest: saved.digest,
        plan: { schemaVersion: "preview-plan/v2", documentId: saved.document.id } });
    };
    await check("/preview-plan");
    await check("/preview-plan/cached");
    const soundPath = "/preview-narration/computer/" + "a".repeat(64);
    expect((await call(base + soundPath)).status).toBe(404);
    expect((await call(base + "/preview-plan", "GET", "wrong")).status).toBe(403);
    for (const suffix of ["/preview-plan", "/preview-plan/cached", soundPath]) {
      expect([403, 404]).toContain((await call(`/authoring/projects/${outsider}` + suffix)).status);
    }
    expect(await (await call(base + "/document")).json()).toEqual(saved);
    await admin.query("DELETE FROM public.project_members WHERE project_id=$1 AND user_id=$2", [project, personId]);
    expect([403, 404]).toContain((await call(base + "/preview-plan")).status);
    run.child.kill("SIGTERM");
    expect(await run.exited, run.output()).toBe(0);
  });

  it("uses private Research and project-specific media only when the signed-in shared host enables it", async () => {
    const personId = await seedPerson(admin, "private-research-editor");
    const clip = { ...researchCandidate(), id: randomUUID() };
    const projects = [randomUUID(), randomUUID()];
    for (const project of projects) {
      await admin.query("INSERT INTO public.projects(id,name) VALUES($1,'Synthetic Research Timeline')", [project]);
      await admin.query("INSERT INTO public.project_members VALUES($1,$2,'editor',1)", [project, personId]);
    }
    const calls: Array<{ path: string; bearer: string | undefined }> = [];
    const issued = new Set<string>();
    const fake = createServer((request, response) => {
      const path = request.url!, bearer = request.headers.authorization;
      calls.push({ path, bearer });
      if (path === RESEARCH_CREDENTIAL_PATH && request.method === "POST") {
        let body = "";
        request.setEncoding("utf8").on("data", (part: string) => { body += part; }).on("end", () => {
          const claims = JSON.parse(body) as { personId: string; admissionGeneration: string };
          const proof = createHmac("sha256", secret).update("vera-authoring-research/v1\n").update(body).digest("base64url");
          if (bearer || claims.personId !== personId || claims.admissionGeneration !== "0" ||
              proof !== request.headers["x-vera-authoring-proof"]) {
            response.writeHead(403).end();
            return;
          }
          const token = "synthetic-editor-" + randomUUID();
          issued.add("Bearer " + token);
          response.writeHead(204, { "X-Vera-Research-Credential": token }).end();
        });
      } else if (!bearer || !issued.delete(bearer)) {
        response.writeHead(403).end();
      } else {
        const result = path === "/api/projects" ? [{ id: clip.projectId, name: "Synthetic Research" }] :
          path === `/api/projects/${clip.projectId}/clips/${clip.id}` ? clip : null;
        response.writeHead(result ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(result));
      }
    });
    fake.listen(0, "127.0.0.1");
    await once(fake, "listening");
    const address = fake.address();
    if (!address || typeof address === "string") throw new Error("Missing fake Research address");
    const researchOrigin = `http://127.0.0.1:${address.port}`;
    const origin = `http://127.0.0.1:${port}`;
    const session = { sessionId: randomBytes(32).toString("base64url"), csrfToken: randomBytes(32).toString("base64url") };
    const call = (path: string, method = "GET", body?: unknown, writeSessionId?: string,
      extraHeaders: Record<string, string> = {}, signedSession = session) => fetch(origin + path, {
      method, headers: { origin, "sec-fetch-site": "same-origin", "x-vera-authoring": "1", "x-vera-csrf": signedSession.csrfToken,
        "content-type": "application/json", ...(writeSessionId && { "x-vera-write-session": writeSessionId }), ...extraHeaders,
        [FRONT_DOOR_HEADER]: signHandover(secret, { kind: "http", method, path, issuedAt: Date.now(),
          expiresAt: Date.now() + 60_000, personId, ...signedSession }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const runtime = createSharedCatalogPgPool((await prepareSharedStart(env)).config);
    const documents = new ProjectDocumentService(runtime, new ProjectAuthorizationService(runtime, undefined, "shared-catalog"));
    const principal = { principalKind: "user" as const, principalId: personId };
    const library = (project: string) => `/authoring/research/${project}/projects`;
    try {
      const disabled = start({ VERA_RESEARCH_URL: researchOrigin, VERA_RESEARCH_BEARER: "ambient-host-bearer" });
      await vi.waitFor(() => { expect(disabled.output()).toContain("listening"); }, 30_000);
      for (const project of projects) {
        expect((await call(`/authoring/projects/${project}/open`, "POST", {})).status).toBe(201);
        expect((await call(library(project))).status).toBe(503);
      }
      expect(calls).toEqual([]);
      disabled.child.kill("SIGTERM");
      expect(await disabled.exited).toBe(0);
      const worker = at("replacement-worker");
      await writeReplacementWorker(worker);
      const enabled = start({ VERA_STT_SHARED_RESEARCH_ORIGIN: researchOrigin,
        VERA_STT_SHARED_RESEARCH_MEDIA_ROOT: root, VERA_STT_SHARED_RESEARCH_PYTHON: worker,
        VERA_RESEARCH_BEARER: "ambient-host-bearer" });
      await vi.waitFor(() => { expect(enabled.output()).toContain("listening"); }, 30_000);
      for (const project of projects) {
        const { document, revision } = await documents.getDocument(project, principal);
        const row = researchOccurrence(693000, false);
        row.visualOnlyTiming.durationOverrideMs = 250;
        document.activeDraft.blocks.push(row);
        const before = await documents.putDocument(project, principal, { document, expectedRevision: revision, clientMutationId: randomUUID() });
        const libraryRead = await call(library(project));
        expect(libraryRead.status).toBe(200);
        expect(await libraryRead.json()).toEqual({ projects: [{ id: clip.projectId, name: "Synthetic Research" }] });
        expect((await documents.getDocument(project, principal)).revision).toBe(before.revision);
        const lease = await call(`/authoring/projects/${project}/write-session`, "POST", {});
        expect(lease.status).toBe(200);
        const { writeSessionId } = await lease.json() as { writeSessionId: string };
        const body = { timelineProjectId: project, expectedRevision: before.revision, expectedDigest: before.digest,
          expectedRowEditRevision: document.rowEditRevision ?? 0, clientMutationId: randomUUID(),
          researchProjectId: clip.projectId, clipId: clip.id, clipVersion: clip.version,
          target: { rowId: row.id, rowVersion: row.version, placementId: row.id, payloadId: row.payload.payloadId } };
        const replace = (intent: typeof body) => call("/authoring/research-replace", "POST", intent, writeSessionId);
        const saved = await replace(body);
        const receipt = await saved.json() as DocumentView & { undoProof: string };
        expect(saved.status, JSON.stringify(receipt)).toBe(200);
        expect(receipt.undoProof).toMatch(/^[a-f0-9]{64}$/u);
        expect(receipt.revision).toBe(before.revision + 1);
        expect(receipt.document.projectId).toBe(project);
        const replacement = receipt.document.activeDraft.blocks.find(block => block.id === row.id);
        expect(replacement).toMatchObject({ type: "visual_only", researchClip: { clipId: clip.id } });
        const count = calls.length;
        const replay = await replace(body);
        expect(replay.status).toBe(200);
        expect(await replay.json()).toEqual({ ...receipt, duplicateDelivery: true });
        expect((await replace({ ...body, clipVersion: body.clipVersion + 1 })).status).toBe(409);
        expect(calls).toHaveLength(count);
      }
      const reads = calls.filter(call => call.path !== RESEARCH_CREDENTIAL_PATH);
      expect(reads.filter(call => call.path.endsWith("/clips/" + clip.id))).toHaveLength(4);
      expect(reads.every(call => call.bearer?.startsWith("Bearer synthetic-editor-"))).toBe(true);
      expect(issued.size).toBe(0);
      enabled.child.kill("SIGTERM");
      expect(await enabled.exited).toBe(0);

      // Restart the shipped command with the actual Python media worker, not
      // the replacement stand-in. The normal Research launcher settings alone
      // must configure preview across the signed-in person's projects.
      const previewMedia = at("preview-originals"), exports = at("preview-exports"), proofWork = at("preview-proof");
      await Promise.all([mkdir(previewMedia), mkdir(exports), mkdir(proofWork)]);
      const pin = snapshotResearchCandidateV2(clip);
      const proof = await makeResearchBindingProofMedia(proofWork, pin, randomUUID(), randomUUID());
      const manifest = join(proof.folder, pin.clipId + ".json");
      await writeFile(manifest, JSON.stringify({ ...JSON.parse(await readFile(manifest, "utf8")) as object, clipVersion: pin.clipVersion }));
      await rename(proof.folder, join(exports, `${pin.clipId}-v${pin.clipVersion}`));
      const previewRun = start({ VERA_STT_SHARED_RESEARCH_ORIGIN: researchOrigin,
        VERA_STT_SHARED_RESEARCH_MEDIA_ROOT: previewMedia, VERA_STT_SHARED_RESEARCH_EXPORT_ROOT: exports,
        VERA_STT_SHARED_RESEARCH_PYTHON: proof.python });
      await vi.waitFor(() => { expect(previewRun.output()).toContain("listening"); }, 30_000);
      const outsider = randomUUID();
      await admin.query("INSERT INTO public.projects(id,name) VALUES($1,'Not a member')", [outsider]);
      // The actual Research adapter strips Cookie and Set-Cookie. All requests
      // below use only the signed front-door session, including native range reads.
      const otherSession = { sessionId: randomBytes(32).toString("base64url"), csrfToken: randomBytes(32).toString("base64url") };
      const native = (path: string, signedSession = session, dest = "audio") => fetch(origin + path, {
        headers: { "sec-fetch-site": "same-origin", "sec-fetch-dest": dest, "sec-fetch-mode": "no-cors",
          range: "bytes=0-43",
          [FRONT_DOOR_HEADER]: signHandover(secret, { kind: "http", method: "GET", path, issuedAt: Date.now(),
            expiresAt: Date.now() + 60_000, personId, ...signedSession }) },
      });
      type PreviewAnswer = { handle: string; status: string; audioUrl: string | null; videoUrl: string | null; originalUrl: string | null };
      for (const project of projects) {
        const { document, revision } = await documents.getDocument(project, principal);
        const row = createResearchClipOccurrenceV2({ rowId: randomUUID(), payloadId: randomUUID(),
          orderKey: "preview-proof", candidate: clip, frameBinding: proof.binding });
        document.activeDraft.blocks.push(row);
        await documents.putDocument(project, principal, { document, expectedRevision: revision, clientMutationId: randomUUID() });
        const saved = await documents.getDocument(project, principal);
        const planned = await call(`/authoring/projects/${project}/preview-plan/from/${row.id}`);
        expect(planned.status, await planned.clone().text()).toBe(200);
        const answerPlan = await planned.json() as { revision: number; digest: string; plan: PreviewPlanV2 };
        expect(answerPlan).toMatchObject({ revision: saved.revision, digest: saved.digest,
          plan: { documentId: saved.document.id } });
        expect(answerPlan.plan.rows.some(item => item.rowId === row.id)).toBe(true);
        const basis = { action: "prepare", timelineProjectId: project, expectedRevision: saved.revision, expectedDigest: saved.digest,
          expectedRowEditRevision: saved.document.rowEditRevision ?? 0, payloadId: row.payload.payloadId, distanceFrames: 0 };
        const deny = await call(PREVIEW_ROUTE, "POST", { ...basis, timelineProjectId: outsider });
        expect([403, 404]).toContain(deny.status);
        expect((await deny.json() as { error: string }).error).not.toBe("preview_unconfigured");
        expect((await call(PREVIEW_ROUTE, "POST", basis, undefined, { "x-vera-csrf": "wrong" })).status).toBe(403);
        const prepared = await call(PREVIEW_ROUTE, "POST", basis);
        expect(prepared.status, await prepared.clone().text()).toBe(200);
        let answer = await prepared.json() as PreviewAnswer;
        const describe = { action: "describe", handle: answer.handle };
        const cancel = { action: "cancel", handle: answer.handle };
        // A different authenticated session for the very same person cannot
        // describe, cancel or fetch this handle, even if it has project access.
        expect((await call(PREVIEW_ROUTE, "POST", describe, undefined, {}, otherSession)).status).toBe(404);
        expect((await call(PREVIEW_ROUTE, "POST", cancel, undefined, {}, otherSession)).status).toBe(404);
        await vi.waitFor(async () => {
          const described = await call(PREVIEW_ROUTE, "POST", describe);
          expect(described.status, await described.clone().text()).toBe(200);
          expect(described.headers.get("set-cookie")).toBeNull();
          answer = await described.json() as PreviewAnswer;
          expect(answer.status).toBe("ready");
          expect(answer.audioUrl).toBeTruthy();
          expect(answer.videoUrl).toBeTruthy();
          expect(answer.originalUrl).toBeTruthy();
        }, { timeout: 30_000, interval: 500 });
        expect(prepared.headers.get("set-cookie")).toBeNull();
        const bytes = await native(answer.audioUrl!);
        expect(bytes.status).toBe(206);
        expect(bytes.headers.get("content-type")).toBe("audio/wav");
        expect(Buffer.from(await bytes.arrayBuffer()).subarray(0, 4).toString()).toBe("RIFF");
        for (const path of [answer.videoUrl!, answer.originalUrl!]) {
          const picture = await native(path, session, "video");
          expect(picture.status).toBe(206);
          expect(picture.headers.get("content-type")).toBe("video/mp4");
          expect((await picture.arrayBuffer()).byteLength).toBe(44);
          expect((await native(path, otherSession, "video")).status).toBe(404);
        }
        expect((await native(answer.audioUrl!, otherSession)).status).toBe(404);
        // Cookie injection cannot supply front-door proof.
        expect((await fetch(origin + answer.audioUrl!, {
          headers: { cookie: "vera-preview-session=" + "a".repeat(64), "sec-fetch-site": "same-origin", "sec-fetch-dest": "audio" },
        })).ok).toBe(false);
        // Same-session cancellation works without a cookie and invalidates bytes.
        const cancellable = await call(PREVIEW_ROUTE, "POST", basis);
        expect(cancellable.status).toBe(200);
        const second = await cancellable.json() as PreviewAnswer;
        expect((await call(PREVIEW_ROUTE, "POST", { action: "cancel", handle: second.handle })).status).toBe(200);
        expect((await call(PREVIEW_ROUTE, "POST", { action: "describe", handle: second.handle })).status).toBe(404);
        expect((await native(second.originalUrl!, session, "video")).status).toBe(404);
        // A live handle must not retain authority after a membership removal.
        await admin.query("DELETE FROM public.project_members WHERE project_id=$1 AND user_id=$2", [project, personId]);
        expect([403, 404]).toContain((await native(answer.audioUrl!)).status);
        expect([403, 404]).toContain((await call(PREVIEW_ROUTE, "POST", describe)).status);
      }
      previewRun.child.kill("SIGTERM");
      expect(await previewRun.exited).toBe(0);
    } finally {
      await runtime.close();
      await new Promise<void>((resolve, reject) => fake.close(error => error ? reject(error) : resolve()));
    }
  }, 180_000);

  it("files viewer and catalog-only Researcher reports with the token from its private file (#1411)", async () => {
    const token = "synthetic_" + randomBytes(24).toString("hex"), projectId = randomUUID();
    const personId = await seedPerson(admin, "reporter");
    const researchProject = randomUUID(), researcher = await seedPerson(admin, "research-reporter");
    const outsider = await seedPerson(admin, "report-outsider");
    await admin.query("INSERT INTO public.projects(id,name) VALUES($1,'Synthetic')", [projectId]);
    await admin.query("INSERT INTO public.project_members VALUES($1,$2,'viewer',1)", [projectId, personId]);
    await admin.query("INSERT INTO public.projects(id,name) VALUES($1,'Synthetic Research')", [researchProject]);
    await admin.query("INSERT INTO public.project_members VALUES($1,$2,'researcher',1)", [researchProject, researcher]);
    const catalogOnly = async () => {
      expect((await admin.query("SELECT user_id,role FROM public.project_members WHERE project_id=$1", [researchProject])).rows)
        .toEqual([{ user_id: researcher, role: "researcher" }]);
      expect((await admin.query("SELECT 1 FROM stt_authoring.vera_project_members WHERE project_id=$1", [researchProject])).rows).toEqual([]);
      expect((await admin.query("SELECT 1 FROM stt_authoring.stt_document_heads WHERE project_id=$1", [researchProject])).rows).toEqual([]);
    };
    await catalogOnly();
    const capture = at("synthetic-intake.jsonl");
    await writeFile(capture, "", { mode: 0o600 });
    // Capture only synthetic payloads, never authorization headers; no real network request.
    const github = `import { appendFile } from "node:fs/promises";
      globalThis.fetch = async (url, init) => {
        const issues = "https://api.github.com/repos/mbelinkie/vera-intake/issues";
        const authenticated = init.headers.authorization === "Bearer ${token}";
        if (init.method === "GET") {
          const valid = String(url).startsWith(issues + "?state=all&per_page=") && authenticated;
          return new Response("[]", { status: valid && !process.env.TEST_REFUSE_ISSUE_LIST ? 200 : 403 });
        }
        const valid = String(url) === issues && init.method === "POST" && authenticated;
        await appendFile(${JSON.stringify(capture)}, JSON.stringify({ valid, issue: JSON.parse(init.body) }) + "\\n");
        return new Response("{}", { status: valid ? 201 : 401 });
      };`;
    const NODE_OPTIONS = "--import=data:text/javascript;base64," + Buffer.from(github).toString("base64");
    const captured = async () => (await readFile(capture, "utf8")).split("\n").filter(Boolean).map(line => JSON.parse(line) as unknown);
    const description = "The page is blank.";
    const submissionId = randomUUID();
    const report = async (actor: string, project: string, mode: "authoring" | "research") => {
      const session = { sessionId: "s".repeat(43), csrfToken: "c".repeat(43) }, path = "/api/problem-reports";
      const answer = await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { origin: `http://127.0.0.1:${port}`,
        "sec-fetch-site": "same-origin", "x-vera-authoring": "1", "x-vera-csrf": session.csrfToken, "content-type": "application/json",
        [FRONT_DOOR_HEADER]: signHandover(secret, { kind: "http", method: "POST", path, issuedAt: Date.now(), expiresAt: Date.now() + 60_000, personId: actor, ...session }) },
      body: JSON.stringify({ projectId: project, description, ...(mode === "authoring" && { submissionId }),
        context: { mode, page: mode === "research" ? "/library" : "/next/", appVersion: "1", role: "owner" } }),
      signal: AbortSignal.timeout(10_000) });
      return { status: answer.status, body: await answer.json() as unknown };
    };
    const withHost = async (change: Record<string, string>, check: () => Promise<void>) => {
      const run = start({ NODE_OPTIONS, ...change });
      try {
        await vi.waitFor(() => { expect(run.output()).toContain("listening"); }, 30_000);
        await check();
      } finally {
        run.child.kill("SIGTERM");
        expect(await run.exited).toBe(0);
        expect(run.output().includes(token) || run.output().includes(at("intake.token"))).toBe(false);
        expect(await readdir(join(root, "gate", "leases"))).toEqual([]);
      }
    };
    const expected = (actor: string, project: string, mode: "authoring" | "research", role: string) => ({ valid: true, issue: {
      title: description,
      body: ["```text", description, "```", "", "---", "```text", `mode: ${mode}`,
        `page: ${mode === "research" ? "/library" : "/next/"}`, "app version: 1", `role: ${role}`,
        `project ID: ${project}`, `reporter account ID: ${actor}`, "```",
        ...(mode === "authoring" ? ["", `<!-- vera-report:${createHash("sha256")
          .update(JSON.stringify([actor, project, submissionId])).digest("hex")} -->`] : [])].join("\n"),
      labels: ["source:in-app-report", `mode:${mode}`],
    } });
    const configured = async (value: boolean) => {
      const path = "/next/app.js";
      const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers: signed(path) });
      expect(response.status).toBe(200);
      expect(response.headers.get("x-vera-problem-reports-configured")).toBe(String(value));
      const headers = JSON.stringify([...response.headers]);
      expect(headers.includes(token) || headers.includes(at("intake.token"))).toBe(false);
      await response.body?.cancel();
    };
    const intake = { VERA_STT_SHARED_INTAKE_TOKEN_FILE: at("intake.token") };
    await withHost({}, async () => {
      await configured(false);
      await writeFile(at("intake.token"), token + "\n", { mode: 0o600 });
      await configured(false);
      expect(await report(personId, projectId, "authoring")).toMatchObject({ status: 503, body: { error: "problem_reports_unavailable" } });
      expect(await captured()).toEqual([]);
    });
    await withHost({ ...intake, TEST_REFUSE_ISSUE_LIST: "1" }, async () => {
      await configured(false);
      expect(await report(personId, projectId, "authoring")).toMatchObject({ status: 502, body: { error: "problem_report_not_sent" } });
      expect(await captured()).toEqual([]);
    });
    await withHost(intake, async () => {
      await configured(true);
      const viewerIssue = expected(personId, projectId, "authoring", "viewer");
      const researchIssue = expected(researcher, researchProject, "research", "researcher");
      expect(await report(personId, projectId, "authoring")).toEqual({ status: 201, body: { status: "sent" } });
      expect(await captured()).toEqual([viewerIssue]);
      expect(await report(researcher, researchProject, "research")).toEqual({ status: 201, body: { status: "sent" } });
      expect(await captured()).toEqual([viewerIssue, researchIssue]);
      expect(await report(outsider, researchProject, "research")).toEqual({ status: 403, body: { error: "action_not_allowed" } });
      expect(await captured()).toEqual([viewerIssue, researchIssue]);
      await catalogOnly();
    });
    await chmod(at("intake.token"), 0o644);
    await refused({ VERA_STT_SHARED_INTAKE_TOKEN_FILE: at("intake.token") }, "problem report token file can be read by other people");
    await refused({ VERA_STT_SHARED_INTAKE_TOKEN_FILE: at("absent") }, "problem report token file is missing");
  }, 120_000);

  it("starts without page capture, and refuses a named capture file it can't use", async () => {
    expect((await prepareSharedStart(env)).infrastructure.pageCapture).toBeUndefined();
    await refused({ VERA_STT_SHARED_PAGE_CAPTURE_FILE: at("absent-capture") }, "the page capture file");
    await mkdir(at("captures"), { mode: 0o700 });
    await writeFile(at("capture.json"), JSON.stringify({ version: 1, secret: "a".repeat(64), objectRoot: at("captures"),
      databaseUrl: "postgresql://capture:synthetic@127.0.0.1:5432/vera_page_capture" }), { mode: 0o600 });
    const capture = { VERA_STT_SHARED_PAGE_CAPTURE_FILE: at("capture.json") };
    expect((await prepareSharedStart({ ...env, ...capture })).infrastructure.pageCapture?.objectRoot).toBe(at("captures"));
  });

  it("names every missing setting at once", async () => {
    await refused({ VERA_STT_SHARED_PORT: undefined, VERA_STT_SHARED_IDENTITY: undefined, VERA_STT_SHARED_FRONT_DOOR_SECRET_FILE: undefined },
      "VERA_STT_SHARED_PORT is missing", "VERA_STT_SHARED_IDENTITY is missing", "VERA_STT_SHARED_FRONT_DOOR_SECRET_FILE is missing");
    await refused({ VERA_STT_QA_DATABASE_URL: "postgres://x" }, "VERA_STT_QA_DATABASE_URL does not belong");
  });

  it("refuses a release or contract that does not match", async () => {
    await refused({ VERA_STT_SOURCE_SHA: "d".repeat(40) }, "versions do not match", "dddddddddddd");
    await refused({ VERA_STT_SHARED_CONTRACT: "2" }, "versions do not match", "host contract 1");
  });

  it.each([["authoring.password", "database password"], ["front-door.secret", "front-door secret"]])("refuses a missing, readable, linked or malformed %s", async (file, label) => {
    await rename(at(file), at("kept"));
    try {
      await refused({}, `${label} file is missing`);
      await symlink(at("kept"), at(file));
      await refused({}, `${label} file is not an ordinary file`);
      await rm(at(file)); await writeFile(at(file), "short\n", { mode: 0o600 });
      await refused({}, `${label} file must be`);
      await writeFile(at(file), await readFile(at("kept"))); await chmod(at(file), 0o644);
      await refused({}, `${label} file can be read by other people`);
    } finally { await rm(at(file), { force: true }); await rename(at("kept"), at(file)); }
  });

  it("refuses a closed gate, another database, a used port, and a database it may not use", async () => {
    await refused({ VERA_STT_SHARED_IDENTITY: JSON.stringify({ ...identity, epoch: 2 }) }, "gate is closed, or open for another database");
    await refused({ VERA_STT_SHARED_ADMISSION_ROOT: at("countdowns") }, "never been opened");
    await refused({ VERA_STT_SHARED_DATABASE_PORT: String(await unusedLoopbackPort()) }, "PostgreSQL did not accept");
    await admin.query("GRANT SELECT ON public.verified_member_emails TO vera_authoring_runtime");
    try { await refused({}, "migrations or privileges"); }
    finally { await admin.query("REVOKE SELECT ON public.verified_member_emails FROM vera_authoring_runtime"); }
    const squatter = createServer().listen(port, "127.0.0.1");
    await once(squatter, "listening");
    try { await refused({}, `port ${port} is already in use`); } finally { squatter.close(); }
  });
});
