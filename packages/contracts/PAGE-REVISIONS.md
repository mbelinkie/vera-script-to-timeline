# Page revisions and Spotlight groups (#1031)

Code: `src/page-revision.ts` (export `@vera/contracts/page-revision`). Tests and fixtures:
`test/page-revision.test.ts`, `test/page-revision-scenario.ts`, `test/fixtures/page-revision/`.
Design authority: the accepted #61 final handoff (S15 r3, S16 Research r5, Authoring r6) under `docs/prototypes/issue-61/final`.

## Three distinct records

| Record | Owner | Identity | Mutable? |
| --- | --- | --- | --- |
| Capture | capture service (#38/#39) | `captureId` + `rasterDigest` (`sha256:…`) | never |
| Page revision | Research | `pageId` + `revision` (1..n) + `revisionHash` | never; each save appends |
| Placement pin | Timeline | `placementId` → `{pageId, revision, revisionHash, captureId, cuedGroupIds, placementVersion}` | only by explicit apply |

A revision is complete: capture reference, ordered groups, every region's geometry and the explicit
removals made by that save. Comments and Quote items are **not** in a revision. They stay separate and
share only `sourceId`, which never changes across revisions.

## Versioning

- Schemas `vera.page-revision.v1` and `vera.page-placement-pin.v1`. Added beside existing contracts;
  no existing schema, generated type or saved format changed.
- `revisionHash` = SHA-256 of key-sorted JSON of all other fields. Revision *n* names revision *n−1*'s
  hash, so history is a chain; `readPageHistory` checks numbering, chain, one raster per capture id,
  and that an id leaves a revision only through a recorded removal.
  The v1 reader refuses extra stored JSON fields at any revision depth rather than stripping them
  and accepting a digest of only the recognized fields. Key order does not affect the digest.
- An unknown `schema` is refused (`unsupported_schema`), never read as v1. A later v2 must be additive
  or add a new reader.
- Rects are integer capture pixels inside the capture, as in `spotlight-evidence-v1`. A text region keeps
  its `lineBoxes` and word range and a `box` enclosing them (selection ± 10 px, clamped:
  `oneBoxFromLines`); `shape` picks which is active, so switching back restores lines. A drawn region
  is one `box`.

## Old records

A placement with no `pagePin` is `legacy`: `classifyStoredPlacement(placement, placementId)` returns the same
object and nothing migrates or rewrites it. A present pin must name the containing placement's id, so a pin
copied onto another placement is refused rather than resolving the first placement's revision. Old Builds keep the capture/revision references they already hold. Adopting
pins is opt-in, per placement.

## Behaviour

- **Immutability.** Histories and revisions are deeply frozen when read or saved; pin resolution (which also checks the pin's capture id) returns
  the frozen stored revision, so a later Build read cannot see changed pixels under the same hash.
- **Stable ids.** An id leaves a revision only through a removal naming its exact parent group. A removed
  id is reserved for the whole history: it can return only in a revision that lists it in `restores`
  (explicit Undo) as the same kind of thing, so a deleted group id cannot be reused by an unrelated group.
- **Carried-over markers are never caller-supplied.** A revision that changes capture is a reviewed refresh:
  it adds and restores no ids, preserves group names and order and the parent group and relative order
  of surviving regions, and every text region carries a fresh
  `remap` from the parent revision for the same region id with a saved confirmation binding (so old-capture
  lines can never be stored on a new capture). Accepted text keeps its active shape; drawn boxes carry no
  marker. Even a standalone revision requires each marker to name its own region in an earlier
  revision. A confirmation id cannot be reused for a different capture or different line boxes
  anywhere in the history, even after removal. A reviewed remap confirmation id cannot link to
  distinct parent confirmation ids anywhere in the history, and confirmation ancestry must be acyclic
  even when a refresh returns to a previously used raster. The active shape may change without changing that binding.
  On an unchanged capture a marker must be one that region already carried on that capture **with the same
  line boxes and word range** (ordinary edits, identical geometry resaves and same-capture Undo keep it; a changed geometry edit drops it), and
  `restore_group` refuses any region that carries a marker.
- **One box.** A text region's box must equal its line boxes plus 10 px padding, clamped to the capture, so the stored geometry is validated, not trusted.
- **Autosave (Research).** `applyPageEdit` saves one complete revision per committed edit: add/rename/
  reorder/remove, `set_region_shape`, `set_region_geometry` and `move_region` (both keep the region id),
  `move_region` into an existing or new group (one edit), `restore_revision` (one-step Undo: groups come from a stored revision named by number and hash, same capture only, never from the caller) and `restore_group` (cue repair: re-create a removed group under its original id with geometry on the current capture). An unknown edit kind is `invalid_edit` and saves nothing. It needs the head the editor saw; if
  Research moved on it returns `stale_head` and the same history object. Undo is a new revision.
- **Reviewed refresh.** `commitRefresh` takes the review (each saved text region `carried_over`,
  `remapped`, `missing` or `ambiguous` on the new capture, per #41, with an optional word range). A found
  region's new line boxes come **only** from its #41 author confirmation (`confirmation`, the
  `packages/spotlight-evidence` record passed unchanged), read by `pageLinesFromSpotlightConfirmation`: an
  `ocr_proposal` confirmation of the exact new raster (capture id = `raster.captureRevisionId`, digest and
  size), rectangles of one granularity that are integer pixels inside the capture, and a matching
  `geometryDigest`. Both found outcomes require a trusted #41 `accept_remap` decision linking the
  old region's saved confirmation to the exact new confirmation through its unique-candidate remap
  proposal. Initial text selections carry `confirmationId`; a later refresh uses the parent region's
  `remap.evidenceId`. An edit changing text geometry drops the old binding, and may supply a newly
  verified confirmation id. Text without a binding cannot be accepted on a new capture.
  Original v1 histories predating the original confirmation field can still be read and pinned
  with their exact saved hashes: only a prefix with no original confirmationId may contain a
  legacy remap whose parent had no confirmation binding. This compatibility read does not
  authenticate legacy evidence or authorize new unbound refreshes. Once an original confirmation
  appears, later stored refreshes require a parent binding. Identical geometry resaves retain provenance.
  Research must assemble `review.evidence` from its authorized, project-scoped evidence repository
  (old and new confirmations, proposal, decision), not accept those records or the original
  confirmation id from client JSON. The pure function checks both raster identities, old line boxes,
  the stored old id, decision/proposal links and equality to the trusted new confirmation. The
  marker's `evidenceId` is that confirmation's `recordId` and is required on every stored marker. Anything
  else, including malformed rectangles, is `invalid_review` with the previous history (never a throw).
  Conformance fixture: `test/fixtures/page-revision/spotlight-confirmations.json` (real #41 records).
  Removing a group's last region keeps the group (empty, same id) so a placement cueing it can still
  adopt; a group leaves only through an explicit group removal. and the author's commit: the head, the exact capture reference, every decision
  and `refreshConfirmationDigest(review, decisions)`. **Every region needs one explicit decision**: a found
  text region is `accept`ed (new lines replace the old; the word range is replaced or cleared and the one
  box is derived from the new lines), `remove`d or `redraw`n; a missing/ambiguous region and every drawn
  box (no evidence exists on a new capture) must be `remove`d or `redraw`n (a manual box, same id). The new
  capture, geometry and version land in one revision or not at all. Cancel, a moved head, a different
  capture or digest, a capture id reused with a different digest or size, an action other than `save` or `cancel`, an unknown
  or malformed outcome (found without line boxes, missing with them), an unknown decision value, a redraw without a box, an unchanged capture, a changed review or
  decision set, an undecided or disallowed decision, or invalid geometry all return the previous
  history. OCR/remap never auto-confirms.
- **New placements** (`pinNewPlacement`) pin the latest revision; the cue list may be omitted (no cues),
  but if supplied must be an array of distinct group IDs that exist in that revision, not null or another shape.
- **Existing placements** change only via `applyRevisionToPlacement` with an authorized `explicit_apply`
  that names the placement and the pin the author saw (`expectedPin`, including its `placementVersion`
  and a copied `cuedGroupIds` snapshot; otherwise `stale_pin`). Stored pins resolve only if all distinct
  cues exist in the pinned revision. `placementVersion` starts at 1 and increases on every applied change
  (refuse at the safe-integer limit), so an
  approval cannot be replayed after the placement moves away and back to the same revision. A different
  capture also needs the exact reviewed pair (`comparison.fromCaptureId` = current, `toCaptureId` =
  target). A cued group missing from the target blocks the apply (remove the cue, or edit groups in
  Research, which saves a newer revision; obtain a fresh approval after cue removal). No other function changes a pin, so a refresh cannot alter
  other placements or earlier Builds.

## Ownership

Research stores Pages and revisions, assigns group/region ids and decides what a save is (#245
persistence). Every save, including Undo and refresh, requires an atomic compare-and-swap
(conditional append) against the stored head's revision number AND hash, scoped to the Page.
Persist the new revision and update the head in one transaction only if both still match; never replace
an entire history unconditionally. A competing writer that loses the comparison must return
`stale_head`, keep the winning history and all its pins intact, and reload before retrying. A successful
pure-function result is only a candidate until that atomic conditional append commits.
Timeline stores placements and pins and runs explicit apply. A successful apply is only a candidate:
Timeline must atomically compare and conditionally write the placement against the approved pin
revision, revision hash, placementVersion and exact cue snapshot, scoped to that placement, in the
same transaction. If another writer changes any of these, refuse with stale_pin and reload for
fresh approval; never overwrite the newer cues with the earlier candidate. Per-placement capture
switching UI is #319; composite materialisation is #165. This module does no storage, auth, UI or Resolve work.
Callers supply ids and timestamps. Authorization of who may apply stays with the caller.
