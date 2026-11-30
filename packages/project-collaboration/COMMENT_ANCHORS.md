# Live comment anchor service

Construct `ProjectCommentService(pool, authorization, liveCommentAnchorResolver)`
to opt into live anchor verification. The resolver reads the durable
collaboration head inside the authorized comments transaction, before the
saved-document and comments locks. Existing host construction retains the
saved-only behavior until the #783 integration slot.

For create or reattach, send the existing operation and add an
`anchorCapture` field with `projectId`, `documentRevision`, and the same
semantic `anchor` as the operation. For a live project, include the accepted
`liveSequence`. For live text also include `liveText` as returned by the
browser-safe `captureLiveCommentAnchor` helper in `src/comment-selection.ts`.
Pass only an acknowledged tree with no local pending edits. The helper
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

`getMentionTargets(projectId, principal, { limit, afterActorId })` returns a
page of active, enabled member IDs. The identity store has no permitted
display labels. The host can supply a label from an authorized directory
when one is available. The next cursor is the last returned actor ID when
another page exists. The list is a point-in-time aid. Every new comment
mutation rechecks mentioned actors in the committing transaction.

During the #783 integration slot, pass the resolver and editing lease
through trusted host/API dispatch, expose the bounded mention query, and
connect the capture helper to the acknowledged authoring session. Keep the
existing operation envelope, request policy and conflict handling. If the
thread presentation needs an action log, use a bounded read of the existing
comment events. #786 owns browser mounting and integrated acceptance tests.
