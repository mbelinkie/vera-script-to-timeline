# Live comment anchor service

Construct `ProjectCommentService(pool, authorization, liveCommentAnchorResolver)`
for live anchor verification. The project host supplies this resolver. It
reads the durable collaboration head inside the authorized comments
transaction, before the saved-document and comments locks. Comment requests
leave script materialization to the collaboration service.

For create or reattach, include an `operation.anchorCapture` field with `projectId`, `documentRevision`, and the same
semantic `anchor` as the operation. For a live project, include the accepted
`liveSequence`. For live text also include `liveText` as returned by the
browser-safe `captureLiveCommentAnchor` helper in `src/comment-selection.ts`.
In the browser, call the live authoring binding's
`captureCommentAnchor(basisDocument, anchor)` with the exact document used
to select the anchor. It returns null when the browser has pending edits,
the selection basis has changed, or the accepted head has yet to materialize.
The composer expects a synchronous `selection()` callback. Await capture
first, then supply that result through the callback before calling `begin`,
`recapture`, or `chooseReattachment`. Discard that result on a project,
access, or selection change. An `access_changed` response from the browser
account wrapper leaves delivery uncertain and preserves the original request
for retry. The helper
captures up to 4,096 UTF-16 units, using inward Yjs-relative endpoints and
a SHA-256 digest across every character identity in the selected range.
A head can receive discussion replies while live edits await materialization.
New anchors require the exact accepted and materialized basis so the
existing saved-document ledger can validate and replay the semantic target.

The service checks project, saved revision, sequence, endpoint node, range,
quote and character identity. A 409 with `commentAnchor: "selection_changed"`
means refresh both heads and confirm a new selection before submitting with a
new mutation ID. Retry an uncertain identical submission with its original
capture, comment revision and mutation ID. Authorized replay returns the
original receipt even after later edits. Reused keys with altered evidence
are conflicts.

Comment reads project captured text anchors against the current accepted
tree, including edits that have yet to materialize. Threads remain readable
with their saved quote while stale. Exact identities can become visible
again after Stash return or Undo. A copy, a replacement that happens to have
the same text, and recreated characters with new CRDT identities stay
stale. Relative positions and the digest stay in comment storage and are
omitted from the thread view. Earlier anchors retain their saved semantics.

Current project members, including Viewers, can create and reply without an
editing lease. Resolve, reopen and explicit word reattachment require current
editing access and a valid `writeSessionId` when the resolver is configured.
The current authorization and lease are checked before replay. Any account
session, CSRF and access-epoch checks belong at the same trusted request
boundary used by the rest of the authoring API.

`GET /v1/projects/:id/comments/mention-targets?limit&afterActorId` returns
`{ targets: [{ actorId }], nextAfterActorId }` to project members. The default
limit is 50 and the maximum is 100. The identity store provides no permitted
display labels. The next cursor is the last returned actor ID when another
page exists, or null. Every new comment mutation rechecks mentioned actors in
the committing transaction.

Verified browser sessions use the corresponding
`/authoring/projects/:id/comments` routes with the usual same-origin and
CSRF headers. Pass the existing lease in `X-VERA-Write-Session` on editing
operations. The host forwards it to the same authorized API used by bearer
requests. The comment request body remains
`{ expectedCommentRevision, clientMutationId, operation }`. #786 owns
mounting the comments panel and running the integrated browser acceptance.

The current thread panel renders messages and attachment status. The durable
comment events can support a bounded, authorized read if a thread view adds
an action history.
