import { createHmac, timingSafeEqual } from "node:crypto";

import type { PrincipalRef } from "@vera/contracts";
import type { ProjectAuthorizationService } from "@vera/project-authorization";
import { ContributionCursorError, ContributionEvidenceReader, projectContributions,
  type ContributionCutoff, type ContributionPage, type ContributionTargetRequest } from "@vera/project-collaboration";
import { ContributionReviewService, type ContributionVisit, ProjectDocumentInputError, requireUuid, type ProjectApiDependencies } from "@vera/project-documents";

interface View {
  type: "contribution-visit/v1";
  boundaryToken: string;
  priorVisit: ContributionCutoff;
  capturedAt: number;
  // The reviewed position this response was built on. The next page must use it
  // too: marking all reviewed in another tab would drop the row it continues from.
  reviewed: ContributionCutoff;
  // Up to here nothing by anyone else was waiting, so later looks need not read it again.
  quiet?: ContributionCutoff;
}

const maxViewToken = 8192;
const maxPages = 64;
const maxBytes = 8 * 1024 * 1024;
const maxVisits = 1000;
const invalid = () => new ProjectDocumentInputError("Invalid contribution view or filter.");
const day = 24 * 60 * 60 * 1000;

function minimum(a: ContributionCutoff, b: ContributionCutoff): ContributionCutoff {
  const nullable = (x: number | null, y: number | null) => x === null || y === null ? null : Math.min(x, y);
  return { liveSequence: nullable(a.liveSequence, b.liveSequence), documentRevision: Math.min(a.documentRevision, b.documentRevision),
    commentRevision: nullable(a.commentRevision, b.commentRevision) };
}

function parseFilter(query: Readonly<Record<string, string>>) {
  // `visit` names one opening of the page; everything else needs the view that opening returned.
  if (!query.viewToken && Object.keys(query).some(name => name !== "visit") || query.viewToken && query.visit !== undefined) throw invalid();
  const range = query.range ?? "rev";
  if (!["rev", "visit", "d1", "d7", "all", "custom"].includes(range)) throw invalid();
  if (query.showRemoved !== undefined && query.showRemoved !== "true" && query.showRemoved !== "false") throw invalid();
  const showRemoved = query.showRemoved === undefined ? ["rev", "visit", "d1"].includes(range) : query.showRemoved === "true";
  const actorId = query.actorId === undefined ? null : requireUuid(query.actorId);
  const limit = query.limit === undefined ? 100 : Number(query.limit);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500 || query.limit !== undefined && String(limit) !== query.limit) throw invalid();
  const from = query.from, to = query.to;
  if (range === "custom") {
    if (!from || !to || !Number.isFinite(Date.parse(from)) || !Number.isFinite(Date.parse(to)) ||
      new Date(from).toISOString() !== from || new Date(to).toISOString() !== to || Date.parse(from) > Date.parse(to)) throw invalid();
  } else if (from !== undefined || to !== undefined) throw invalid();
  if (query.afterReferenceId !== undefined && query.afterReferenceId.length > 1024) throw invalid();
  // A refresh is a new capture, so it can't continue an older one's pages.
  if (query.refresh !== undefined && (query.refresh !== "true" || query.afterReferenceId !== undefined)) throw invalid();
  return { range, showRemoved, actorId, limit, from, to };
}

/** Mounted only by the trusted host with an explicit signing key. The signed
 * view binds the original prior visit and time to the reader's actor/project/
 * membership-bound token. It is not an access credential. Every operation
 * rechecks current authority through the reader/review service. */
export function createContributionApi(auth: ProjectAuthorizationService, signingKey: Uint8Array): NonNullable<ProjectApiDependencies["contributions"]> {
  const reader = new ContributionEvidenceReader(auth, signingKey);
  const review = new ContributionReviewService(auth, reader);
  const key = Buffer.from(signingKey);
  // A page that opens again (a lost answer, a changed role) is still the same visit: it keeps the
  // prior visit it first had, and is not recorded again. Recording it would move this person's last
  // visit past what arrived while the page was open. Forgetting one only makes "since last visit" shorter.
  const visits = new Map<string, Promise<ContributionVisit>>();
  function signature(body: string) {
    return createHmac("sha256", key).update("contribution-visit/v1\0").update(body).digest();
  }
  function sign(view: View): string {
    const body = Buffer.from(JSON.stringify(view)).toString("base64url");
    return body + "." + signature(body).toString("base64url");
  }
  function decode(token: string): View {
    if (token.length > maxViewToken || !/^[\w-]+\.[\w-]{43}$/u.test(token)) throw invalid();
    const [body, encoded] = token.split(".") as [string, string];
    const actual = Buffer.from(encoded, "base64url");
    if (actual.toString("base64url") !== encoded || !timingSafeEqual(signature(body), actual)) throw invalid();
    const view = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as View;
    if (view.type !== "contribution-visit/v1") throw invalid();
    return view;
  }
  async function read(projectId: string, principal: PrincipalRef, query: Readonly<Record<string, string>>) {
    const filter = parseFilter(query);
    let view: View;
    let cutoff: ContributionCutoff;
    let reviewed: ContributionCutoff;
    let viewToken: string;
    if (query.viewToken) {
      view = decode(query.viewToken);
      viewToken = query.viewToken;
      // Read and authorize the reviewed state afresh; do not record a visit.
      reviewed = await review.readReviewed(projectId, principal, view.boundaryToken);
      // The reader, not the browser, verifies and recovers the frozen cutoff.
      if (query.refresh) {
        // The same open page looking again (#793): capture what has arrived, but keep
        // the prior visit, which a new visit would move up to this page's own opening.
        const captured = await reader.capture(projectId, principal);
        cutoff = captured.cutoff;
        if (filter.range === "rev" && captured.boundaryToken === view.boundaryToken && JSON.stringify(reviewed) === JSON.stringify(view.reviewed)) {
          return { selfActorId: requireUuid(principal.principalId), boundaryToken: view.boundaryToken, viewToken, unchanged: true };
        }
        view = { ...view, boundaryToken: captured.boundaryToken, capturedAt: Date.now(), reviewed };
        viewToken = sign(view);
      } else {
        if (query.afterReferenceId === undefined) {
          view = { ...view, reviewed };
          viewToken = sign(view);
        } else reviewed = view.reviewed;
        cutoff = await auth.withAuthorizedMutation(projectId, principal, "view_document", async db =>
          await reader.verifyBoundaryInTransaction(db, projectId, principal, view.boundaryToken));
      }
    } else {
      const captured = await reader.capture(projectId, principal);
      const opening = query.visit === undefined ? undefined : JSON.stringify([projectId, principal.principalId, requireUuid(query.visit)]);
      const known = opening ? visits.get(opening) : undefined;
      const recording = known ?? review.recordVisit(projectId, principal, captured.boundaryToken);
      if (opening && !known) {
        visits.set(opening, recording);
        if (visits.size > maxVisits) visits.delete(visits.keys().next().value!);
        // Not recorded, so asking again must record it.
        recording.catch(() => { if (visits.get(opening) === recording) visits.delete(opening); });
      }
      const { priorVisit, reviewed: atFirst } = await recording;
      cutoff = captured.cutoff;
      reviewed = known ? await review.readReviewed(projectId, principal, captured.boundaryToken) : atFirst;
      view = { type: "contribution-visit/v1", boundaryToken: captured.boundaryToken, priorVisit, capturedAt: Date.now(), reviewed };
      viewToken = sign(view);
    }
    const windowAfter = filter.range === "rev" ? reviewed : filter.range === "visit" ? view.priorVisit : undefined;
    // Someone who only writes never has anything to review, so without `quiet` each look would
    // read everything they ever wrote. Other timeframes list their own changes too.
    const after = filter.range === "rev" && view.quiet ? minimum(cutoff, view.quiet) : minimum(cutoff, windowAfter ? minimum(windowAfter, reviewed) : { liveSequence: null, documentRevision: 0, commentRevision: null });
    const from = filter.range === "d1" || filter.range === "d7" ?
      new Date(view.capturedAt - day * (filter.range === "d1" ? 1 : 7)).toISOString() : filter.from;
    const to = filter.range === "d1" || filter.range === "d7" ? new Date(view.capturedAt).toISOString() : filter.to;
    // The reader walks streams in source order, not newest-first. Keep scanning
    // to the frozen end even when the projection budget fills. Retain the most
    // relevant recent pages rather than silently dropping the latest edits.
    const retained: { page: ContributionPage; size: number; priority: number; newest: number }[] = [];
    const selfActorId = requireUuid(principal.principalId);
    const position = (boundary: ContributionCutoff, stream: "live" | "document" | "comment") =>
      (stream === "live" ? boundary.liveSequence : stream === "comment" ? boundary.commentRevision : boundary.documentRevision) ?? 0;
    let pageToken: string | null = null;
    let bytes = 0;
    let discarded = false;
    let last: ContributionPage;
    do {
      last = await reader.readPage(projectId, principal, { boundaryToken: view.boundaryToken, after,
        ...(pageToken !== null && { pageToken }) });
      pageToken = last.nextPageToken;
      if (!last.records.length) continue;
      const size = Buffer.byteLength(JSON.stringify(last));
      let priority = 0, newest = -Infinity;
      for (const record of last.records) {
        const cursor = record.sourceCursor;
        const pending = record.origin === "user" && record.actorId !== null && record.actorId !== selfActorId &&
          cursor.position > position(reviewed, cursor.stream);
        const inWindow = record.origin === "user" && record.actorId !== null &&
          (filter.range !== "rev" || record.actorId !== selfActorId) &&
          (!windowAfter || cursor.position > position(windowAfter, cursor.stream)) &&
          (!from || record.occurredAt >= from) && (!to || record.occurredAt <= to);
        priority = Math.max(priority, pending ? 2 : inWindow ? 1 : 0);
        newest = Math.max(newest, Date.parse(record.occurredAt));
      }
      retained.push({ page: last, size, priority, newest });
      bytes += size;
      retained.sort((a, b) => a.priority - b.priority || a.newest - b.newest);
      while (retained.length > maxPages || bytes > maxBytes) {
        bytes -= retained.shift()!.size;
        discarded = true;
      }
    } while (pageToken !== null);
    const pages = retained.map(entry => entry.page);
    // The terminal page carries cumulative gaps. Preserve those even when its
    // records were not retained, and never call a truncated projection complete.
    if (!pages.length) pages.push({ ...last, records: [] });
    const tail = pages.at(-1)!;
    pages[pages.length - 1] = { ...tail, gaps: last.gaps, nextPageToken: null,
      coverage: discarded && last.coverage === "complete" ? "partial" : last.coverage };
    const requested = new Map<string, ContributionTargetRequest>();
    const actors = new Set<string>();
    for (const { records } of pages) for (const record of records) {
      if (record.actorId !== null) actors.add(record.actorId);
      const collection = record.evidence.kind === "entity" ? (record.evidence.after ?? record.evidence.before)?.collection :
        record.evidence.kind === "comment" ? "comment" : undefined;
      if (collection && requested.size < 8192) requested.set(JSON.stringify([collection, record.semanticId]), { collection, semanticId: record.semanticId });
    }
    const current = await reader.readTargets(projectId, principal, view.boundaryToken, [...requested.values()]);
    const final = pages.at(-1)!;
    if (current.gaps.length) {
      final.gaps = [...final.gaps, ...current.gaps.filter(gap => !final.gaps.some(old => old.stream === gap.stream && old.reason === gap.reason))];
      if (final.coverage === "complete") final.coverage = "partial";
    }
    const names = await auth.withAuthorizedMutation(projectId, principal, "view_history", async db => {
      await reader.verifyBoundaryInTransaction(db, projectId, principal, view.boundaryToken);
      return await auth.historyAuthorNamesInTransaction(db, projectId, [...actors]);
    });
    try {
      const projection = projectContributions({ pages, current: current.targets, selfActorId, reviewed,
        window: { includeSelf: filter.range !== "rev", ...(windowAfter && { after: windowAfter }), ...(from && { from }), ...(to && { to }) },
        actorId: filter.actorId, showRemoved: filter.showRemoved, displayNames: Object.fromEntries(names), limit: filter.limit,
        ...(query.afterReferenceId !== undefined && { afterReferenceId: query.afterReferenceId }) });
      if (filter.range === "rev" && filter.actorId === null && projection.pendingCount === 0 && projection.coverage === "complete") {
        viewToken = sign({ ...view, quiet: cutoff });
      }
      return { ...projection, viewToken };
    } catch (error) {
      if (error instanceof Error && error.message === "Unknown contribution continuation.") throw invalid();
      throw error;
    }
  }
  return {
    async read(projectId, principal, query) {
      try { return await read(projectId, principal, query); }
      catch (error) { if (error instanceof ContributionCursorError) throw invalid(); throw error; }
    },
    async review(projectId, principal, input) {
      try { return { reviewed: await review.review(projectId, principal, input) }; }
      catch (error) { if (error instanceof ContributionCursorError) throw invalid(); throw error; }
    },
  };
}
