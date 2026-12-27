import type { ProjectAuthorizationService } from "@vera/project-authorization";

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
  /** The account directory's own verified address for this VERA actor. */
  accountEmailFor(actorId: string, signal: AbortSignal): Promise<string | undefined>;
  sender: BuildRequestEmailSender;
}

type User = Parameters<ProjectAuthorizationService["authorizeRequest"]>[1];
export type EmailEvent = "request_sent" | "video_ready";
export type EmailState = "pending" | "attempted" | "sent" | null;

interface EmailRequest {
  id: string;
  producerId: string;
  editorId: string;
  kind: "rough_cut" | "finished_video";
  note: string;
}

async function withDeadline<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const signal = AbortSignal.timeout(3_000);
  const result = work(signal);
  const deadline = new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(new Error("build_request_email_timeout")), { once: true });
  });
  return await Promise.race([result, deadline]);
}

export async function sendBuildRequestEmail(
  auth: ProjectAuthorizationService, options: BuildRequestEmailOptions, projectId: string,
  sender: User, request: EmailRequest, event: EmailEvent,
): Promise<boolean> {
  const sentRequest = event === "request_sent";
  const column = sentRequest ? "request_email" : "video_email";
  const recipientId = sentRequest ? request.editorId : request.producerId;
  const recipientRole = sentRequest ? "editor" : "producer";
  const args = [projectId, request.id];
  // Commit the claim before calling the sender. An ambiguous attempt (including a
  // crash after acceptance) falls back to Copy message and is never sent again.
  const claimed = await retrySerializable(() => auth.withAuthorizedMutation(projectId, sender, "preview_build",
    async (db) => (await db.query(
      `UPDATE stt_build_requests SET ${column}='attempted' WHERE project_id=$1 AND id=$2
       AND outcome IS NULL AND ${column}='pending' RETURNING id`, args)).rows.length > 0));
  if (!claimed) return false;

  const to = await withDeadline(signal => options.accountEmailFor(recipientId, signal));
  if (!to || !/^[^\s\p{C}@<>,;]+@[^\s\p{C}@<>,;]+$/u.test(to)) throw new Error("account_email_unavailable");
  const link = new URL(auth.sharedCatalog ? `/p/${projectId}/authoring` : "/", options.origin);
  if (!["https:", "http:"].includes(link.protocol) || link.username || link.password) throw new Error("invalid_authoring_origin");
  if (!auth.sharedCatalog) link.searchParams.set("project", projectId);
  link.searchParams.set("buildRequest", request.id);

  // Start the send under the membership and request locks, then release them
  // before waiting for the sender's result. This transaction must never retry.
  const delivery = await auth.withAuthorizedMutation(projectId, { principalKind: "user", principalId: recipientId },
    "preview_build", async (db, _actor, { role }) => {
      const active = (await db.query(
        "SELECT id FROM stt_build_requests WHERE project_id=$1 AND id=$2 AND outcome IS NULL FOR SHARE", args)).rows[0];
      if (!active || role !== recipientRole) throw new Error("build_request_email_unavailable");
      const names = sentRequest ? await auth.historyAuthorNamesInTransaction(db, projectId, [request.producerId]) : undefined;
      const producer = names?.get(request.producerId) ?? "A Producer";
      const kind = request.kind === "rough_cut" ? "rough cut" : "finished video";
      const subject = sentRequest ? `${producer} asked you for a ${kind}` : "Your video is ready to watch";
      const text = [subject, sentRequest && request.note, `${sentRequest ? "Open script" : "Watch in VERA"}: ${link.href}`]
        .filter(Boolean).join("\n\n");
      const message = { eventId: `${projectId}/${request.id}/${event}`, to, subject, text };
      return { accepted: withDeadline(signal => options.sender.send(message, signal)).then(() => true, () => false) };
    });
  if (!await delivery.accepted) throw new Error("build_request_email_failed");

  await retrySerializable(() => auth.withAuthorizedMutation(projectId, sender, "preview_build", async (db) => {
    await db.query(`UPDATE stt_build_requests SET ${column}='sent' WHERE project_id=$1 AND id=$2`, args);
  }));
  return true;
}
