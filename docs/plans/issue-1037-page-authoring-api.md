# Page authoring service seam (#1037, DF-75)

The host exposes POST /v1/projects/:projectId/document/page-authoring/{compare,operations,acquire,job,preview}. Account-browser callers use the corresponding /authoring/projects/... path with the existing account session, CSRF and write-session headers. Unknown fields and query parameters are rejected. No client-supplied authorization, raster paths, or verified evidence are accepted.

All requests identify an existing active visual by payload occurrenceId and include expectedRevision (saved document revision), expectedDigest (saved document digest), and optional writeSessionId (required by account browser). Operations additionally include clientMutationId (UUID) and command. Commands:

- insert_research: target {researchProjectId, sourceId, pageId, revision, revisionHash}, framing {startPercent, endPercent, target}. New placement must use the verified current Research revision. Target is auto, group with groupId, or box with rect {x,y,width,height}.
- insert_local: jobId, revisionId, rasterDigest, acknowledgeWarnings, expectedPreviousSelectionId (UUID or null), framing. Selects an exact completed local capture, never the latest implicitly. Recapture uses this same explicit command.
- apply: expectedPin {revision, revisionHash, placementVersion, cuedGroupIds}, target (same exact Research key); changed capture requires comparison {fromCaptureId,toCaptureId}. Missing referenced groups refuse the change.
- cues: expectedPin, cues [{id, anchor:{blockId,tokenId,affinity:"before",quotedWord,anchorVersion},changes:[{groupId,direction:"on"|"off"}]}]. Complete replacement list; word anchors must fall inside the existing narrated placement. Unknown word bounds are not guessed.
- undo: originalRevision (revision before the original operation), originalMutationId, originalCommand (exact prior forward command). Only the immediate preceding Page mutation by this actor can be undone; the prior immutable document and independently authorized old source are used. No generic document replacement.

Compare uses the common basis plus target, and returns current and target exact identities, pin, and missingGroupIds. It does not change the document. The apply receipt is the existing saved revision receipt (revision, digest, duplicateDelivery and normal identity fields). An identical authorized mutation replay returns the original receipt, even after the head advances; reusing the ID with altered content refuses.

Acquire uses the common basis plus command: {kind:"acquire",commandId,url,regionIntent} or {kind:"refresh",commandId,captureId,expectedCaptureRowVersion} or {kind:"retry",jobId,expectedCaptureRowVersion}. Region intent is full_viewport, rectangle (x,y,width,height), or passage (exact, optional prefix/suffix). Job and preview use {kind:"job"|"preview",jobId}. Job status exposes state, revisionId, captureId, captureRowVersion and available failureRecovery; preview returns verified identity, rasterBase64 and expectedPreviousSelectionId. The job must be the authenticated actor's manual job, with no automatic selection. Preview alone is not an insertion.

Host must inject independently actor-authorized Research client and/or CaptureService. Unconfigured or unverifiable evidence fails closed; no development bearer fallback. A local selection is protected under its exact pre-save draft reference, persisted as selectionReferenceDigest. Current reads reauthorize the visible occurrence and the historical protected reference; the host reference authority must support that immutable reference. A failed document CAS can leave a protected immutable capture observation, never a changed saved placement. Authorization and document CAS are rechecked under the document transaction, and revision/head/receipt writes roll back together. The host locks the live head before the document head and refuses pending/unstorable live writes. Normal whole-document and live writes cannot create or alter protected Page state (including live-update admission); historical checkpoint restore retains previously saved exact bytes. Existing legacy capture sources are not silently promoted.

Errors: 400 malformed or invalid command, 403 unauthorized, 404 unavailable referenced resource, 409 stale revision/pin/hash, incompatible groups or mutation ID conflict, 503 unavailable evidence/service. Use fresh saved head and compare after a conflict. No browser controls or native delivery in this phase; DF-75 and #319 own those layers.

## Exact compiler / preparation boundary (phase 4)

For an authorized saved occurrence, run `preparePublicWebpageVisuals` against
the frozen document and current authorized read ports. For a selected Page the
outcome contains the exact `selectedPage`, payload ID, owner and immutable
verified raster path under the authorized project `Media/Pinned Page Captures/` root. Pass the latter to the existing independently qualified
still source probe, then call `bindVerifiedPageOccurrence` with its real
occurrence descriptor. The binder checks the receipt owner, payload and
original raster digest (including a fresh byte check); it does not synthesize
a snapshot, probe hash, frame map, or preparation receipt.

The frozen occurrence descriptor, media-needs result, preparation receipt and
manifest source carry the same strict selected Page identity. The compiler
rejects missing identity, other revisions with identical bytes, wrong owners,
wrong source hashes and a mismatched prepared binding. The existing Python
still preparation stage independently verifies the PNG's source hash, probe,
dimensions and one-frame mapping. Its receipt key includes the selected Page;
same-byte observations therefore cannot silently share a different revision's
receipt. Existing URL captures and unpinned supplied-picture paths retain
their former contracts and golden outputs.

This is the trusted **frozen-input** handoff: host orchestration that obtains
authorized capture bytes, independently qualifies their source descriptors and
registers those inputs with the native Build job remains explicitly deferred
to #319 (see [the #319 delivery notes](issue-319-page-delivery.md)). It does not imply a Resolve placement, framing/cue render, or native
save/reopen. DF-75 owns the screen.
