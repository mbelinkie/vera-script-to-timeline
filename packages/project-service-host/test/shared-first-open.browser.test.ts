import { randomUUID } from "node:crypto";
import { ProjectAuthorizationService } from "@vera/project-authorization";
import { ProjectDocumentService } from "@vera/project-documents";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSharedCatalogPgPool, type QaPgPool } from "../src/pg-pool.js";
import { hasPostgres } from "./disposable-postgres.js";
import { catalogRoles, sharedNextHost, type CatalogPerson, type SharedNextHost } from "./shared-next-host.js";

// Research #286: a catalog project gets its script the first time Authoring opens it.
describe.skipIf(!hasPostgres)("the first open of a catalog project", () => {
  let h: SharedNextHost, other: QaPgPool, elsewhere: ProjectDocumentService;
  let generation = 1000;
  beforeAll(async () => {
    h = await sharedNextHost();
    // A second process's connections, under the same restricted login.
    other = createSharedCatalogPgPool(h.config);
    elsewhere = new ProjectDocumentService(other, new ProjectAuthorizationService(other, undefined, "shared-catalog"));
  }, 120_000);
  afterAll(async () => { await other?.close(); await h?.stop(); }, 60_000);

  const create = async (members: readonly CatalogPerson[] = ["owner"], name = "Brand new") => {
    const id = randomUUID();
    await h.admin.query("INSERT INTO public.projects VALUES($1,$2)", [id, name]);
    for (const who of members) await h.admin.query("INSERT INTO public.project_members VALUES($1,$2,$3,$4)", [id, h.ids[who], who, generation++]);
    return id;
  };
  const stored = async (id: string) => (await h.admin.query<Record<string, number>>(`SELECT
    (SELECT count(*)::int FROM stt_authoring.stt_projects WHERE id=$1) AS projects,
    (SELECT count(*)::int FROM stt_authoring.stt_document_heads WHERE project_id=$1) AS heads,
    (SELECT count(*)::int FROM stt_authoring.stt_document_revisions WHERE project_id=$1) AS revisions,
    (SELECT count(*)::int FROM stt_authoring.stt_project_settings WHERE project_id=$1) AS settings,
    (SELECT count(*)::int FROM stt_authoring.stt_settings_revisions WHERE project_id=$1) AS "settingsRevisions",
    (SELECT count(*)::int FROM stt_authoring.vera_project_members WHERE project_id=$1) AS members,
    (SELECT count(*)::int FROM stt_authoring.vera_project_membership_audit WHERE project_id=$1) AS audit`, [id])).rows[0];
  const one = { projects: 1, heads: 1, revisions: 1, settings: 1, settingsRevisions: 1, members: 0, audit: 0 };
  const none = { projects: 0, heads: 0, revisions: 0, settings: 0, settingsRevisions: 0, members: 0, audit: 0 };
  const open = (who: CatalogPerson, id: string) => h.call(who, `/projects/${id}/open`, "POST", {});

  it("makes one script however many tabs and processes open it at once, and no member row", async () => {
    const id = await create(["owner", "editor"]);
    const opened = await Promise.all(Array.from({ length: 12 }, (_, i) =>
      (i % 2 ? h.documents : elsewhere).openCatalogProject(id, h.as(i % 3 ? "owner" : "editor"))));
    expect(new Set(opened.map(o => o.documentId)).size).toBe(1);
    expect(opened.filter(o => o.created)).toHaveLength(1);
    expect(await stored(id)).toEqual(one);
    const again = await h.documents.openCatalogProject(id, h.as("owner"));
    expect(again).toMatchObject({ created: false, documentId: opened[0]!.documentId, documentDigest: opened[0]!.documentDigest });
    // The server made the document id; it is not the project's.
    expect(again.documentId).not.toBe(id);
    expect(await stored(id)).toEqual(one);
  });

  it("opens many different new projects at once without one refusing another", async () => {
    const ids = await Promise.all(Array.from({ length: 12 }, () => create()));
    const opened = await Promise.all(ids.map((id, i) => (i % 2 ? h.documents : elsewhere).openCatalogProject(id, h.as("owner"))));
    expect(opened.every(o => o.created)).toBe(true);
    expect(new Set(opened.map(o => o.documentId)).size).toBe(ids.length);
  }, 30_000);

  it("lets every catalog role open it through the browser gateway without a document lease", async () => {
    for (const who of catalogRoles) {
      const id = await create([who]);
      expect((await h.call(who, "/projects/" + id)).status, who).toBe(404);
      const first = await open(who, id);
      expect(first.status, who).toBe(201);
      expect(await first.json()).toMatchObject({ created: true, documentRevision: 0, project: { projectId: id, title: "Brand new", projectVersion: 1 } });
      expect((await open(who, id)).status).toBe(200);
      for (const path of ["", "/document", "/settings", "/comments"]) expect((await h.call(who, `/projects/${id}${path}`)).status, who + path).toBe(200);
      expect(await stored(id)).toEqual(one);
    }
  });

  it("stores nothing for a stranger, a removed or disabled person, or a request without its checks", async () => {
    const id = await create(["owner", "editor"]);
    expect((await open("viewer", id)).status).toBe(403);
    await h.admin.query("DELETE FROM public.project_members WHERE project_id=$1 AND user_id=$2", [id, h.ids.editor]);
    expect((await open("editor", id)).status).toBe(403);
    expect((await open("owner", randomUUID())).status).toBe(403);
    await h.admin.query("UPDATE public.users SET admission_disabled=true WHERE id=$1", [h.ids.owner]);
    try {
      expect((await open("owner", id)).status).toBe(403);
      await expect(elsewhere.openCatalogProject(id, h.as("owner"))).rejects.toMatchObject({ status: 403 });
    } finally { await h.admin.query("UPDATE public.users SET admission_disabled=false WHERE id=$1", [h.ids.owner]); }
    for (const extra of [{ "x-vera-csrf": "wrong" }, { origin: "https://elsewhere.invalid" }] as Record<string, string>[]) {
      expect((await h.call("owner", `/projects/${id}/open`, "POST", {}, extra)).status).toBe(403);
    }
    expect((await h.call("owner", `/projects/${id}/open`, "POST", { documentId: randomUUID() })).status).toBe(400);
    expect((await h.call("owner", `/projects/${id}/open`)).status).toBe(404);
    expect(await stored(id)).toEqual(none);
  });

  it("stores all of a script or none of it", async () => {
    const id = await create();
    await h.admin.query(`CREATE FUNCTION stt_authoring.synthetic_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic'; END $$;
      CREATE TRIGGER synthetic_failure BEFORE INSERT ON stt_authoring.stt_settings_revisions FOR EACH ROW EXECUTE FUNCTION stt_authoring.synthetic_failure()`);
    try { await expect(h.documents.openCatalogProject(id, h.as("owner"))).rejects.toMatchObject({ status: 503 }); }
    finally { await h.admin.query("DROP FUNCTION stt_authoring.synthetic_failure() CASCADE"); }
    expect(await stored(id)).toEqual(none);
    expect((await h.documents.openCatalogProject(id, h.as("owner"))).created).toBe(true);
    expect(await stored(id)).toEqual(one);
  });

  it("orders an open against a removal: whichever commits first decides", async () => {
    const waiting = async (text: string) => {
      await expect.poll(async () => (await h.admin.query(
        "SELECT 1 FROM pg_stat_activity WHERE usename='vera_authoring_runtime' AND wait_event_type='Lock' AND query LIKE $1", [`%${text}%`])).rows.length).toBe(1);
    };
    // Its own connection: inside a transaction, the activity view above would not refresh.
    const db = new pg.Client({ connectionString: h.adminUrl });
    await db.connect();
    try {
      const removed = await create();
      await db.query("BEGIN");
      await db.query("DELETE FROM public.project_members WHERE project_id=$1", [removed]);
      const late = h.documents.openCatalogProject(removed, h.as("owner")).catch((error: unknown) => error);
      await waiting("lock_authoring_membership");
      await db.query("COMMIT");
      expect(await late).toMatchObject({ status: 403 });
      expect(await stored(removed)).toEqual(none);

      // The open holds the member while it waits for another tab's insert, so a removal cannot pass it.
      const kept = await create();
      await db.query("BEGIN");
      await db.query("INSERT INTO stt_authoring.stt_projects(id,title,created_by,client_create_request_id,create_request_digest) VALUES($1,'Other tab',$2,$3,$4)",
        [kept, h.ids.owner, randomUUID(), "sha256:" + "0".repeat(64)]);
      const first = h.documents.openCatalogProject(kept, h.as("owner"));
      await waiting("INSERT INTO stt_projects");
      await expect(h.admin.query("SELECT 1 FROM public.project_members WHERE project_id=$1 FOR UPDATE NOWAIT", [kept])).rejects.toMatchObject({ code: "55P03" });
      await db.query("ROLLBACK");
      expect((await first).created).toBe(true);
      expect(await stored(kept)).toEqual(one);
    } finally { await db.end(); }
  }, 20_000);

  it("previews a brand-new project", async () => {
    const id = await create();
    const { documentRevision, documentDigest } = await h.documents.openCatalogProject(id, h.as("owner"));
    const response = await h.call("owner", `/projects/${id}/builds`, "POST", { buildClass: "preview", mode: "free", expectedRevision: documentRevision,
      expectedDigest: documentDigest, idempotencyKey: randomUUID(), selectedSources: [], render: false, delivery: false });
    expect(await response.json()).toMatchObject({ status: "queued", reasonCode: null });
    expect((await h.admin.query("SELECT 1 FROM stt_authoring.stt_build_preflight_refusals WHERE project_id=$1", [id])).rows).toEqual([]);
    // Nothing was chosen, so today's defaults are not frozen into the project.
    const { settings } = await h.documents.getSettings(id, h.as("owner"));
    expect(Object.keys(settings!).sort()).toEqual(["id", "projectId", "schemaVersion", "settingsHash", "version"]);
  });

  it("shows the catalog's name at once after a rename and writes no copy", async () => {
    const id = await create(["owner", "viewer"], "First name");
    await h.documents.openCatalogProject(id, h.as("owner"));
    await h.admin.query("UPDATE public.projects SET name='Second name',version=7 WHERE id=$1", [id]);
    for (const who of ["owner", "viewer"] as const) {
      expect(await (await h.call(who, "/projects/" + id)).json()).toMatchObject({ project: { title: "Second name", projectVersion: 7 } });
    }
    expect((await h.admin.query("SELECT title FROM stt_authoring.stt_projects WHERE id=$1", [id])).rows).toEqual([{ title: "First name" }]);
    expect((await h.admin.query("SELECT 1 FROM stt_authoring.stt_project_title_mutations WHERE project_id=$1", [id])).rows).toEqual([]);
  });

  it("opens a brand-new project in two tabs with no further step", async () => {
    const id = await create();
    const pages = await Promise.all([h.open("owner", "", id), h.open("owner", "", id)]);
    for (const page of pages) expect(await page.locator("body").innerText()).toContain("Brand new");
    expect(await stored(id)).toMatchObject({ projects: 1, heads: 1, settings: 1, members: 0 });
    for (const page of pages) await page.context().close();
    expect(h.errors).toEqual([]);
  }, 60_000);

  it("opens a project whose script another tab made between this page's two reads", async () => {
    const id = await create();
    expect((await h.call("owner", `/projects/${id}/open`, "POST", {})).status).toBe(201);
    let early = 0;
    const page = await h.open("owner", "", id, async page => {
      // The project is there already; the script's own read was a moment too soon.
      await page.route(`**/authoring/projects/${id}/document`, async route => {
        if (early++) await route.continue(); else await route.fulfill({ status: 404, json: { error: "not_found" } });
      });
    });
    expect(early).toBeGreaterThan(1);
    expect(await page.locator("body").innerText()).toContain("Brand new");
    await page.context().close();
  }, 60_000);
});
