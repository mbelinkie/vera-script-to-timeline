# The remaining review examples on the live script rows

Every example r14 lists after C05, C07 and C09. Each picture has r14 above and the coded version below, at full
length so nothing is hidden. On screen the rows scroll and the footer stays put.

Run `npm run review:pilot --workspace @vera/project-service-host` and open the printed address for a list of every
example, direction and state. The app doesn't link here, and the buttons write nothing.

<!-- pictures -->

## How it is built

- One review screen and one way of drawing marks, shared by all the examples. The rows are the script page's own code.
- Anything old (a removed card, a removed heading, a row's old place) is drawn by the same row code from the older
  script, in a sealed copy. C05 and C07 already worked this way.
- Marks come from comparing the two scripts by saved identity. A difference with no mark is refused, never hidden.
- With several changes on one screen, each has its own rows and panel, and the footer moves between them.
- Panel wording is read from the r14 file itself, not retyped.

## Differences in the review layer

| Example | r14 | Coded version |
|---|---|---|
| C02 | Adds a new On Camera card after Footage 3. | No card. Once the words are cut, Footage 4 follows straight on, so nothing is left for On Camera to cover. |
| C02 | Strikes out "beneath the surface." with its full stop. | The full stop now belongs to "disappears." and isn't struck out. |
| C04 | The new row's card has a number and a connector. | Neither. The script page doesn't number a row without words. |
| C08, C11, C13, C14 | Removed cards say how much footage is available. | They say how much time their words need, as the script page does. |
| C13 | The second clip's opening bracket isn't boxed. | Both of its brackets are boxed. |
| C15b, C15c | The removed music line is dashed. | It is solid and faded. |
| C16 | Boxes "16.0s" on the music and "~6.9s" on the end card. | Boxes the music's name. The exact times are only in the panel (see Missing data). |
| C16, offline | The music line turns brown. | It stays purple. The "Audio offline" label shows. |
| C17a, O03 | Boxes "in words". | Boxes "words that are", the words that changed. |
| C18 | Boxes the clip's start and the "resumes" strip. | Also boxes the clip's end, which moves too. |
| I01, I02, I03 | New clips show no time. | They show and box the time their words need. |
| I02 | The "Dormant" button is inside the new card. | It is just below the card. |
| CR-I, CR-O, O02, O09 | The changed framing isn't boxed. | It is boxed, as in C01. |
| CR-O | "Update timeline" plays out a failed attempt. | The button does nothing. O09 shows each result. |
| Labels on cards | Beside the card's type. | At the bottom of the card. |
| O08 | A thin empty line under the message. | No line. |

Marks on a transparent Graphic's brackets sit closer to the words, because they are added after the lines are laid out.

## Differences that come from the script page

These appear in many pictures and aren't part of the review.

- Every Footage card is indented like a cutaway. PR #1953 fixes this.
- Cards start lower and sit further apart. Number badges on Footage are smaller.
- On Camera shows "Framing:Wide" in a wide box. The strip says "OC RESUMES" with a solid outline.
- "Footage may be too short", "Slow push", "M1" and the "50,000" and "west" highlight markers aren't shown.
- A music bed's name shows only on its first row. Its note symbol is heavier and comes before bracket 1.
- A full-screen Graphic has footage-style brackets instead of straight ones.
- The end card has an empty number circle. "Visual Undefined" appears twice, once very faintly.
- Placeholder cards have a darker outline, and their brackets are teal.
- At 1024 × 768 the small pictures sit above the titles.

## Card names

The name comes only from what the script already saves:

| Card | Name | If nothing is saved |
|---|---|---|
| Web Capture saved by its address | The address, such as "example.org/status" | n/a |
| Web Capture saved as a captured page | Nothing to use | Stays blank |
| Lower third | Its typed lines, or its country and year | "Lower third" |
| Table | Its title | "Table" |
| Quote | The quote's words, or the speaker | "Quote" |
| Any other Graphic | Nothing to use | Stays "Graphic" |

So most sample Graphics still say "Graphic". The two sample web addresses are made up, because r14 gives none.

## Missing data

A saved script can't hold these, so the examples supply them by hand. The review backend must provide them.

- Which rows moved, when a move reads equally well two ways (C06).
- Whether media is offline, or the presenter was seen on camera (C02, C12, C14, C16).
- That two clips are one visual crossing a heading (I01).
- That hidden visuals are kept, not removed (I02).
- What was deferred or skipped last time (I08, O02), and the result of each update (O09).
- Resolve's connection and render state (I07, O08, O10).

The script does save how much of a music file plays, but the script page shows an estimate from the words instead.

## Limits

- The scripts are hand-written valid samples, not output from the review backend.
- r14 no longer has I04, I05, O04 or O06, so they aren't built. A row split in two, a new heading, and rows both added and
  removed at once are refused.
