# Pinned YouTube PDF crops at the Build still boundary

[#1798](https://github.com/mbelinkie/vera-script-to-timeline/issues/1798) follows the [one-fixture capture study](https://github.com/mbelinkie/vera-script-to-timeline/pull/1795) and the [Resolve probe](https://github.com/mbelinkie/vera-script-to-timeline/pull/1786).

**Result.** Proceed with a bounded integration spike for PDF-backed stills. Three controlled watch-page layouts preserved sharp text and player registration at the still boundary. The next gate is a throwaway Resolve Build with a playing inset, moving crop, and save, close, and reopen. This cloud run verifies the camera evaluator, cropped still bytes, and existing Build still store. Native Resolve rendering, playback, and continuous animated PDF crops require separate verification.

## What ran

- Chromium captured the existing guarded YouTube fixture with three variations. The original placement uses the #1787 comment crop. The other two move and resize the player or shift the comment and wrap the title. All copy and raster artwork are synthetic. The fixture transport opened no external sockets.
- Every fixture used the 640 × 1440 CSS watch-page viewport and the existing 1920 × 4320 PNG control. Chromium produced a single screen-style PDF page at the same logical geometry. The Build plan pinned the capture revision, which covers both byte digests and the page geometry.
- Two fresh processes reopened that plan. Both ran the repository's YouTube camera evaluator for the 160-unit tight crop and 1280-unit wide crop at 1920 × 1080. The tight crop uses the width demonstrated in the #1509 Resolve probe, with its origin registered to the corresponding comment in each fixture. The prototype used bounded Poppler rendering for PDF, bilinear enlargement for PNG, the production PNG verifier, and the existing project webpage still store to publish into fresh build directories.
- All 12 output pairs were byte-identical across the two builds. Missing artifacts, mismatched digests, unsupported signatures, and a malformed PDF produced clear refusals. The prototype also requires a single unencrypted, unrotated PDF page with matching media and crop boxes. Each Poppler call has a 10-second wall deadline, an 8-second CPU limit, a 512 MiB address-space limit, and bounded input and output.

## Crop and layout evidence

At the first vertical edge of the initial “H” in each comment, the 10–90% green-channel transition was **1 px for PDF and 7 px for the PNG control**, measured on output row 126. The midpoint was at x=695 and x=696 respectively in all three layouts. The avatar boundary differed by 4 output pixels under channel-mask measurements of the 8× enlarged PNG control. All three wide crops put the player rectangle at the same integer bounds. Their raster thumbnail boundaries were within one output pixel. Poppler extracted the original synthetic comment text from all three PDFs. No print reflow, missing sample text, or player clipping was observed within these crop checks. These measurements cover the controlled anchors and a single glyph edge per fixture.

| Fixture | PNG bytes | PDF bytes | Combined capture / PDF print | Capture peak RSS | Tight PNG / PDF | Wide PNG / PDF |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Original | 61,129 | 16,507 | 8,309 / 54 ms | 897 MiB | 326 / 386 ms | 277 / 179 ms |
| Inset player and wrapped title | 67,809 | 16,799 | 5,904 / 46 ms | 1,020 MiB | 208 / 178 ms | 211 / 133 ms |
| Shifted player and comment | 57,159 | 15,669 | 7,152 / 38 ms | 1,047 MiB | 241 / 180 ms | 273 / 132 ms |

Combined capture includes both outputs and browser settling. Print time is the incremental Chromium PDF call. Crop times are first-build single samples before verification and publication. The crop process-tree peak was 278–319 MiB for PNG and 292–333 MiB for PDF. RSS samples include the test or Build process and its descendants and can count shared pages more than once. Production worker memory accounting differs. Results cover Chromium 156 and Poppler 26.05.0 on this cloud instance and reflect the small synthetic fixtures.

## Proposed integration

Add a versioned PDF artifact alongside the existing PNG capture, pin its digest and geometry in the authorized Build input, and use a sandboxed renderer to hand a verified PNG crop to the existing still binder. Include the renderer revision, crop geometry and output format in the derived cache key. Qualify the worker's actual resource accounting and test representative layouts before changing the capture default. Resolve acceptance should recheck the playing player inset and crop registration across an authored move. The probe makes no production format or admission changes.

## Reproduce

Run from the repository root with Chromium available to Playwright, Poppler, and Linux `prlimit`. Use fresh output directories.

```sh
mkdir -p out
PDF_PROBE_CAPTURE=out/pdf-pins npx vitest run docs/investigations/issue-1798/capture.test.ts
node --import tsx docs/investigations/issue-1798/probe.mts build out/pdf-pins out/pdf-build-one
node --import tsx docs/investigations/issue-1798/probe.mts build out/pdf-pins out/pdf-build-two
node --import tsx docs/investigations/issue-1798/probe.mts refusals out/pdf-pins
diff <(jq -r '.[].digest' out/pdf-build-one/results.json) <(jq -r '.[].digest' out/pdf-build-two/results.json)
```

The capture and Build receipts list the per-fixture anchors, artifact digests, rendered crop dimensions and timings.
