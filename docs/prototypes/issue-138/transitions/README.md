# Transition cases T1 to T8, and how to check both reviews

The [accepted addendum](https://github.com/mbelinkie/vera-script-to-timeline/issues/137#issuecomment-7385479670)
lists eight transition cases. r14 draws none of them, so these are designed in code, using S18's accepted label.
The screens are still unlinked, and their buttons write nothing.

## Pictures

| Case | Resolve to script | Script to Resolve |
|---|---|---|
| T1 Unchanged | [1280](t1-inbound-1280.webp) · [1024](t1-inbound-1024.webp) | [1280](t1-outbound-1280.webp) · [1024](t1-outbound-1024.webp) |
| T2 Added | [1280](t2-inbound-1280.webp) · [1024](t2-inbound-1024.webp) | [1280](t2-outbound-1280.webp) · [1024](t2-outbound-1024.webp) |
| T3 Removed | [1280](t3-inbound-1280.webp) · [1024](t3-inbound-1024.webp) | [1280](t3-outbound-1280.webp) · [1024](t3-outbound-1024.webp) |
| T4 Longer, new alignment | [1280](t4-inbound-duration-and-alignment-1280.webp) · [1024](t4-inbound-duration-and-alignment-1024.webp) | [1280](t4-outbound-duration-and-alignment-1280.webp) · [1024](t4-outbound-duration-and-alignment-1024.webp) |
| T4 Different effect | [1280](t4-inbound-effect-1280.webp) · [1024](t4-inbound-effect-1024.webp) | [1280](t4-outbound-effect-1280.webp) · [1024](t4-outbound-effect-1024.webp) |
| T5 Neighbor deleted | [1280](t5-inbound-neighbor-deleted-1280.webp) · [1024](t5-inbound-neighbor-deleted-1024.webp) | [1280](t5-outbound-neighbor-deleted-1280.webp) · [1024](t5-outbound-neighbor-deleted-1024.webp) |
| T5 Neighbor moved | [1280](t5-inbound-neighbor-moved-1280.webp) · [1024](t5-inbound-neighbor-moved-1024.webp) | [1280](t5-outbound-neighbor-moved-1280.webp) · [1024](t5-outbound-neighbor-moved-1024.webp) |
| T6 Doesn't fit | Doesn't apply | [1280](t6-outbound-1280.webp) · [1024](t6-outbound-1024.webp) |
| T8 Unknown | [1280](t8-inbound-1280.webp) · [1024](t8-inbound-1024.webp) | [1280](t8-outbound-1280.webp) · [1024](t8-outbound-1024.webp) |

T7 is a line, not a picture: every case says "Picture only · narration timing unchanged".

Also new: a visual's words light up when you point at it or tab to it, as in r14:
[footage](words-footage-1280.webp), [transparent Graphic](words-transparent-graphic-1024.webp),
[full-frame Graphic](words-full-frame-graphic-1280.webp), [music](words-music-1280.webp). And O03 now says when an
update [left out a newer script change](o03-built-1280.webp).

## What each case can and can't do

| Case | Resolve to script | Script to Resolve |
|---|---|---|
| T2, T3 | Accept, Keep or Defer. Keep queues a correction for Resolve. | Selected |
| T4 | Accept, Keep or Defer. Keep says Resolve can't be corrected yet. | Blocked: replacing one isn't proved |
| T5 | Accept, Keep or Defer. Keep says Resolve can't be corrected yet. | Blocked: changing a row beside one isn't proved |
| T6 | Doesn't apply | Blocked, with the frames needed and available |
| T8, Edge Wipe, odd lengths, opening fades | Keep or Defer only | T8: Blocked |

T5 also blocks an update when only Resolve has the transition: the editor added it, and the script then removed or moved one
of its rows, or put a new row between them.

These follow the backend's rules (`python/vera_timeline_agent/review_transitions.py`, rule T24). The backend must say
which transitions Resolve won't describe and which don't fit. A saved script can't hold either fact.

The sample puts the transition between r3 and r4. VERA can only build one between two whole, silent clips, and no two
neighbors in the approved sample are. So r4 is muted in these cases, and nothing else is changed.

## Producer checklist

1. In the project folder, run `npm run review:pilot --workspace @vera/project-service-host` and open the printed address.
2. **T1 to T8, both directions.** Is the label between the rows clear? Do the panel's words say what each answer does?
3. **T5.** Is it clear that the old transition is gone and the new divider is a cut?
4. **CR-I and CR-O.** Answer each change, defer one, and move between them. Do the counts at the bottom make sense?
5. **C01 to C18, the I examples and the O examples.** Compare any you like with the
   [pictures beside r14](../remaining-examples/README.md). The differences are listed there.
6. Point at a clip, a Graphic and the music, then do the same with the Tab key. The words should light up.
7. Repeat a few at 1024 × 768.
8. Reply on [#138](https://github.com/mbelinkie/vera-script-to-timeline/issues/138) and
   [#128](https://github.com/mbelinkie/vera-script-to-timeline/issues/128): accepted, or the first screen that isn't right.
