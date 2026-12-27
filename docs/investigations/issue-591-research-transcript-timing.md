# Research transcript timing for a logged clip

For [Timeline #591](https://github.com/mbelinkie/vera-script-to-timeline/issues/591), we logged one clip from a public NASA Marshall video in a private local Research project, using the source's manual captions. An authorized clip detail read and Timeline's normal `npm run research:clips` both succeeded. Only the caption file was acquired.

| Live check | Result |
| --- | --- |
| Research clip detail | Transcript selection **0.133–5.205 s**, export **0.033–5.305 s**. Precision `cue` with first/last segment IDs. There were no word IDs, segment intervals, or word intervals. |
| Timeline CLI | Read back the one logged clip with export bounds **0.033–5.305 s**. |
| Inward trim against the source captions | A trim to **0.800–3.336 s** crossed cues **0.133–1.468 s** and **1.468–5.205 s**. Showing every overlapping cue would include both full cues, whose intervals extend **0.667 s** before the trim and **1.869 s** after it. Those overhangs describe cue coverage. The source captions supply no exact word cuts at either edge. |

The trim was calculated from the normalized source captions. The clip detail response and the Timeline snapshot alone cannot reproduce it. The separate published-transcript endpoint below was traced in source. This check logged a clip directly from the normalized captions and did not publish the full track. [Public NASA source](https://www.youtube.com/watch?v=p0W_cxbbTQA)

| Path | Timing available |
| --- | --- |
| Research clip list and detail | One start and end for the logged transcript selection, plus separate export bounds, all in integer milliseconds. The response includes the first and last segment IDs, optional first and last token IDs, and selection precision (`word`, `cue`, or `estimated`). A caption-derived end can be marked `endTiming: "derived"`. The selection contains no segment or word intervals. |
| Timeline clip snapshot | Keeps those bounds, IDs, text, and the selection precision. The snapshot omits the separate `endTiming` marker. The clip client makes no transcript request, and the snapshot has no segment or word intervals. |
| Research published English transcript | A separate authorized read serves the active transcript. Its segments have start and end milliseconds. Tokens may have acoustic start and end, caption-reported start with a derived end, or no bounds. An unaligned token has no bounds. The active transcript might differ from the version logged on the clip. |

[Research clip routes](https://github.com/mbelinkie/vera-research-video-clips/blob/138ff991d2d96df13967ca1e383cf5befd95512a/apps/cloud-api/src/app.ts#L645-L684) · [Clip response mapping](https://github.com/mbelinkie/vera-research-video-clips/blob/138ff991d2d96df13967ca1e383cf5befd95512a/packages/catalog/src/index.ts#L2632-L2658) · [Selection precision](https://github.com/mbelinkie/vera-research-video-clips/blob/138ff991d2d96df13967ca1e383cf5befd95512a/packages/transcript/src/index.ts#L603-L650) · [Timeline client](../../packages/contracts/src/research-clip-client.ts) · [Timeline snapshot](../../packages/contracts/src/authoring-v2-research-snapshot.ts) · [Published transcript read](https://github.com/mbelinkie/vera-research-video-clips/blob/138ff991d2d96df13967ca1e383cf5befd95512a/packages/catalog/src/index.ts#L2289-L2329) · [Transcript timing schema](https://github.com/mbelinkie/vera-research-video-clips/blob/138ff991d2d96df13967ca1e383cf5befd95512a/packages/contracts/src/index.ts#L152-L212)

**For S03.** The logged selection alone supports the full-transcript fallback in D150. It cannot determine which words survive an inward trim, whether the trim has no speech, or where the D163 brackets should snap. A matching timed transcript with segments can support D150's overlapping-cue excerpt, with uncertainty at each cut of up to the duration of the cue it crosses. D178's exact inside words and D163's verified word stops need reliable word intervals at the affected boundaries. A `word` precision flag on a clip describes its outer selection bounds. Millisecond units alone say nothing about acoustic accuracy. [S03 decisions](../prototypes/issue-125/r29/S03%20design%20decisions.md)

**Follow-up for [Timeline #83](https://github.com/mbelinkie/vera-script-to-timeline/issues/83).** Reuse the authorized Research transcript when its track and version match the clip. Preserve timing status and carry only the cues and tokens needed for that logged selection into Timeline's snapshot. If the active read cannot serve the logged version, request a version-pinned, clip-scoped read from Research. Where acoustic timings are absent, use Research's existing opt-in alignment path (Research #47, built on Timeline #183's shared package) and retain the cue or full-transcript fallback for unaligned text. Research #47 measured **3.96 minutes per audio hour** on the Intel Mac with generated audio, caption handoff, audio preparation, VAD and four-job MFA. Fresh recognition throughput and end-to-end cost for the logged clip are unmeasured. [Research alignment delivery and benchmark](https://github.com/mbelinkie/vera-research-video-clips/pull/90) · [Timeline shared word-timing package](https://github.com/mbelinkie/vera-script-to-timeline/issues/183)

### Saved occurrence presentation timing (#1510)

`POST /authoring/research-media` with the existing saved-occurrence `describe`
request now adds `presentationTiming: ResearchPresentationTiming` from
`@vera/contracts/research-presentation-timing`. The request still accepts only
the saved owner and expected revision/digest, not timing or media claims.
`transcriptTiming` remains the old precision/entries DTO for brackets.

- `word`: `sourceBasis` contains exact rational seconds for selected
  alignment/player ranges, duration, pinned track and token references, measured
  acoustic onset/end, next-onset logged holds and clipped half-open elapsed holds.
  It is eligible for a standalone full-source-audio placement with no independent
  playout duration; it does not attest to actual audible language or playback.
- `needs_choice`: same verified source basis, but **not** automatic presentation
  timing; narrated, muted/quiet, independent-duration or distinct-original-track
  cases require a spoken-track/playout decision. `sourceTrackRole` distinguishes
  original, English-only, and English with a distinct original track.
- `cue_only` or `unavailable` (reason code): no word basis. A missing or forged
  offset is never zero; mismatched revision/track is never repaired by text.
  Ordinary footage and legacy bracket timing remain available.

#1511 should scope stable references to the saved occurrence and exact clip
binding plus the basis track/version/token identity; do not silently remap a
revised reference. The compiler should use the same pure `presentationTimeBase`,
`sourceToElapsed` and `elapsedToSource` helpers with verified, frozen inputs,
not refresh Research during Build. Selected duration is not the narrated slot
duration. No persistence or compiler integration is introduced here. The proof
fixtures are synthetic; actual authorized word/cue and playback checks remain
external acceptance.
