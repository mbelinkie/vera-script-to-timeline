# Contribution evidence reader

`ContributionEvidenceReader` is a server-side export of
`@vera/project-collaboration`. Construct it with the project's SQL-backed
`ProjectAuthorizationService` and a stable secret signing key of at least 32
bytes. The caller supplies a suite-authenticated principal. Capture, page reads,
and transactional verification all recheck the current document, history, and
comment permissions. Tokens are invalid after a membership-version change.

## Boundary and pagination

- `capture(projectId, principal)` returns `{ boundaryToken, cutoff }`. The one
  authorized SQL snapshot supplies `cutoff = { liveSequence, documentRevision,
  commentRevision }`. A null live or comment position means that stream was
  absent at capture. Document revision zero is the initial baseline.
- `readPage(projectId, principal, { boundaryToken, after?, pageToken?, limit? })`
  reads through the inclusive captured cutoff. Pass an exclusive lower cutoff
  from trusted server state on the first page. Omitting it starts at zero in
  each stream. Continue through empty pages until `nextPageToken` is null.
  Pages retain the signed boundary and lower cutoff. The limit covers source
  rows, up to 16 per page. One source row can produce several facts.
- `verifyBoundaryInTransaction(db, projectId, principal, boundaryToken)`
  returns the originally captured cutoff inside the caller's authorized review
  transaction. An invalid, altered, differently scoped, or no longer reachable
  token raises `ContributionCursorError`. The tokens contain positions and
  scope only. The review store can receive this verifier through an injected
  port to keep the package dependency flowing from collaboration to documents.
  The review transaction owns its mutation permission and persistence rules.

## Evidence for projection

Records carry `sourceCursor = { stream, position, ordinal }`, an ISO event
time, origin, and semantic identity. Stream order is live, document, then
comment. Within a stream the persisted sequence controls the order, with a
deterministic ordinal for multiple facts from the same operation. The ordinal
counts facts. The stream and position identify the operation. There is no
total ordering across streams. The live-to-document rule uses a materialization link.
A direct-save document record carries `liveBasis`, the live head of the
revision it was saved from (set only when positive and within the live
cutoff, and only when a materialization link proves that stamp), so every
live operation at or below it precedes that record. An unverified stamp is
not order evidence.

In the other direction a client update carries the saved revision the server
had incorporated at acceptance (`documentBasis`). A fold records the revision
it applied. Neither value claims what the client saw. Legacy rows stay null.
For offline rollback stop writers, restore the previous application and run
`002_document_basis.down.sql` before restart. This loses ordering metadata
but leaves historical update bytes intact. Reapplying never backfills it.

A system record can link token IDs across a server fold only when the full
word survived in the same Y.Text retained span. Live lineage consumes it at
the fold. Saved lineage also requires an exact match of both snapshots at
that revision. These links grant no user counts. A repeated word with several
possible destinations gets no highlight without evidence of its identity.

Count user-origin facts. Live text evidence includes the before and after text
with token IDs and UTF-16 offsets for each version. Stash moves retain the row
ID and carry both locations. Card facts carry a stable local slot and before
and after payload IDs when available, so a field edit and a replacement are
distinguishable. Saved Research occurrences carry their local IDs and changed
fields. Linked Research snapshot data and source locators stay out of the
result. Comment facts keep the thread ID and locally
authorized message or anchor evidence. See the PGlite fixtures in
`test/contribution-evidence.test.ts`.

A saved materialization is covered by its accepted live operations. Direct
saves use their immutable document revision and exact previous revision. Only
stored authoring comment events account for discussion. The seed is a system
record. Legacy reconciliations with semantic effects and insufficient source
links appear as unknown with a null actor and mark the window partial.
Same-content revisions and representation-only upgrades have no user facts.

Coverage and first gap positions accumulate across pages. `complete` means no
gap was found through the returned cursor. Read the final page to assess the
whole window. `partial` means some of the evidence could be verified or work
remains in other pages. `unavailable` means the exhausted window has gaps and
no verified source operation. Missing immutable rows or bases, invalid
payloads, unresolved Yjs dependencies, and exceeded payload or replay budgets
are reported explicitly. The bounded in-process replay cache can be rebuilt
from immutable rows. A cold continuation beyond the replay budget reports a
gap.
