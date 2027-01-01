import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { applyProjectAuthorizationMigration, ProjectAuthorizationService, type SqlClient } from "@vera/project-authorization";
import { applyProjectBuildsMigration } from "@vera/project-builds";
import { applyProjectCommentsMigration, applyProjectContributionReviewMigration, applyProjectDocumentsMigration, applyProjectHistoryMigration,
  applyProjectIdeasMigration, applyProjectPresenterRecordingsMigration, applyProjectSubtitleCopiesMigration, applyProjectDictionaryMigration, ProjectDocumentService,
  type ResearchAuthorizedReadPort } from "@vera/project-documents";
import { applyProjectCollaborationMigration } from "@vera/project-collaboration";
import type { PrincipalRef } from "@vera/contracts";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { startQaServer, type QaHostInfrastructure } from "../src/serve.js";
import type { QaPgPool } from "../src/pg-pool.js";
import type { AccountMode } from "../src/account-session.js";
import type { AuthoringResearchCatalog } from "../src/authoring.js";
import type { ResearchMediaConfig } from "../src/research-media-authoring.js";
import type { PageAuthoringInfrastructure } from "../src/page-authoring.js";
import type { PreviewVoice } from "../src/preview-voice.js";
import type { ResearchReaders } from "../src/research-readers.js";
import type { LocalFilesConfig } from "../src/local-file-authoring.js";
import type { ProblemReportConfig } from "../src/problem-reports.js";
import type { PresenterImportConfig } from "../src/presenter-import.js";
import { unusedLoopbackPort } from "./loopback-port.js";

/** Only the disposable runtime proof uses the legacy QA authoring mount. */
interface QaAuthoringFixture {
  catalog: AuthoringResearchCatalog;
  media?: (projectId: string) => ResearchMediaConfig;
}

/** Synthetic credentials never accepted outside this disposable harness. */
export async function accountFixture(unconfigured = false, collaborationMaterializeDelayMs?: number,
  researchChoiceReadPort?: ResearchAuthorizedReadPort, qaAuthoring?: QaAuthoringFixture,
  problemReports?: ProblemReportConfig, pageAuthoring?: PageAuthoringInfrastructure, countdownRoot?: string, displayNames?: Readonly<Record<string, string>>, localIdentity = false, researchReaders?: ResearchReaders,
  database?: { db: PGlite; pool: QaPgPool },
  accountInfrastructure?: Pick<QaHostInfrastructure, "accountResearchCatalog" | "scriptPreview" | "researchMedia" | "youtubePresentationSelection" | "youtubePresentationCapture" | "presenterAvailability" | "acceptedSources" | "evidenceInspector" | "quoteTemplates" | "resolveCheck"> & {
    buildRequestEmail?: {
      sender: NonNullable<QaHostInfrastructure["buildRequestEmail"]>["sender"];
      accounts: Readonly<Record<string, string>>;
      beforeDirectoryRead?: () => Promise<void>;
    };
  },
  seed?: ScriptDocumentV2, localFiles?: LocalFilesConfig, previewVoice?: PreviewVoice,
  presenter?: { imports: PresenterImportConfig; edit: (document: ScriptDocumentV2) => void },
  contributionSigningKey?: Uint8Array) {
  const localMode = qaAuthoring !== undefined || localIdentity;
  // A measurement may bring its own disposable database and real connection pool.
  const db = database?.db ?? new PGlite(); await db.waitReady;
  let previous = Promise.resolve();
  const pool: QaPgPool = database?.pool ?? { connect: async () => {
    const wait = previous;
    let unlock = () => {};
    previous = new Promise<void>((resolve) => { unlock = resolve; }); await wait;
    return { query: async <R>(sql: string, parameters?: readonly unknown[]) =>
      await db.query<R>(sql, parameters ? [...parameters] : []),
    exec: async (sql: string) => await db.exec(sql), release: unlock } satisfies SqlClient;
  }, close: async () => await db.close() };
  const directory = await mkdtemp(join(tmpdir(), "vera-account-"));
  let setupHost: Awaited<ReturnType<typeof startQaServer>> | undefined;
  try {
    const { buildRequestEmail, ...otherInfrastructure } = accountInfrastructure ?? {};
    const tokens = new Map<string, string>();
    const subjects = new Map<string, string>();
    const sessions = new Map<string, { sessionId: string; authorization: string; csrfToken: string }>();
    const cookies: Record<string, string> = {};
    const bearers: Record<string, string> = {};
    for (const who of ["owner", "editor", "researcher", "viewer", "outsider"]) {
      subjects.set(who, buildRequestEmail ? randomUUID() : who);
      const bearer = randomBytes(32).toString("hex"); tokens.set(`Bearer ${bearer}`, who);
      const cookie = randomBytes(32).toString("hex"); cookies[who] = `qa_account=${cookie}`;
      bearers[who] = `Bearer ${bearer}`;
      sessions.set(cookies[who], { sessionId: cookie, authorization: `Bearer ${bearer}`,
        csrfToken: randomBytes(32).toString("hex") });
    }
    const qaToken = localMode ? bearers.editor!.slice("Bearer ".length) : randomBytes(32).toString("hex");
    const qaIssuer = "urn:vera:stt:development-qa";
    const identityFile = join(directory, "identity.json");
    const credential = (subject: string, token: string) => ({
      tokenSha256: createHash("sha256").update(token).digest("hex"),
      issuer: qaIssuer, subject, ...(displayNames?.[subject] !== undefined ? { displayName: displayNames[subject] } : {}),
    });
    await writeFile(identityFile, JSON.stringify({ version: 1, credentials: localMode
      ? Object.entries(bearers).map(([subject, bearer]) => credential(subject, bearer.slice("Bearer ".length)))
      : [credential("local-qa-only", qaToken)],
    }), { mode: 0o600 });
    const accountCookie = (request: Request) => (request.headers.get("cookie") ?? "").split(";")
      .map(cookie => cookie.trim()).find(cookie => cookie.startsWith("qa_account=")) ?? "";
    const mode: AccountMode = {
      identity: { authenticate: (request) => {
        const who = tokens.get(request.headers.get("authorization") ?? "");
        if (!who) return Promise.reject(new Error("unverified"));
        return Promise.resolve({ issuer: "https://account.synthetic.test", subject: subjects.get(who)! });
      }, ...(displayNames && {
        displayNameFor(issuer: string, subject: string) {
          const owner = [...subjects].find(([, verified]) => verified === subject)?.[0];
          return issuer === "https://account.synthetic.test" && owner ? displayNames[owner] : undefined;
        },
      }) },
      ...(!unconfigured && { sessions: {
        session: (request: Request) => Promise.resolve(sessions.get(accountCookie(request)) ?? null),
        signIn: () => Promise.resolve(Response.json({ url: "/synthetic-login" })),
        signOut: (request: Request) => {
          sessions.delete(accountCookie(request));
          return Promise.resolve(Response.json({ signedOut: true }));
        },
      } }),
    };
    const projectId = seed?.projectId ?? randomUUID();
    const researchMedia = qaAuthoring?.media?.(projectId);
    const port = await unusedLoopbackPort();
    const origin = `http://127.0.0.1:${port}`;
    if (buildRequestEmail) {
      // Research's verified account projection (catalog migration 0057).
      await db.exec("CREATE TABLE public.verified_member_emails(user_id uuid PRIMARY KEY, email text, observed_at timestamptz NOT NULL)");
      for (const [who, address] of Object.entries(buildRequestEmail.accounts)) {
        await db.query("INSERT INTO public.verified_member_emails VALUES($1,$2,now())", [subjects.get(who), address]);
      }
    }
    const startHost = (migrate: boolean) => startQaServer({ deploymentMode: "development-qa", bindHost: "127.0.0.1", port,
      sourceSha: "a".repeat(40), databaseUrl: "postgresql://qa:synthetic@127.0.0.1:5432/vera_stt_qa_account",
      databaseName: "vera_stt_qa_account", databaseUser: "qa", identityFile, authoringToken: qaToken,
    }, { ...(localMode ? (qaAuthoring ? { researchCatalog: qaAuthoring.catalog } : {}) : { accountMode: mode }),
      ...(researchMedia && { researchMedia }),
      ...(collaborationMaterializeDelayMs !== undefined && { collaborationMaterializeDelayMs }),
      ...(researchChoiceReadPort && { researchChoiceReadPort }),
      ...(researchReaders && { researchReaders }),
      ...(problemReports && { problemReports }),
      ...(pageAuthoring && { pageAuthoring }),
      ...(countdownRoot && { countdownRoot }),
      ...(localFiles && { localFiles }),
      ...(presenter && { presenterImport: presenter.imports }),
      ...otherInfrastructure, ...(buildRequestEmail && { buildRequestEmail: {
        origin, sender: buildRequestEmail.sender, accountDirectory: { async connect() {
          await buildRequestEmail.beforeDirectoryRead?.();
          return await pool.connect();
        } },
      } }),
      ...(previewVoice && { previewVoice }),
      ...(contributionSigningKey && { contributionSigningKey }),
      // The fixture owns the disposable DB; stopping a host must not destroy it.
      createPool: () => ({ ...pool, close: () => Promise.resolve() }), migrate: async () => {
      if (!migrate) return [];
      await applyProjectAuthorizationMigration(db); await applyProjectDocumentsMigration(db);
      await applyProjectCommentsMigration(db); await applyProjectHistoryMigration(db);
      await applyProjectIdeasMigration(db); await applyProjectSubtitleCopiesMigration(db);
      await applyProjectPresenterRecordingsMigration(db);
      await applyProjectDictionaryMigration(db);
      await applyProjectBuildsMigration(db); await applyProjectCollaborationMigration(db);
      if (contributionSigningKey) await applyProjectContributionReviewMigration(db);
      return [];
    } });
    let host = await startHost(true);
    setupHost = host;
    const auth = new ProjectAuthorizationService(pool);
    const documents = new ProjectDocumentService(pool, auth, accountInfrastructure?.quoteTemplates);
    const actors: Record<string, PrincipalRef> = Object.fromEntries(await Promise.all(Object.keys(cookies).map(async (who) => [who,
      await auth.resolveActor({ issuer: localMode ? qaIssuer : "https://account.synthetic.test", subject: localMode ? who : subjects.get(who)! })] as const)));
    const document = seed ? structuredClone(seed) : (JSON.parse(readFileSync(new URL(
      "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2 }).document;
    document.projectId = projectId; document.id = seed?.id ?? randomUUID(); document.title = "Synthetic account script";
    presenter?.edit(document);
    await documents.createProject(actors.owner!, { projectId, title: document.title, clientRequestId: randomUUID(), document });
    await auth.changeMembership(projectId, actors.owner!, actors.editor!.principalId, "editor");
    await auth.changeMembership(projectId, actors.owner!, actors.viewer!.principalId, "viewer");
    return { origin, projectId, document, auth, documents, actors, cookies, bearers, mode, qaToken,
      addResearcher: () => auth.changeMembership(projectId, actors.owner!, actors.researcher!.principalId, "researcher"),
      get host() { return host; }, db, pool, sessions,
      restart: async () => { await host.stop(); host = await startHost(false); },
      stop: async () => {
        try { await host.stop(); }
        finally { try { await pool.close(); } finally { await rm(directory, { recursive: true, force: true }); } }
      },
      request: (path: string, who = "owner", options: RequestInit = {}) => fetch(origin + path, {
        ...options, headers: { cookie: cookies[who]!, "sec-fetch-site": "same-origin", "x-vera-authoring": "1",
          origin, "x-vera-csrf": sessions.get(cookies[who]!)?.csrfToken ?? "", ...options.headers,
        },
      }),
    };
  } catch (error) {
    try { await setupHost?.stop(); }
    finally { try { await pool.close(); } finally { await rm(directory, { recursive: true, force: true }); } }
    throw error;
  }
}

/** /next/ reads the saved comments again every few seconds while it is visible (#1075). A test that
 * counts or replaces one particular read holds that off; next-comment-edit.test.ts covers it. */
export async function holdCommentRefresh(context: import("playwright").BrowserContext) {
  await context.addInitScript(() => { Object.defineProperty(document, "hidden", { get: () => true }); });
}

// A presence handshake issues an ephemeral ticket without changing the saved script.
export function isPresenceTicket(request: import("playwright").Request,
  h: Awaited<ReturnType<typeof accountFixture>>, actor: "owner" | "editor" | "researcher" | "viewer") {
  if (request.method() !== "POST" ||
      request.url() !== h.origin + "/authoring/projects/" + h.projectId + "/collaboration-ticket") return false;
  const body: unknown = request.postDataJSON();
  return !!body && typeof body === "object" && "actorId" in body && "membershipVersion" in body &&
    body.actorId === h.actors[actor]!.principalId && body.membershipVersion === 1 &&
    Object.keys(body).length === 2;
}
