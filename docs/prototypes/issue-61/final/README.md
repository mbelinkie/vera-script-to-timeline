# Timeline #61 accepted design handoff

The Producer approved the S15–S18 design. The approval on 2026-12-03 includes Spotlight Authoring r6, the taller YouTube capture and End framing in r2, and the remaining choices in the [first composite review](../README.md#producer-checklist). Further refinements will be reviewed in the product.

[Download the exact handoff ZIP](issue-61-final-handoff.zip) · [Open the Claude project](https://claude.ai/design/p/011eee38-8b6b-48aa-a154-d6c0060d4f23)

Extract the ZIP and start with `issue-61-final-handoff/README.md`. It gives the source and export filenames, entry points, walkthroughs at 1024 × 768 and 1280 × 800, test evidence, and outstanding checks. Keep companion files beside the source or export. The archive retains Claude's notes as of packaging, before the final S16 approvals recorded here.

| Slice | Accepted reference |
| --- | --- |
| S15 Visual Acquisition | [r3](https://github.com/mbelinkie/vera-script-to-timeline/issues/61#issuecomment-7139961953) |
| S16 Spotlight in Research | Pages Spotlight Research App r5 |
| S16 Spotlight in Authoring | Spotlight Cues final r6 |
| S16 YouTube composite | [Interactive r1](../README.md) and capture extent r2. The full capture includes the expanded description and top comment. The End crop frames the view count and description. |
| S17 Supplied Graphics and Audio Cues | r10, including its standalone export |
| S18 Verified Transitions | [r2](https://github.com/mbelinkie/vera-script-to-timeline/issues/61#issuecomment-7140330855) |

The ZIP SHA-256 is `499633b026e64a24cd17e4460c24f6317379d9f82b473d2dc1cddb24a19bef3e`. All 46 manifest entries match the recorded sizes and hashes. The standalone S17 export matches the Producer-supplied r10 copy.

## Verification still owed

- The archive retains the scripted and manual evidence with its limits. S16 Authoring r6 still needs its three cue-menu checks. A full keyboard and screen-reader pass remains outstanding across the slices.
- S18's focused Chrome run reported 80 passed and two failures. The archived harness requires the spelling “centered” to be present and absent in the same assertion. Claude's later unfocused preview also failed 18 focus assertions. The ZIP preserves the original source and both results.
- The prototypes use fixtures. The #169 Resolve probe demonstrated timed fades during centered zoom. Build delivery and off-center framing need their own evidence. Custom audio fades, mix behavior, and real clip-audio delivery remain production checks.
- Per-placement capture switching belongs to [#319](https://github.com/mbelinkie/vera-script-to-timeline/issues/319). Composite materialization belongs to [#165](https://github.com/mbelinkie/vera-script-to-timeline/issues/165), which consumes an existing capture. Acquiring the taller signed-out capture is a separate prerequisite to scope in implementation intake.
- The accepted revisions and remaining running-app checks feed the [shipped verification register](https://github.com/mbelinkie/vera-script-to-timeline/issues/692).
