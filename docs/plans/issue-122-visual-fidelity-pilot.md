# Issue 122 plan — Claude-to-production visual fidelity protocol and S01–S03 pilot

## Scope and authority

Issue #122 is a non-production investigation and pilot. It will establish a
repeatable handoff and visual-comparison protocol, then prove only one small
representative slice of the Producer-accepted S01–S03 design at `1280 × 800`
and `1024 × 768`.

Immutable design inputs:

- #32 shared-system v1.0.0, accepted at commit `a20949b`, including the exact
  exported CSS hash `7c086633b9a5be03c9bcd16f6f8fa909bea216f10019ddcb706c71e5e7370248`
  and manifest hash `0f33457dd0141440b566fcb8641b59689948049c96fae0bfbd2f5797c6c4787a`;
- #14 S01–S03 v2, accepted at commit `11cef62`;
- #117 S01–S03 v3 Wide/Tight successor, accepted at commit `2332974`;
- Producer-supplied package `VERA design feedback 9-11a.zip`, treated as a
  read-only versioned comparison source and identified by SHA-256 before use.

The pilot target is row 6 of the v3 artifact: an intact narration passage with
an authored Wide On Camera appearance, a word-anchored Logged Clip cutaway,
and a Tight On Camera return. This one slice exercises the document-first
60/40 composition, shared tokens, non-color linkage, media-card treatment, and
the #117 Wide/Tight amendment without implying coverage of the full 22-row
artifact.

## Exclusions

- No production application, persistence, API, authentication, local agent,
  Resolve, media processing, deployment, or product behavior.
- No Claude prompt or Claude interaction; no live Claude page is evidence.
- No S04–S19 implementation and no attempt to reproduce all S01–S03 states.
- No edit to accepted design artifacts, contracts, fixtures, golden files,
  generated types, or previously accepted tests.
- No arbitrary-browser/OS/font pixel-identical claim and no open-ended visual
  polish loop.

## Touched artifacts and dependencies

Contracts and frozen fixtures: none.

New development dependencies:

- `playwright@1.63.0`: pins the Chromium revision used to render the locked
  source and pilot through one reproducible browser interface.
- `pngjs@7.0.0`: provides deterministic PNG decoding/encoding for named-region
  metrics, diffs, and overlays without introducing a native image toolchain.

Both dependencies are evidence tooling only and do not enter product runtime
code.

## Work sequence

1. Retain a dated research matrix that separates official Anthropic guidance,
   current public community practice, and claims for which no evidence exists.
2. Add a fail-closed package ingestion command that rejects archive traversal,
   links, missing members, hash drift, and accepted #32 hash drift, then stages
   only the v3 source, runtime, shared CSS/manifest, and one required thumbnail.
3. Build one disposable semantic HTML/CSS reproduction of row 6 using the
   accepted shared stylesheet and no persistence or application framework.
4. Render source and pilot at both required viewports in the pinned Chromium
   revision. Compare the whole row and named spoken, framing-control, cutaway,
   and return regions; retain source/candidate images, diffs, overlays, metrics,
   browser versions, and the exact source lock.
5. Apply one localized token-driven pilot revision and prove a second
   comparison can be produced from tracked tokens and state metadata without
   recreating an untracked visual literal.
6. Run keyboard/focus, non-color state, and overflow/reflow checks alongside
   the image comparison. Document controlled-reference claim boundaries and
   prepare the Producer checklist.

## Automated checks

- focused ingestion and image-metric tests;
- deterministic source-lock and comparison report generation;
- both required viewport renders with named-region geometry and metrics;
- keyboard traversal and Wide/Tight radio semantics;
- readable non-color state names and no horizontal overflow;
- localized token-revision comparison;
- repository validation, whitespace check, frozen-boundary audit, and focused
  diff review.

## Producer acceptance

The issue remains `In review`. The Producer will:

1. inspect the two viewport contact sheets plus named-region overlays/diffs;
2. confirm the pilot reproduces the selected row closely enough to establish
   that the accepted design is implementable, or name the first unacceptable
   discrepancy;
3. inspect the keyboard/focus, non-color, reflow, and localized-revision
   evidence;
4. confirm the protocol's source hierarchy, required handoff packet,
   fail-closed gates, tolerances/exceptions, and pixel-identical boundaries;
5. reply exactly `Accept issue #122 fidelity protocol and S01–S03 pilot.` or
   `Issue #122 acceptance failed at checklist step <number>: <discrepancy>.`
