# Resolve knowledge guide

Reconciled 2026-10-27 for [#338](https://github.com/mbelinkie/vera-script-to-timeline/issues/338).
Amended 2026-10-29 for [#119](https://github.com/mbelinkie/vera-script-to-timeline/issues/119); see the [native framing qualification](verification/issue-119/STUDIO_QUALIFICATION.md).
Source baseline: `068bee17402c90e4678351b2a390be6c9d4c7b47`.
This is a collection of bounded findings, not a new runtime certification.
The [source ledger](RESOLVE_KNOWLEDGE_SOURCES.md) records collection coverage.
Collection read tracked reports, implementation/tests and linked issue/PR
records; it reran no native experiment. Private raw evidence was not inspected.
The #119 amendment below is separate: it uses retained issue-owned receipts
and a live API/UI observation from the stated Resolve build.

## How to use and maintain this guide

AGENTS.md's backend knowledge-reuse rule is authoritative. Read only the
relevant topics at issue start; finding IDs support targeted retrieval with
search. Keep IDs stable, preserve historical conditions and link the original
evidence. A short result is enough. For example:

- **Reuse:** a new package-integrity fix can cite RK-01's established OTIO route
  and test changed-byte refusal locally; it needs no repeat format experiment.
- **Justified delta:** changing image focus conversion cites RK-43, names the
  unproved source-to-output geometry and checks a bounded grid output case.
- **Update:** RK-19 preserves #250's ordinary-package refusal and qualification
  admission, linking #145's later bounded admission instead of deleting the negative history. A new result
  adds its conditions/evidence there in the same PR. Ordinary backend work that
  changes no finding adds no entry. An uncovered question can be stated in the
  issue/PR until evidence answers it.

Each entry combines **conclusion/status**, **evidence and envelope**, and
**reuse/delta**. Evidence classes are **API** (declaration), **synthetic**
(unit/mock/replay), **native** (actual installed-app output), and **product**
(actual normal VERA path). These classes are not interchangeable. Unknown
metadata stays unknown. Unless an entry says otherwise, its reconciliation
date is the guide date; native claims apply only to the stated edition/build,
route and fixture. A historical successful run does not authorize a current
target or waive byte-integrity, identity, freshness or one-use checks.
Unlisted build, tool/profile or tested-code metadata is **unreported**, rather
than implicitly inherited from a neighboring entry or today's installation.

## Find an answer

| Question | Read first |
| --- | --- |
| Which Free import or Studio scripting route is established? | [Import/routes](#import-scripting-routes-and-graphics), RK-01–RK-03 |
| What do compiler/media tests establish before Resolve? | [Clocks/preparation](#source-clocks-and-precision), RK-06–RK-08 |
| What source/sample/word precision can be reused? | [Clocks/precision](#source-clocks-and-precision), RK-09–RK-15 |
| Which observed edits can become accepted revisions? | [Reverse limits](#rk-16--accepted-reverse-edits-produce-new-revisions-and-fresh-whole-row-builds), RK-16–RK-19 |
| Can I wait, retry, trust Complete or reuse verification work? | [Operations](#waiting-recovery-and-current-operations), RK-20–RK-24 |
| What performance was actually measured? What should #313 consume? | [Handoff](#current-312--313-handoff), RK-30; RK-23/RK-31 for earlier measurements |
| Do transitions, motion, spanning music or Fusion targets ship? | [Effects/integration](#effects-motion-and-editorial-integration-limits), RK-40–RK-45 and RK-04 |
| Can 21.2 script an ordinary roll without recreating clips? | [RK-48](#rk-48--212-offset-setters-compose-a-persisted-linked-av-roll) and the [version comparison](investigations/issue-564/resolve-212-compatibility.md) |
| Can the selected versioned Resolve app build a mixed timeline? | [RK-49](#rk-49--selected-resolve-apps-build-and-reopen-a-mixed-timeline) |
| Does a design promise have a proof or an open gap? | [#318 crosswalk](#318-action-crosswalk) |
| Is an apparent repeated test needed? | [Reuse audit](#reuse-audit-apparent-repeats-and-the-actual-delta) |

## Import, scripting routes and graphics

### RK-01 — OTIO is the maintained Free interchange route

**Proved bounded / native manual import and later product-package acceptance.**
[Slice 0.3 worksheet](slice-0.3-resolve-free-trial.md) and
[capability matrix](../CAPABILITIES.md): Producer-reported **Resolve Free 21**,
72 frames at **24000/1001**, four 18-frame pictures, one narration item, one
marker and three hard cuts. OTIO linked all five items with no reported timing,
track, marker or cut discrepancy. FCPXML needed manual media redirection and lost
the marker; [D-P005](../DECISIONS.md) parks it as contingency code. The separately
detected 21.0.4 bundle is not the observed in-app Free patch/build, which is unknown.

The later [#15 real-media package import](https://github.com/mbelinkie/vera-script-to-timeline/issues/15#issuecomment-5465924777)
and [#2 acceptance](https://github.com/mbelinkie/vera-script-to-timeline/issues/2#issuecomment-5466013578)
add audible narration, visible slate and marker for a two-event/two-media package;
that Free version/build is unreported. [PR #246](https://github.com/mbelinkie/vera-script-to-timeline/pull/246)
delivers #2; package tests establish `ready_to_import`, not native fidelity.

**Reuse/delta:** carry forward this OTIO/layout knowledge. A new event type,
rate/media topology or edition/build needs its affected import/readback delta;
do not rediscover formats merely because an issue starts. These trials do not
prove effect transitions, arbitrary Fusion, Free scripting or #34 Free parity.
Free remains manual import/user-confirmed final placement; #10's baked graphics
fallback is open, and a placeholder is not a baked graphic.

### RK-02 — External API, injected integration and parent worker are separate routes

**Proved bounded / native and product.** [Slice 0.4](../CAPABILITIES.md) used
the public `DaVinciResolveScript.scriptapp` external bridge on Studio **21.0.4
API build 5**, macOS Intel: creation, population, save/close/reopen and observable
spike checks passed. [#34 report](verification/issue-34/studio-assembly-20260922-final.json)
then verified Studio **21.1.0 build 14**, **24 fps**, 72 frames, 1920×1080,
two events/media and one marker with zero discrepancies. Its
[Free comparison was explicitly skipped](verification/issue-34/producer-checklist.md).
The External Scripting preference value is unreported for those older external
runs; no lower supported-version floor follows.

[#6](https://github.com/mbelinkie/vera-script-to-timeline/issues/6#issuecomment-5628288680)
proved injection under External Scripting None but initially failed full startup
across Python 3.14/3.12 dependencies. [#107](https://github.com/mbelinkie/vera-script-to-timeline/issues/107#issuecomment-5608749819)
proved injected startup/attestation recheck only. [#109 / PR #194](https://github.com/mbelinkie/vera-script-to-timeline/pull/194)
then assembled/saved/reopened the bounded two-source/two-event/one-marker package
on Studio **21.1.1 build 10**, injected Python **3.14.7**, External Scripting
**None** confirmed by the operator. Its installed v1 script uses injected
`resolve`, never `scriptapp`. Python import success alone is not assembly proof.
v2 has both an installed injected/**None** lane (RK-08/RK-16/RK-24)
and a parent worker with an explicit **Local** connection (RK-20/RK-31).
Results do not transfer between them without assessing the route delta.
Product-spec external-API wording does not erase that distinction.

**Reuse/delta:** select the matching route and pinned installed source, then
follow the [v1 integration runbook](resolve-workflow-integration-v1.md) or
[v2 parent runbook](resolve-parent-delivery-v2.md). Recheck package inventory,
release bytes, current target, request and result for each build. Another
version/route/new event needs only its affected native delta. None is operator
evidence, not an API-readable preference or a Free automation guarantee.

### RK-03 — Text+ stock insertion and pinned-template append have different limits

**Unsupported stock selector; proved template workaround / native.**
The [destination-track report](resolve-text-plus-destination-track-limitation.md)
records Studio **21.0.4 build 5**, external API: stock insertion requested
Text+ at zero and obtained V1/120 frames. The documented call has no destination
track/duration argument or stock-title enumerator. Importing the pinned `.drb`
and appending its generator instead placed V4 at zero for exact 24/72-frame
tests, including save/close/reopen. The observed generator rule there was
`endFrame = requested duration + 1`; this is context-specific arithmetic.
Later full-build 21.1.0/14 duration mismatches are recorded in the
[#6 acceptance history](https://github.com/mbelinkie/vera-script-to-timeline/issues/6#issuecomment-5628288680),
not evidence for applying that rule universally.

**Reuse/delta:** use the shipped hash-pinned Text+ asset and manifest-selected
track, retaining provenance. For changed rate/build/generator/full-build context,
check exact occurrence extent and reopen; do not silently switch to stock
insertion or infer an arbitrary-title catalog. Existing stock-insertion limits
and the accepted template route coexist; one does not contradict the other.

### RK-04 — Pinned EV24 semantics and authored motion survive the qualified route

**Proved subset / native, Producer review and supplied output analysis.**
[#3 accepted native report](verification/issue-3/ev24-capability-20260922-030002.json)
on Studio **21.1.0 build 14**, external `scriptapp`, proves four pinned EV24
semantic cases on V4/zero at 64/120 frames with readback/save/reopen. The
[first graph-discovery failure](verification/issue-3/ev24-capability-20260922-030001.json)
is retained; it does not establish Fusion impossibility. #7's schema/compiler
goldens represent semantics but supply no native output evidence.

[#8 acceptance](verification/issue-8/ACCEPTANCE.md), tested product bytes
`75325e01015ff5b5285acbc980bf78e16a49ae1a`, then proves standard64,
overrides64, Otis64 and revised120 on Studio **21.1.1 build 10**, injected
Python **3.14.7**, operator-confirmed **None**. Native graph/use identity,
semantics, V4/extent and reopen passed; Producer accepted visuals. Supplied
1920×1080/**24 fps** H.264 exports preserve 48-frame entrance, 16-frame exit
and 56 added hold frames. Lossy output is near-equal, not pixel-identical;
uniform time-stretch is a failed negative control.

Initial 21.1.1 graph equality failed after reopen. The
[scoped persistence correction](verification/issue-8/graph-persistence-change-note.md)
normalizes four exact serialization shapes of this pinned graph; an intermediate
integer badge exception failed, and accepted float `0.0` is deliberately narrow.
This is a superseded detector interpretation, not permission to ignore graph drift.

**Reuse/delta:** carry forward only those cases and exact template/atlas/control
bindings. Changed graph/version/route needs affected identity/reopen/output checks.
Unused matrix variants are unused, not passed. Custom badges, arbitrary templates
and Free graphics remain unsupported/unproved. #11's After Effects reference
inspection had no authoritative source FPS; it is not Resolve motion evidence.
#12's pinned EV24 timing is specific to this authored template, not a general
animation rule. Semantic highlights use the separate RK-45 proof.

**#9 V2 Lower Third.** The regular Build CLI placed the pinned EV24 graph
on a transparent carrier on V4 over an ordinary narration row in a disposable
Studio **21.2.0 build 6** project. At 1920×1080/24 fps, a 72-frame title at
frame 0 retained its name, editable Fusion comp, Switzerland/2024, blank
Top Line (automatic), explicit Bottom Line “Nemo,” and built-in badge atlas
mapping after save, close, and reopen. This used the ordinary append route.
Custom badges require their own native verification.

**EV24 Quote Box.** Studio 21.2 build 6 retained three separately editable,
48-frame instances on V4 over one continuous V1 still with centered Dynamic
Zoom at 1920×1080, 24 fps. Import the pinned setting on each transparent
carrier and connect the macro to MediaOut. Fusion identifies the connected
tool as the internal `CitationOver` Merge. Hold-frame exports after reopening
showed the expected attribution, quotation marks and citation italics across
an emoji and accented text. At width 1600, the measured sample fit 7, 9 and
11 quote lines at sizes 70, 58 and 50. Evaluate `Controls.PanelH` for the
actual text and attribution. [Studio result and test conditions](https://github.com/mbelinkie/vera-script-to-timeline/issues/629#issuecomment-6985290208).

**#2550 quote backgrounds.** Studio 21.2.1 build 7 retained video-only
copies on V3 linked to the V4 quote boxes. Tested at 1920×1080 at 23.976,
24, 25, 29.97 and 30 fps, and at 3840×2160 at 23.976 fps. Exporting a
clip's seed composition writes the timeline output as a Saver. Importing the
generated graph replaces the active seed and restores the timeline MediaOut.
Use the comp render bounds for the panel envelope and the picture's full
duration for linear Dynamic Zoom. At a touching quote or picture cut, the
copies continue the same envelope. Fusion scales the Gaussian Blur control
with resolution. Use the same blur value in its 1080p reference units for
both output sizes to preserve the normalized radius. Readback verifies the
copies and their links before counting the authored clips. A 24 fps source
conformed during Prep rendered on time in the 23.976 Build. A raw 25 fps clip
on a 30 fps timeline delayed the first blur frame even with aligned cuts.
Preflight skips copies that still use a different delivered clock and reports
a counted warning. For the extra 29.97 HD and 23.976
UHD still-motion profiles, native delivery requires the qualified quote
background route. On 21.2.1 the admitted mix is pictures, mono narration
and quote boxes. Music, row sound, native transitions, Tables and lower
thirds alongside a background remain unqualified there.

**#2559 and #2550 together.** Studio 21.2.1 build 7 with Local scripting
reopened a fresh 1080p24 Build with a timed quote over one ordinary video,
an Intro with two earlier Swishes, and an Outro with both music clips
intact. A separate Outro-only Build also retained the linked background
and music. The quote copy kept the original source trim and static
framing. Keep the effect off bookend rows and skip the copy with a warning
if an applied transition overlaps the quote or the Build falls outside
these measured profiles. The compiler currently refuses an explicit
Swish into a row containing an overlay. [Synthetic replay](verification/issue-2559-intro-outro.md#quote-background-replays).

**#630 citation spans.** Studio 21.2 build 6 with Local scripting reopened
the pinned EV24 Quote Box graph for both a generated MLA citation and an edit
to its preceding text. The V4 controls selected *Café Nord* at 32–40 and
17–25 inclusive, respectively, with emoji before the title. [Studio result](https://github.com/mbelinkie/vera-script-to-timeline/issues/630#issuecomment-7003099397).

**#647 project quote templates.** The standard installer and Build CLI on
Studio 21.2.0 build 6 with Local scripting read back a V4 EV24 quote and an
independently authored title with separate Name and Title controls after
save, close and reopen. Quote graphics use direct placement on this fixture.
Picture motion still selects the native OTIO path. This result applies to
21.2.0 build 6 as the team moves to its next Resolve version.
[Native result and install instructions](verification/issue-647.md).

### RK-05 — Fairlight state readback is weaker than audible/rendered attachment

**Historical native subset; delivered integration unproved.**
[#110 report at `22d86fa783c141b59f8631ba3020338c3368aa3e`](https://github.com/mbelinkie/vera-script-to-timeline/blob/22d86fa783c141b59f8631ba3020338c3368aa3e/docs/verification/issue-110/capability-report.json)
is publicly reachable but absent from main and has no linked delivery PR.
Studio **21.1.0 build 14**, injected Python **3.14.7**, **None**, Edit page,
one-second stereo 48 kHz synthetic 440/880 Hz source: channel-1 mono mapping
read back; Voice Isolation and Dialogue Leveler setters read back/restored.
This is state evidence, not rendered exclusion of channel 2. Normalization and
48 kHz LPCM WAV render selection refused. No verified replacement WAV existed;
attachment was not proved. EQ/dynamics preset state remained operator-only.

[#108 comments](https://github.com/mbelinkie/vera-script-to-timeline/issues/108)
report later attachment/restoration, but its abbreviated `3989286` source/report
was not publicly recoverable during collection. Keep that result **unverified**
rather than combine it with #110 into an invented end-to-end proof. Later RK-17
also shows why mapping state cannot establish program silence.

**Reuse/delta:** use the historical setters only for their named build/route and
state claims. Audible processing, exact WAV selection, attachment/sync and reopen
require the specific missing output delta. Neither vendor API declarations nor
Closed issue state supplies it.

## Source clocks and precision

### RK-06 — Compiler/package proof is deterministic host evidence

**Proved host mechanisms / synthetic, no native claim by themselves.**
[#173 compiler](verification/issue-173/automated.md), code
`96fd70f573c3eaa1fc2b342de87ee9df00c64eaa`, and
[#177 / PR #201](https://github.com/mbelinkie/vera-script-to-timeline/pull/201)
implement v2 timed placements, media-needs, source/preparation bindings, package
inventory/topology and adapter verification. Exact rational projection and
byte-identical output tests establish those contracts; fake readbacks do not
prove physical media, placement or sound. #189/#190/#191/#192/#202/#214 add
bounded proof, omission, revision and comparison mechanisms. Their independent
native evidence comes from RK-08/RK-16/RK-21, not their CI results.

**Reuse/delta:** reuse unchanged schema/compiler/input/time-base results.
A changed consumed mapping or compiler needs focused projection/golden checks
and the affected integrated case. A new package still verifies its bytes,
inventory and provenance; neither package origin reuse nor `ready` status
authorizes a target. Existing v1 Free/package facts (RK-01) and v2 fake adapter
tests are different evidence envelopes.

### RK-07 — CFR preparation fixes a source clock before Resolve sees it

**Proved bounded preparation / actual tools and human VLC review.**
[#174 / PR #200](https://github.com/mbelinkie/vera-script-to-timeline/pull/200),
merge `7867fa4873429e799f748004896f7093d2ce625f`, retained
[qualification cases](verification/issue-174/qualification.json): 24 synthetic
cases with FFmpeg/FFprobe **8.1.2**, VLC **3.0.24**, target **24000/1001**;
decoded CFR sources 24000/1001,24,25,30000/1001,30. Qualified progressive 8-bit
SDR H.264/HEVC MP4/MOV/MKV, square pixels through 3840×2160, AAC/PCM mono/stereo
44.1/48 kHz. VFR, HDR/unknown color, interlace and ambiguous streams refuse.
`authoring-cfr/v1` derives H.264 High/yuv420p CRF18/medium/one thread and
PCM24/48 kHz. Source origin/PTS/time-base and half-open intervals are pinned;
source index is `I + floor(j × Fs / T)`. Measured sync residual ≤0.783 ms and
drift ≤0.042 ms concern these preparation cases, not Resolve playback.

**Reuse/delta:** verify source bytes/streams, offsets, rate, profile and tool
fingerprint before reusing a receipt. Change one of those and recheck that
mapping/CFR/PCM case. Same-rate reuse does not mean arbitrary-rate conversion.
#195's picture-only preparation policy remains open; excluded source sound
does not silently bypass #174's current paired-stream rules.

### RK-08 — Twelve physical qualification passes are a finite matrix

**Proved subset; full matrix incomplete / native installed qualification lane.**
[#178 report](verification/issue-178/STUDIO_QUALIFICATION.md),
[PR #247](https://github.com/mbelinkie/vera-script-to-timeline/pull/247),
Studio **21.1.1 build 10**, installed injected #209 lane, **24000/1001**:
twelve runs cover same-rate reuse, 24/29.97 nonzero inpoints, 25/30 conversion,
641-frame root/child/return/independent overlay, default/override slates and
No/Quiet/Full. Passed runs completed seven native stages, save/reopen,
pre/post geometry, bound job/MOV, cadence and fixed PCM comparison (RK-21).
The qualification profile/admission is distinct from ordinary delivery; these
runs do not qualify every normal-product profile or warning treatment.
Three-source Quiet overlap refused compilation; disabled-item readback refused
before rendering; wrong bytes/stale occurrence/word anchors refused.

EOF normalization applies only when independently verified source/native counts
and duration agree. Matrix-only still-counter handling requires a static source,
one native frame and precise zero/one-frame source times; ordinary video does
not gain a zero-speed exception. An unavailable-app recovery exercised a request
**not yet invoked**, not replay of a consumed operation. Silent test intervals
need an audible reference for comparison non-vacuity. Failed clock/partial
attempts remain failed, rather than absorbed into a later pass.

The [explicit Producer-requested closure](https://github.com/mbelinkie/vera-script-to-timeline/issues/178#issuecomment-6250336574)
did **not** accept the full physical matrix/listening. Later RK-14/RK-19/RK-22
address endpoint sound, Presenter and retry separately; they do not retroactively
complete every #178 case.

**Reuse/delta:** reuse the exact measured topology/rate/audio cases. Changed
source/tool/compiler/profile or a newly combined topology needs its affected
native check, with current target/job/bytes still verified. This is not all-media
or all-edition qualification.

### RK-09 — Provider timing admission is upstream of Resolve capability

**Proved host integration; acoustic limits remain conditional.**
[#293 / PR #296](https://github.com/mbelinkie/vera-script-to-timeline/pull/296)
at `354c79ec44327511a5d0a6aefe442c186d0bb6d1` exercised two live Inworld
TTS-2/configured Arthur rows: real service → normalized/cache assets → 102 token
projections → v2 compiler/media-needs. A fresh network-denied service reused the
verified assets with zero additional calls. It ran no Resolve operation.
The [revised #289 comparison](investigations/issue-289-sweden-provider-comparison.md)
supersedes its older recovery campaign; bounded human onset corrections and
repeat admission do not make every repeat boundary human verified. Native
provider ends remain structural metadata, not audible ends. Voice/model vendor
revision is unknown where the provider does not expose it.

**Reuse/delta:** reuse unchanged byte-bound admitted assets/configuration; a
new voice/performance must pass its own timing admission. RK-10–RK-12 address
normalization/acoustic boundaries; another Resolve import cannot repair them.
This guide grants no provider call, spending or private-text transmission authority.

### RK-10 — Sample correlation is useful but can legitimately refuse

**Conditional / synthetic and retained-input measurement.** [#297 / PR #299](https://github.com/mbelinkie/vera-script-to-timeline/pull/299)
added sample-domain alignment for same-rate mono normalization; differing-rate
sources retain the envelope route. A strong or zero-lag estimate alone does not
admit word boundaries: mismatch, ambiguity, local drift, inserted/deleted samples,
silence, negative/collapsed starts and missing audible support still refuse.
Resolve edition/version is inapplicable to this host measurement. The retained
48 kHz Inworld rows still refused this route; this was not a positive native
delivery result. RK-11 adds a separate qualified-clock route rather than
relaxing correlation thresholds.

**Reuse/delta:** carry forward measurement semantics for the same transform,
algorithm and byte-bound timing. A changed rate/filter/profile/tool needs its
affected alignment test and provenance check; do not synthesize again merely
because a retained asset failed measurement.

### RK-11 — Exact PCM replay and a qualified clock establish different facts

**Proved within limits / product plus transform-source evidence.**
[#300 report](investigations/issue-300-normalization.md), delivered by
[PR #301](https://github.com/mbelinkie/vera-script-to-timeline/pull/301) at
`129608010d11c9b05f129a0ec28209113504299a`, qualifies the default v2 graph on
FFmpeg **8.1.2**, mono **48 kHz**, no padding, with actual second-pass
`normalization_type=linear`. Reviewed filter semantics plus contiguous,
same-coordinate sample traces establish the clock. Exact replay separately
establishes that the bound raw/timing/profile/tool inputs reproduce the complete
cached PCM. Requested `linear=true` alone is insufficient because loudnorm can
fall back to dynamic mode. Version-3 measurement admits this route; older
measurement documents are historical, not current package admission.

**Reuse/delta:** use the same qualified graph/fingerprint and whole-PCM checks.
New FFmpeg semantics require source review and a clock trace, not a full Resolve
campaign. Other versions/modes/profiles keep the independent-correlation route;
44.1→48 kHz is not qualified by this same-rate result.

### RK-12 — Word onset, audible end and authored picture boundary are distinct

**Proved bounded resolution / product, with one explicit product decision.**
The [#300 placement audit](investigations/issue-300-normalization.md#retained-input-result)
found four word anchors plus a row-start placement, not the previously reported
five stale anchors. Qualified measurement resolved one missing end; another
still lacked acoustic support. The Producer approved moving that picture
boundary to the following onset in a new snapshot. No structural provider end,
frame edge or agreeing aligners became an audible end. Both narration rows
remained whole. The guarded Studio **21.1.1** build (build number unreported in
this report), at **24000/1001**, verified eleven events/media after save/reopen.

**Reuse/delta:** reuse admitted unchanged timing and the explicit revised
anchor. For a newly requested after-word edge, check that edge's acoustic
support or obtain an authored anchor choice; do not repair timings by nudging.
The earlier [#289 timing study](investigations/issue-289-timing-study.md) is
historical; its unfinished recovery protocol is superseded by the later scope,
not accepted acoustic evidence.

### RK-13 — Fractional source readback needs its actual clock

**Conditional / product.** The same [#300 report](investigations/issue-300-normalization.md)
qualifies the retained 24000/1001 narration/video mapping and authenticated
one-frame images. Precise source times, identity, rational rate and bound
sample/frame extent are checked together; observed integer getter rounding is
not permission for an arbitrary tolerance. Stills use their actual source rate;
scaling precedes anchor properties because scaling can reset them. Neutral
anchor offsets are zero. Fractional video-backed held frames with multiple
decoded source frames remain refused before adapter creation. Integer-rate
delivery retains exact getter checks, with the bounded 25 fps video
source-clock alternative recorded in RK-17.

**Reuse/delta:** preserve the exact derivation/frame map and precision rule.
A new conversion or held-frame class needs a source-clock/decoded-frame delta,
not rediscovery of OTIO import. See RK-30 for unmerged #312 corrections to a
different output verifier; that draft cannot broaden this accepted envelope.

### RK-14 — No/Quiet/Full and fractional complete-clip endpoints have measured limits

**Proved subset / native installed qualification lane and decoded sound.**
RK-08 measures Full 0 dB,
Quiet −18.0000064 dB, and No emitting no source-audio event with decoded peak
zero. It did not prove enabled fractional endpoint sound. Later
[#249 report](verification/issue-249-source-audio-endpoints.md) on Studio
**21.1.1 build 10**, installed qualification lane, independently qualifies Full
and Quiet for complete **25 fps** selections delivered at **24000/1001**:
3 seconds becomes 72 frames, original 144,000 samples plus 144 silent samples;
10 seconds becomes 240 frames, 480,000 plus 480 zeros. Picture cadence, PCM edges
within one sample, zero click drift and terminal silence passed all four cases.
Its qualification admission is not proof of every ordinary delivery profile.
The sparse ten-second Quiet fixture initially refused non-vacuity; the accepted
fixture adds a separate Full reference, not looser thresholds.

**Reuse/delta:** projection preserves selected PCM unchanged and adds only the
terminal frame remainder, less than one timeline frame (#1964; Studio has only
rendered the two remainders above, both under half a frame), for a complete prepared
interval with exact native start and authored rounded duration. Other fractional
source ranges retain refusal. Recheck a changed source/interval/projection with
the same-MOV edge/gain/zero-tail delta. This is source sound, not a spanning bed,
ducking engine or exact arbitrary interior narration splice (RK-15).

### RK-15 — Fractional arguments do not preserve sample-exact interior source cuts

**Unsupported on two tested routes / native negative results.**
[#257 result](verification/issue-257/native-result.md),
[PR #258](https://github.com/mbelinkie/vera-script-to-timeline/pull/258), Studio
**21.1.1 build 10**, injected **None**, mono PCM24/**48 kHz**, **24000/1001**:
AppendToTimeline preserved fractional record placement after reopen but rounded
source edges. Required survivor end/start 232,320/241,440 samples became
232,232 (−88) / 242,242 (+802). Render settings returned true, but AddRenderJob
returned empty: no job, MOV or PCM result exists for this attempt.

[#259's distinct OTIO result](https://github.com/mbelinkie/vera-script-to-timeline/issues/259#issuecomment-6278008163),
[PR #266](https://github.com/mbelinkie/vera-script-to-timeline/pull/266), Studio
**21.1.1** (build unreported), injected **None**, OTIO **0.18.1** with 48 kHz
RationalTime: calibration `[101101,201201)` snapped to `[100100,200200)` samples.
Source **and** record edges snapped to 2,002-sample frames. The candidate's
next source/record starts became 240,240/242,242; same-job PCM failed the fixed
limits despite a silent gap. Representable OTIO sample coordinates are not
native precision evidence. Neither negative is contradicted by RK-16's whole-row
regeneration.

**Reuse/delta:** retain these exact route/build/source negatives; do not repeat
them without a changed assumption. A new route/build needs one source-edge
calibration, saved readback and bound output comparison. This proves neither
universal Resolve impossibility nor a valid workaround by changing samples,
enclosing frames or tolerances.

### RK-16 — Accepted reverse edits produce new revisions and fresh whole-row builds

**Proved bounded / integrated qualification observation → decision → rebuild.**
[#215 result](https://github.com/mbelinkie/vera-script-to-timeline/issues/215#issuecomment-6315494824),
[PR #269](https://github.com/mbelinkie/vera-script-to-timeline/pull/269),
`e7278878c79c13ec78f31e2d1541836becb21b3a`, Studio **21.1.1** (build unreported
in public acceptance), installed injected v2/**None**, generated VERA Polly
narration with #182 automatic timing at **24000/1001**:
A accepts a picture boundary and rebuilds a fresh 131-frame target with unchanged
narration; B's real linked/ripple trim moves 139→115 frames; C infers the supported
word omission, explicitly accepts it, then generates the **whole changed row**
with fresh timing (224,400 samples, 113 frames). Each own-source/observed-geometry
output comparison passed. D disabled-item refusal and explicit rejection changed
no canonical source or provider cache and started no new provider/job work.

[#260](https://github.com/mbelinkie/vera-script-to-timeline/issues/260#issuecomment-6277994466)
supplies the actual 139→115 native trim pair: authenticated render range 0..114,
230,230 samples in the shorter result, not a cropped substitute comparison.
Its earlier completed-render clock refusal remains uncertain (RK-24).
[#145 / PR #274](https://github.com/mbelinkie/vera-script-to-timeline/pull/274),
merge `fccdb0b9ef971b99ca1c5fd363e031a7d5206cc1`, then exercised the derived
real-script/visual path and retained A's cue through C's full-row regeneration;
Producer acceptance was “B looks good; C sounds good.” Original narration,
targets and script are preserved. [Current plan](plans/issue-145-generated-roundtrip.md)
supersedes earlier fixed-duration/manual-timing/splice assumptions.

**Reuse/delta:** reuse only bounded A/B/C/D inference and explicit revision
semantics, not arbitrary edits, original-recording splices or every rewrite.
#278's [removed-anchor resolution](https://github.com/mbelinkie/vera-script-to-timeline/pull/305)
is host-code evidence: resolve affected anchors before accepting the omission,
rather than guessing a surviving word. A new text change needs its own whole-row
audio/timing and accepted validator-passing revision. Consume/apply still needs
fresh current observation, one-use decision and fresh-target verification.

### RK-17 — Observation readback has context, identity and consistency limits

**Conditional / synthetic model plus native observation.** #131 models bounded
observations and reconciliation without calling Resolve. #141's native move/trim
work used Studio **21.1.0 build 14**; separate corrected #149 discriminators used
**21.1.1 build 10**, injected **None**. The
[#149 final summary](investigations/issue-149/workflow-reruns/final-summary.md),
published through [PR #151](https://github.com/mbelinkie/vera-script-to-timeline/pull/151),
keeps adverse outcomes rather than treating seven completed checks as seven
supported capabilities:

- Linked versus picture-only cuts had distinguishable rendered/subtitle results;
  phrase captions are not word-exact timing. Current-timeline Mute/Solo changed
  actual output and OTIO flags, but bus routing/sends stayed unknown.
- Mapping-mute true read back while PCM stayed baseline. The same-build
  Console/Workflow-Integration contradiction remains unexplained; version alone
  does not reconcile it.
- Scalar OTIO 0.375 retime aligned five clicks within one sample. Embedded linked
  A1 followed, separate-source linked A1 stayed at 100%. This is source/link
  topology, not a general retime curve or 29.97 proof.
- Track enable getters depended on which timeline was current. A relink returning
  true plus Online/path/date and same-layout replacement still rendered old
  source bytes. Four track locks guarded the tested Delete/disable operations;
  universal setter protection and atomic application remain unproved.

**Reuse/delta:** select/verify the intended timeline before active-only reads;
read actual output when an API flag purports to describe sound/bytes. Copied
custom stamps are not ancestry, and adjacent equal captures are content
fingerprints, not an atomic application revision token. Source topology,
visibility/mixer route or runtime changes need only that discriminator. An
unobservable/ambiguous fact remains blocked; it is not a deletion or safe default.

**#101 Local SDK repeat.** A disposable project on Studio **21.1.1 build 10**
contained one 25 fps synthetic picture clip. The first save/close/reopen
retained the project, original timeline and clip IDs and the clip's track,
record frames, name, media ID, source bounds and marker custom data.
`DuplicateTimeline` assigned new timeline and clip IDs while sharing the same
media ID and copying the marker. A second save/close/reopen retained both sets
of IDs and the readable clip fields. The #101 baseline belongs to the original,
which remains the working timeline when its duplicate serves as an archive.
The observation compares clip references and bounds. It cannot verify source
bytes, media availability or complete grade/effect state.

In the separate five-clip #101 product build at 25 fps, the saved and reopened
clips each had the planned 75-frame record span. Resolve returned source
start/end 0/75, source times 0.0/3.0 seconds, 100% speed and a 125-frame source.
The build verifier expected end frame 74 and withheld the baseline. Treat the
observed source bounds as raw getter values. The corrected verifier admits
that 25 fps video boundary only with exact source start and end times, 100%
speed, bound source hashes, matching frame maps and the imported media frame
count. A fresh five-clip build passed full verification after save/reopen and
published a v2 row baseline. A fresh observation reported zero clip differences.
The baseline refused the archive copy, and the original still matched after
another save/close/reopen. Matthew's five manual edits were then saved, closed and reopened on the
same project. Independent native item inventory matched the report. Row 1
moved V1→V2, row 2 trimmed from 75 to 51 frames, row 3 was removed, and the
25-frame editor addition at frame 225 was assigned to row 4. The report
returned exactly four readable clip differences and explicitly listed grades
as unreadable. The changed grade is outside this command's observation scope.

### RK-18 — Representation and a file-driven harness are weaker than a native round trip

**Proved host boundaries / synthetic with separately retained native inputs.**
[#131](https://github.com/mbelinkie/vera-script-to-timeline/issues/131), source
`817d0e5ab76219fdc3df95b196f84fbad0382f0a`, established representability/refusal
through stdlib experiments and real validator/compiler calls, with injected
Studio/OTIO adapters and **no Resolve call**. [#141's published plan](plans/issue-141-resolve-observation.md)
and corrected PR #151 provide actual Studio **21.1.0 build 14**, injected
Python **3.14.7**, operator-confirmed **None**, **25 fps/48 kHz** move/trim
observations. Its selected normal-speed linked +25-frame move/end trim is an
integer structural envelope, not sample-exact or arbitrary-curve evidence.

[#144 / PR #155](https://github.com/mbelinkie/vera-script-to-timeline/pull/155)
implements the [file-driven harness](plans/issue-144-roundtrip-harness.md):
compiler/package/job paths, explicit proposal/decision, canonical revision,
fresh rebuild and promotion with synthetic injected executors. It qualifies no
new WI/provider/native output. Whole-row regeneration replaces its early withdrawn
splice proposal; pre-prompter wording changes and later intact row shifts are
bounded separately from music or post-prompter recording-lock UI.

**Reuse/delta:** reuse the actual host workflow and the retained #141 edit bounds;
qualify only changed build/route/neighbor/source-handle/capture facts needed by
the real case. A manifest echo or consistent nonce/receipt is not independent
live capture. RK-16 supplies later actual integration; a fresh rebuild still
does not preserve every human refinement or prove native-object reuse (#327).

### RK-19 — Transparent Presenter proof is not continuous presenter reframing

**Proved qualification subset, later bounded product admission.**
[#250 report](verification/issue-250/PRESENTER_QUALIFICATION.md),
[PR #251](https://github.com/mbelinkie/vera-script-to-timeline/pull/251), Studio
**21.1.1 build 10**, installed injected lane, exact 320×720 RGBA still:
sampled decoded frames show root progression through transparency, independent
overlay above it/across its end, and the continuing root on return. Save/reopen,
geometry and same-MOV PCM passed. Its current-compiler qualification profile
initially admitted the exact `TEMPORARY_PRESENTER_STILL` warning; ordinary
packaging still refused it then.
Later [#145/PR #274](https://github.com/mbelinkie/vera-script-to-timeline/pull/274)
admits that same warning on the ordinary path only when canonical warning,
completion and recovery records agree. #250’s then-current ordinary-package
refusal is superseded for that bounded warning, not arbitrary errors/warnings.
The exact alpha-fixture sampled-frame measurements remain #250 evidence; the
later admission change alone does not rerun that fixture.

**Reuse/delta:** preserve source pixels, contain geometry, live root topology
and exact warning/record bindings. A changed alpha/composition seam needs the
affected decoded-frame and sound delta. Temporary still output proves neither
production framing quality nor general motion/focus; #118/#119 retain those
unresolved production capabilities.

**#119 source-range delta — bounded native observations.** On Studio **21.1.1
build 10** with External Scripting **Local**, an interior synthetic 1920×1080
square-pixel 24 fps video item appended with source `startFrame=10,endFrame=40`
returned `GetSourceStartFrame()=10`, `GetSourceEndFrame()=40`,
`GetStart(False)=0`, `GetDuration(False)=30`, and `GetEnd(False)=30`. A separate
synthetic 48 kHz WAV item at Resolve-reported 24 fps, appended with the same
source bounds and record frame 40, returned source `10/40`, record `40/70`, and
duration 30. At an interior boundary, this #119 `AppendToTimeline` path reports
the exclusive source end.

A later full-source append exposed a narrow EOF case. On the same build, a
registered synthetic H.264 source at 24 fps and its synchronized 48 kHz WAV were
each appended with `startFrame=0,endFrame=240,recordFrame=0`. Resolve returned
`GetStart(False/True)=0/0.0`, `GetEnd(False/True)=240/240.0`,
`GetDuration(False/True)=240/240.0`, and source start/end `0/239` for both
items. The video MediaPoolItem reported `Frames=240`, `End=239`,
`Duration=00:00:10:00`, `FPS=24.0`, `PAR=Square`; the WAV reported
`Duration=00:00:10:00`, `FPS=24.0`, `Sample Rate=48000`, with blank `Frames` and
`End`. Independent ffprobe evidence reported video `nb_frames=240` and WAV
`duration_ts=480000` at `time_base=1/48000`; the processed-dialogue record pins
the same 480,000 sample frames. Thus Resolve displays the final valid source
frame index at an interval that reaches EOF, while retaining the exact 240-frame
duration and record range. #119 now carries an independently resolved total
source-frame count, checks it against native video frame count or audio duration
and sample-rate evidence, and accepts `sourceEnd=frameCount-1` only when the
requested exclusive end equals that exact count. Interior `end-1` readback
remains invalid. This correction is scoped to #119; it does not revise the
retained #141/#144 endpoint evidence or qualify any transform or rendered crop.

**#119 Wide/Tight delta — bounded native API and UI observations.** On the same
Studio build and Local scripting route, a new synthetic 1920×1080, square-pixel,
24 fps profile v3 was calibrated, pinned, applied to new Master/Generated
timelines, saved, closed and reopened. Resolve returned the exact test-only
tuples: Wide `ZoomX/Y=1.22, Pan=-18, Tilt=6`; Tight `ZoomX/Y=1.65, Pan=14,
Tilt=-7`. The 240-frame generated timeline contains contiguous Wide `[0,48)`,
Tight `[48,120)`, and Wide `[120,240)` picture segments, with a 240-frame
dialogue item and B-roll at record frames `[96,120)`. The final picture
segment's source end reads frame 239 at the 240-frame EOF, under the endpoint
rule above. The new Master video/audio tracks read back locked after framing.
Resolve's Edit page also selected both Wide clips with Timeline → Select Clips
→ By Clip Color → Blue, and the Tight clip with Orange. Existing v2 targets,
profile and request bytes remained unchanged across the v3 apply.

This proves test-tuple storage/readback and practical color-group selection on
this synthetic project only. No v3 render or decoded-image comparison was run;
visual quality and production/creative acceptance remain unqualified. The
[bounded run report](verification/issue-119/STUDIO_QUALIFICATION.md) records
the full limits and conditions.

**#94 full-size presenter source delta — native observations.** Studio
**21.1.1 build 10**, Local scripting, 1920×1080 project at 29.97 fps, Producer
sample 1 (3840×2160, 7,320 frames) with its #92 cleaned 48 kHz mono WAV, plus a
synthetic 3840×2160 one-pixel checkerboard. Stills came from
`ExportCurrentFrameAsStill`; nothing was rendered.

- A timeline with custom 3840×2160 settings, placed in the 1080p timeline
  through `Timeline.GetMediaPoolItem()` and `AppendToTimeline`, is scaled to
  1080p before the item transform. At `ZoomX/Y=2.0` and at `Scaling=SCALE_CROP`
  the checkerboard came out uniform grey. A 4K working timeline with 1080p
  output also lost it.
- A **compound clip** made in that 4K timeline (`CreateCompoundClip`) reports
  `Resolution=3840x2160`; at `ZoomX/Y=2.0` in the 1080p timeline the
  checkerboard is exact, matching the raw clip. At zoom 1 it shows the whole
  frame. `Scaling=SCALE_CROP` on a compound item still gives grey; use zoom.
- `CreateCompoundClip` given a video and an audio item returns `None` although
  the compound is created; read the track back. Given video only it returns
  the item.
- A new timeline's A1 is stereo. `AddTrack("audio", "mono")` then
  `DeleteTrack("audio", 1)` leaves a mono A1.
- `GetSourceStartFrame()` on pieces of a nested timeline can read one frame
  early (3000 requested, 2999 returned) while the picture shows the requested
  frame; `GetLeftOffset(False)` is exact. Compound pieces read back exactly.
- A CDL set on the video before the compound was made showed on a tight and a
  wide piece and survived save, close and reopen with zooms, offsets and
  durations unchanged.

Not checked by script: changing the grade inside an existing compound clip and
seeing placed pieces follow. The API cannot open a compound clip; this is a
by-hand step ([presenter-source.md](presenter-source.md)).

## Waiting, recovery and current operations

### RK-20 — Resume waiting; never replay an uncertain mutation

**Proved bounded / product and independent native readback.**
[#302 / PR #306](https://github.com/mbelinkie/vera-script-to-timeline/pull/306)
completed the normal guarded build on Studio **21.1.1**, Intel Mac, with explicit
external scripting **Local**. Reservation-to-exit was **250.95 seconds**;
the same operation remained observable beyond 60 seconds, then verified eleven
events/media, zero discrepancies and save/close/reopen. Repeated parent start
returned the same terminal result without a second target. This was one short
package observation, not a benchmark. [Measured report](verification/issue-302-guarded-parent.md).

Follow [the parent runbook](resolve-parent-delivery-v2.md) for state meanings.
`live` can be waited on; `unknown` or infrastructure failure needs inspection.
`terminal` alone can contain a failed build; success requires matching final
evidence with `verified: true`. A legacy start-only request is consumed and has
no liveness proof. The parent resumes waiting, not partial Resolve mutations.
The earlier Media-page/empty-target preflight refusal and two legacy timed-out
attempts remain negative/incomplete evidence, not superseded successful runs.

**Reuse/delta:** reuse this parent for an unchanged guarded build exceeding a
caller window. A new execution route needs dispatch/liveness/identity tests;
render completion and process-restart recovery are separate questions. Fresh
attestation, one-use request, current target and host reservation checks still
run for each operation.

### RK-21 — Render completion, bounded output consistency and complete control proof differ

**Proved bounded output lane; complete controls unproved / native.**
[#204/#211 matrix](verification/issue-211/capability-matrix.md) enumerates 71
read-only gaps (5 supported, 23 ambiguous, 43 unsupported) on Studio
**21.1.1 build 10**/injected Python **3.14.7**. Empty job lists and codec
enumeration prove no render or full mixer state. #208's agreeing identity reads
are historical observation, not current write authority. #213 closed **not
planned**, without complete audio-control reader/change-detection proof.

The approved narrower [#209 smoke](verification/issue-209/STUDIO_SMOKE.md),
[PR #225](https://github.com/mbelinkie/vera-script-to-timeline/pull/225), on that
Studio/runtime used 111 frames at **24000/1001**, 1920×1080 ProRes422,
stereo 48 kHz/24-bit LPCM, 222,222 samples/channel. One bound MOV met fixed
zero-lag/unity-gain residual gates: programme RMS ≤0.0004, sliding 960-sample
RMS ≤0.006 per channel. Full-level input refused non-vacuity before render;
authored Quiet passed. This proves `bounded_output_residual_consistency`, not
internal control verification, continuous stability or causal exclusivity.

**Reuse/delta:** retain the comparison method and exact decoder/settings/source
assumptions; authenticate the actual job, MOV bytes, complete decode and prediction
for each output. A Complete job or setter readback alone cannot replace that
comparison. #325 even observed a Complete wrong-timeline output; corrected
selection/file/frame checks were necessary. New codec/settings/range needs its
output delta.

**#329 delta — exact continuous video range, conditional preset load.**
[Native render check](verification/issue-329-studio-render.md), Studio **21.2.0
build 6**, local scripting on Intel Mac. After save/close/reopen, the 24 fps
timeline started at frame 86400. Whole and Section B jobs queued absolute
inclusive marks 86400–86447 and 86424–86447 and decoded to all 48 and 24 expected
frame labels respectively. Explicit MP4/H.264 High, AAC 48 kHz stereo, 1280x720 and
exact directory/name were verified in the job and file. The section's exported
current settings stored `h264_datarate=3500`; the job row omitted numeric
quality. Use absolute inclusive marks for this tested lane and bind the output
to the job, timeline and path. AAC sample alignment was unverified.

The reopened MOV/ProRes 422 preset was listed and exportable. Loading it
returned true both when the format stayed MP4/H.264 and when it returned to
MOV/ProRes 422. Explicit overrides yielded a `Custom` job. Missing names refused,
and the probe guarded invalid ranges, unsupported formats and existing files
before queueing. Verify effective settings independently and use a new local
destination. Unverifiable preset settings fall back to Resolve's Deliver page.

### RK-22 — A canceled render can retry on a reverified target with fresh authority

**Proved bounded / native cancellation and qualification-controller retry.**
[#248 / PR #252](https://github.com/mbelinkie/vera-script-to-timeline/pull/252),
[retry report](verification/issue-248/RENDER_RETRY.md), Studio **21.1.1 build 10**:
the original render was stopped at 46%, preserving its partial MOV. A fresh
one-use retry reverified the same saved target/observable geometry and bound a
different job/output. The delivered 1,032-frame **24000/1001** MOV had stereo
48 kHz/24-bit PCM; exact same-MOV comparison passed with zero residual at the
unchanged gates. This is more than #35's synthetic stage-boundary cancellation.

**Reuse/delta:** same-target render retry is conditional on current inputs,
release/runtime, geometry and a known drained state, plus fresh finite authority
and separate job/output. Unknown state, changed target or already-consumed
mutation remains non-replayable (RK-20). Another failure class/controller change
needs its own narrow recovery case. No partial file becomes a completed artifact.

### RK-23 — Verification work can be reused within a call without trusting old operations

**Proved host optimization; native-chain context explicit.**
[#273 / PR #281](https://github.com/mbelinkie/vera-script-to-timeline/pull/281)
measured **synthetic** proof/currentness workload (16 MiB WAV, two session reopens):
9.49→5.64 seconds and 544→192 MiB hashed. No Resolve performance was measured.
[#254 / PR #330](https://github.com/mbelinkie/vera-script-to-timeline/pull/330)
then verified shared retry ancestors within one top-level synchronous check.
On the retained Studio **21.1.1 build 10** retry chain, a final-capture host check
fell 22.306→1.891 seconds, 7.423 GB→565 MB hashed; these are verifier timings,
not assembly or render speedups.

**Reuse/delta:** memoized success is scoped to one read-only operation, keyed by
path and expected digest, then discarded. New operations reread/reauthenticate
changed authority/results/source/release/runtime/artifacts; changed bytes refuse.
#312 excludes #273's seam and #313 excludes #254's seam. New performance work
must name its actual exclusive work and preserve currentness rather than use
these numbers as a general speedup forecast.

### RK-24 — All native stages can finish while host comparison still refuses

**Proved refusal/recovery boundaries / native history plus synthetic clock tests.**
[#261 result](https://github.com/mbelinkie/vera-script-to-timeline/issues/261#issuecomment-6272174344)
on Studio **21.1.1 build 10**, injected v2/**None**, source `187d19d`, completed
a fresh A observation/decision/revision/rebuild and same-job PCM comparison.
No clock step occurred inside finalization, so its bounded recheck was **not**
exercised live; unit tests replay it. Earlier completed/quarantined outputs and
expired unstarted reservations were not promoted or reset. The later #260
edited chain finished seven native stages but sustained wall-clock slew exhausted
the one recheck and left host finalization terminal/uncertain.

[#264 / PR #304](https://github.com/mbelinkie/vera-script-to-timeline/pull/304),
merge `6aa902131fd34e37430ac37ff458ce4b8011e8d3`, adds **synthetic-tested**
pre-write request-preparation handling for measured −30.9/−51.2 ms steps:
one complete recheck under #261's measured one-second bound and trusted
wall/monotonic high-water. Genuine expiry/rollback, repeated lag, source drift,
post-publication failures and sustained slew remain strict. It ran no Resolve
or OS clock modification.

**Reuse/delta:** a native Complete result does not establish final host acceptance.
Use the product's specific recheck/replan boundary; never loosen timestamps,
relaunch a consumed request or reset an uncertain slot to claim a pass. Changed
clock-handling code needs the affected synthetic measured-step test, with native
work only if the changed application behavior actually needs it.

### RK-31 — Turnaround observations are not a continuous long-program benchmark

**Measured limited performance / product.**
[#275 report](verification/issue-275-partial-benchmark.md),
[PR #309](https://github.com/mbelinkie/vera-script-to-timeline/pull/309), Intel Mac,
Studio **21.1.1** (build unreported), Inworld TTS-2/Arthur, **24000/1001**:
two narration rows/102 words, 1,143 frames (~47.7 s); one-row edit 1,149 frames.
Fresh, unchanged-cache and edited runs each verified eleven events/media after
save/reopen in **76.667 / 74.235 / 69.033 seconds** from parent reservation to
exit. One observation per case. Six existing preparations were reused; a separate
six-miss preparation run took 143.792 seconds. The report's ~5:15 cold stage sum
is approximate, not a measured continuous end-to-end wait. Initial tool/source
mapping, setup, optional render and a full program are excluded.

**Reuse/delta:** use this to motivate attribution, not predict ten-minute
performance. Changed machine/cache/provider/clip set or measured boundary needs
the affected timing observation. #312 is scoped to supply continuous clocks,
work counters,
representative density and paired forward improvements; none is accepted yet
at RK-30’s unmerged snapshot. #313 then measures reverse overhead against
resulting main.

### RK-32 — The shipped command's 24 fps timing and source clocks

**Measured / product.** Intel Mac, Resolve Studio **21.1.1 build 10**, Local
scripting, 2026-11-12. Both cases passed save/close/reopen structural verification.

| Sample | Timeline duration (s) | Preparation (s) | Build plus check (s) | Speed result |
| --- | ---: | ---: | ---: | --- |
| Short retained sample, 11 events | 47.792 | ~2,588 | 74.82 | FAIL |
| Public 30-row fixture, 102 events | 581.250 | ~866 | 199.55 | PASS |

Preparation is outside the speed gate. Its elapsed active time was reconstructed
from file timestamps after interrupted logging. The long estimate excludes its
checkpoint interval. The complete command time was printed by the product.
CPU speed limits observed were 50% after short, and 37% before / 22% after long.
The Producer identified these as practical conditions for this Mac.

The earlier short attempt saved/reopened but refused source-range verification.
The corrected verifier accepts alternative 24 fps integer source getters only
with exact bound source-clock evidence. Interior video reads its exclusive
end. The fallback's inclusive end shape requires full-source EOF and a bound
decoded frame count. One-frame stills can report equal synthetic integer
offsets while source times cover exactly one physical frame. Whole narration
EOF is bound to its WAV hash, sample count, sample rate and source-time edge.
The established exact integer readback path remains supported. See the
[#119 source-range observations](verification/issue-119/STUDIO_QUALIFICATION.md).

The original long attempt refused two intentional slates before native writes.
The final benchmark uses their already planned video sources at the same
record positions. This fixture adaptation does not establish native slate
support. Shared preparation bindings use the merged #531 correction.

**Reuse/delta.** The results cover **24 fps**. Default **23.976 fps** remains
outside this check and is tracked in #533. A passing speed result requires a
successful structural check within the timeline duration. The Producer approved the short speed miss on 2026-11-13 after Claude and
Codex agreed that further practical optimization was unjustified for this Mac.
These measurements predate the later #521 package cache and #522 row map. Further timed runs require the Producer's confirmation that other
Mac work has stopped.

[Updated #520 result table](https://github.com/mbelinkie/vera-script-to-timeline/issues/520#issuecomment-6835566969)

**#533 delta — exact 24000/1001 on the shipped command.** Studio **21.1.1
build 10**, Local scripting, Intel Mac. A disposable 1920×1080 project saved,
closed and reopened with a verified ten-frame timeline and a published row
map. The manifest kept 24000/1001 and the reopened timeline reported Resolve's
23.976 setting. The picture used an interior source interval [10,20) in a
30-frame, same-rate, zero-origin clip. The reopened WAV read source frames
0–8 and its source end time matched the pinned 18,944 samples at 48 kHz.
Both items retained ten record frames. The earlier 320×180 fixture reopened
as 256×256 and correctly failed the project-settings check. These observations
cover new-project delivery with this picture and narration topology. See
[#533](https://github.com/mbelinkie/vera-script-to-timeline/issues/533).

## Current #312 / #313 handoff

### RK-30 — Shared performance fixture: provisional, not a speedup result

**Provisional / unmerged product-source report.** Snapshot of [PR #323](https://github.com/mbelinkie/vera-script-to-timeline/pull/323)
at [`c3682476ceef8bc1ccd4a7172f05691dbf24e47f`](https://github.com/mbelinkie/vera-script-to-timeline/blob/c3682476ceef8bc1ccd4a7172f05691dbf24e47f/docs/plans/issue-312-forward-overhead.md).
Its Studio rehearsal uses the existing guarded forward route and injected
output-proof route. Exact installed build must be read from its retained run
records; it is not independently established by the checkpoint narrative.
The report records these distinct stages:

- Full inputs prepared: 24 silent synthetic 1080/4K, 24000/1001 and 30000/1001
  sources, 30 measured public speech rows plus one alternate, 1,215 words and
  13,935 frames (581.205625 seconds). This is input preparation, not full native
  fixture acceptance. Speech is CC0 synthetic material with MFA onsets, not
  original provider word marks or a new human timing reference.
- A **three-row, 1,407-frame companion** covers all source classes and the
  supported held-picture boundary. The longer proof lane exceeded its existing
  limit; it must not be described as ten-minute reverse evidence. The selected
  first-row onsets quantize to 327/351, allowing the proposed +24-frame edit
  without invented timing or changed narration.
- Converted-video integer EOF readback caused an actual refusal. The draft
  output verifier now uses the derivation/byte/rate-bound precise clock check
  already used by delivery. This is a different verifier from RK-13, not a
  reason to dismiss the refusal or loosen all integer checks.
- On **2026-11-07**, a separate authenticated #312 M4 video `construct`
  **partially failed** at the full 214-frame source EOF: native integer end
  `212`, `Frames=214`, 214-frame timeline record, and source end time
  `8.925583333333332` at 24000/1001. The original result SHA-256 is retained
  in [#472 analysis](plans/issue-472-native-video-eof.md). Its *original*
  source map has 900 frames at 30000/1001 and nonzero source origin; its
  *delivered* decoded clip has 214 frames at 24000/1001 and a different probe
  hash. Independent read-only Mac FFprobe checked the actual delivered MP4:
  214 decoded frames at 24000/1001, with SHA-256 equal to its admitted
  delivered hash. These two source clocks/probes must **not** be equated. The
  #472 verifier
  correction adds a *conditional*, hash/rate/frame-map/clock-bound full-source
  EOF equivalence, **not** a blanket two-frame tolerance. Mocked regressions
  do not constitute a new real saved/reopened Studio acceptance. This historical
  partial remains partial; #312 is still Blocked pending an entirely new full M4.
- The later pristine companion chain reports actual construction, save/reopen,
  capture, render completion and same-MOV `compared_consistent`. This is a
  checkpoint assertion backed by private retained artifacts; this collection
  did not inspect those raw artifacts. It is not accepted main evidence.
  At this revision the actual editor boundary move, edited output/inference,
  accepted revision and rebuilt target remain unfinished.

**Reuse/delta:** #312 owns its fixture/instrumentation and forward optimization;
#313 consumes the **actual merged** fixture and resulting main baseline. No
numeric optimization target, paired baseline/candidate campaign or measured
speedup is complete at this snapshot. Read-only inventory/planning can proceed.
Before **new native #313 experiments**, consume the merged reverse-relevant
guide and merged #312 fixture; compare revisions to decide which old reverse
observations remain comparable. This is a readiness recommendation, not a
change to canonical dependencies, permission to resume a held chat, or a
dependency of #312 on #338. #312 retains its active owner; #313/#336 remain held
under their current instructions. Update this entry when #312 lands.

## Effects, motion and editorial integration limits

### RK-40 — Named picture transitions work; a complete installed catalog does not follow

**Proved subset / native, investigation-only adapter.**
[#292 report](investigations/issue-292-transitions.md), delivered in
[PR #295](https://github.com/mbelinkie/vera-script-to-timeline/pull/295),
`bab9b6ad`, Studio **21.1.1 build 10**, external Local scripting, macOS Intel,
640×360/**24 fps** red/blue clips and 48 kHz tone: native Cross Dissolve,
Edge Wipe and Push applied; bundled Fusion Slide Left/Cross Dissolve and one
authored custom transition applied. Adjacent clips with verified handles gave
the requested 24-frame left/center/right spans. Delete/recreate produced exact
12-frame native/custom replacements; saved/reopened output and narration
matched their controls. Picture-only output kept the fixture's narration PCM
identical to the **cut-only render**, not to the differently routed mono source.

Direct native properties were empty/refused. A manually changed Edge Wipe
export exposed `angle`; a seeded native OTIO import requested 180°, re-exported
180°, persisted, and rendered a distinct split. This qualifies that seed/option,
not arbitrary native settings. Instantiated custom Fusion Curve/Ease enums
were set/read and visibly changed output. Fusion OTIO omitted its graph/controls;
FCPXML omitted the native angle. Neither is an arbitrary effect-preservation path.

**Reuse/delta:** reuse the exact qualified combinations, category and source
bindings. Native/Fusion Cross Dissolve share a name; name alone is insufficient
identity. Template files/registry are not the full Edit catalog, and no installed
third-party transition representative was qualified. A new effect/control needs
one exact application/readback/reopen/output delta. #88 owns production library
integration; the accepted scope is an expandable verified library, with exhaustive
discovery deferred. The portable package still rejects transitions (RK-42).

### RK-41 — A successful transition call can violate requested geometry

**Unsupported requests / native negative evidence.** On RK-40's fixture,
zero handles refused; two-frame handles silently shortened requested 24 to 2;
a six-frame gap yielded 12 rather than 24. An initial exclusive-end mistake
left a one-frame gap and misleading two-frame results. These are failed precise
requests, not support. [Retained observation](investigations/issue-292-transitions.md#real-runtime-checkpoint).

**Reuse/delta:** check actual adjacency, source handles and requested span before
writes, then read back actual geometry. The proved replacement is delete/recreate
in a disposable fixture; changing a neighbor of an existing transition or
preserving an unknown effect needs its own delta. Unknown/opaque settings must
be preserved through a proved route or the affected write refused; #327 owns
that remaining preservation proof. This does not blanket-block independently
bounded safe changes.

**#590 opening and section dividers.** Studio **21.1.1 build 10** with Local
scripting placed a native/simple Cross Dissolve at `[84,108)` across a section
marker at frame 96. At 24 fps the adjacent clips retained the exact signed
source frame trims while the source-time getters included 12 extra frames on
their respective transition sides. The verifier accepts that getter shape
only with matching signed handles, frame trims, media, and speed.

On the same build and rate, a first-clip `AddTransition` with start position,
right alignment and 24-frame duration placed a fade from black at `[0,24)`.
Both effects retained their geometry and unique IDs after save, close and
reopen. The opening route requires a reused 24 fps source, a full first clip
and at least 24 source frames before the trim. An overlapping dissolve is
refused before any native write. The native Cross Dissolve gate for other Resolve
builds remains explicit.

**#769 Studio 21.2.0 build 6.** With Local scripting, at 24 fps, in generated
two-clip fixtures (320×180, 120-frame sources, rows using source frames 24–96,
12-frame handles each side), the normal CLI placed the same native/simple
Cross Dissolve and reopened it intact. Two-sided cut across a section marker:
clips `[0,72)` and `[72,144)`, Cross Dissolve `[60,84)`, marker at frame 72,
unchanged clip trims (left/right offsets 24/24, source frames 24–96).
Frame-zero fade: the first-clip `AddTransition` (start position, right
alignment, 24 frames) placed a Cross Dissolve at `[0,24)` with the same
two-sided dissolve at `[60,84)` and marker at 72. All items kept unique IDs
across save, close and reopen, and the verifier accepted the 21.1.1 getter
shape (source-time getters include the dissolve handles) on 21.2. Before the
guard change the same package refused before any native write.

**Ordinary (unmarked) cut.** One fresh Build on 21.2.0 build 6 (Local scripting,
24 fps, four generated 320×180 clips, rows using source frames 24–96, a section
"Act two" between rows C and D, normal CLI with `--resolve-app`) was verified
by the CLI after save, close and reopen, and read back independently. Clips A
`[0,72)` and B `[72,144)` with an unmarked cut: Cross Dissolve `[60,84)`, no
marker at frame 72. B to C stayed an untouched hard cut at 144. Clips C
`[144,216)` and D `[216,288)` across the section: Cross Dissolve `[204,228)`,
marker "Act two" at 216 with its v2 event stamp. Every clip kept source frames
24–96 with left/right offsets 24/24 and both dissolves kept distinct unique IDs.
(A three-clip fixture where the middle clip took part in both dissolves was
refused offline by the compiler as overlapping handle reservations, so this
fixture keeps the dissolves on separate clip pairs.)

**Admission.** The 21.2.0 build 6 allowance is exactly what was measured: 24 fps,
a new project, Local scripting, a 24-frame centered two-sided dissolve at a cut
(ordinary or section) and a 24-frame frame-zero right-aligned opening fade.
Anything else on 21.2 (other rates, `--existing-project`, other durations or
alignments) refuses before any native write with a fixed message the CLI shows.
Studio 21.1.1 build 10 keeps its previous behavior; other builds, other effects,
21.2 browser controls and finished-timeline updates stay unproven and refused.

**#1034 Edge Wipe.** On Studio **21.2.0 build 6** with Local scripting,
`AddTransition` places native/simple Edge Wipe but direct property calls
refuse Angle. The qualified fresh Build uses the host-local OTIO import with
absolute package source bindings. Resolve identifies the effect as
`Resolve_OTIO.Effects.Type = 13`, with integer parameter `angle`.
A fresh export reads Angle back after save, close and reopen. Verification
allows zero drift in the integer Angle, cut frame or the two 12-frame offsets.
Readback of the already open timeline checks the same signed effect and Angle
through a temporary OTIO export without changing the project or timeline.
The measured route uses 24 fps, centered 24-frame wipes, and 12 source frames
on each side of an exact adjacent cut. The fixture uses 90° at an unmarked
cut and 180° at the section divider. S18 specifies 180° for the chooser.

The import restamps VERA events and timeline markers. Its narration transport
carries stereo track metadata and the one-channel source mapping explicitly.
Resolve supplied a second, empty input channel and mono empty tracks when
these fields were omitted. Short handles yield a named Cut. A Cut-only wipe
plan uses the ordinary hard-cut Build route, subject to its general guards;
it does not require native Edge Wipe qualification or allow independent
whole-timeline OTIO import into an existing project. Any applied Edge Wipe
still requires the qualified route, including when other wipes reduce to Cuts.
Applied Edge Wipe with applied black-bar removal, other Build routes, mixed
effects and in-place Update are outside the qualified route.

The remaining S18 integration is to wire the project chooser to qualified
Build availability and expose the exact Edge Wipe entry with the 180° setting
only on that route. The Build still checks the adjacent cut and handles at
delivery. The [structural replay](verification/issue-1034-edge-wipe.md) generates
the controlled input and checks the reopened disposable project.

**#2557 Swish.** Measured December 31, 2026, Studio **21.2.1 build 7**, 24 fps,
throwaway project. Swish is the bundled Fusion transition **Pan Left**
(`category: "fusion"`). `AddTransition` placed exactly 6 and exactly 16 centered
frames. Motion blur is off by default: in the comp's `GroupOperator` named
`PanLeft`, set `Input1` (Motion Blur) to 1, `Input2` (Quality) to 24 and `Input3`
(Shutter Angle) to 360. Quality 8 shows stepping. Name, range and all three values
survived save, close and reopen. With no spare frames Resolve returned nothing and
did not shorten it. VERA offers even lengths from 6 to 16 frames. Untested: other
versions, rates and directions, and a recorded On Camera take.

**#2559 Intro and Outro.** Same version and rate, December 31, 2026. `InsertFusionTitleIntoTimeline` always puts
an installed title on V1 and returns false if V1 is locked. `AddTrack("video", {"index": 1})` then slides an empty
track in below it. A timeline with its own 30 fps setting, placed by `AppendToTimeline` in a 24 fps timeline, keeps
real speed: 120 of its frames became 96, and a remainder rounds down. A Swish moves that whole timeline as one
picture, using its spare frames. `AppendToTimeline` also places a stereo 24-bit WAV, and `SetProperties` and
`SetFades` keep its level and fades after reopening, so music needs no OTIO import. Overlapping music on A5 and A6
read back exactly. [Replay](verification/issue-2559-intro-outro.md).

**#2557 read-back on 21.2.1 build 7, 24 fps.** VERA's own Build passed. Source end
frames are exclusive: a clip using frames 24-95 reports 24 and 96, and its source
times include the Swish's borrowed frames. A 72-frame narration WAV reports 0 and 72
with end time 3.0. Earlier versions gave the last frame or one short at 24 fps, so the
verifier takes the exclusive narration end only on this version, with that exact end
time. An On Camera still beside a Swish reports the same start and end frame (226),
times 0 and 1/24, and speed 0.

### RK-42 — Saved row intent, music delivery and bounded native probes

**Proved domain mechanisms and six bounded native music probes.** The #100
backend now has a signed, package-verified A5 music path for a fresh project:
one pinned 48 kHz mono PCM WAV at 24 fps, row endpoints, fixed six-frame fades, gain,
named nonblocking missing-file warnings and reopened structural readback. This
is a code-level integration, **not yet real Studio production acceptance**;
the final disposable application check and Matthew's one listening judgment
remain to be completed. Existing projects, arbitrary effects/stills, stereo,
looping and advanced fade shapes remain unqualified.

**#574 end-anchored music on 21.2.** Studio **21.2.0 build 6**, with Local
scripting, built a fresh 24 fps timeline from a verified package with two
H.264 picture clips and a mono 48 kHz PCM16 WAV. With source out and both
timeline points fixed, Resolve reopened A5 with source `[72,192)` and timeline
`[24,144)`, spanning the picture cut at frame 72. Reopened verification
matched the gain and fades, and a separate SDK readback confirmed both ranges
and the cut. Save, close, and reopen took 9.35 seconds. This qualifies the
bounded music route on that build with moving picture. Mixed still treatments
and other music rates keep their existing gates (#658 adds the matched-still rates below).

**#576 short music on 21.2.** Studio **21.2.0 build 6** with Local
scripting saved, closed, and reopened a disposable 24 fps timeline with
generated H.264 picture and two adjacent mono PCM WAV cues. Readback found
A5 at `[0,72)` and `[72,96)` with exactly one stamped timeline marker
at frame 96, identifying the short WAV and its 48 uncovered frames.
The adequate cue had no marker. Resolve reported an exclusive source
end for the first cue's interior three-second cut (frame 72) and an
inclusive source end for the second cue at EOF (frame 23). VERA verifies
the alternate convention against matching source times and 100% speed.
The native check took 34.83 seconds with zero readback discrepancies.

**#586 matched-still delta, Studio 21.2.0 build 6.** The normal exact-24-fps
Build saved, closed and reopened one generated 1600×900 RGB PNG with default
Fill/Dynamic Zoom and one generated mono PCM16 WAV on A5. Both clips occupied
record frames `[0,96)` and A5 retained source frames `[24,120)` with verified
gain and fades. This measures the mixed still/music route on that build and
rate. [Native result](https://github.com/mbelinkie/vera-script-to-timeline/issues/586#issuecomment-6998102361).

**#658 music rate delta, Studio 21.2.0 build 6, Local scripting.** One normal
Build per rate (`--resolve-app`, new project, fresh generated media) saved,
closed and reopened a matched still and A5 music at exact **24000/1001, 25/1
and 30/1**, with a fresh 24 fps control on the same fixture. The fixture is one
generated 1600×900 RGB PNG (default Fill/Dynamic Zoom) and one generated mono
48 kHz PCM16 WAV (six seconds) trimmed to source frames `[24,120)` and pinned
at timeline frame 12 before the match moved it. At every rate the reopened V1
still and A5 cue occupied record frames `[0,96)`, A5 read `GetSourceStartFrame`
24 and `GetSourceEndFrame` 120 (the exclusive end, as at 24 fps in #576),
source start/end times were the exact rational `24·d/n` and `120·d/n` seconds
(1.001/5.005, 0.96/4.8, 0.8/4.0, and 1.0/5.0 at 24 fps), speed was 100%, gain
−12 dB and fades 6/6 frames. Timeline rate settings read 23.976, 25.0, 30.0
and 24.0. No markers were expected or found. The disposable projects were
deleted afterwards. The verifier accepts the exclusive source end only when the
independent source times match that exact rational mapping, at 100% speed.

**Admitted:** `workflow_v2._native_music_rate_qualified` admits 23.976, 25 and
30 fps music only beside prepared stills (no video, credit or other graphic) on Studio **21.2.0
build 6**; 24 fps keeps its earlier #574/#576 profile. **Not measured, so
refused before any write:** those rates with moving picture or other build, 29.97
(also refused by #597's normal-Build gate), existing projects, stereo, looping
and renders. Only a 96-frame matched hold (inside the #508/#603 recipes) and
the default-zoom PNG were run per rate; the count of whole source frames is
`floor(samples·n / (48000·d))` (2002, 2000, 1920, 1600 samples per frame),
covered offline by exact-boundary tests. Rendered audio was not decoded.

**Resolve can hold audio between frames and hide it.** On 2026-12-21, in
Studio 21.2.0 build 6 at 23.976, 25 and 30 fps, a WAV appended at record frame
200.25 still sat there after save, close and reopen. `GetStart()` and
`GetStart(False)` returned 200; `GetStart(True)` returned 200.25. VERA now
checks A5 start and length with `True`, before the gain and fade writes and
after reopen. On those saved timelines the check refused the shifted cue and
accepted the aligned `[0,96)` cue at each rate.

The three full Builds were then repeated with this check, on the same build
and fixture recipe. Each passed, and a separate readback after another reopen
matched the figures above at every rate: V1 and A5 `[0.0,96.0)` below frame
precision, source frames 24 to 120, exact source seconds, −12 dB and 6/6
fades. Resolve had to be on the Edit page first: a freshly started Resolve
opens on the Media page, where the Build stops before creating anything.

**#646 ambience, effects and speech on A6–A8: code only, not proven in
Resolve.** The A5 import, gain, fade and reopened-readback route also serves A6
ambience, A7 effects and A8 speech, only for a new 24 fps project on Studio
21.2.0 build 6. Unproven until check A runs: any clip on A6–A8, 24-frame fades,
12-frame fades on A6, `SetFades` with 0, and A1 with A8 sounding together. Run
`scripts/issue646_sound_tracks_case.py --resolve-app <app>` and record the
readings here. Every other rate, build, existing project and in-place update is
refused before any write.

[#307 / PR #308](https://github.com/mbelinkie/vera-script-to-timeline/pull/308)
and [#310 / PR #315](https://github.com/mbelinkie/vera-script-to-timeline/pull/315)
prove contiguous row/run/section operations, Stash exclusion/restore, Undo and
provisional Sorting acceptance with unchanged-baseline guards. Their evidence
is TypeScript/consumer tests, independent of Resolve edition. They preserve or
flag saved audio/transition intent; they do not place audible spanning cues,
clone finishing or run a selected outbound plan. The
[compiler](../packages/contracts/src/compiler-core-v2.ts) now compiles eligible
active `rowAudioSpans` when their local WAV is hash-bound; unsupported
row-transition intent still refuses. The
[portable verifier](../python/vera_timeline_agent/v2_package.py) rejects OTIO
transitions. RK-40 does not supersede those product refusals.

The [2026-10-26 #326 correction](https://github.com/mbelinkie/vera-script-to-timeline/issues/326)
supersedes #307/#310's starting-row-only broken-span rule: retain the consecutive
original prefix and stop at its first interrupted join. The
[#326 domain correction and proof packet](investigations/issue-326-music-proof-plan.md)
cover same-section row moves, endpoint review, legacy saved alerts and Undo.
The six #326 probes bind saved synthetic intent through a
span-free real compile/package and separate derived music OTIO to Studio
**21.1.1 build 10**, injected Python **3.14.7**. It imported/read back 11 events,
set −12 dB and six-frame fades, rejected an invalid property update without
changing audio, and saved/closed/reopened the same target. Paired PCM16/48 kHz
native WAVs verified the one-second source trim, word/duration endpoints,
lengthened neighboring row, intact group move and both first-interruption
cases. A–B–C–E–D stops after C; the #125 ending-row move stops after the
chalk-crescent middle row. Time-coded music and narration comparisons passed
in every case, including the 264-frame/11-second duration-change timeline.
The stereo-framed export carried the
measured fixture signal only in channel 1; stereo routing remains unqualified.
The default fade envelope was close to linear in measured windows; arbitrary
curves and sub-50 ms source changes are not qualified. This historical probe did
not add a production runtime route or general atomic native executor; the tested
audio-only atomic unit is one gain-property update.
#326 owns that proof, #100 production
audio; #327 owns finishing preservation, #328 frozen selective execution/retry,
and #104/#157 production composition. #35's tested generic job stages (synthetic
executors) do not prove O09's item-level atomic plan or a native continuation.

The [#328 selective outbound mechanism](investigations/issue-328-selective-outbound.md)
adds a real immutable semantic plan, selected/skipped/blocked dispositions,
ordered receipts, durable uncertainty, same-attempt recovery, and atomic final
baseline advancement. Its instrumented domain and local-file tests include a
structural multi-edit and spanning-audio selection identity. These prove the
host mechanism, not native execution of those payloads. The cut-only native
bridge uses that same executor. On Studio **21.1.1 build 10**, external **Local**
through bundled ResolvePython, its two selected 24-frame cut appends passed:
item 1 verified, injected boundary failure retained the old baseline, and a new
process reloaded the journal and completed item 2 on the identical plan/target.
Save/close/reopen preserved project, timelines, sources and exact geometry;
repeating completion changed no journal/native-operation bytes and added no
clip. The original stayed unchanged and current. Append request end 24 yielded
24 frames, with full-source EOF readback 23; the prior end-23 request yielded
23 frames and was retained as a stopped setup. Numeric native frame rate 24.0
is compared exactly as a number. The real default after closing is an empty
`Untitled Project`; its exact UID, full settings map and empty inventories
(including gallery stills/color groups) are checked twice before creation/loading. The
settings/gallery/color-group guard was separately checked through actual startup/reopen,
then the completed proof target was restored with its fingerprint unchanged.
Fresh snapshot provenance remains a sole-operator precondition; arbitrary
preexisting or mislabeled default-project snapshots are outside this proof. These are cut-only, full-source, single-operator
results, not interior-endpoint, arbitrary structural/audio/finishing, live-RPC
kill recovery, or rendered-output qualification. #328 retains its PR delivery
gates; #104/#157 own product composition.

**Reuse/delta:** reuse existing pure operations and their explicit refusals.
Check only the new audible/finishing/atomic-execution seam through the same saved
intent and actual product path. A mock receipt or independently hand-placed
timeline cannot fill that gap. [Sorting handoff](plans/issue-310-sorting-stash.md)
remains the API/limit reference; its older audio-rule text is historical where
the later #326 decision differs.

### RK-43 — Native image motion and a bounded focus projection are measured; product contain/easing remain open

**Partial / native rendered evidence.** [#325 report](investigations/issue-325-native-image-zoom.md),
[PR #333](https://github.com/mbelinkie/vera-script-to-timeline/pull/333),
tested source revision `716f7773`, Studio **21.1.1 build 10**, external scripting and
native OTIO, 1280×720/**24 fps**, public square grid. Dynamic Zoom moves and
explicit None is static. OTIO reconstruction gave 24/48/96/144-frame extents;
Append requests instead became 120-frame stills, and Duration/SetSpeed refused.
Raw OTIO center/scale endpoints moved at 48/96 frames and persisted after
save/close/load, not a process restart. All 432 explicitly configured older
frames stayed identical after changing project scaling defaults; a use-project
control changed framing.

Imported ease 1/2/3 read back but rendered identically to linear for every frame.
Fit plus zoom cropped the square at endpoints; raw extreme centers persisted
but rendered black. Direct start/end/background properties refused. Opaque
key labels are not frame coordinates; normalized focus, safe arbitrary geometry,
reverse direction, contain/background composition, nonlinear easing, native
in-place trimming and Free import remain unqualified.

**2026-12-18 #1509:** An explicitly imported Fusion graph in Studio 21.2.1 build 7 produced the eased and linear moves, cut, animated inset and overlapping feathered text highlights over two tall page densities. On the denser timeline, reopening shifted MediaIn one frame earlier while timeline trim readback stayed stable. A nearest-frame source binding compensated for that observed normalization. The corrected run reproduced all 50 sampled PNGs exactly after reopen. Keep the fit, source In and frame-rate envelope bounded to the [investigation](investigations/issue-1509-moving-page.md). A 1920×4320 nested control accepted linear Dynamic Zoom and refused explicit start/end property writes.

**Reuse/delta:** #336 should reuse this motion/None/duration/persistence evidence
and qualify only focus/output mapping and demonstrated composition/ease gaps
through the normal compiler/package path. Resolve defaults must become explicit
frozen occurrence values. A matte is only a candidate for the demonstrated
background gap, not accepted fallback output. #164 retains the product contract;
#319 capture integration. The later automatic-zoom decision supersedes older
static-default spec text without clearing these feasibility holds.

**2026-11-06 #336 phase-3 attempt — blocked before native output.** The installed
Studio 21.1.1.10 scripting server connected after startup, but the API refused
both `CreateProject` for a new synthetic target and `CloseProject` for the
independently checked empty startup scratch project. No target timeline, OTIO
import, render, decoded frame, or save/reopen occurred in this attempt. See
[the exact phase-3 result](verification/issue-336/phase3-studio-attempt.md).
This is an *environment/setup refusal*, **not** negative evidence about the
native center/scale conversion, aspect ratios, contain, matte, or easing.
`production_qualification()` must continue returning `None`; #325's partial
evidence remains the only actual image-motion output proof.

**2026-11-06 #336 phase-3 successful retry supersedes the setup refusal above.**
After the operator closed Resolve's blocking window, a new disposable Studio
21.1.1.10 project imported native OTIO with an absolute path. Eleven public
synthetic 1280×720/24fps ProRes exports were fully decoded: 48-frame static
None, linear native motion at **24/48/96/144 frames**, 48-frame square/wide/
portrait/cover, and three 48-frame nonlinear-ease requests. Save/close/reopen
returned the **same 11 timeline names and exact extents**. Measured marker
centroids across 1:1, 16:9, and 9:16 sources fit a source-normalized/native
center/reciprocal-scale projection within 4 pixels (tested center keys
`(0,0)` → `(0.12,-0.08)`, scale `0.8` → `1.05`). Interpolation progresses by
`frame_index/duration`, not `frame_index/(duration-1)`. A source-normalized
candidate and strict measured-edge checks were added as **pure, non-admitting
geometry helpers**; their limited direction/scale range is not a license to
animate arbitrary source bytes. Fit+motion **crops** source corners; moving
cover/fill can **expose black** at the output edge, and all three ease
variants have **identical full decoded-frame SHA-256 to linear**. Neither
arbitrary contain/background matte nor nonlinear easing is qualified.
The [run5 decoded record](verification/issue-336/studio-run5-pixels.json) and
[results/negative envelope](verification/issue-336/phase3-studio-results.md)
are authoritative over the original startup failure; `production_qualification`
continues fail-closed pending real source/profile-bound normal-product delivery.

A **12th bounded real-app synthetic experiment** precomposed a 450×450 source
image inside a black 1600×900 static RGB matte and then applied the **native**
Dynamic Zoom effect. Its 48-frame render visibly moved while preserving all
four original source corners at all five sampled times; source/matte/OTIO/render
hashes, 11 older render hashes, and the 12th timeline's save/reopen extent are
recorded in [the derived-matte evidence](verification/issue-336/studio-run5-matte-pixels.json).
This is **positive only for that exact precomposed black-matte synthetic
envelope**. The general authoring/background/profile-safe matte pipeline is
not implemented or qualified and still refuses in product code.

**2026-11-06 #336 normal-product qualification (supersedes the prior
`production_qualification() -> None` status, NOT the limits above).**
The [actual authored-product/Studio decoded report](verification/issue-336/product-studio-20261106.md)
records three *different*, immutable packages through normal VERA
authoring-data/compiler/receipt/attestation/one-use Resolve delivery on
Studio **21.1.1.10**, Mac Python **3.12.14**: 24-frame and 96-frame
linear native moving cover, and 48-frame explicit None with static contain.
All three had exact **save/close/reopen**, no native readback discrepancies,
and fully decoded **1280×720/24fps ProRes**. Five frame-indexed visual
samples per motion case were distinct and the magenta focus witness moved;
None's five samples were identical. The accepted input is source- and
profile-bound public RGB PNG, **1600×900**, authoring **1920×1080/24fps**.
Original/source hashes and each result/request/movie digest are retained.

The intervening one-use failed projects were *preserved* and never replayed.
They exposed Studio's relative-media path ambiguity and numeric PNG-filename
image-sequence inference, native OTIO Type-22 scaling `2`/`3` versus distinct
SDK scale constants, and single-frame PNG source-clock `0..0` versus a
longer timeline hold. The product adapter now checks these identities and
readbacks before accepting each new output. Other codecs, arbitrary sources,
reverse/unsupported focus, nonlinear ease, gap-exposing cover, and moving
contain without a separately proven, provenance-preserving matte **still
refuse**. The earlier square/portrait and black-matte native *probe*
evidence has not been converted into generalized product admission. #164
owns preset/focus policy; #319 owns the web authoring consumer, not the
underlying source/profile acceptance decision.

**#508 delta — Studio 21.2.0 build 6, centered fill.** The normal VERA build
created a fresh 1920×1080/24 fps project with verified, unchanged 8-bit RGB PNG
stills: 1000×1000 square (48 frames), 1600×900 wide (96), 900×1600 tall (72),
and a 1000×1000 explicit Fit/None control (48). Save, close and reopen verified
the exact source and record extents. Resolve retained Type-22 fill and the
centered Type-59 scale keys (1/1.05 to 1/1.20) for all three moving clips.
The reopened Edit viewer showed filled frames at the sampled positions and
visible zoom on the square; the control retained fit with zoom disabled and
showed all four source corners with black padding. This was an 11-second
synthetic timeline inspected without rendering. Color page clip thumbnails
showed the fitted source even on moving clips, so they cannot verify the
timeline's framing or motion.

The new authoring default applies to ordinary images with omitted framing;
explicit authored policies and earlier frozen builds keep their behavior.
Fill intentionally crops tall images. Explicit Fit/None is static with black
padding. Moving Fit, other image profiles, fractional-rate motion, and custom
motion on Studio 21.2 remain unqualified. This check does not qualify music
or transitions on 21.2. See [#508](https://github.com/mbelinkie/vera-script-to-timeline/issues/508).

**#603 rate delta, Studio 21.2.0 build 6:** Generated RGB PNGs, narration and
video passed the normal Prep Media handoff and Build save/close/reopen with zero
structural discrepancies at exact 24000/1001, 25/1 and 30/1. The stills were
prebound using verified local imports and generated preparation receipts; the
ordinary import UI does not yet create those bindings. At each rate the square,
wide and tall Fill stills retained 48/96/72-frame holds and native zoom keys;
the 48-frame square Fit/None control remained static. Sampled first, middle and
last decoded 1080p render frames showed motion and no black edge pixels for Fill,
and identical padded control samples. Separate native square, wide and tall
tests at 24000/1001 (72 frames), 25 (75) and 30 (90) covered the default
three-second hold. A 30 fps native-only
12/37/240-frame square sweep reopened and moved. These are sampled results,
not proof for arbitrary dimensions, durations, profiles or motion parameters.

A separate disposable native 30000/1001 timeline reopened with the same
48/96/72/48-frame stills and a 360-frame render at exact 30000/1001; sampled
Fill frames moved and the control stayed static. Normal 29.97 build admission
remains unsupported: `_SUPPORTED_PACKAGE_RATES` excludes 30000/1001, before
the motion gate; #597 tracks its normal-build work. This native result does not
qualify that path. See [#603](https://github.com/mbelinkie/vera-script-to-timeline/issues/603).

**#633 frozen-submission delta, Studio 21.2.0 build 6:** One generated
1600×900 RGB PNG passed the frozen local build service, verified preparation,
package and guarded Local delivery at exact 24000/1001. The disposable project
saved, closed and reopened with the same packaged source and a 72-frame hold
at [0,72). Independent connected readback matched the source clock, frame
boundaries, enabled native Dynamic Zoom and its exported Type-59 center and
scale endpoints and their spacing against the attested OTIO. No render or other source profile
was tested. See [#633](https://github.com/mbelinkie/vera-script-to-timeline/issues/633).

**#586 exact-24-fps preparation.** #508's measured square, wide, tall and
Fit/None recipes now also admit verified still-preparation PNGs at 24 fps on
Studio 21.2.0 build 6. Before the fix, the package refused the separate
prepared-image probe profile even for the measured 1600×900/96-frame recipe.
That still-only package now verifies offline. The live wide-still check added
trimmed A5 music and reopened at exactly 96 frames (RK-42).

**#657 ordinary still delta — Studio 21.2.0 build 6, Local scripting.**
Normal Prep Media and Build saved, closed and reopened four generated
1920×1080 timelines at exact 24000/1001, 24, 25 and 30 fps. Their respective
record extents were 57, 63, 261 and 21 frames. The twelve still occurrences
retained exact record boundaries, with holds from one frame through 241
frames. Reopened Media Pool dimensions matched the prepared sources, from
82×64 through 8192×2048. A 605×361 JPEG rotated 90° to display at 361×605,
and a 668×384 JPEG preserved its dimensions. Resolve retained the signed
centered Fill/Dynamic Zoom keys and Fit/None settings. Classification and
preparation use opaque RGB PNG/JPEG with a 16,777,216-pixel decode budget
and an 8192-pixel edge limit. These are preparation bounds. The live check
was structural. See [#657](https://github.com/mbelinkie/vera-script-to-timeline/issues/657).

**#673 kept Research still, same Studio build.** Normal Prep Media converted
an authenticated, kept 640×360 WebP to a pixel-identical RGB PNG with the origin
unavailable. Normal Build saved, closed and reopened a disposable 24 fps
timeline with one still at frames 0–95. The record range and one-frame source
matched structural readback. [External result](https://github.com/mbelinkie/vera-script-to-timeline/issues/673#issuecomment-7045731858)

**2026-11-22 #169 Spotlight fade delta — Studio 21.2.0 build 6.**
A probe-only native OTIO still with an explicitly imported Fusion composition
retained two linear Dissolve curves after save/close/reopen. Over one 96-frame
1920×1080/24 fps occurrence, the initial highlight faded in over frames 0–8;
at frames 40–48, the second highlight either replaced the first or accumulated
with it. All 33 reopened PNG samples matched the continuous native-zoom
control's four marker centroids at 0.0 pixels. Bright-opening edges stayed
within 0.55449 pixels of projected source boxes, and the wrapped-line gap
stayed dim. Direct AddFusionComp-only changes were lost on the first reopen;
explicit `.comp` import was the successful route. This proves the stated
native fade/zoom envelope. Product timed-treatment storage, materialization,
compiler/delivery integration and admission remain #169 work. Free, tall-page
framing, other timing/motion profiles and movie output were not tested.
[Probe and limits](investigations/issue-169-spotlight-fades.md).

### RK-44 — Scene detection mutates its analysis timeline and has false positives

**Diagnostic-only / API plus native.** [#283 / PR #322](https://github.com/mbelinkie/vera-script-to-timeline/pull/322)
and [runtime report](investigations/issue-283-resolve-scene-cut-api.md), Studio
**21.1.1** (build unreported), duplicate isolated timeline: the 144-frame/24 fps
synthetic three-shot clip yielded starts 0,48,93,96. Both known cuts were found,
plus a false-positive three-frame segment. The original timeline fingerprint
was unchanged; VERA marker custom data round-tripped on the duplicate. API
status reports progress, not a cut list. This does not establish confidence
scores, reliable dissolves/flashes/montages or arbitrary source mapping.

The private motivating derivative yielded a cut four frames before the selected
out. Default warning 12 / automatic 3 means warning only. Its original manifest
bytes were unavailable, so historical content identity is unverified. Adjacent
direct source-range requests had non-uniform readback; an exact compensating
slide was not proved. The [Producer accepted these research limits](https://github.com/mbelinkie/vera-script-to-timeline/issues/283#issuecomment-6403626246),
not automatic correction. Broader representative accuracy was not established.

**Reuse/delta:** reuse duplicate/detect/enumerate as a bounded diagnostic lead.
#331 must first prove exact rendered source-window correction through the actual
compiler/package route, with retained synthetic bytes and unchanged neighbors,
before automatic writes. A closed research issue does not satisfy that positive
gate. Range/threshold changes only require proximity reevaluation once a valid
source/profile/frame-map cache exists; this research does not implement one.

### RK-45 — One semantic Fusion target contract is not a general graphics engine

**Proved subset / native, private rendered evidence summarized publicly.**
[#219 accepted record](https://github.com/mbelinkie/vera-script-to-timeline/issues/219#issuecomment-6200112909),
delivered through [PR #230](https://github.com/mbelinkie/vera-script-to-timeline/pull/230),
tested executable/manifest `5ae5e34fd3594071865974d25afc4975bf878972`, Studio
**21.1.1 build 10**, project-local import, 1920×1080/**24 fps**, 240 frames:
one unchanged Table template supported sequential/start-only-until-next/end,
disjoint overlap, reset and same-target continuation with exact sampled stepped
states. Two fresh-import sets in one project/session produced 36 matching decoded
RGB pairs; PNG file differences were ICC timestamps. Save/reopen/post-render
readbacks passed. These are not independent-machine or complete-animation proofs.
The [contract's provenance limits](investigations/issue-219/contract-proposal.md)
also retain that the exact pre-refactor first preparer binary was not preserved;
current-code readbacks independently checked both resulting instances.

**Reuse/delta:** reuse only its pinned target/state/control mapping, with
conservative data-reorder invalidation and authored-exit visibility. Proprietary
template/render/raw readback is unavailable for independent public inspection;
the public accepted report is the source here. Free is untested/manual-or-blocked.
#167 still owns cue compilation/runtime; #8/#9/#99/#166/#218 are not certified by
this probe. Changed graph/control/data mapping needs the affected target-boundary
and output delta; lower-third baking does not prove highlights on this template.

### RK-46 — A 24 fps interior picture cut can report the exclusive source end

**Native readback / shipped build verification refused.**
On Studio **21.1.1 build 10** with Local scripting, [#327](investigations/issue-327/README.md)
built and reopened a two-row synthetic timeline with 24 fps H.264 picture
and 48 kHz tone. Each 96-frame picture used source time `[1.0,5.0)` seconds.
Resolve returned source frame getters `24,120` and handles `24,72`. The
build expected source end `119` and withheld the row map. The two complete
96-frame WAV clips reported `0,95`. Standalone structural readback confirmed
the four stamped items and their record geometry without a prior UID map.
This extends the evidence for [#544](https://github.com/mbelinkie/vera-script-to-timeline/issues/544)
to an interior 24 fps picture range.
RK-32's subsequently merged 24 fps source-clock verifier covers this getter
shape. #327 regenerated its fixture against that revision and passed the
normal build, save/close/reopen and full verification on November 13. The
eight-second timeline took 69.51 seconds and published its two-row map.

**The same clip reads differently in 21.2.0 and 21.2.1.** In
[#1553](investigations/issue-1403/inbound-readback.md), full 48-frame WAV
clips reported source `0,47` in Studio **21.2.0 build 6** and `0,48` in
**21.2.1 build 7**, on the same saved timeline. Once trimmed, 21.2.0 also
reported the exclusive end (`0,36`). Compare the frames used, not the raw
end, when a project may be reopened in another version.

**Audio that ends inside its last frame reads two frames short in 21.2.0.**
Measured on 144 generated 48 kHz WAV clips at 23.976, 24, 25 and 30 fps. A
47.25-frame file placed as 48 frames reported `0,46` in 21.2.0 and `0,48` in
21.2.1, on the same saved timeline. At 24 fps an exact 452-frame file also
read two short. Trimming the head keeps the short end; trimming the tail by
even one frame makes it exact. 21.2.1 was exact on every clip. The source
times agreed between versions.

### RK-47 — Take replacement kept the dissolve that delete and reappend removed

**Measured on Studio 21.1.1 build 10, Local scripting.**
[#327's two-row experiment](investigations/issue-327/README.md) used fresh
duplicates of a hand-finished timeline. A same-length picture replacement
through AddTake, SelectTakeByIndex and FinalizeTake retained the replaced
item's ID and the existing Cross Dissolve's ID and span. Extending the final
row by deleting and reappending its picture and tone removed the dissolve
at the unchanged cut. Both trials retained the first row's saturation
grade, −12 dB clip volume, and Fusion Blur at 12.

Swapping both rows by deleting and reappending their clips lost those three
edits and the dissolve. The spare-track clip survived at its original
record position over the other row. The original and archive matched their
structural snapshots before each save and after reopening. The Color-page
thumbnail distinguished grayscale from color on the finished source.
LUT export returned no readable file. The finding covers the tested
controls and source handles. #104 should refuse edits that remove known
finishing or require guessing the placement of editor-only clips.

### RK-48 — 21.2 offset setters compose a persisted linked AV roll

**Proved bounded / native public API.** [#564 comparison](investigations/issue-564/resolve-212-compatibility.md)
tested Studio **21.2.0 build 6**, external Local scripting, Intel Mac,
synthetic 1920×1080/24 fps video with 48 kHz stereo PCM, zero timeline origin.
Two adjacent linked AV pairs started at record `[0,48)` and `[48,96)`, with
source `[0,48)` and `[60,108)`. Raising B's left available offset from 60 to
64 shrank its head and moved its linked audio; reducing A's right offset
from 72 to 68 extended A. The resulting boundary was 52, programme end
stayed 96, A source out became 52, and B source in became 64 with out 108
unchanged. All four original video/audio UIDs and reciprocal links survived
save/close/reopen. Marker custom data, zoom 1.25, volume −12 dB, and track
enabled/locked state also survived. A separate negative four-frame roll moved
the same kind of linked boundary from 48 to 44 and kept all four linked UIDs
after reopen. A forward four-frame roll on two generated PNG stills likewise
preserved both IDs and a 96-frame timeline. All tests used structural readback.

The sequence is **not atomic**: the first setter left a four-frame gap until
the second succeeded. [Blackmagic's DEV-12324 reply](https://github.com/mbelinkie/vera-script-to-timeline/issues/490#issuecomment-6826230215)
places the setters' introduction in **21.1.2**, confirms absolute available
handle arguments, and says 21.1.1 has no supported same-item roll sequence.
Both versions' stated Mac hardware requirements exclude this Intel host;
that is shared baseline context, not a new 21.2 regression.

**Reuse/delta:** reuse these ordinary roll results for the bounded handled AV
and PNG fixtures. Atomic updates, arbitrary placeholder and finishing
behavior, other rates and the shipped VERA update feature remain unverified.
The shipped command's app discovery and build admission are separate
compatibility boundaries addressed by RK-49. #104's hand-finished-row
requirements remain independent.

### RK-49 — Selected Resolve apps build and reopen a mixed timeline

**Proved bounded / shipped CLI.** On November 15, 2026, issue #566 ran the
same generated picture-and-narration fixture through the normal VERA build
CLI with an explicit app path on Studio **21.2.0 build 6** and **21.1.1 build
10**, one app at a time on the Intel Mac. Both built, saved, closed, reopened
and independently verified a 1920×1080 timeline at 24000/1001. The reopened
maps matched: narration on audio track 1 and pictures on video tracks 1 and 5,
all at `[0,96)`; narration source frames were 0–94 and picture source frames
0–96. Inputs and the disk project library were synthetic. With 21.2 running,
selecting the 21.1.1 bundle was refused before project mutation.

**Reuse/delta:** this qualifies only the selected-app mixed build and
structural readback on those builds. Native OTIO image motion, row-spanning
music and Cross Dissolve have separate qualification. See RK-42 for the #574
24 fps music result on 21.2. The vendor's stated Mac requirements omit
this Intel host, as recorded in the #564 comparison.

**#82 Research cut delta:** Studio 21.2.0 build 6 reopened a disposable
24 fps timeline built by the normal command from a Research cutter package.
The synthetic H.264/AAC cut was verified and copied before compilation; the
reopened picture kept both source and record intervals at `[0,96)`. The cut
used synthetic catalog and acquisition inputs with real FFmpeg; this does
not qualify other source formats or authenticate a live catalog.

The combined #82 timeline also saved, closed, reopened and verified on the
same Studio build at 24 fps. It retained three cut pictures, one narration
item, and two static authored slates. The failed fetch slate occupied
`[264,300)` with the recorded label and a duration of 1.5 seconds. This
qualifies intentional, package-verified PNG slates on that route; undefined
and unresolved preview slates still refuse native build.

**#600 static bar-removal feasibility:** Studio **21.2.0 build 6**, Local
scripting on the Intel Mac, built and reopened a normal 1920×1080, 24 fps
VERA timeline containing two generated 320×180 H.264 clips. After that build,
an exact-target test applied equal editable `ZoomX`/`ZoomY` values of 180/140
for centered 20-pixel letterbox bars and 320/272 for centered 24-pixel
pillarbox bars, with `Pan` and `Tilt` zero. Three exported stills per clip
showed the formerly black edge regions filled. The values and decoded still
pixels matched after save, close and reopen. The test did not measure
asymmetric offsets, other aspect ratios, still images, or automatic detection;
it is not yet product acceptance. Reuse only this centered static-transform
result; test the normal integrated build and refusal cases separately.

**#600 normal-build delta:** With the project opt-in enabled, the normal
Studio 21.2.0 build 6 CLI applied uniform zooms of 1.2858 and 1.1765 with
zero pan/tilt to the same generated clip profiles and verified the item
properties after save, close and reopen. Stills from the first, middle and
last frame of each used interval showed picture in both former bar regions.
An off build of the same media reopened with 1.0 zoom and zero pan/tilt on
both clips. A second opt-in build reopened all six clips. The dark, changing,
ambiguous and explicitly framed controls all kept 1.0 zoom and zero pan/tilt.
Reuse is limited to centered bars on video through the measured clip
placement route with matching source and timeline aspect.

**#594 standalone source audio delta:** Studio **21.2.0 build 6**,
Local scripting, Intel Mac. The regular Prep Media and build commands delivered
a 1920×1080, 816-frame timeline at 24000/1001 in a new disposable project,
including narration, two standalone audio placements at 0 and −18 dB, and
one muted standalone clip. The structural check passed after save, close
and reopen. The 25 fps picture required verified CFR preparation. Resolve
read its 240-frame derivative from source frame 0 through 239 and reported
exact source-time edges at 0 and 10.010 seconds. The verified derivative's
decoded frame count and clock govern that full-range readback.

The 34.034-second sample took 13.46 seconds through Prep Media using previously
prepared assets, 40.58 seconds for the full build and check, and 23.96 seconds
for the Resolve portion. This qualifies matching zero-start prepared picture
and WAV ranges on the direct new-project route. See [#594](https://github.com/mbelinkie/vera-script-to-timeline/issues/594).

**#36 audio readback delta:** Studio 21.2.0 build 6 at 24000/1001 can
return the exclusive source end for some narration and standalone WAVs
after reopen. The verifier accepts that integer only when the precise
source times at normal speed prove both edges to within one sample: the
verified file's end for whole-file narration, and the expected frame
boundary for a zero-start, record-matched standalone placement.

**#2334 Studio 21.2.1 build 7.** Local CLI, Intel Mac, December 31,
2026, at `e7b8b0cf` with process-local version admissions. Generated
disposable projects passed Build, save, close, reopen and structural readback:

| Profile | Measured scope |
| --- | --- |
| 24 fps direct Build | Plain picture and mono narration, and centered letterbox and pillarbox removal on a separate video-only fixture |
| 24 fps transitions | Centered 24-frame Cross Dissolve, a 24-frame opening fade, and centered 24-frame Edge Wipe at 90° and 180°. The short-handle cut was retained |
| 24 fps row audio | Picture and narration with music on A5, ambience on A6, effects on A7 and dialogue on A8 |
| 24000/1001 still and music | One 1920×1080 default-zoom still with a trimmed A5 bed, 96 frames |

The 24 fps Update check extended one row by 24 frames on 21.2.1. Reopen
verified the archive, new baseline, later clip identities, and the scripted
trim, Inspector zoom, clip color, narration level, marker and color node count.
The same plain 288-frame Build passed on 21.2.0 build 6 with the shipping
admission and matching track positions and durations for all eight items.
On 21.2.1, Update admits lengthening one existing row at a time on a plain
24 fps picture-and-narration timeline.

Carry forward the measured Local CLI profiles only. Existing-project Build,
injected Build, standalone source audio, quote templates and other combinations
remain unqualified on 21.2.1. The Swish-specific result is in RK-41. The
separate #593 reorder run on 21.2.0 found an incorrect section-marker position
and leaves structural row changes gated. [Native results](https://github.com/mbelinkie/vera-script-to-timeline/issues/2334#issuecomment-8266199817)
· [Reorder result](https://github.com/mbelinkie/vera-script-to-timeline/issues/593#issuecomment-8266352431)

### RK-50 — In-place row update on the original timeline, and two readback traps

**Measured on Studio 21.1.1 build 10, Local scripting, November 14, 2026.**
#104's update command ran on a throwaway two-row 24 fps build (#327's
synthetic inputs). Row 1 carried a scripted 1.2 zoom, an Orange clip color,
a −12 dB clip volume and an extra clip on V2. The command duplicated the
timeline as the archive, replaced row 2's picture on the *original* timeline
through the take selector, replaced that clip's VERA marker, then saved,
closed and reopened. Row 2 kept its item ID, position and length and showed
the new source; row 1's settings, the V2 clip and the archive read back
unchanged. The update folder then served as the baseline: the observe
command reported only the V2 clip as an addition. A script that made row 2
longer was refused without touching Resolve. A hand-applied grade, Fusion
effect or transition was not part of this run; RK-47 covers those on a
duplicate.

Two traps found on the way:

- A timeline made by `DuplicateTimeline` omits audio clip settings that are
  at their off or zero default (the Dialogue Leveler and Voice Isolation
  keys of `GetProperties`) until the project is reopened. Compare a missing
  setting as equal to an off or zero value, never to a set one.
- A Media Pool item handle returned by `ImportMedia` stops answering after
  `CloseProject` and `LoadProject`. Read its media ID before closing.

### RK-51 — On 21.2 a row can change length without recreating later clips

**Measured on Studio 21.2.0 build 6, Local scripting, November 14, 2026.**
[#104's probes](investigations/issue-104/README.md) used throwaway 24 fps
projects with scripted finishing. `Timeline.MoveItems` moved later rows 48
frames with the same clip IDs and kept a grade (read with `GetCDL`), zoom,
clip colour, clip marker, OFX effect and volume; a dissolve between two rows
that moved together kept its ID. `SetRightOffset` extended and shortened a
picture in place, also after a take swap, and the swapped clip kept its own
grade, zoom and marker. All of it survived save, close and reopen.

Two limits. A dissolve on the cut that opens when the later row moves away is
dropped and does not return when the gap closes. Audio clips have no take
selector (`AddTake` returns false), so a narration clip that becomes a
different file must be placed anew, with `CopyAttributes` and `SetFades`
carrying its level and fades onto a clip with a new ID. Hand-made grades,
Fusion compositions, linked clips, stills and other frame rates were not
tested.

The shipped update command then did the same on a VERA-built timeline
(November 15, 2026, `--resolve-app` on 21.2): a row grew from 96 to 144
frames with a new narration recording while the next row moved 48 frames,
and the reverse update from that folder shrank it back. The moved row's
clips kept their IDs and scripted grade, zoom, clip colour, marker, OFX
effect and level. A Cross Dissolve added outside the script on the cut that
had to open made the command refuse in its plan, before any write. A placed
audio clip arrived with a Green clip colour that the command clears.

**#593 slice 1 delta: one changed row at a time.** Measured on Studio **21.2.0
build 6**, Local scripting (`--resolve-app`), Intel Mac, December 2, 2026, two
disposable projects built by the normal CLI from generated 24 fps media (three
rows of 48 frames; the script makes row A 72 frames and row C 24). Hand work
was set by script, not in the GUI: an Orange clip colour and 1.3 zoom on row
B's picture and one clip on V2. The update command now plans each changed row
against the live timeline and shows which can be chosen alone.

- **Choose A only.** Row A grew to `[0,72)`, its new narration replaced the old
  clip, and rows B and C only moved (to 72 and 120) with their clip IDs, B's
  colour and zoom, and the V2 clip (moved to 72 with B) unchanged. C kept its
  old 48 frames. The archive read back at its original `[0,144)` geometry
  with the original colour and zoom, and the reopened original read back
  at 168 frames.
- **Chain.** The folder of that update is a `mixed` baseline (`timeline-update.json`
  with `mode: "mixed"` and the chosen rows). Running the same script from it
  showed only row C as pending; applying it shrank C to 24 frames (the last
  row: the timeline end followed the last clip, reopened at 144) and the
  folder was then a normal `full` baseline.
- **Refusal before any write.** A V2 clip over the A|B cut (frames 40-56)
  made row A, whose growth would move B but not A, refuse in the plan ("a clip
  you added ... sits over rows that move by different amounts"); `--rows 1`
  exited 2 with the timeline unchanged and no archive, while `--all-safe-rows`
  applied row C alone, left A out of sync and read back `[0,120)`.
- Not covered by this slice: added, removed or reordered rows, clips moved or
  trimmed by hand in Resolve, and the transition and music-bed run through
  the production build on 21.2. Hand changes here were made by script.

**December 31 #593 reorder check.** Studio **21.2.0 build 6**, Local
scripting, generated 24 fps media, one new disposable project at `40c822045`.
The reorder A,B,C,D,E → A,D,E,B,C saved, closed and reopened with a complete
baseline. The Middle section marker matched the independently compiled frame
192 and the personal marker followed row D to frame 55. The archive held the
original Middle and personal markers at 96 and 151. All original picture and
narration IDs, the scripted trim, zoom, narration level, exact CDL and enabled
Box Blur survived.

The earlier `e7b8b0cf` run put Middle at frame 48 because the mixed script
left the heading behind when it moved C. An existing heading now travels with
a chosen moved row when that row opens it in both scripts. The test enabled
row-structure changes only in its own process. The production restriction and
the remaining #593 checks stay in place. [Native reorder result](https://github.com/mbelinkie/vera-script-to-timeline/issues/593#issuecomment-8267801851)

### RK-52 — Presenter takes cut into a normal build from a graded compound

**Measured on Studio 21.1.1 build 10, Local scripting, November 16, 2026**
(#48, [presenter-conform.md](presenter-conform.md)). Throwaway project, 24
fps, synthetic 3840×2160 recording in the #94 compound source, four-row
script. The normal build added its timeline to that project and verified;
the presenter command then removed four of its clips with
`Timeline.DeleteClips(items, False)` and placed three pieces of the compound
with `AppendToTimeline` (`trackIndex` 1, no media type). Each piece landed
its picture on V1 and its linked sound on A1 at the asked record frame, with
left offsets 48, 1200 and 1652 as asked. `SetName`, `SetClipColor` and zoom 2
on the picture, and every untouched clip on V2, V3 and A2, read back the same
after save, close and reopen.

Three things the normal build needed for this:

- `Project.GetSetting("timelineFrameRate")` answers the number `24.0`, not
  the text `"24"`, once the project holds a timeline with its own settings
  (the 4K grade timeline). Seen on 21.1.1 and 21.2.
- A narration WAV that ends exactly on a frame can read back one frame
  short. A 452-frame and a 428-frame WAV gave `GetSourceEndFrame` 450 and
  426, while a 526-frame one gave 525; all three gave the exact source end
  time. The verifier now accepts the short reading only with that exact end
  time.
- An SVG still fails `ImportMedia`. The temporary presenter picture has to be
  a raster file, as real prepared inputs supply.

Not tested: a real grade inside the compound (a script cannot make one),
29.97 fps, music beds, and 21.2, where the normal build's own check refuses
these inputs' stills and slates before the presenter step is reached.

### RK-53 — `describe_timeline` is a quick look, not delivery proof

**Measured on 2026-12-21 through the 21.2.1 MCP server, on generated
timelines ([#1426](https://github.com/mbelinkie/vera-script-to-timeline/issues/1426)).**
It returns clip IDs, tracks, frame ranges, markers, fades, transitions and
titles in one call. It omits audio level, zoom, scaling and media identity.
It does not mark offline clips, and it reads audio at frame 200.25 as 200.
Keep VERA's reader for delivery checks.

With the app at **21.2.0 build 6**, three more fields were wrong. Tracks of a
timeline that is not open read as disabled, as they do in the scripting API.
Looking up such a timeline by ID failed, though its name worked. Uncut audio
ended one frame short. All three were right with **21.2.1 build 7**. Calling
it from `run_script` with `mcp_tool()` failed on both versions.

### RK-54 — Only saved render presets export, and the export path is a folder

Measured 2026-12-27 on Studio 21.2.1 build 7 through external scripting (#1317;
[verification note](verification/issue-1317.md)).

- `ExportRenderPreset` returned `False` for all 37 of Resolve's own presets.
- For a saved preset it returns `True`, treats the path as a folder and writes
  `<preset name>.xml` inside, even when the path ends in `.xml`. Two exports of
  an unchanged preset in one session were byte-identical.
- A render test (`LoadRenderPreset`, render job, render) left Resolve on the
  Deliver page. Restore the page before a step that needs Edit, Cut or Fusion.
- After `CloseProject`, Resolve showed an empty, unsaved "Untitled Project".

## #318 action crosswalk

The [original S03/S05 matrix](investigations/issue-318-capability-audit.md)
remains the control-level index and preserves its design holds. This crosswalk
locates Resolve-relevant evidence or its absence; it grants no blanket design
clearance. Later #325 and #326 conclusions qualify the older matrix's wording.

| Matrix actions | Guide / remaining gap |
| --- | --- |
| A04 source trim and word endpoints; B05 linked AV/reflow; B12 narration rewrite | RK-10–RK-13 plus RK-14/RK-16; bounded accepted edits do not qualify arbitrary rewrite or retime. |
| A05 source No/Quiet/Full | RK-14/RK-15; cross-row bed audio is a separate gap. |
| A06 and B10 spanning/audio-only cues | RK-42, open #326; new first-interruption policy supersedes starting-row-only behavior. |
| A07–A11 row/Sorting/Stash; B06 and B09 structural changes | RK-42: pure intent/consumer mechanisms; general native selective structural executor remains #328/#104. |
| A16 relink; A17 capture; A25/B02/B14 build/readiness | RK-01/RK-02/RK-06; verified bytes and edition guards are reusable, app acquisition/link/readiness composition remains #319/#70/#101/#157/#158. |
| A18 and B08 graphics/overlays | RK-45 and RK-04: pinned template subsets, not arbitrary graphics/finishing preservation. |
| A19 and B13 markers | RK-01/RK-06/RK-17 observe/emit bounded markers; no general selective marker executor. #328 remains open. |
| A20/B04 Wide/Tight; A24 presenter identity reaching native route | RK-19/RK-21 do not establish continuous presenter reframing; #118/#119 remain the owners. |
| A21 still motion | RK-43; #336 proves bounded normal product linear moving-cover/explicit None with decoded Studio output and source/profile guards. Moving contain/background provenance and unmeasured eases/focus profiles remain unsupported; #164/#319 retain product/consumer choices. |
| A22/A23 and B20 transition application/preservation | RK-40/RK-41/RK-42; qualified probe subsets versus cut-only portable path. #88 integration and #327 preservation remain open. |
| B01/B03/B11 reviewed selection, skips, conflicts | RK-16–RK-18 is not outbound selection. #328 must prove frozen selection and bounded conflict composition. |
| B07 replacement/Resolve-only items; B17 finishing | RK-41/RK-42/RK-45; arbitrary opaque effect/grade/Fusion preservation remains #327, not proved by fresh rebuild. |
| B15/B16 partial failure/same-attempt retry | RK-20 and RK-22 prove components; O09 item-level plan/baseline transaction remains #328/#104/#157. |
| B18/B19 render settings/ranges/waiting | RK-20–RK-22 and #329 cover the bounded explicit Studio range and settings path. Arbitrary saved/last-used preset restoration and other format combinations remain unverified. RK-22 is the active native cancellation evidence. |

A01–A03, A12–A15 and display-only parts of A24 are authoring, service or UI
questions covered by the matrix, not missing native experiments. Their absence
from this guide is deliberate. Source acquisition, permissions, collaboration,
history and taste decisions retain their original owners.

## Reuse audit: apparent repeats and the actual delta

These are source-based comparisons, not a count of wasted runs or hours saved.

| Earlier evidence → later question | Classification and precise boundary |
| --- | --- |
| [#300](investigations/issue-300-normalization.md) verified an eleven-event build → [#302](verification/issue-302-guarded-parent.md) ran the same selected package beyond 60 seconds | **New execution-route/recovery proof.** #300 already settled that package's placement. #302 needed durable liveness, same-operation waiting, terminal evidence and no duplicate target on a parent-worker route. Repeating import-format discovery would add nothing; exercising the new waiting route was necessary. |
| [#292](investigations/issue-292-transitions.md) native/custom transition output → [#327](https://github.com/mbelinkie/vera-script-to-timeline/issues/327) preservation across neighboring updates | **Genuinely new capability.** Reuse exact effect/control/span facts. The unanswered delta is carrying finished and Resolve-only material through the outbound update with output intact; re-enumerating the installed catalog would not answer it. |
| [#297](https://github.com/mbelinkie/vera-script-to-timeline/pull/299) sample correlation → [#300](investigations/issue-300-normalization.md) qualified-clock admission | **Changed measurement assumption.** The retained rows legitimately refused correlation; exact replay alone was insufficient. Source semantics and same-coordinate traces supplied independent clock evidence. New provider generation or another Resolve import would not resolve that clock question. |
| [#325](investigations/issue-325-native-image-zoom.md) setters persisted ease/centers → [#336](https://github.com/mbelinkie/vera-script-to-timeline/issues/336) normal-product image motion | **New combined path plus unresolved visual behavior.** Reuse motion/None and reconstructed extents. Setter-only repetition would miss the already measured linear-equivalent ease and black extremes; the needed delta is safe focus/framing/ease output through compiled saved intent. |
| [#109's currentness rules](resolve-workflow-integration-v1.md) and [#302's reservations](resolve-parent-delivery-v2.md) → [#312/#313](https://github.com/mbelinkie/vera-script-to-timeline/issues/313) overhead reduction | **Necessary per-operation freshness versus avoidable rediscovery.** Package bytes and current target can change after a prior success, so current authorization/integrity/identity and consume-time observation must still run. Historical format facts can be reused. Measure duplicate work within one invocation; an earlier success cannot justify a cross-operation trust cache or skipping a fresh observation before accepting a decision. |
