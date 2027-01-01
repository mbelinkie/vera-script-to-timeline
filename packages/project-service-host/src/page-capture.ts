import { hkdfSync } from "node:crypto";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import type { ProjectAuthorizationService } from "@vera/project-authorization";
import type { ProjectDocumentService } from "@vera/project-documents";
import { applyPdfRepresentationMigration, applyPublicCaptureMigration, CapabilitySigner, CaptureService, CaptureServiceError, FileImmutableObjectStore,
  launchCaptureBrowser, LocalPublicPageCaptureWorker, NodePinnedTransport, PooledCaptureDatabase, PUBLIC_CAPTURE_MIGRATION_CHECKSUM,
  PUBLIC_CAPTURE_MIGRATION_NAME, pdfRepresentationMigrationInstalled, PublicEgressGuard, RestrictedRequestCipher, sha256, stableUuid, StaticWorkerAuthorization,
  SystemDnsResolver, type CaptureWorkerRuntime, type LocalCaptureWorkerDependencies } from "@vera/public-page-capture";
import { createPageAuthoringReferencePort } from "./page-authoring.js";
import { createQaPgPool, type QaPgPool } from "./pg-pool.js";
import { readPrivateFile } from "./qa-identity.js";

/**
 * The page capture service an ordinary host runs for itself (#1179), only when its operator names
 * a private file: `{ "version": 1, "databaseUrl", "objectRoot", "secret" }`.
 * Optional youtubeWatchCaptureEnabled is false by default and requires explicit setup.
 *
 * Captures have their own database. The script databases' tables, grants, backups and promotion
 * are exact lists, and a capture never belongs to any of them: a script saves the identity and
 * the digests of the picture it uses, and every read is checked against those.
 */
export interface PageCaptureConfig {
  readonly databaseUrl: string;
  readonly objectRoot: string;
  readonly secret: Buffer;
  readonly youtubeWatchCaptureEnabled?: boolean;
}
export class PageCaptureRefusal extends Error {
  override readonly name = "PageCaptureRefusal";
  // Never name the path, the address or the secret.
  constructor() { super("unsafe page capture configuration"); }
}

const DATABASE = /^\/vera_page_capture(?:_[a-z0-9_]{1,40})?$/u;
const USER = /^[a-z_][a-z0-9_]{0,62}$/u;

export async function loadPageCaptureConfig(path: string, repositoryRoots: readonly string[]): Promise<PageCaptureConfig> {
  try {
    if (!isAbsolute(path)) throw new PageCaptureRefusal();
    const value = JSON.parse(await readPrivateFile(path, repositoryRoots)) as Record<string, unknown> | null;
    if (!value || typeof value !== "object" || !["databaseUrl,objectRoot,secret,version",
        "databaseUrl,objectRoot,secret,version,youtubeWatchCaptureEnabled"].includes(Object.keys(value).sort().join()) ||
        ("youtubeWatchCaptureEnabled" in value && typeof value.youtubeWatchCaptureEnabled !== "boolean") ||
        value.version !== 1 || typeof value.databaseUrl !== "string" || typeof value.objectRoot !== "string" ||
        typeof value.secret !== "string" || !/^[0-9a-f]{64}$/u.test(value.secret)) throw new PageCaptureRefusal();
    const url = new URL(value.databaseUrl);
    if (!["postgres:", "postgresql:"].includes(url.protocol) || url.hostname !== "127.0.0.1" || url.search !== "" || url.hash !== "" ||
        !DATABASE.test(url.pathname) || !USER.test(url.username) || ["postgres", "root"].includes(url.username) || !url.password)
      throw new PageCaptureRefusal();
    new FileImmutableObjectStore(value.objectRoot, repositoryRoots);
    return { databaseUrl: value.databaseUrl, objectRoot: value.objectRoot, secret: Buffer.from(value.secret, "hex"),
      youtubeWatchCaptureEnabled: value.youtubeWatchCaptureEnabled === true };
  } catch { throw new PageCaptureRefusal(); }
}

/** Is this the exact capture schema, with capturing switched on? Never changes either. */
async function admitted(pool: QaPgPool): Promise<boolean> {
  const db = await pool.connect();
  try {
    const { rows } = await db.query<{ checksum: string; enabled: boolean }>(
      `SELECT 'sha256:' || encode(m.checksum,'hex') AS checksum, s.enabled
         FROM vera_schema_migrations m CROSS JOIN public_page_capture_settings s
        WHERE m.migration_name=$1 AND s.setting_name='public_page_capture_execution'`, [PUBLIC_CAPTURE_MIGRATION_NAME]);
    return rows.length === 1 && rows[0]!.enabled && rows[0]!.checksum.endsWith(PUBLIC_CAPTURE_MIGRATION_CHECKSUM.replace(/^sha256:/u, ""));
  } finally { db.release?.(); }
}

export interface PageCaptureHost {
  readonly service: CaptureService;
  close(): Promise<void>;
}
/** Tests give the pool and a guard that opens no socket; everything else is what a host runs. */
export interface PageCaptureParts {
  readonly pool?: QaPgPool;
  readonly guardFactory?: LocalCaptureWorkerDependencies["guardFactory"];
  readonly runtime?: Pick<CaptureWorkerRuntime, "evidenceClass" | "sandbox">;
  readonly browserType?: LocalCaptureWorkerDependencies["browserType"];
  readonly pollMs?: number;
}

export async function openPageCapture(config: PageCaptureConfig, host: {
  auth: ProjectAuthorizationService; documents: ProjectDocumentService; sourceSha: string;
  /** Held while a page is captured, so a backup or update never runs across one. */
  admit?: () => Promise<{ release(): Promise<void> }>;
}, parts: PageCaptureParts = {}): Promise<PageCaptureHost> {
  const pool = parts.pool ?? createQaPgPool({ databaseUrl: config.databaseUrl });
  try {
    if (!await admitted(pool)) throw new PageCaptureRefusal();
    const youtubeWatchCaptureEnabled = config.youtubeWatchCaptureEnabled === true;
    if (youtubeWatchCaptureEnabled) {
      const db = await pool.connect();
      try {
        if (!await pdfRepresentationMigrationInstalled(db)) throw new PageCaptureRefusal();
      } finally { db.release?.(); }
    }
    // Without a working browser every page would wait for ever, so say so now.
    const browser = await launchCaptureBrowser(parts.browserType);
    const browserBuild = "chromium-" + browser.version();
    await browser.close();
    const key = (purpose: string) => Buffer.from(hkdfSync("sha256", config.secret, Buffer.alloc(0), "vera-page-capture/" + purpose, 32));
    const installationId = stableUuid(["page-capture-worker", sha256(key("installation"))]);
    const service = new CaptureService({
      // The script database decides who may do what, never the capture database's own transaction.
      authorization: { authorize: (projectId, principal, action) => host.auth.authorize(projectId, principal, action) },
      database: new PooledCaptureDatabase(pool), objects: new FileImmutableObjectStore(config.objectRoot),
      capabilities: new CapabilitySigner(key("capability")), cipher: new RestrictedRequestCipher(key("request")),
      denialFingerprintKey: key("denial"), references: createPageAuthoringReferencePort(host.documents),
      workerAuthorization: new StaticWorkerAuthorization(new Set([installationId])),
      youtubeWatchCaptureEnabled,
    });

    let closing = false, resting = 0, running: Promise<void> | undefined;
    const waiting = async () => {
      const db = await pool.connect();
      try {
        const { rows } = await db.query("SELECT 1 FROM capture_jobs WHERE state IN ('queued','leased','running') AND ($1::boolean OR capture_profile_version <> 4) LIMIT 1",
          [youtubeWatchCaptureEnabled]);
        return rows.length > 0;
      } finally { db.release?.(); }
    };
    const work = async () => {
      if (!await waiting()) return;
      const lease = await host.admit?.();
      try {
        const worker = new LocalPublicPageCaptureWorker({ protocol: service, youtubeWatchCaptureEnabled, ...(parts.browserType && { browserType: parts.browserType }),
          guardFactory: parts.guardFactory ?? (({ limits }) => new PublicEgressGuard(new SystemDnsResolver(), new NodePinnedTransport(), {
            maxDnsAnswers: limits.dnsAnswers, maxRedirects: limits.redirects, maxResponseBytes: limits.responseBytes,
            timeoutMilliseconds: limits.navigationMilliseconds })),
          runtime: { evidenceClass: "live", sandbox: "process", ...parts.runtime, browserBuild, installationId, os: process.platform,
            resolverName: "system", workerBuildDigest: sha256(host.sourceSha), workerBuildId: host.sourceSha } });
        while (!closing) await worker.runOnce();
      } catch (error) {
        // Nothing left in the queue. Anything else is tried again at the next look.
        if (closing || error instanceof CaptureServiceError && error.code === "capture_worker_unavailable") return;
        resting = Date.now() + 30_000;
        process.stderr.write("Page capture: a capture attempt could not run and will be tried again\n");
      } finally { await lease?.release(); }
    };
    const look = () => {
      if (closing || running || Date.now() < resting) return;
      running = work().catch(() => { resting = Date.now() + 30_000; }).finally(() => { running = undefined; });
    };
    const timer = setInterval(look, parts.pollMs ?? 1_000);
    timer.unref();
    let closed: Promise<void> | undefined;
    return { service, close: () => closed ??= (async () => {
      closing = true;
      clearInterval(timer);
      // An unfinished capture is not kept; its lease runs out and it is captured again.
      let late: NodeJS.Timeout | undefined;
      await Promise.race([running, new Promise(done => { late = setTimeout(done, 10_000); })]);
      clearTimeout(late);
      await pool.close();
    })() };
  } catch {
    await pool.close().catch(() => undefined);
    throw new PageCaptureRefusal();
  }
}

/** One deliberate command: make the capture tables if they are missing, and switch capturing on. */
export async function setUpPageCapture(pool: QaPgPool, youtubeWatchCaptureEnabled = false): Promise<void> {
  const db = await pool.connect();
  try {
    const { rows } = await db.query<{ there: string | null }>("SELECT to_regclass('public_page_capture_settings')::text AS there");
    if (!rows[0]?.there) await applyPublicCaptureMigration(db);
    if (youtubeWatchCaptureEnabled && !await pdfRepresentationMigrationInstalled(db)) {
      // Explicit setup only, with the host stopped. The existing expansion requires
      // execution disabled; leave it disabled if expansion fails.
      await db.query("UPDATE public_page_capture_settings SET enabled=false WHERE setting_name='public_page_capture_execution' AND enabled");
      await applyPdfRepresentationMigration(db);
    }
    await db.query("UPDATE public_page_capture_settings SET enabled=true WHERE setting_name='public_page_capture_execution' AND NOT enabled");
  } finally { db.release?.(); }
  if (!await admitted(pool)) throw new PageCaptureRefusal();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  void (async () => {
    const { protectedCheckoutRoots } = await import("./serve.js");
    const config = await loadPageCaptureConfig(process.env.VERA_PAGE_CAPTURE_FILE ?? "", protectedCheckoutRoots());
    const pool = createQaPgPool({ databaseUrl: config.databaseUrl });
    try { await setUpPageCapture(pool, config.youtubeWatchCaptureEnabled); } finally { await pool.close(); }
    process.stdout.write("Page capture is set up\n");
  })().catch(() => {
    process.stderr.write("Page capture was not set up\n");
    process.exitCode = 1;
  });
}
