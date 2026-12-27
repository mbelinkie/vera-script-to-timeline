# Design review inventory

Checked December 21, 2026 against Authoring `b4aa25be` and Research `de9085be`. TL is this
repository; RS is mbelinkie/vera-research-video-clips. Approvals were read in the linked issue
comments. The locked files match the "VERA design feedback" artifact byte for byte, except the two
superseded mock-ups noted below.

All screens are designed at 1280×800 and 1024×768. State ids are in each repository's
`design/fidelity/states.json`. "Built" means a running screen exists, not that it matches.

## Shared shell

| Screen | States | Approved design | Reach it | Built |
| --- | --- | --- | --- | --- |
| Header row 1, both modes | role, long name, sync failed, not a member | Shell r3, [TL#1395](https://github.com/mbelinkie/vera-script-to-timeline/issues/1395#issuecomment-7574333512) (replaces r2) | Any project | Both |
| Home, New project | few, many, first run, long name; blank, name taken | Shell r3 | Research: `/sign-in`, `--mode home-many` | Research only |
| Sign-in, onboarding, Members | `tl1104.signin-*`, `onb-*`, `members-*` | Shell r3 | Research fixture modes | Partly: RS#631, RS#632 |
| Report a problem | tooltip, empty, typing, sending, sent, failed, offline | Shell r3 | Bug icon in header | Authoring only |
| Project settings, account menu, Your settings | r7 board | TL1106 r7, [TL#1106](https://github.com/mbelinkie/vera-script-to-timeline/issues/1106#issuecomment-7525151271) | Gear, account menu | Partly: TL#1170, RS#735 |

## Authoring

Open the project from `/sign-in` as the Producer, or from `http://127.0.0.1:4705/sign-in/viewer` as
the Viewer. The seeded Viewer has no Research connection, so its Library is empty and says "Library
count unavailable"; that is the seed, not a defect. The rebuilt app is at `/next/`; the old one stays
at `/` until TL#1174.

| Screen | States | Approved design | Reach it | Built |
| --- | --- | --- | --- | --- |
| Script page | default, roles, sync, + Visual, connectors, undo menu | S03 r36, [TL#59](https://github.com/mbelinkie/vera-script-to-timeline/issues/59); carries r29 (TL#125) and r30 (TL#642) | Opens first | Yes, parts open |
| Library | all, footage, quotes, player, no footage, no results | S03 r30 | Library | Yes; no-results message missing |
| Stash | sample, empty | S03 r29 | Stash | Yes |
| Comments | list, discussion | S03 r29 | Comments. The seed has no account session, so it says "Comments unavailable": TL#1658 | Yes, not reviewable yet |
| Sorting | list, later line, footage row | S03 r29 | Sort rows | Yes |
| History, Build, View settings | open | S03 r36 | Header buttons | Partly |
| Extras | few, empty | TL1107 r4, [TL#1107](https://github.com/mbelinkie/vera-script-to-timeline/issues/1107#issuecomment-7506847582) | Extras view | Partly: TL#1171 |
| Comment types | r2 board | TL1278 r2, [TL#1278](https://github.com/mbelinkie/vera-script-to-timeline/issues/1278#issuecomment-7542321000) | Comments | In progress |
| Import from other projects | r3 board | TL1258 r3, [TL#1258](https://github.com/mbelinkie/vera-script-to-timeline/issues/1258#issuecomment-7540729384) | Library | No: TL#1259 |
| Wall of Text | r2 board | TL610 r2, [TL#610](https://github.com/mbelinkie/vera-script-to-timeline/issues/610#issuecomment-7523210456) | Not checked | Not checked |
| Table card | nine `table-card.r3.*` | Table r3, [TL#1108](https://github.com/mbelinkie/vera-script-to-timeline/issues/1108#issuecomment-7542341082) (replaces the TL#1041 mock-ups) | + Visual | No: TL#1177 |
| Clip Breaker | five `clip-breaker.r2.*` | r2, [TL#1000](https://github.com/mbelinkie/vera-script-to-timeline/issues/1000#issuecomment-7558258535) | A long build | Partly |
| Page capture, Spotlight, YouTube composite | `s15.*`, `s16.*` | S15 r3, S16 r6, S16 YouTube r2, [TL#61](https://github.com/mbelinkie/vera-script-to-timeline/issues/61#issuecomment-7383877849) | Script cards | No, on `/next/` |
| Graphics and audio cues | `s17.*` | S17 r11, [TL#1194](https://github.com/mbelinkie/vera-script-to-timeline/issues/1194#issuecomment-7521620082) (gate still uses r10) | Script cards | Partly |
| Transitions | `s18.*` | S18 r2, TL#61 (same comment) | Between rows | No, on `/next/` |
| Footage jump | Option B | [TL#695](https://github.com/mbelinkie/vera-script-to-timeline/issues/695#issuecomment-7133825196) | Footage card | Not checked |
| Compare footage | five `f19.*` | F19 r3, [TL#60](https://github.com/mbelinkie/vera-script-to-timeline/issues/60#issuecomment-7084069824) | Update flag on a card | No, on `/next/` |
| Prompter, outbound review | `s04.*`, `s05.default` | S04/S05, [TL#58](https://github.com/mbelinkie/vera-script-to-timeline/issues/58#issuecomment-5651250562) | Build | No, on `/next/` |
| Inbound review | `inbound-123.default`; #137 r14 | [TL#123](https://github.com/mbelinkie/vera-script-to-timeline/issues/123#issuecomment-5852535599), [TL#137](https://github.com/mbelinkie/vera-script-to-timeline/issues/137#issuecomment-7591094319) | After a build | No, on `/next/` |

Not approved, so not in the review: recording status (TL#1531), presenter takes (TL#124).

"No, on `/next/`" is read from the gate's region map, which has no app side for that screen. Confirm
each in the app before reviewing it.

## Research

Open "Urban Heat Research" from `/sign-in`.

| Screen | States | Approved design | Reach it | Built |
| --- | --- | --- | --- | --- |
| Sources | list, pending, failed | r14, [RS#75](https://github.com/mbelinkie/vera-research-video-clips/issues/75#issuecomment-7051072032) | Opens first | Yes; RS#733, RS#630 open |
| Add a source | link, file, typed | r14 | + Add source | Yes |
| Source page | article, video, council, unavailable | r14 | Click a source | Yes |
| Library and item detail | list, stills, clip, still, quote | r14 | Library | Yes |
| Page workspace, Spotlight | `research-r5*` | r5, TL#61 (same comment as S15) | Page source | Partly |
| PDF sources | r3 board | RS248 r3, [RS#248](https://github.com/mbelinkie/vera-research-video-clips/issues/248#issuecomment-7540496413) | Add source, PDF | Not checked: RS#85 |
| Arrivals while you work | `live`, `live-shown`, `liveimport`, `liveimport-shown` | TL1258 r3, [RS#276](https://github.com/mbelinkie/vera-research-video-clips/issues/276#issuecomment-7540752568) | Second session | Merged; acceptance open |

r14 also has a `web` version of each state for the hosted app.

## Exceptions the Producer has granted

`design/fidelity/exceptions.json` in each repository is the full list, with sizes and links. In short:

- **Authoring** (TL#1140, 1143, 1145–1152, 1155, 1156, 1463): text and corner smoothing; label colors
  and wrapping; clip meta line without the logger's name; comment lines showing the count only; saved
  first frames instead of sample pictures; the comment marker's count; footer wording and counts.
- **Research** (RS#253, 258, 260, 263, 264, 644): Authoring shown as unavailable in the switch; no
  planned-downtime item; sample data; real failure text; no picture counts; image line without
  "Uploaded by you"; file panel height; refusal accessibility attributes. RS#519 has the Producer's
  Sources layout decision.

## Pilot, December 21

Four screens at both main sizes, plus a few states. The Mac was overloaded (load 19–34 on 16
cores), so rows classed Recheck are not confirmed defects: time them again on a quiet Mac first.

| Screen | Difference | Class | Owner |
| --- | --- | --- | --- |
| Script page | 30 px blank band between header and script. PR #1624 added it to match the drawn browser window in r36 | Fix: the Producer decided on December 21, 2026 to remove it | TL#1768 |
| Script page | Chrome is blocked for about 20 s while opening. Most of it is `render` in `z34-connectors.js`, which measures and writes row by row | Recheck | TL#1149 |
| Script page | Library, Stash, Comments and Sort rows reload the page, and Stash returned the script to the top (seen in the code too). How long the screen stays black: recheck | Fix | TL#1856 |
| Sorting | Empty list for about 34 s, then correct | Recheck | TL#1856 |
| Sorting | Library shows beside it although its header offers only Stash and Comments | Fix | TL#1856 |
| Stash | Opening it from the header scrolls its title and close button out of view. Author and date lines missing | Fix | TL#1856 |
| Library | No message when a search finds nothing. The approved text is in `noneText`, which nothing calls | Fix | TL#1151 |
| Sources | First row starts at 351 px, not 167. Text size, Search and Topic take two tall rows in larger type; field bottoms are cut off | Fix | RS#733 |
| Sources | Status badges, durations and thumbnails missing | Fix | RS#630 |
| Research Library | First item starts at 391 px, not 199: Text size row plus Topic, Export status and Logger | Question 2 | RS#734 |
| Research Library | Item codes missing: detail heading reads "Clip Clip", and an 8 px indent is left in each row | Question 3 | RS#734 |
| Research, all | No Report a problem button; the gate still uses shell r2 | Fix | RS#734 |
| Research, 760 wide | Page is 804 px wide, so the account menu is off screen | Fix | RS#734 |
| Add a source | "Bulk add" is in larger type than the rest of the dialog | Fix | RS#734 |

Not checked in the pilot: loading and error states, long text, and Comments, History and Build.
Comments needs an account session in the seed first (TL#1658).

## Producer questions

1. **Remove the 30 px blank band in Authoring?** Answered December 21, 2026: remove it. It copies a
   browser window drawn in the mock-up, not the app. The fix is with TL#1768.
2. **Research Library's Topic, Export status and Logger filters are not in r14. Keep them?**
   Recommend yes, in one compact row at the design's type size, with Text size moved into View settings.
3. **Item codes (Q-0010, RC-0131) are in r14, but Research has none. Build them?** Recommend leaving
   them out for now and closing the gap.
4. **"Why added" lines on sources that are not YouTube?** Open on RS#504. Recommend yes, as r14 draws them.
5. **Sources says "None yet"; r14 says "Nothing in Library yet".** Recommend the r14 words.
6. **Point the gates at the newer approvals** (shell r3 in Research, S17 r11 in Authoring)? Recommend yes.
7. **The design file behind RS#107 (producer controls) cannot be found.** Recommend treating TL1106 r7
   as its replacement.
