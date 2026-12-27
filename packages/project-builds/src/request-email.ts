import type { ProjectAuthorizationService, SqlClient, SqlPool } from "@vera/project-authorization";

import { validProjectUuid } from "./pairing.js";
import { retrySerializable } from "./submission.js";

export interface BuildRequestEmail {
  eventId: string;
  to: string;
  subject: string;
  text: string;
}

export interface BuildRequestEmailSender {
  /** Start the send here, within the membership check. Resolve when the message is accepted. */
  send(message: BuildRequestEmail, signal: AbortSignal): Promise<void>;
}

export interface BuildRequestEmailOptions {
  /** The public, signed-in Authoring origin supplied by the host. */
  origin: string;
  /** The catalog's verified account directory, supplied separately from the Authoring runtime pool. */
  accountDirectory: SqlPool;
  sender: BuildRequestEmailSender;
}

export type EmailEvent = "request_sent" | "video_ready";
export type EmailState = "pending" | "attempted" | "sent" | null;

interface EmailRequest {
  producer_id: string;
  editor_id: string;
  kind: "rough_cut" | "finished_video";
  note: string;
}

const person = (id: string) => ({ principalKind: "user" as const, principalId: id });
const eventId = (project: string, id: string, event: EmailEvent) => `${project}/${id}/${event}`;

async function withClient<T>(pool: SqlPool, work: (db: SqlClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try { return await work(db); }
  finally { db.release?.(); }
}

async function withDeadline<T>(stop: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const signal = AbortSignal.any([stop, AbortSignal.timeout(3_000)]);
  signal.throwIfAborted();
  let abort!: () => void;
  const deadline = new Promise<never>((_, reject) => {
    abort = () => reject(new Error("build_request_email_interrupted"));
    signal.addEventListener("abort", abort, { once: true });
  });
  try { return await Promise.race([deadline, work(signal)]); }
  finally { signal.removeEventListener("abort", abort); }
}

/** Saved request rows are the queue. Only a host with an explicitly installed sender runs it. */
export class BuildRequestEmailDelivery {
  private readonly stop = new AbortController();
  private readonly jobs = new Map<string, Promise<void>>();
  private recovery?: Promise<void>;

  constructor(private readonly pool: SqlPool, private readonly auth: ProjectAuthorizationService,
    private readonly options: BuildRequestEmailOptions) {}

  enqueue(project: string, id: string, event: EmailEvent): void {
    const key = eventId(project, id, event);
    if (this.stop.signal.aborted || this.jobs.has(key)) return;
    const work = this.deliver(project, id, event).catch(() => undefined).finally(() => this.jobs.delete(key));
    this.jobs.set(key, work);
  }

  sending(project: string, id: string, event: EmailEvent): boolean {
    return this.jobs.has(eventId(project, id, event));
  }

  resume(): void {
    this.recovery = withClient(this.pool, async db => (await db.query<{
      project_id: string; id: string; request_email: EmailState; video_email: EmailState;
    }>("SELECT project_id,id,request_email,video_email FROM stt_build_requests WHERE outcome IS NULL " +
      "AND (request_email='pending' OR video_email='pending')")).rows).then(rows => {
      for (const row of rows) {
        if (row.request_email === "pending") this.enqueue(row.project_id, row.id, "request_sent");
        if (row.video_email === "pending") this.enqueue(row.project_id, row.id, "video_ready");
      }
    }).catch(() => undefined);
  }

  async close(): Promise<void> {
    this.stop.abort();
    await this.recovery;
    await Promise.all(this.jobs.values());
  }

  private async prepare(projectId: string, recipientId: string, recipientRole: string): Promise<string | undefined> {
    const subject = await this.auth.withAuthorizedMutation(projectId, person(recipientId), "preview_build",
      async (db, actor, { role }) => {
        if (role !== recipientRole) return undefined;
        return (await db.query<{ subject: string }>(
          "SELECT subject FROM vera_identity_actors WHERE id=$1 AND disabled_at IS NULL", [actor])).rows[0]?.subject;
      });
    if (!validProjectUuid(subject)) return undefined;
    // Same freshness rule as the catalog's member roster. No fallback to a display name,
    // invitation, or an address supplied with the handoff.
    return await withDeadline(this.stop.signal, async signal => await withClient(this.options.accountDirectory, async db => {
      signal.throwIfAborted();
      const { rows } = await db.query<{ email: string | null }>(
        "SELECT email FROM public.verified_member_emails WHERE user_id=$1 AND observed_at > now() - interval '24 hours'", [subject]);
      return rows[0]?.email ?? undefined;
    }));
  }

  private async deliver(projectId: string, id: string, event: EmailEvent): Promise<void> {
    const sentRequest = event === "request_sent";
    const column = sentRequest ? "request_email" : "video_email";
    const args = [projectId, id];
    const request = await withClient(this.pool, async db => (await db.query<EmailRequest>(
      `SELECT producer_id,editor_id,kind,note FROM stt_build_requests WHERE project_id=$1 AND id=$2
       AND outcome IS NULL AND ${column}='pending'`, args)).rows[0]);
    if (!request) return;
    const recipientId = sentRequest ? request.editor_id : request.producer_id;
    const recipientRole = sentRequest ? "editor" : "producer";
    const senderId = sentRequest ? request.producer_id : request.editor_id;
    const to = await this.prepare(projectId, recipientId, recipientRole).catch(() => undefined);
    this.stop.signal.throwIfAborted();

    // Commit the claim immediately before dispatch. A stopped lookup leaves the
    // row pending. An uncertain send uses Copy message and is never sent twice.
    const claimed = await withClient(this.pool, async db => (await db.query(
      `UPDATE stt_build_requests SET ${column}='attempted' WHERE project_id=$1 AND id=$2
       AND outcome IS NULL AND ${column}='pending' RETURNING id`, args)).rows.length > 0);
    if (!claimed || !to || !/^[^\s\p{C}@<>,;]+@[^\s\p{C}@<>,;]+$/u.test(to)) return;
    const link = new URL(this.auth.sharedCatalog ? `/p/${projectId}/authoring` : "/", this.options.origin);
    if (!["https:", "http:"].includes(link.protocol) || link.username || link.password) return;
    if (!this.auth.sharedCatalog) link.searchParams.set("project", projectId);
    link.searchParams.set("buildRequest", id);

    // Recheck both members and the still-open request under locks. Release the
    // locks before awaiting the sender. This transaction must never retry after dispatch.
    const delivery = await this.auth.withAuthorizedMutation(projectId, person(recipientId), "preview_build",
      async (db, _actor, { role }) => {
        const sender = await this.auth.authorizeInTransaction(db, projectId, person(senderId), "preview_build");
        if (role !== recipientRole || sender.role !== (sentRequest ? "producer" : "editor")) return undefined;
        const active = (await db.query(
          "SELECT id FROM stt_build_requests WHERE project_id=$1 AND id=$2 AND outcome IS NULL FOR SHARE", args)).rows[0];
        if (!active) return undefined;
        const names = sentRequest ? await this.auth.historyAuthorNamesInTransaction(db, projectId, [request.producer_id]) : undefined;
        const producer = names?.get(request.producer_id) ?? "A Producer";
        const kind = request.kind === "rough_cut" ? "rough cut" : "finished video";
        const subject = sentRequest ? `${producer} asked you for a ${kind}` : "Your video is ready to watch";
        const text = [subject, sentRequest && request.note, `${sentRequest ? "Open script" : "Watch in VERA"}: ${link.href}`]
          .filter(Boolean).join("\n\n");
        const message = { eventId: eventId(projectId, id, event), to, subject, text };
        return { accepted: withDeadline(this.stop.signal, signal => this.options.sender.send(message, signal))
          .then(() => true, () => false) };
      });
    if (await delivery?.accepted) await retrySerializable(() => withClient(this.pool, async db => {
      await db.query(`UPDATE stt_build_requests SET ${column}='sent' WHERE project_id=$1 AND id=$2`, args);
    }));
  }
}
