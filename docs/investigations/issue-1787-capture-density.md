# YouTube crop and capture density

## Result

The controlled capture runs completed on Chromium 156.0.8078.79 using the public YouTube watch fixture and the same 640 × 1440 CSS layout. The existing watch profile overrides the generic 1920 × 1080 profile to DPR 3, so its PNG is 1920 × 4320. The doubled run used DPR 6 and produced 3840 × 8640. The PDF run printed the same prepared fixture at CSS page geometry (480 × 1080 pt, equivalent to 640 × 1440 CSS px).

| Output | Dimensions / pages | File size | Capture wall time | Browser process-tree peak RSS |
| --- | --- | ---: | ---: | ---: |
| PNG, DPR 3 | 1920 × 4320 | 77,360 B | 5,412 ms | 879 MiB |
| PNG, DPR 6 | 3840 × 8640 | 193,011 B | 9,431 ms | 1,260 MiB |
| Vector PDF | 1 page, 480 × 1080 pt | 68,666 B | 4,906 ms capture; PDF calls 39 ms full page, 20 ms text crop, 28 ms player crop | 889 MiB |

The sampled sum of Chromium and descendant process RSS can double-count shared pages. The production worker measures its 512 MiB limit differently. PNG capture time includes the profile's three-second settling interval. The PDF call times start after page preparation. The PDF wall time includes the guarded harness's incidental baseline PNG capture.

## Layout, assets, and text

The two PNG runs had identical DOM text and CSS anchor positions. The measured anchors were player and thumbnail at `(40,100)` with `560 × 315` CSS px, title at `(16,424)` with `186.7 × 24`, view count at `(16,480)`, description at `(16,496)` with `600 × 60`, and comment avatar/text at y=1200. DPR 6 doubled raster-coordinate bounds while retaining those CSS positions. The visible text was `Public page sample`, `1,234 views`, `First paragraph. …more`, and `Hello.` in both runs.

The PDF is a vector text page with raster media assets. `pdffonts` found embedded, subset Liberation Sans/Serif fonts; `pdftotext` recovered the title, view count, description, and comment. `pdfimages -list` found the 320 × 180 thumbnail and 48 × 48 avatar as separate embedded images. The common crops cover the same 80 × 45 CSS px regions: player `(40,100)` and comment/avatar `(16,1200)`. PNG samples were cropped at native DPR 3 or 6 then resized to 1920 × 1080; the full-page PDF samples were cropped with Poppler at 2304 DPI (24 output pixels per CSS px), yielding 1920 × 1080 directly. These files are in the ignored study output directory. This demonstrates text selection/vector glyphs alongside raster thumbnails, rather than a fully vector page.

At one sampled `H` edge in “Hello.” (output y=126; green channel 10–90% of the 216-level background), the transition spanned 6 pixels for DPR 3, 3 pixels for DPR 6, and 1 pixel for the full-page PDF render. The half-intensity edge was at x=696, x=696, and x=695, respectively. This is one edge after enlarging the native PNG crops 8× and 4×, so it illustrates local antialiasing behavior rather than a broad text sharpness score.

The median time to produce the 1920 × 1080 text crop from the saved capture was 234 ms for DPR 3 (448, 234, 225 ms), 468 ms for DPR 6 (806, 468, 416 ms), and 177 ms for PDF (177, 197, 176 ms). The timings include decoding and file output, using Pillow Lanczos resize for PNG and Poppler for PDF. These short runs shared the cloud machine with other tests.

## Editor warning

The 160-page-unit crop on the existing PNG has 240 × 135 source pixels, or 0.125 source pixel per output pixel at 1920 × 1080. The warning appears when either axis has less than one source pixel per output pixel and clears at the 1:1 boundary. The browser tests exercise the tight crop, the 1:1 crop and canvas-only zoom and pan.

## Recommendation and limits

Keep the current 1920 × 4320 capture and ship the warning. Doubling DPR improved the sampled text edge but still required 4× enlargement. It also increased PNG bytes 2.49×, capture wall time 1.74×, and sampled process-tree RSS 1.43×. The experimental 33.18 MP raster exceeds the current capture budget. PDF preserved selectable text and the sampled crop layout, but it carries raster assets at their original resolution and would require a new qualified path for Build. A future investigation can test high-density capture of the selected region within the current pixel budget.

This is one synthetic, intentionally small fixture: its player thumbnail and avatar are generated data-URI images, and its text/layout are controlled additions around the existing fixture. Its unusually small files should not be projected onto arbitrary public pages. Runs were single samples, not a performance distribution. The PDF path used guarded fixture loading and the same page preparation but did not exercise production PNG revision admission. The results describe this Chromium build and environment only.

## Reproduction and evidence

The ignored harness and generated evidence are in `out/issue-1787-capture-study/`. Run each mode with:

```sh
PLAYWRIGHT_BROWSERS_PATH=/workspace/.vera-toolchain/timeline-system-chromium \
  STUDY_MODE=baseline npx vitest run out/issue-1787-capture-study/study.test.ts --testTimeout=120000
```

Use `STUDY_MODE=double` or `STUDY_MODE=pdf` for the other runs. The JSON receipts record browser version, profile digest, viewport, output digest, timings, sampled RSS, bounds, DOM text, and fixture requests. The PDF and Poppler checks were `pdfinfo`, `pdffonts`, `pdftotext`, `pdfimages -list`, and `pdftoppm` against `full-page.pdf`.
