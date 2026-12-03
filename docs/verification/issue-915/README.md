# Live collaboration browser evidence

Tested revision `da2c761ef706405e659a7f37748d3ed96564526b` for #782 and #915.

The [1280 × 800](1280x800.png) and [1024 × 768](1024x768.png) Chromium captures show the same refused save. The editor retains the buffered narration, displays **Try again**, and reports the other collaborator's presence. The fixture uses synthetic accounts and a disposable PGlite database.

The [service outcome](service-outcome.json) records one reconnect per editor tab and a peak of one socket per tab. The host saw one socket after closing the second tab and zero after closing the editor context. Undo preserved the peer's text, the saved revision and digest survived a host restart, and removing the Viewer ended their access.

```sh
VERA_915_EVIDENCE_DIR=/tmp/vera-915-evidence/delivered npm run test -w @vera/project-service-host -- test/collaboration-authoring.browser.test.ts --reporter verbose
```
