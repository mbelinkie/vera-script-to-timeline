import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { readFrontDoorSecret } from "./front-door.js";
import { verifySharedCatalogStartup } from "./migrate.js";
import { createSharedCatalogPgPool } from "./pg-pool.js";
import { loadPageCaptureConfig, type PageCaptureConfig } from "./page-capture.js";
import { parseSharedCatalogConfig, type SharedCatalogConfig } from "./qa-config.js";
import { readPrivateFile } from "./qa-identity.js";
import { protectedCheckoutRoots, RELEASE_MANIFEST, startSharedCatalogServer, type QaRunningServer,
  type SharedCatalogHostInfrastructure } from "./serve.js";
import { SharedAdmissionGate, type AdmissionIdentity } from "./shared-admission-fence.js";
import { sharedResearchOrigin } from "./shared-research.js";
import type { ResearchMediaConfig } from "./research-media-authoring.js";
import type { ScriptPreviewConfig } from "./script-preview-port.js";

/**
 * Research #287: Authoring's own start command in shared mode. Research's host runs it from a
 * built release folder and passes places, never a password or a secret. Everything is checked
 * before a lease is taken, and each missing piece is named; no value is ever repeated.
 */
export class SharedStartRefusal extends Error {
  override readonly name = "SharedStartRefusal";
  constructor(readonly problems: readonly string[]) {
    super("Authoring did not start:\n" + problems.map(p => "  - " + p).join("\n"));
  }
}

const PASSWORD = /^[\x21-\x7e]{16,256}$/u;
const INTAKE_TOKEN = /^[A-Za-z0-9_]{20,255}$/u;
const ROOT = fileURLToPath(new URL("../../../", import.meta.url)).replace(/\/$/u, "");
const ALLOWED = new Set(["MODE", "SHARED_HOST", "SHARED_PORT", "SOURCE_SHA", "SHARED_CONTRACT", "SHARED_DATABASE_PORT",
  "SHARED_PASSWORD_FILE", "SHARED_FRONT_DOOR_SECRET_FILE", "SHARED_COUNTDOWN_ROOT", "SHARED_ADMISSION_ROOT",
  "SHARED_IDENTITY", "SHARED_PENDING_FILE", "SHARED_INTAKE_TOKEN_FILE", "SHARED_PAGE_CAPTURE_FILE", "SHARED_RESEARCH_ORIGIN",
  "SHARED_RESEARCH_MEDIA_ROOT", "SHARED_RESEARCH_EXPORT_ROOT", "SHARED_RESEARCH_PYTHON",
  "SHARED_RESEARCH_PREPARED_ROOT", "SHARED_RESEARCH_PREVIEW_CACHE_ROOT"].map(name => "VERA_STT_" + name));

export function sharedResearchSettings(env: NodeJS.ProcessEnv, cwd: string, defaultPreviewCache?: string): Pick<SharedCatalogHostInfrastructure, "privateResearchOrigin" | "accountResearchMedia" | "accountScriptPreview"> {
  const origin = env.VERA_STT_SHARED_RESEARCH_ORIGIN;
  if (origin === undefined) {
    if (env.VERA_STT_SHARED_RESEARCH_PREVIEW_CACHE_ROOT !== undefined) throw new Error("Preview needs shared Research.");
    return {};
  }
  const privateResearchOrigin = sharedResearchOrigin(origin);
  const { VERA_STT_SHARED_RESEARCH_MEDIA_ROOT: mediaRoot, VERA_STT_SHARED_RESEARCH_PYTHON: python,
    VERA_STT_SHARED_RESEARCH_EXPORT_ROOT: exportRoot, VERA_STT_SHARED_RESEARCH_PREPARED_ROOT: preparedRoot } = env;
  if (mediaRoot === undefined || python === undefined || !isAbsolute(mediaRoot) || !isAbsolute(python) ||
      (exportRoot !== undefined && !isAbsolute(exportRoot)) || (preparedRoot !== undefined && !isAbsolute(preparedRoot))) {
    throw new Error("Invalid shared Research media paths.");
  }
  const cacheRoot = env.VERA_STT_SHARED_RESEARCH_PREVIEW_CACHE_ROOT ?? defaultPreviewCache;
  if (cacheRoot !== undefined && !isAbsolute(cacheRoot)) throw new Error("Invalid shared Preview cache path.");
  const accountScriptPreview: ScriptPreviewConfig | undefined = cacheRoot === undefined ? undefined :
    { projectId: null, mediaRoot, python, cwd, cacheRoot, ...(exportRoot && { exportRoot }) };
  const media = new Map<string, ResearchMediaConfig>();
  return {
    privateResearchOrigin, ...(accountScriptPreview && { accountScriptPreview }),
    accountResearchMedia(this: void, projectId: string) {
      const existing = media.get(projectId);
      if (existing) return existing;
      const config: ResearchMediaConfig = { projectId, mediaRoot, python, cwd,
        ...(exportRoot && { exportRoot }), ...(preparedRoot && { preparedInputs: resolve(preparedRoot, projectId) }) };
      if (media.size >= 1_000) media.delete(media.keys().next().value!);
      media.set(projectId, config);
      return config;
    },
  };
}

/** What this build is, from its own files and never from the host's word for it. */
export function builtRelease(root: string = ROOT): { commit: string; contract: number } {
  let commit: unknown;
  try { commit = (JSON.parse(readFileSync(resolve(root, RELEASE_MANIFEST), "utf8")) as { commit?: unknown }).commit; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  }
  const { contract } = JSON.parse(readFileSync(new URL("../shared-host.json", import.meta.url), "utf8")) as { contract?: unknown };
  if (typeof commit !== "string" || !/^[0-9a-f]{40}$/u.test(commit) || typeof contract !== "number") throw new Error("unreadable release");
  return { commit, contract };
}

/** One Node program runs both services on the Mac, so it may be older than this release needs. */
export function nodeProblem(root: string = ROOT, version: string = process.versions.node): string | undefined {
  const { engines } = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as { engines?: { node?: string } };
  const range = /^>=(\d+)\.(\d+)\.(\d+) <(\d+)$/u.exec(engines?.node ?? "")?.slice(1).map(Number);
  const [major, minor, patch] = version.split(".").map(Number) as [number, number, number];
  if (range) {
    const [a, b, c, below] = range as [number, number, number, number];
    if (major < below && (major > a || (major === a && (minor > b || (minor === b && patch >= c))))) return undefined;
  }
  return `this Authoring release needs Node ${engines?.node ?? "(unknown)"}, but was started with ${version}`;
}

const portIsFree = (port: number) => new Promise<boolean>(done => {
  const probe = createServer().once("error", () => { done(false); });
  probe.listen(port, "127.0.0.1", () => { probe.close(() => { done(true); }); });
});

export async function prepareSharedStart(env: NodeJS.ProcessEnv, root: string = ROOT,
  pageInfrastructure: Pick<SharedCatalogHostInfrastructure, "pageAuthoring" | "pageAuthoringPort"> = {},
): Promise<{
  config: SharedCatalogConfig; infrastructure: SharedCatalogHostInfrastructure;
}> {
  const problems: string[] = [];
  const value = (name: string) => {
    const found = env["VERA_STT_" + name];
    if (!found) problems.push(`VERA_STT_${name} is missing`);
    return found ?? "";
  };
  for (const key of Object.keys(env)) if (key.startsWith("VERA_STT_") && !ALLOWED.has(key)) problems.push(`${key} does not belong in shared mode`);
  const port = Number(value("SHARED_PORT")), databasePort = value("SHARED_DATABASE_PORT");
  if (value("MODE") !== "shared-catalog") problems.push("VERA_STT_MODE must be shared-catalog");
  if (value("SHARED_HOST") !== "127.0.0.1") problems.push("VERA_STT_SHARED_HOST must be 127.0.0.1");
  const path = (name: string) => {
    const found = value(name);
    if (found && !isAbsolute(found)) problems.push(`VERA_STT_${name} must be an absolute path`);
    return found;
  };
  const passwordFile = path("SHARED_PASSWORD_FILE"), secretFile = path("SHARED_FRONT_DOOR_SECRET_FILE");
  const countdownRoot = path("SHARED_COUNTDOWN_ROOT"), admissionRoot = path("SHARED_ADMISSION_ROOT");
  // This optional storage setting is outside the strict host protocol so older
  // Authoring releases can still start with a newer Research launcher.
  const retainedPicturesRoot = env.VERA_SHARED_PICTURES_ROOT;
  if (retainedPicturesRoot !== undefined) try {
    if (!isAbsolute(retainedPicturesRoot)) throw new Error();
    const info = lstatSync(retainedPicturesRoot);
    if (!info.isDirectory() || (info.mode & 0o077) !== 0) throw new Error();
  } catch { problems.push("the retained pictures folder must be an absolute, private directory"); }
  let research: ReturnType<typeof sharedResearchSettings> = {};
  try { research = sharedResearchSettings(env, root, resolve(dirname(passwordFile), "preview-media")); }
  catch {
    problems.push("shared Research needs a private HTTP origin on 127.0.0.1 and absolute media, Python and Preview cache paths");
  }

  const expected = value("SOURCE_SHA"), contract = value("SHARED_CONTRACT");
  let built: ReturnType<typeof builtRelease> | undefined;
  try { built = builtRelease(root); } catch { problems.push("this Authoring release does not say which commit it was built from"); }
  if (built && expected && built.commit !== expected)
    problems.push(`versions do not match: this is Authoring ${built.commit.slice(0, 12)}, but ${expected.slice(0, 12)} was opened with Research`);
  if (built && contract && String(built.contract) !== contract)
    problems.push(`versions do not match: Authoring speaks host contract ${built.contract}, Research expects ${contract}`);

  const node = nodeProblem();
  if (node) problems.push(node);

  let roots: readonly string[] = [root];
  try { roots = protectedCheckoutRoots(root); } catch { problems.push("this Authoring folder is neither a built release nor a checkout"); }
  // A missing file and a readable one are different repairs, so say which.
  const secret = async (file: string, label: string, read: () => Promise<string>) => {
    if (!file || !isAbsolute(file)) return "";
    try { return await read(); } catch {
      let why = "must be an owner-only file (chmod 600), outside both checkouts, holding only its value";
      try {
        const info = lstatSync(file);
        if (!info.isFile()) why = "is not an ordinary file";
        else if ((info.mode & 0o077) !== 0) why = "can be read by other people on this Mac (chmod 600)";
      } catch { why = "is missing"; }
      problems.push(`${label} ${why}`);
      return "";
    }
  };
  const password = await secret(passwordFile, "the Authoring database password file", async () => {
    const read = (await readPrivateFile(passwordFile, roots)).replace(/\r?\n$/u, "");
    if (!PASSWORD.test(read)) throw new Error();
    return read;
  });
  await secret(secretFile, "the front-door secret file", () => readFrontDoorSecret(secretFile, roots));
  // Optional: without it "Report a problem" says it is not set up. Named but unusable is a refusal.
  const intakeFile = env.VERA_STT_SHARED_INTAKE_TOKEN_FILE;
  if (intakeFile !== undefined && !isAbsolute(intakeFile)) problems.push("VERA_STT_SHARED_INTAKE_TOKEN_FILE must be an absolute path");
  const intakeToken = intakeFile === undefined ? "" : await secret(intakeFile, "the problem report token file", async () => {
    const read = (await readPrivateFile(intakeFile, roots)).replace(/\r?\n$/u, "");
    if (!INTAKE_TOKEN.test(read)) throw new Error();
    return read;
  });
  // Optional in the same way: without it a page can't be captured.
  const captureFile = env.VERA_STT_SHARED_PAGE_CAPTURE_FILE;
  let pageCapture: PageCaptureConfig | undefined;
  if (captureFile !== undefined) try { pageCapture = await loadPageCaptureConfig(captureFile, roots); }
  catch { problems.push("the page capture file, or the private folder it names, is missing or not usable (chmod 600 and 700, outside both checkouts)"); }
  if (countdownRoot) try {
    const info = lstatSync(countdownRoot);
    if (!info.isDirectory() || (info.mode & 0o777) !== 0o700 || realpathSync(countdownRoot) !== countdownRoot) throw new Error();
  } catch { problems.push("the countdown folder is missing or not private (chmod 700)"); }

  let identity: AdmissionIdentity | undefined;
  try {
    identity = JSON.parse(value("SHARED_IDENTITY")) as AdmissionIdentity;
    if (typeof identity.database.databaseName !== "string") throw new Error();
  } catch { identity = undefined; problems.push("VERA_STT_SHARED_IDENTITY does not name one opened database"); }
  if (identity && admissionRoot && isAbsolute(admissionRoot)) {
    let state;
    try { state = await new SharedAdmissionGate(admissionRoot).current(); } catch { problems.push("the shared gate cannot be read"); }
    if (state && (state.mode !== "open" || state.epoch !== identity.epoch || state.deployment !== identity.deployment ||
        state.database.databaseOid !== identity.database.databaseOid || state.database.databaseName !== identity.database.databaseName ||
        state.database.systemIdentifier !== identity.database.systemIdentifier))
      problems.push("the shared gate is closed, or open for another database: a backup, update or restore is running or needs recovery");
    else if (!state) problems.push("the shared catalog has never been opened");
  }
  if (problems.length || !identity || !built) throw new SharedStartRefusal(problems);
  let config: SharedCatalogConfig;
  try {
    config = parseSharedCatalogConfig({ VERA_STT_MODE: "shared-catalog", VERA_STT_SHARED_HOST: "127.0.0.1", VERA_STT_SHARED_PORT: String(port),
      VERA_STT_SOURCE_SHA: expected, VERA_STT_SHARED_DATABASE_URL:
        `postgresql://vera_authoring_runtime:${encodeURIComponent(password)}@127.0.0.1:${databasePort}/${identity.database.databaseName}` },
    built.commit, identity.database);
  } catch { throw new SharedStartRefusal(["the port or database settings are not usable"]); }
  if (!await portIsFree(port)) throw new SharedStartRefusal([`port ${port} is already in use by another program`]);
  // The same check the server makes, but before a lease that a refusal would leave behind.
  const pool = createSharedCatalogPgPool(config, () => undefined);
  try {
    const client = await pool.connect().catch(() => { throw new SharedStartRefusal(["PostgreSQL did not accept the Authoring login: check that it runs, and authoring.password"]); });
    client.release?.();
    await verifySharedCatalogStartup(pool, config);
  } catch (error) {
    throw error instanceof SharedStartRefusal ? error :
      new SharedStartRefusal(["the database's migrations or privileges are not the ones this Authoring release needs"]);
  } finally { await pool.close(); }
  const pendingFile = env.VERA_STT_SHARED_PENDING_FILE;
  return { config, infrastructure: { ...(pageCapture && { pageCapture }), ...pageInfrastructure,
    countdownRoot, frontDoorSecretFile: secretFile, ...research,
    ...(retainedPicturesRoot !== undefined && { retainedPicturesRoot }),
    // #1186: Show contributions. Research's front door does not count these background looks as activity.
    contributions: true,
    // #2605: join the page's files at start; Research keeps them in the browser.
    pageBundle: true,
    admission: { root: admissionRoot, identity }, ...(pendingFile !== undefined && { pendingFile }),
    ...(intakeToken && { problemReports: { token: intakeToken } }) } };
}

async function main(): Promise<void> {
  if (process.argv[2] === "--check") {
    const node = nodeProblem();
    if (node) throw new SharedStartRefusal([node]);
    process.stdout.write(JSON.stringify(builtRelease()) + "\n");
    return;
  }
  const { config, infrastructure } = await prepareSharedStart(process.env);
  const running: QaRunningServer = await startSharedCatalogServer(config, infrastructure).catch(() => {
    throw new SharedStartRefusal(["the service refused to start after every check passed: the gate or the database changed meanwhile"]);
  });
  process.stdout.write(`Authoring (shared) listening on 127.0.0.1:${config.port}\n`);
  let stopping = false;
  const stop = () => { stopping = true; void running.stop().then(() => { process.exit(0); }, () => { process.exit(1); }); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  // The server stops itself when the database goes away. Leave, so launchd starts it again.
  running.server.once("close", () => { if (!stopping) void running.stop().catch(() => undefined).finally(() => { process.exit(1); }); });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  void main().catch((error: unknown) => {
    process.stderr.write((error instanceof SharedStartRefusal ? error.message : "Authoring did not start") + "\n");
    process.exitCode = 1;
  });
}
