# Moved row (C07) and removed rows (C05) on the live script rows

Both examples, in both directions. Each picture has r14 above and the coded version below.
Both are stretched to full length so nothing is hidden; on screen the rows scroll and the
footer stays put.

| | Resolve to script | Script to Resolve | At 1024 × 768 |
|---|---|---|---|
| **Moved row (C07)** | [c07-inbound-1280](c07-inbound-1280.webp) | [c07-outbound-1280](c07-outbound-1280.webp) | [c07-outbound-1024](c07-outbound-1024.webp) |
| **Removed rows (C05)** | [c05-inbound-1280](c05-inbound-1280.webp) | [c05-outbound-1280](c05-outbound-1280.webp) | [c05-outbound-1024](c05-outbound-1024.webp) |

Open them with `npm run review:pilot --workspace @vera/project-service-host`. The buttons
write nothing, and the app doesn't link here.

## How a row appears twice

The script page allows each row once per page, and that is unchanged. The review draws the
newer side's rows once, as usual. It draws the old place with a second, separate copy of the
same row code running on the older script, sealed off from the first (a shadow root). No
script page file changed. A test checks that the old place matches, element by element, how
the script page draws those rows.

## Differences in the review layer

- **Words stay in line.** r14 pushes a framed row's words and cards in by 3 px. Here the
  frame sits on top, so they line up with the rows above and below.
- **The first X in C05** starts under the red header. In r14 it starts behind it.
- r14 has a small dot in the window strip. The coded sample frame doesn't, and its corners
  are rounded. Neither is part of the review.

## Differences that come from the script page

**Cards**
- Every Footage card is indented like a cutaway. This was fixed after the pictures were taken (#1926).
- Cards start lower and sit further apart, so rows are taller and connectors have an extra bend.
- Number badges on Footage are smaller. Cards next to music are full width; r14 narrows them.
- Footage 2 in the moved row shows the time its words need (~10.4s, then ~13.1s). r14 shows
  "6.2s selected" both times, although it boxes it as changed.
- The marker buoy card has no "Full sound" line.
- On Camera shows a wide "Framing:Wide" box instead of a small dark "WIDE" label. The strip
  says "OC RESUMES" in capitals with a solid outline, not "On Camera resumes" with a dashed one.
- Web Capture cards have no colored left edge. Placeholder cards have a darker outline and no
  thick left edge.
- The still image's stand-in picture repeats the full title, and "Slow push" isn't shown.
- At 1024 × 768 the small pictures sit above the titles, and words inside them are cut off.

**Words and brackets**
- Brackets have more space around them, so some lines wrap differently.
- The last visual's closing bracket is shown in the moved row.
- The opening bracket of a cutaway from On Camera is blank (the two rows between the places).
- Where r14 draws a lone visual's brackets and number small and pale, the script page draws
  them full size. Placeholder brackets and connectors are teal, not gray.
- The "50,000" highlight marker, in the words and on its card, isn't shown.

**Music**
- The music's name shows only on its first row, so it is missing in C05. r14 repeats it.
- The music line runs up through the section heading in C05. In r14 it stops below.
- "M1" isn't shown, the note symbol is heavier, and the music bracket comes before
  bracket 1, not after.

## Differences that come from the sample

- **Web Capture and Graphic cards have no title.** A saved script has nowhere to keep one, so
  Web Capture is blank and Graphic says "Graphic".
- The first On Camera strip says Wide where r14 says Tight. The sample keeps one framing for
  that visual.

## Limits

- One unbroken run of rows, moved or removed. The review refuses anything else, including two
  neighbors that swapped (either could be the one that moved) and any other edit in a row.
- The scripts are hand-written valid samples, not output from the review backend.
