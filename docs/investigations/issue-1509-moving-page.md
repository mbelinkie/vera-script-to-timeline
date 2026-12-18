# Moving YouTube page, inset and matte in Resolve

[#1509](https://github.com/mbelinkie/vera-script-to-timeline/issues/1509), 2026-12-18. Tested on DaVinci Resolve Studio **21.2.1 build 7**, Intel Mac, in a throwaway project at 1920×1080 and 30 fps. Evaluator source `cb690156` and frozen S17 r11 files 04–06 informed the checks. The fixture uses the Producer-authorized provisional contain fit at x 80, y 200, width 1120 and height 630 in the 1280×2880 page. This is feasibility evidence for #1523 and #1524.

## Picture and timing

One Fusion composition sits on a linked footage occurrence. It keeps the clip MediaIn and timeline audio, loads the tall page, merges the video into the player, applies the dim layer with two independently feathered apertures, then crops with the camera. The masks use a five-page-unit Gaussian and four-unit corners. Native opacity keys drive a maximum of the two dim contributions, and the regions restore brightness according to their own fade. The evaluator generated 26 named checkpoints across 25 distinct output frames. These include the top and player holds, eased and linear quarter points, the frames around the cut, the fade boundaries, their overlap and a tight readability sample.

The original fixture opened the matte on a red registration patch. Matthew flagged the mismatch. The final fixture opens over the view count and a second text line, with the red patch outside both openings.

| Check | DPR 3, 1920×4320 | DPR 4, 2560×5760 |
| --- | ---: | ---: |
| Worst registration marker centroid error, 15 positions per density | 0.0063 px | 0.0086 px |
| Measured right edge of the second aperture during overlap | 0.17 px error | 0.00 px error |
| Outside white background at clip In, no dim active | RGB 255 | RGB 255 |
| Outside white background at peak overlap, 55% dim | RGB 115 | RGB 115 |
| Full-strength opening at peak overlap | RGB 255 | RGB 255 |
| Source px per output px with a 160-unit crop | 0.125 | 0.167 |
| PNG stills byte-identical after save, close and reopen | 25/25 | 25/25 |

The inset showed source frames **030, 090 and 282** at elapsed frames **0, 60 and 252** on both timelines after reopening. Elapsed frame 251 showed the off-center comment. Frame 252 cut back to the player. Each occurrence read back video and mono audio on track 1, starting at source frame 30 and ending at the exclusive source frame 299 for a 269-frame duration. Audio evidence is limited to track and source structure. The combined save, close, reopen and structural readback took **8.84 seconds**.

Without an explicit source-time binding, the denser timeline reopened one source frame early. Fusion MediaIn's Global In read back as −29 instead of −30 while the separately reported timeline trim remained 30. Importing a composition with the source node exported from its own timeline reproduced the shift. A nearest-frame Time Stretcher compensated for the observed MediaIn normalization with `time + MediaIn1.GlobalIn + 30`. The corrected graph passed all 50 pre/post picture comparisons. Any product use needs its own source-time invariant at other trims and rates before that expression is generalized.

## Representation and limits

| Item | Status in the tested workflow |
| --- | --- |
| Camera positions, scale, cut and fade envelopes | Editable in Fusion. The probe samples the evaluator at output frames. Editing an entire move through a small set of Inspector controls remains unqualified. |
| Inset position, source placement and audio | Editable. The inset's appearance and source-frame mapping were verified on a 16:9 clip at one nonzero In. Relinking, changing In, changing speed and retiming audio remain unqualified. |
| Feather and box geometry | Derived PNG apertures aligned to the pinned page raster. Fusion retains the fade keys separately. Box or feather edits require regenerating those apertures. |
| Tall nested timeline and linear Dynamic Zoom | A 1920×4320 source nested in a 1920×1080 timeline accepted linear Dynamic Zoom. Both requested off-center endpoint setters returned false. The three stills show the built-in centered move. [RK-43](../RESOLVE_KNOWLEDGE_GUIDE.md#rk-43--native-image-motion-and-a-bounded-focus-projection-are-measured-product-containeasing-remain-open) covers the older native-OTIO route and its easing limits. |
| Fallback | A baked movie can preserve the evaluated picture if a render is qualified. Camera, inset and matte editability would be lost. This probe used the Fusion route and did not qualify a baked movie. |

The 160-unit viewer check enlarges the page raster 8× at DPR 3 or 6× at DPR 4. DPR 4 uses 14.75 MP and exceeds the current 8.3 MP baseline budget. Matthew reviewed the 160-unit sample on December 18 and judged it soft enough to require an editor warning. Track the warning and the comparison of PDF capture with double-density PNG in [#1787](https://github.com/mbelinkie/vera-script-to-timeline/issues/1787). The warning should reflect the selected output crop and capture density. All fixture artwork and captions are synthetic.

The [replay script](issue-1509/probe.py) captures the same checkpoints from a fresh, explicitly named throwaway project and performs the structural reopen loop. Set `VERA_1509_FIXTURE` to the retained local probe folder and `VERA_1509_PROJECT` to an unused name starting with `VERA-1509-throwaway-`. Run with Resolve 21.2.1 build 7 open and Local scripting available. It reads the generated two-density Fusion templates, page and mask stills, counter clip and checkpoint JSON in that folder and binds each imported graph to its own newly trimmed source. It writes results under the new project name, requires two matching exports at each playhead position, and compares the inset counter checkpoints at elapsed frames 0, 60 and 252 with the retained verified PNGs before comparing the entire run across reopen.
