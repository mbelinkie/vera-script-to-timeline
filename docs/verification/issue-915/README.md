# Live collaboration browser evidence

Tested revision `6f3d6cf525cb63a2a8480179840c0edba492fda0` for #782 and #915.

The [1280 × 800](1280x800.png) and [1024 × 768](1024x768.png) Chromium captures show the same refused save. The editor retains the buffered narration, displays **Try again**, and reports the other collaborator's presence. The fixture uses synthetic accounts and a disposable PGlite database.

```sh
VERA_915_EVIDENCE_DIR=/tmp/vera-915-evidence/resume npm run test -w @vera/project-service-host -- test/collaboration-authoring.browser.test.ts
```
