import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectAuthorizationService } from "@vera/project-authorization";
import { ProjectCommentService, ProjectDocumentService } from "@vera/project-documents";
import pg from "pg";
import { chromium, type Browser, type Page } from "playwright";
import { checkedDocument } from "../../project-documents/src/model.js";
import { extrasDocumentFor } from "../../project-documents/test/helpers.js";
import { createSharedCatalogPgPool } from "../src/pg-pool.js";
import type { SharedCatalogConfig } from "../src/qa-config.js";
import { startSharedCatalogServer } from "../src/serve.js";
import { SharedAdmissionGate } from "../src/shared-admission-fence.js";
import { startDisposablePostgres } from "./disposable-postgres.js";
import { unusedLoopbackPort } from "./loopback-port.js";
import { migrateShared, ownAuthoringSchema, provisionCatalog, seedPerson } from "./shared-postgres-fixture.js";

/** /next/ on the real shared server: people and roles come only from the VERA catalog. */
export const catalogRoles = ["owner", "administrator", "editor", "researcher", "viewer"] as const;
export type CatalogPerson = (typeof catalogRoles)[number];
export type SharedNextHost = Awaited<ReturnType<typeof sharedNextHost>>;

/** With a front-door secret, the server takes people only from signed statements and no browser is started. */
export async function sharedNextHost(frontDoorSecret?: string, contributions = false, serverApplicationName?: string) {
  const cleanup: (() => unknown)[] = [];
  const stop = async () => {
    const failures: unknown[] = [];
    for (const step of cleanup.splice(0).reverse()) await Promise.resolve().then(step).catch((error: unknown) => failures.push(error));
    if (failures.length) throw failures[0];
  };
  try {
    const postgres = await startDisposablePostgres();
    cleanup.push(() => { postgres.stop(); });
    const root = await mkdtemp("/tmp/vera-shared-next-");
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    const database = "vera_catalog_synthetic";
    const bootstrap = new pg.Client({ connectionString: postgres.url("operator", "postgres") });
    await bootstrap.connect();
    await bootstrap.query(`CREATE DATABASE ${database}`);
    await bootstrap.end();
    const admin = new pg.Client({ connectionString: postgres.url("operator", database) });
    await admin.connect();
    cleanup.push(() => admin.end());
    const identity = await provisionCatalog(admin, database);
    await ownAuthoringSchema(admin);
    await migrateShared(postgres, identity);

    const projectId = randomUUID();
    const ids = {} as Record<CatalogPerson, string>;
    const sessions = new Map<string, { sessionId: string; authorization: string; csrfToken: string }>();
    const bearers = new Map<string, string>();
    await admin.query("INSERT INTO public.projects VALUES($1,'Synthetic')", [projectId]);
    for (const [i, who] of catalogRoles.entries()) {
      ids[who] = await seedPerson(admin, who);
      await admin.query("INSERT INTO public.project_members VALUES($1,$2,$3,$4)", [projectId, ids[who], who, i + 1]);
      const authorization = "Bearer " + randomBytes(16).toString("hex");
      bearers.set(authorization, ids[who]);
      sessions.set("s=" + who, { sessionId: randomUUID(), authorization, csrfToken: randomBytes(32).toString("hex") });
    }

    const config: SharedCatalogConfig = { deploymentMode: "shared-catalog", bindHost: "127.0.0.1", port: await unusedLoopbackPort(),
      sourceSha: "a".repeat(40), databaseUrl: postgres.url("vera_authoring_runtime", database), databaseUser: "vera_authoring_runtime", ...identity };
    const runtime = createSharedCatalogPgPool(config);
    cleanup.push(() => runtime.close());
    const auth = new ProjectAuthorizationService(runtime, undefined, "shared-catalog");
    const documents = new ProjectDocumentService(runtime, auth);
    for (const who of catalogRoles) await auth.resolveActor({ issuer: "vera-catalog", subject: ids[who] });
    const as = (who: CatalogPerson) => ({ principalKind: "user" as const, principalId: ids[who] });
    // The catalog's first open of a script, through the same restricted login.
    const db = await runtime.connect();
    try {
      const checked = checkedDocument(extrasDocumentFor(projectId).document, projectId), create = randomUUID();
      await db.query("INSERT INTO stt_projects(id,title,created_by,client_create_request_id,create_request_digest) VALUES($1,'Synthetic',$2,$3,$4)",
        [projectId, ids.owner, create, checked.digest]);
      await db.query("INSERT INTO stt_document_heads(project_id,document_id,revision,document_json,content_digest,updated_by) VALUES($1,$2,0,$3,$4,$5)",
        [projectId, checked.document.id, checked.documentJson, checked.digest, ids.owner]);
      await db.query("INSERT INTO stt_document_revisions(project_id,revision,document_id,actor_id,client_mutation_id,request_digest,content_digest,document_json) VALUES($1,0,$2,$3,$4,$5,$5,$6)",
        [projectId, checked.document.id, ids.owner, create, checked.digest, checked.documentJson]);
    } finally { db.release?.(); }

    const admission = join(root, "admission"), countdownRoot = join(root, "countdowns");
    await mkdir(admission, { mode: 0o700 }); await mkdir(countdownRoot, { mode: 0o700 });
    const gate = new SharedAdmissionGate(admission);
    const admissionIdentity = { deployment: randomUUID(), database: identity, epoch: 1 };
    await gate.openVerified(await gate.initializeClosed(admissionIdentity, randomUUID()), () => Promise.resolve("b".repeat(64)));
    const frontDoorSecretFile = join(root, "front-door.secret");
    if (frontDoorSecret) await writeFile(frontDoorSecretFile, frontDoorSecret + "\n", { mode: 0o600 });
    const serverUrl = new URL(config.databaseUrl);
    if (serverApplicationName) serverUrl.searchParams.set("application_name", serverApplicationName);
    const server = await startSharedCatalogServer({ ...config, databaseUrl: serverUrl.href }, {
      countdownRoot, admission: { root: admission, identity: admissionIdentity }, collaborationMaterializeDelayMs: 50,
      ...(contributions && { contributions }),
      ...(frontDoorSecret ? { frontDoorSecretFile } : { verifiedIdentity: { verifyCatalogPerson: (request: Request) => {
        const personId = bearers.get(request.headers.get("authorization") ?? "");
        return personId ? Promise.resolve({ personId }) : Promise.reject(new Error("unverified"));
      } },
      sessions: { session: (request: Request) => Promise.resolve(sessions.get(request.headers.get("cookie") ?? "") ?? null),
        signIn: () => Promise.reject(new Error("front door only")), signOut: () => Promise.reject(new Error("front door only")) } }),
    });
    cleanup.push(() => server.stop());
    const origin = `http://127.0.0.1:${config.port}`;
    let browser: Browser;
    if (!frontDoorSecret) {
      browser = await chromium.launch();
      cleanup.push(() => browser.close());
    }
    const errors: string[] = [];
    const open = async (who: CatalogPerson, query = "", project = projectId, prepare?: (page: Page) => Promise<unknown>): Promise<Page> => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      await context.addCookies([{ name: "s", value: who, url: origin, httpOnly: true, sameSite: "Strict" }]);
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      page.on("pageerror", error => errors.push(who + ": " + error.message));
      await prepare?.(page);
      await page.goto(`${origin}/next/?project=${project}${query}`);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      return page;
    };
    /** The browser gateway, as a signed-in person's page calls it. */
    const call = (who: CatalogPerson, path: string, method = "GET", body?: unknown, extra: Record<string, string> = {}) =>
      fetch(origin + "/authoring" + path, { method, headers: { cookie: "s=" + who, origin, "sec-fetch-site": "same-origin",
        "x-vera-authoring": "1", "x-vera-csrf": sessions.get("s=" + who)!.csrfToken, "content-type": "application/json", ...extra },
        ...(body !== undefined && { body: JSON.stringify(body) }) });
    return { admin, adminUrl: postgres.url("operator", database), as, call, config, port: config.port, comments: new ProjectCommentService(runtime, auth), documents, errors, ids, open, projectId, stop };
  } catch (error) { await stop().catch(() => undefined); throw error; }
}
