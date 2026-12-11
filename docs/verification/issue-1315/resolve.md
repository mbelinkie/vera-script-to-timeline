# Presenter crop readback in Resolve Studio

On December 10, 2026, Resolve Studio 21.2.0 build 6 on macOS accepted a disposable 1920×1080 timeline at 24000/1001. The running 21.2.1 build 7 was outside this revision’s native build allowlist.

The fixture used one generated PNG with colored markers and silent WAVs. The agent’s frozen-settings projection supplied the image-bound Wide and Tight crops to the compiler. The tested build used the resulting verified package and VERA’s native Append writer. It saved, closed, reopened and verified four items, two stills and two narration items, with zero discrepancies. The native step completed in 31 seconds.

| Crop | Source point (x, y) | Record frames | Zoom X/Y | Pan | Tilt | Scaling |
| --- | --- | --- | ---: | ---: | ---: | --- |
| Wide | 0.55, 0.425 | [0, 96) | 1.20 | −115.2 | −97.2 | Fit |
| Tight | 0.40, 0.70 | [96, 192) | 2.40 | 460.8 | 518.4 | Fit |

The reopened item properties above matched the authored transforms. Resolve’s Color-page clip thumbnails returned the source coordinates, so this check leaves output centering and the pixel units and direction of the position controls for visual confirmation. The generated PNG uses a yellow cross for Wide at 00:00:01:00 and a cyan cross for Tight at 00:00:05:00. Each corresponding cross should land at the Edit viewer’s frame center.

Tested code was `eee41539` on PR #1397. Before that change the genuine compiler inputs reached packaging and failed with “compiler hash input is not a schema-supported safe integer.” Two added fractional-coordinate cases also reproduced it. The fix uses the existing JavaScript-number normalization for the schema’s bounded crop coordinates. The compiler package passed verification with both crops after the fix. All 21 focused hash, crop, and workflow tests passed.
