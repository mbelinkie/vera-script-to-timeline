import { randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";

import { ProjectAuthorizationService, type SqlPool } from "@vera/project-authorization";
import { CollaborationConnection, CollaborationHub, encodeMessage, type LiveStatus,
  type ProjectCollaborationService, type Message } from "@vera/project-collaboration";
import pg from "pg";
import { expect, it, vi } from "vitest";

const url = process.env.VERA1256_SYNTHETIC_PG_URL;
const postgres = url ? it : it.skip;

function barrier() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

postgres("restricted PostgreSQL delivery orders FIFO enqueue and removal using independent sessions", async () => {
  const target = new URL(url!);
  // This test creates tables and a throwaway login. Never point it at a
  // project database; the managed focused script supplies a unique empty DB.
  if (target.hostname !== "127.0.0.1" || !/^\/vera1256_test_[a-z0-9_]+$/u.test(target.pathname)) {
    throw new Error("synthetic PostgreSQL database required");
  }
  const role = "vera1256_test_" + randomUUID().replaceAll("-", "");
  const admin = new pg.Client({connectionString:url!});
  await admin.connect();
  const projectId = randomUUID(), actorId = randomUUID();
  const principal = {principalKind:"user" as const,principalId:actorId};
  let backend: pg.Pool | undefined;
  let writer: pg.Client | undefined;
  const commitArrived = barrier(), allowCommit = barrier();
  let holdCommit = false, deliveryPid = 0;
  let deliveryStarted: ReturnType<typeof barrier> | undefined;
  let hub: CollaborationHub | undefined;
  try {
    expect((await admin.query<{n:number}>("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'")).rows[0]?.n).toBe(0);
    await admin.query(`
      CREATE TABLE public.users(id uuid PRIMARY KEY,admission_disabled boolean NOT NULL DEFAULT false,admission_generation bigint NOT NULL DEFAULT 0);
      CREATE TABLE public.projects(id uuid PRIMARY KEY);
      CREATE TABLE public.project_members(project_id uuid NOT NULL,user_id uuid NOT NULL,role text NOT NULL,
        version integer NOT NULL,PRIMARY KEY(project_id,user_id));
      CREATE SCHEMA stt_authoring;
      CREATE TABLE stt_authoring.vera_identity_actors(id uuid PRIMARY KEY,issuer text,subject text,disabled_at timestamptz);
      CREATE TABLE stt_authoring.vera_archived_actors(actor_id uuid PRIMARY KEY);
      CREATE TABLE stt_authoring.vera_archived_projects(project_id uuid PRIMARY KEY);
      CREATE FUNCTION public.lock_authoring_membership(p uuid,u uuid)
        RETURNS TABLE(stored_role text,generation integer,admission_generation bigint)
        LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$ BEGIN
          PERFORM id FROM public.users WHERE id=u FOR SHARE;
          RETURN QUERY SELECT m.role,m.version,a.admission_generation FROM public.project_members m
            JOIN public.users a ON a.id=m.user_id JOIN public.projects p0 ON p0.id=m.project_id
            WHERE m.project_id=p AND m.user_id=u AND NOT a.admission_disabled FOR SHARE OF m;
        END $$;
      REVOKE ALL ON FUNCTION public.lock_authoring_membership(uuid,uuid) FROM PUBLIC;
      CREATE ROLE ${role} LOGIN NOINHERIT;
      GRANT USAGE ON SCHEMA public,stt_authoring TO ${role};
      GRANT SELECT ON ALL TABLES IN SCHEMA public,stt_authoring TO ${role};
      GRANT EXECUTE ON FUNCTION public.lock_authoring_membership(uuid,uuid) TO ${role};
    `);
    await admin.query("INSERT INTO public.users(id) VALUES($1)",[actorId]);
    await admin.query("INSERT INTO public.projects VALUES($1)",[projectId]);
    await admin.query("INSERT INTO public.project_members VALUES($1,$2,'viewer',1)",[projectId,actorId]);
    await admin.query("INSERT INTO stt_authoring.vera_identity_actors VALUES($1,'vera-catalog',$1::uuid::text,NULL)",[actorId]);
    target.username = role;
    backend = new pg.Pool({connectionString:target.toString(),max:2});
    writer = new pg.Client({connectionString:url!});
    await writer.connect();
    const writerPid = Number((await writer.query<{id:number}>("SELECT pg_backend_pid() AS id")).rows[0]?.id);
    const pool:SqlPool = {connect:async () => {
      const client = await backend!.connect();
      await client.query("SET search_path TO pg_catalog,stt_authoring,pg_temp");
      deliveryPid = Number((await client.query<{id:number}>("SELECT pg_backend_pid() AS id")).rows[0]?.id);
      deliveryStarted?.release();
      return {
        query:async <R>(sql:string,parameters?:readonly unknown[]) => {
          if (holdCommit && sql === "COMMIT") {
            commitArrived.release();
            await allowCommit.wait;
          }
          const result = await client.query(sql,parameters ? [...parameters] : []);
          return {rows:result.rows as R[]};
        },
        release:() => client.release(),
      };
    }};
    const auth = new ProjectAuthorizationService(pool,undefined,"shared-catalog");
    const decision = await auth.authorizeRequest(projectId,principal,"view_document");
    const fakeService = {
      deliver:auth.withAuthorizedDelivery.bind(auth),
      beginDrain:() => undefined,
      close:() => Promise.resolve(),
    } as unknown as ProjectCollaborationService;
    hub = new CollaborationHub(fakeService,{revalidateIntervalMs:0});
    const sent:Uint8Array[] = [];
    const close = vi.fn();
    const connection = new CollaborationConnection(hub,projectId,principal,actorId,false,undefined,
      {send:bytes => { sent.push(bytes); },close},undefined,decision);
    const status:LiveStatus = {projectId,liveSequence:1,stateVector:"",documentRevision:1,ideasRevision:0,
      materialization:"current",buildable:true,diagnostics:[]};
    const messages:Message[] = [
      {type:"stateVector",stateVector:Uint8Array.of(0)},
      {type:"status",body:{status,actorId,canEdit:false,ackedSeq:0}},
      {type:"update",update:Uint8Array.of(1),restoreRevision:1},
      {type:"awareness",update:Uint8Array.of(2)},
      {type:"roster",body:[]},
      {type:"refused",body:{code:"action_not_allowed",seq:2}},
    ];
    const waitBlocked = async (pid: number, blocker: number) => {
      const deadline = Date.now()+5000;
      while (Date.now()<deadline) {
        const row = (await admin.query<{blocked:boolean}>("SELECT $2::int=ANY(pg_blocking_pids($1)) AS blocked",[pid,blocker])).rows[0];
        if (row?.blocked === true) return;
        await setImmediate();
      }
      throw new Error("expected PostgreSQL lock barrier not reached");
    };
    holdCommit = true;
    for (const message of messages) connection.send(message);
    connection.sendBytes(Uint8Array.of(7));
    await commitArrived.wait;
    expect(sent).toEqual([...messages.map(encodeMessage),Uint8Array.of(7)]);
    // Removal cannot commit until the authorized synchronous enqueue releases
    // the catalog locks. Observe the actual blocked backend, not a sleep.
    const remove = writer.query("DELETE FROM public.project_members WHERE project_id=$1 AND user_id=$2",[projectId,actorId]);
    try { await waitBlocked(writerPid,deliveryPid); }
    finally { holdCommit = false; allowCommit.release(); }
    await connection.settled();
    await remove;
    await writer.query("INSERT INTO public.project_members VALUES($1,$2,'viewer',2)",[projectId,actorId]);
    connection.send(messages[2]!);
    await connection.settled();
    expect(sent).toHaveLength(7);
    expect(close).toHaveBeenCalledWith(4409,"membership_changed");

    // Inverse order: an uncommitted removal holds the row first. A fresh
    // connection's attempted send must block, then deny without any enqueue.
    const current = await auth.authorizeRequest(projectId,principal,"view_document");
    const secondSend = vi.fn(), secondClose = vi.fn();
    const second = new CollaborationConnection(hub,projectId,principal,actorId,false,undefined,
      {send:secondSend,close:secondClose},undefined,current);
    await writer.query("BEGIN");
    await writer.query("DELETE FROM public.project_members WHERE project_id=$1 AND user_id=$2",[projectId,actorId]);
    deliveryStarted = barrier();
    second.send(messages[4]!);
    try { await deliveryStarted.wait; await waitBlocked(deliveryPid,writerPid); }
    finally { await writer.query("COMMIT"); }
    await second.settled();
    expect(secondSend).not.toHaveBeenCalled();
    expect(secondClose).toHaveBeenCalledWith(4403,"access_removed");
  } finally {
    holdCommit = false; allowCommit.release();
    await writer?.query("ROLLBACK").catch(() => undefined);
    await hub?.close();
    await writer?.end();
    await backend?.end();
    await admin.query("DROP OWNED BY "+role).catch(() => undefined);
    await admin.query("DROP ROLE IF EXISTS "+role).catch(() => undefined);
    await admin.end();
  }
},30_000);
