# Audio panel against S17 r11 (#1124)

The real panel code was given r11's own sample sounds and words, then compared
pixel by pixel with r11's panel. The waveform is hidden on both sides, because r11
makes up its sample audio. The shadow outside the panel is left out.

| State | Text | Visible pixels that differ, 1280×800 | 1024×768 |
| --- | --- | --- | --- |
| 2a Range to end of file | same | 4 | 3 |
| 2d Measured shortfall | same | 3 | 3 |
| 3b Fixed length, end on a word | see 1 | 576 | 575 |
| 3c Range from Source In | see 1 | 410 | 410 |

"Visible" means more than 24 of 255 colour levels. The 3 or 4 pixels are the rounded
corner, where the page behind shows through, and one pixel of the Pin button's edge.

Differences that remain:

1. **Clip transcripts.** r11 names the word at each source point ("at “me”") and offers a
   Transcript view. The app has no word timings for a logged clip, so it says "Pinned" and
   Transcript is unavailable.
2. **Permission for logged clips.** r11 places a clip without asking. The app still asks the
   writer to confirm the right to use it, as #1194 kept.
3. **The Library list.** The live Library is the light S03 r30 one, so r11's dark cards are
   drawn in its style, under an "Audio" heading.
4. **Estimated timing (2b) and missing files (2c, 3d).** The panel needs prepared narration.
   Without it, only level and Remove work.
5. **Moving the panel** by its header is not built.

`browser-*.png` are the real editor from the browser test: a sound that runs out of
file, and picking a word.
