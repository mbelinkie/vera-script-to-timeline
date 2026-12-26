# Webpage captures to Resolve (#319)

This connects a pinned webpage capture to the ordinary still route through Prep
Media, the compiler, packaging and native OTIO import. Pages saved in Research
use the picture-strip delivery path (#2141). A verified PDF or picture-strip
delivery takes precedence over the raster handoff for that occurrence.

1. The trusted host calls `preparePageBuildInputs` with the exact saved revision it
   is building. Each legacy capture is reauthorized and reread at its saved revision,
   and `page-captures.json` is written beside `compiler-dependencies.json`. A refused
   read removes any earlier file.
2. Prep Media (`prep_media_pages.py`) refuses a file for another script, or a capture
   that isn't the visual's saved source. It rechecks the bytes, copies them to
   `Media/Page Captures/`, probes them and binds one source per visual and revision.
3. Pending, failed and review-required page addresses become labelled slates, listed
   under `pageCaptures` in `prep-media.json`. A pinned Page never becomes a slate; it
   refuses.
4. The package refuses a single-raster Page whose framing or cues weren't resolved.

## Supported motion

The compiler doesn't read `pageFraming`, so Prep Media resolves it in the build-only
script. A None on the visual wins. Otherwise its saved framing must be supported, and the
zoom comes from the visual's own `imageMotion`, then the
project's `imageMotionDefault`, then the standard zoom.

| Saved choice | Build |
| --- | --- |
| Auto, 0% to 100% | Project default. Without one, the standard centered zoom (1.05 to 1.2) |
| None, on the visual or as the project default | Whole page, still |
| Auto, 0% to 0%, on a page with the video's shape | Whole page, still |
| Other percentages, a group or a drawn box, unless motion is None | Refused: not measured in Resolve |
| A still, cropped (Fill) page taller than the video | Refused: not measured in Resolve |
| Spotlight cues | Refused: #169 |
| A picture wider than the video, with zoom | Refused: zooming would cut off its sides |

The existing still route sets the other limits: a 1920×1080 timeline at 23.976, 24,
25 or 30 fps, Studio 21.2.0 build 6, and an opaque 8-bit RGB PNG.

## To verify on the Mac

Use a disposable project and one public synthetic page, following the #520 loop.

1. Capture the page through the authoring service, place it, run
   `preparePageBuildInputs`, Prep Media, then Build. Repeat with motion set to None.
2. After save, close and reopen, the visual starts and ends on its authored frames and
   its Media Pool file is the package's copy with the capture's SHA-256.
3. The zoom visual reads back Dynamic Zoom on, Fill, and the 1.05 to 1.2 endpoints.
   The None visual reads back Dynamic Zoom off and Fit.
4. The 3840×2160 capture looks right: the text is legible, nothing is black at the
   edges, and None shows the whole page.
5. Recapture the page after it changes, select the new revision and build again. The
   new timeline shows the new image and the first timeline is unchanged.
6. Free, or a different Studio build, refuses before writing.
