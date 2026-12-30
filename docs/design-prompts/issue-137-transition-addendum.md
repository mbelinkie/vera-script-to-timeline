# Transition addendum for the review designs

Copied word for word from the [accepted comment on #137](https://github.com/mbelinkie/vera-script-to-timeline/issues/137#issuecomment-7385479670) (December 3, 2026), so it can be attached to a design session. The comment is the source.

## Producer sign-off · #137 transition/decision addendum

Matthew accepted this addendum, its cases, copy and all five decisions, on December 3, 2026. It is the Producer-accepted #125/#137 transition/decision addendum that #137's scope and acceptance criteria require; no earlier accepted version exists in any issue, PR or the repo at `3eb7626`.

Sources: #61's accepted [S18 Verified Transitions r2](https://github.com/mbelinkie/vera-script-to-timeline/issues/61#issuecomment-7140330855) (handoff `docs/prototypes/issue-61/final/`, ZIP SHA-256 `499633b026e64a24cd17e4460c24f6317379d9f82b473d2dc1cddb24a19bef3e`) and the transition capability map in [#125 comment 6390823622](https://github.com/mbelinkie/vera-script-to-timeline/issues/125#issuecomment-6390823622). Where this addendum and S18 r2 overlap, S18 r2's accepted wording governs. The review renderer is read-only, so none of these cases offer transition editing. Each case appears at one row divider between real neighbors.

**Identity.** A boundary ID names the two logical rows it separates (for example `r14|r15`). An occurrence ID adds the appearance, so a moved row's evidence never reuses a DOM ID. A boundary that did not exist in the older state is new, starts as Cut, and inherits nothing.

| # | Case | #123 inbound (Script older → Resolve newer) | S05 outbound (Resolve v3 → Script newer) |
| --- | --- | --- | --- |
| T1 | Unchanged qualified transition | Divider shows the accepted label, e.g. `⧉ Cross Dissolve · 12 f · centered`; no change mark | Same; not counted as an update |
| T2 | Added | Resolve added a qualified transition where Script has Cut. Accept records it with its exact values; Keep queues it for removal in Resolve | Script added one. Safe update only if the effect is verified and the handles fit; otherwise Blocked |
| T3 | Removed | Resolve now has Cut. Accept records Cut; Keep queues the transition to be restored | Script now has Cut. Explicit Cut is a qualified route, so it counts as a safe update |
| T4 | Modified (effect, duration or alignment) | Show old → new values. Accept records the new values | Safe only through the qualified replacement route; otherwise Blocked |
| T5 | Neighbor moved or deleted | Old boundary shown as removed evidence (inert). The new boundary is Cut | Blocked: moving or trimming a neighbor next to a transition is unproved (S18) |
| T6 | Handles too short | Not applicable (an observation) | Blocked, with S18's won't-fit wording. No automatic shortening. The fix belongs in authoring, not review |
| T7 | Audio | Every transition case says `Picture only · narration timing unchanged` | Same |
| T8 | Unknown or unreadable effect | `Unknown transition · settings not readable`. Accept unavailable; Keep or Defer only | Writes that touch this boundary are Blocked. No guessed default and no silent Cut |

**Accepted decisions:** (1) the identity rule above; (2) T2/T3 Keep queues a Resolve correction, matching other inbound Keep consequences; (3) T5 stays Blocked outbound until neighbor moves are proved; (4) T8 removes Accept; (5) use "centered" spelling throughout (Producer, S18 r2).

#138 and #128 pin this comment as the addendum. It covers paired review only; transition editing stays in S03 authoring per S18 r2.

