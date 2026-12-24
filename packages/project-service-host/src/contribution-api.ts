import { createHmac, timingSafeEqual } from "node:crypto";

import type { PrincipalRef } from "@vera/contracts";
import type { ProjectAuthorizationService } from "@vera/project-authorization";
import { ContributionCursorError, ContributionEvidenceReader, projectContributions,
  type ContributionCutoff, type ContributionPage, type ContributionTargetRequest } from "@vera/project-collaboration";
import { ContributionReviewService, ProjectDocumentInputError, requireUuid, type ProjectApiDependencies } from "@vera/project-documents";

interface View {
  type: "contribution-visit/v1";
  boundaryToken: string;
  priorVisit: ContributionCutoff;
  capturedAt: number;
}

const maxViewToken = 8192;
const maxPages = 64;
const maxBytes = 8 * 1024 * 1024;
const invalid = () => new ProjectDocumentInputError("Invalid contribution view or filter.");
const day = 24 * 60 * 60 * 1000;

function minimum(a: ContributionCutoff, b: ContributionCutoff): ContributionCutoff {
  const nullable = (x: number | null, y: number | null) => x === null || y === null ? null : Math.min(x, y);
  return { liveSequence: nullable(a.liveSequence, b.liveSequence), documentRevision: Math.min(a.documentRevision, b.documentRevision),
    commentRevision: nullable(a.commentRevision, b.commentRevision) };
}

function parseFilter(query: Readonly<Record<string, string>>) {
  if (!query.viewToken && Object.keys(query).length !== 0) throw invalid();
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
      cutoff = await auth.withAuthorizedMutation(projectId, principal, "view_document", async db =>
        await reader.verifyBoundaryInTransaction(db, projectId, principal, view.boundaryToken));
    } else {
      const captured = await reader.capture(projectId, principal);
      const visit = await review.recordVisit(projectId, principal, captured.boundaryToken);
      cutoff = captured.cutoff;
      reviewed = visit.reviewed;
      view = { type: "contribution-visit/v1", boundaryToken: captured.boundaryToken, priorVisit: visit.priorVisit, capturedAt: Date.now() };
      viewToken = sign(view);
    }
    const windowAfter = filter.range === "rev" ? reviewed : filter.range === "visit" ? view.priorVisit : undefined;
    const after = minimum(cutoff, windowAfter ? minimum(windowAfter, reviewed) : { liveSequence: null, documentRevision: 0, commentRevision: null });
    const from = filter.range === "d1" || filter.range === "d7" ?
      new Date(view.capturedAt - day * (filter.range === "d1" ? 1 : 7)).toISOString() : filter.from;
    const to = filter.range === "d1" || filter.range === "d7" ? new Date(view.capturedAt).toISOString() : filter.to;
    const pages: ContributionPage[] = [];
    let pageToken: string | null = null;
    let bytes = 0;
    do {
      const page = await reader.readPage(projectId, principal, { boundaryToken: view.boundaryToken, after,
        ...(pageToken !== null && { pageToken }) });
      const size = Buffer.byteLength(JSON.stringify(page));
      if (pages.length && bytes + size > maxBytes) break;
      pages.push(page);
      bytes += size;
      pageToken = page.nextPageToken;
    } while (pageToken !== null && pages.length < maxPages);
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
      return { ...projectContributions({ pages, current: current.targets, selfActorId: requireUuid(principal.principalId), reviewed,
        window: { includeSelf: filter.range !== "rev", ...(windowAfter && { after: windowAfter }), ...(from && { from }), ...(to && { to }) },
        actorId: filter.actorId, showRemoved: filter.showRemoved, displayNames: Object.fromEntries(names), limit: filter.limit,
        ...(query.afterReferenceId !== undefined && { afterReferenceId: query.afterReferenceId }) }), viewToken };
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
