# #89 — Secondary timing mode and visual-duration reconciliation

Current-main plan, 2026-12-28; inspected base
`6e2178ab9c8e4363d6d106ec1effaa0b9bf6af61`. Refs #89, not closure.

## Outcome and authority

A Producer can inspect compiled timing independently of the prose, see precision
and differences, preview a supported duration change, and explicitly save it.
The ultimate Slice 5.5 test is a cut two frames earlier after rebuild, with the
same paragraph and semantic anchors. The product spec Rev2 §§6.2, 19 (Slice
5.5) forbids changing prose/anchor semantics to make frames fit. No new shot
rows, automatic shortage fill, new provider, paid service or implicit approval.

The #89 dependency list is #62 (UI/design), #56 (ordered visual contract),
#156 (realization packages), #391 (backend). The #147 A2 refinement explicitly
leaves ordinary Q1 anchor repair, two-of-three and Unplaced to #156/#67.
The November 1 split assigns comparison and safe reconciliation logic to #391;
its merge #571 (`bc1aecb8b6e01adec58723f079bd67e34565b466`) is present on
main. Its retained issue brief explicitly admits missing trusted evidence and
requires primary-offset refusal where not representable. #156's
[realization plan](issue-156-authoring-realization.md) §§3–5, 8–9 supplies
the v2 hierarchy, source mapping and separate change-note boundaries. Its
retained verification is a plan check, not a substitute for runtime or design
acceptance. The Dec 28 #89 comment authorizes plan plus cloud-only work that
needs no new design, contract/schema, native or spending decision. The later
CI hold prohibits publication. No additional dependency is asserted here;
the exact accepted #62 timing view and acceptance reply are not present in the
local issue snapshot; do not infer their contents from general prose.

Pre-work: the beneficiary is a Producer refining a compiled cut; the simplest
safe slice is this plan plus reuse of the already merged backend. Plan fits one
day. No new machinery or new checks need approval in this slice. The visible
finish is the two-frame test, with an unchanged frozen prior build. Native
confirmation belongs to a later authorized owner using the #520 short
save/close/reopen structural loop, not this cloud-only run. Missing approved
end-to-end evidence/persistence/design is an acceptance gap, not a new ticket.

## Current call chains and boundaries

| Layer | Current implementation and constraint |
| --- | --- |
| Generated types and compile | `packages/contracts/src/generated/contracts-v2.ts`: ScriptDocumentV2, TimelineManifestV2, CompilerDependenciesV2, VisualSequenceResolutionV2, FrameRangeV2. `compiler-core-v2.ts`: compileTimelineV2, resolveMediaRequirementsV2. Consume the accepted #156 realization packages; pin compiler/type/source-map versions and exact input/output digests. Existing v1 schema's timingOverrides is null in generated types; no writable v2 primary offset found. Do not copy a v1 field into a closed v2 slot. |
| Compare | `packages/contracts/src/secondary-timing-v2.ts` compareSecondaryTimingV2, exported via authoring-v2.ts: stable block/sequence/owner/event identities, rational rate, signed safe-integer deltas, half-open intervals, original source ranges, precision and evidence hash. Returns proposed_not_applied. Rejects invalid manifests, unsafe frames, unequal document/rate/evidence, changed structure/duplicate owners/inconsistent ranges. Returns are boundaries, not new source events. |
| Preview | `secondary-timing-reconcile-v2.ts` previewSecondaryTimingReconcileV2: validate document, recompile frozen baseline, match exact manifest, resolve media requirements, clone, apply typed candidate, validate/recompile, compare, refuse unrelated drift. Still holds and one-anchor overlays only; source exhaustion, matched music, clips, dual anchors, stale target, no frame change and unsupported primary offset fail closed. No persisted or delivered claim. |
| HTTP | `packages/project-documents/src/api.ts` createProjectApiHandler routes GET /v1/projects/:projectId/document/secondary-timing, POST /preview and POST /operations under that path. No query fields. Strict parseSecondaryTimingPreview/Operation in secondary-timing.ts. GET and preview require view_document; apply requires edit_document. Missing port returns 503 timing_evidence_unavailable. |
| Evidence | `secondary-timing.ts` SecondaryTimingReadService.verified → getVerifiedSecondaryTimingBasis → VerifiedSecondaryTimingEvidencePort.readVerified → check exact project/document/revision/digest and manifest/dependency hashes → recompile exact current head, preview-ready → recheck authorized head. SQL revision is zero-based, compiler revision one-based. Reader must authenticate provenance, not just hash arbitrary bytes. No user-supplied manifest, deps, build selector, URLs or receipt. |
| Persistence | `packages/project-documents/src/service.ts` getSecondaryTimingReplay → applySecondaryTimingOperation → authorized(edit_document, optional lease) → actor-scoped mutation lookup → SELECT stt_document_heads FOR UPDATE, verify bytes/digest and CAS → recheck evidence and re-preview → checkedDocument, assertFrozenResearchPinsOnPut → appendDocumentHead. No new SQL schema, no broad document PUT, no rewriting history/build. Duplicate same mutation returns original receipt; changed request under same mutation ID refused. |
| Host wiring gap | `packages/project-service-host/src/serve.ts` constructs createProjectApiHandler without secondaryTiming. HostInfrastructure has acceptedSources and evidenceInspector for builds, not a demonstrated current-head immutable timing reader. `packages/project-builds/src/submission.ts` loadFrozen, verifiedPins, snapshotFingerprint and `status.ts` ProjectBuildStatusService are build boundaries; do not presume they constitute the port or expose frozen data to a new audience. Prove exact manifest/dependencies provenance and retrieval with authorized generated artifacts before host wiring. |
| Browser | Rebuilt `packages/project-service-host/browser/next/app.js`, read-project.js (readProjectSession/readProject), authoring-role.js (canEditAuthoring), live-script.js (openLiveScript), view-switch.js (createViewSwitch), 50-z20-rows.region.js / z20-row-frame.js are integration points to recheck against approved #62 design. view-switch presently handles panel/float/sorting changes, not timing mode. Existing approximate-times.js handles Research cue/estimated ranges, not compiled narration precision. Do not repurpose it or introduce an unapproved toggle. |

No direct local-agent or external-service calls are required to present an
already verified read. Existing immutable build artifacts, not a fresh
provider alignment or Resolve timeline, are the only acceptable basis.
Later native delivery must use the existing frozen build/agent request flow;
no direct timeline mutations from an authoring page. No real media, production
database, provider account or credentials in this work.

## Implementation sequence (future approved packages)

1. Reconcile accepted #62 frame/state/interaction evidence with current rebuilt
   Authoring, #56 slot semantics and realized #156 compiler types; record exact
   source/approval pins. Identify where the timing view mounts without replacing
   the paragraph/editor. If missing, obtain the relevant approval before adding
   a user-visible mode or changing copy/geometry.
2. Qualify a host-owned evidence adapter against exact immutable build
   artifacts and current authorized saved head. If there is no trusted
   representable source, keep 503 rather than mock success or compile against
   mutable inputs. Verify project binding, digests, pins, freshness and
   revocation; add host route tests. Do not expand artifact access by default.
3. Use the existing GET to display stable-owner record/source intervals,
   rational frame rate and precision. Render missing/stale/error explicitly,
   never zero frames or fabricated alignment. Separate proposed values from
   verified values. Keep view state transient and avoid mutating existing
   words, selections, undo state or live writer. Exact approved interaction
   design remains authoritative.
4. Preview typed requests using the currently saved revision/digest and owner
   version/range. visual_only_duration uses blockId, expectedBlockVersion,
   expectedRange, durationOverrideMs; overlay_duration uses blockId,
   overlayEventId, expectedEventVersion, expectedRange, durationMs. Show only
   compiler-returned changes and diagnostics; preserve source trims and
   distinguish allowed rigid translation of later unanchored visual rows from
   forbidden narration/anchor drift. Do not translate frame offsets to
   milliseconds as a surrogate primary override.
5. With explicit confirmation and edit role, POST /operations with the same
   expected basis and command, clientMutationId and current writeSessionId
   when applicable. Coordinate saved head/dirty live writer through the
   existing collaboration boundary; verify lock/role changes and reload the
   committed head. No optimistic persistence of candidateDocument. Lost
   response retries use same mutation ID, never a new speculative write.
   Re-read verified evidence for the new head; until available label the new
   revision saved but timing unverified. A save receipt is not a build receipt.
6. The primary_frame_offset request (blockId, slotId,
   expectedSequenceVersion, expectedBaselineFrame, deltaFrames) intentionally
   returns PRIMARY_FRAME_OVERRIDE_UNREPRESENTABLE after owner validation.
   Persisting a deliberate frame boundary independent of semantic anchor
   requires a separately accepted v2 representation/compiler change, including
   migration/serialization, exact frame-rate math, old-artifact replay and
   new v2 goldens. Keep the refusal until that authority exists. Do not
   substitute a changed word anchor, source trim, artificial padding or new
   owner. Only after that work can the final two-frame rebuild be demonstrated.
7. Independent issue-specific review, native #520 verification when authorized
   and exact hosted CI; keep Refs #89 until all acceptance criteria are met.

## Acceptance matrix

| Case | Evidence / expected behavior |
| --- | --- |
| Unchanged verified head; exact 24000/1001 | secondary-timing-v2.test.ts deterministic comparison and two real outputs (+2 still frames); no float approximation; source ranges and owner identity retained. Future view renders readable before/after precision and deltas. |
| Still / one-anchor overlay | Existing pure and service tests: duration proposal, exact rational quantization, only permitted movements, unchanged prose, anchors, source inpoint, prior revisions/checkpoints; save/reload one receipt. Future browser tests exercise the approved UI and real host adapter. |
| Invalid/stale/insufficient | Existing tests: collapsed range, unsafe integer, source shortage, stale owner/head/timing, unmatched evidence, no frame change, clip or matched music, dual anchors, primary offset refusal. Preview never saves; invalid write leaves head unchanged. |
| Permissions | secondary-timing.api.test.ts allows authorized Viewer/editor read and preview, rejects foreign/missing/revoked before/after IO. secondary-timing.service.test.ts denies Viewer writes, invalid/revoked lease, reused IDs and concurrent PUT; rollback and immutable history. Future host/browser prove eligible Producer/Editor, read-only Viewer, lock/demotion mid-flight, no leaked source, refresh/retry. Researcher role must follow actual view_document/edit_document grants, not UI guess. |
| Evidence absent / disconnected | GET/POST 503 on no-port host or unverifiable bytes. Future UI distinguishes unavailable/stale from empty valid results; no enabled apply on stale preview. No implicit new build or provider request. |
| Exact primary nudge | Existing compiler refusal is a negative test, not completion. After approval, compare old/new frozen manifest, only intended cut and necessary adjacent intervals changed, text/anchors/source pins stable, original build byte-identical. New v2 golden; frozen v1 goldens unchanged. Native structural readback and authorized issue review required. |

Phase 2 verification intent: existing focused commands (locked dependencies,
managed slot if heavy) `npm run test -w @vera/contracts -- test/secondary-timing-v2.test.ts`,
`npm run test -w @vera/project-documents -- test/secondary-timing.api.test.ts test/secondary-timing.service.test.ts`;
compiler-v2 regression and unchanged v1/v2 frozen fixtures as appropriate.
These are proposed commands, not executed results. Aggregate validate:fast
deferred to final phase by Conductor. No changed guard to mutate in this
docs-only slice.

## Dec 28 execution decision

Plan only. The already merged #391 pure comparison/reconciliation and atomic
write paths meet the reusable cloud backend subset; there is no verified
production reader or approved concrete timing UI in the inspected evidence.
The requested primary nudge needs a currently unrepresentable contract field.
A speculative browser shell or fake host evidence reader would not give an
author a real capability. No product defect demonstrated that warrants a
ticket-owned code repair within this run's constraints. All user-facing
implementation, trusted artifact binding, primary override, native readback
and issue-specific acceptance remain outstanding. No design/schema changes,
tests weakened, native work or publication.
