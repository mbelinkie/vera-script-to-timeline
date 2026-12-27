# Issue 137 · r13 · build note (2026-12-10)

File: `Shared S03 Review Foundation - issue 137 r13.dc.html`. Built from r12 (C17 checkpoint); r12 and r11 are unchanged.

## Scope restored from r11 (needed to apply the fixes)
r12 showed only C17. r13 brings back every registered example and both combined reviews (scenario list, ◀ ▶, Alt+↑/↓, `?scenario=` incl. CR-I / CR-O) and the **Run checks** button. Everything r12 changed for C17 stays (literals, neutral combined result, SCRIPT / RESOLVE only, Escape/blur inspection, Reset, exact viewport, harness provenance). The provenance lines show for C17 only.

## Fixes and where they show
1. **Exact S03 rows** (compared with `Script to Timeline - issue 128 S03 v3 read-only renderer`; differences below).
2. **One mark rule** (`load()` decides the plain side; `buildRow()` draws the marks)
   - Inbound marks RESOLVE, outbound marks SCRIPT; #123 C17 marks each side's own change. C17a outbound now marks the Script view; Resolve is plain.
   - Changed cards keep their media-type fill: 3px green outline + NEW tag; removed cards: 3px red outline + REMOVED tag, crossing lines, faded fill. New transparent Graphics (C10, C12): dashed green outline.
   - Changed words: one green box (O03, C17a/b script side). Cut words: red strikethrough only (C02).
   - Boxed: C09 Footage 1 ~16.9s → ~11.2s and its split ends; C16 hold ~3.9s → ~6.9s; I01 ~26.2s → ~15.0s plus the moved end of r9 Footage 1 and the moved start in r10; C08 / C13 / I03 / I02 / I01 new clips' start, end and duration; I08 duration.
   - Return strips: C03a and C18 moved return boxed; C09 `↩ Footage 1 resumes` marked new.
   - C02: the new On Camera card is marked NEW, with a `↩ On Camera resumes` strip.
   - C13: the "Clips swapped" tag is gone; each row shows the incoming clip as NEW and the outgoing clip as REMOVED.
   - Music: bar stays purple. Chip gets the green/red outline and NEW/REMOVED tag; ⌈♪ ♪⌋ boxed. Removed bed / C15c old position: dashed faded purple bar, struck title.
   - Too-short footage: amber ring plus a visible "Footage may be too short" label; the advisory is amber.
   - Section markers (O07a/b/c): removed = red box, struck title, REMOVED; renamed = green box; moved = "Moved from here" (red) / "Moved here" (green).
3. **O04b removed** from CR-O and O09; O04 registration deleted. CR-O: C09, C05, C01, C16 (Blocked, Audio offline) → "3 selected · 1 blocked". O09 counts 1/1/1/1 and "All 3 selected updates verified…".
4. **O03** "Reviewed row changed again": badge, `Update row`, spec warning, both result lines, "in words that are easier".
5. **C12** merge: spec title/summary; neutral "2 ROWS" group on the older side, green "MERGED ROW" group on the newer side, relationship line, neighbours r7 / r10 shown by default.
6. **C13** on adjacent r6 / r7 (neighbours r5 / r8 on demand), spec clip names, title and summary, no "···".
7. **Labels**: O02 title/summary in a state panel, "Skipped last update" on the rail and on the r13 card; C15a/b/c spec summary and relationship, neighbours r7–r11 (C15c r7–r16, contiguous so no gap); CR-I I08 "Deferred last review" on the rail and the r13 card; C04 card gets an ordinal and connector; the rail now shows each example's title above its summary.
8. **Wording**: C17a outbound reason, C02 evidence note, I01 reason, `↩ On Camera resumes`, C08 `harbour-mouth-wide_0812.mov`, C11 `channel-light-dusk_0809.mov`, I03 request text, I02 dormant strip without "4".

## S03 differences fixed (r12 → S03 renderer)
- Return strip label `↩ OC resumes` (shown uppercase) → `↩ On Camera resumes`, sentence case.
- Return strip border solid → dashed.
- On Camera framing shown as a two-option Wide/Tight control → S03's single read-only value (changed value boxed).
- Single-range rows: brackets and card ordinal back to S03's smaller, paler size.
- 4px gap inserted between consecutive same-type ranges → removed.
- Bank cards' sound "Quiet sound" → S03 "No sound" (r3, r5–r9 etc.).
- r14 Placeholder 3 "FUTURE FOOTAGE" → S03 "FUTURE LOGGED CLIP".
- r7 Footage 1 start: shown as an exact bracket → S03's approximate (faded) start.

## Judgement calls / not done
- **S03 vs spec**: the spec row bank says "Quiet sound" and "FUTURE FOOTAGE"; S03 says otherwise. Followed S03 for bank rows (the spec calls its bank a mirror). New spec clips keep the spec's sound labels.
- `↩ OC resumes` is what the #128 S03 renderer itself shows; used the brief/spec wording.
- Kept, not S03: the mini thumbnail on `↩ Footage 1 resumes` (spec C09), the wider connector gutter and lane routing (C12 density), type-coloured range washes and hover-only washes (colour, not wording/spacing/strips).
- C04's ordinal and connector and the C08 / C11 / C13 / I03 names depart from S03 rows by request.
- C02: read "add the strip" as a `↩ On Camera resumes` strip above the new On Camera card.
- C14 keeps its content; its cards follow the new mark rule (gold On Camera with green outline, blue removed clips).
- Red now appears only for removed things in rows; offline badges and the missing-audio stripe moved to amber. The rail's Blocked reason and ⊘ colours are unchanged.
- O03 has no spec summary, so its rail shows the title only.
- I02 "Western pier": I02, I01 and CR-I already use the identical image file; the difference comes from the dormant card's 72% opacity and from the capture tool, which draws some thumbnails washed out. No change made.
- **Browser freeze fixed**: O09 and CR-I froze the preview (also in r11). Cause: `text-wrap: pretty/balance`; the footer count combined it with `nowrap`. r13 uses normal wrapping throughout. Line breaks may differ slightly.
- Added a guard so the bed measurement can't re-render forever.

## Self-test (Run checks)
380 combinations, 31 registered examples, both adapters and viewports. Duplicate ids, clipping, collisions, connector lanes, controls, rail structure, harness, O09 labels, lifecycle (plan C09, C05, C01), and the new **mark rule (plain side)** check: none. Each run also logs a few "end of scroll unreachable" items. They change from run to run (first run: s05 C02 offline, C07, C12 offline; second run, after the text-wrap fix: C07 and C12 among others), because the check measures before slow rows finish laying out. The ones I measured by hand (C02, C07, C12) were reachable.
