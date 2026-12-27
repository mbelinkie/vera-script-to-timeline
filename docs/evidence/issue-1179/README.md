# Page capture (S15 r3) in Authoring: design and app

Real app, real host and capture queue, generated pages. `design-*` is the locked S15 r3;
the others are the app. Taken by `test/next-page-capture.browser.test.ts` with
`VERA_PAGE_CAPTURE_EVIDENCE` set.

| S15 r3 state | App |
| --- | --- |
| 1a Paste the link | `add` |
| 1b Capturing page… | `capturing` |
| 1c Page picture | `picture` |
| 2 Placed capture | `placed`, `details` |
| 3a Refreshing | `refreshing` |
| 3b, 3c Newer capture, choose for this placement | `newer`, `compare`, `kept` |
| 4a First capture refused | `refused` |
| 4b Failed, can retry | `failed` |

Colours, type, borders and spacing of the capture button, details, "Newer capture
available" note, quiet line and Compare window were read from both pages and are equal.

## Named exceptions

No region is locked. These differences remain:

1. **Card.** S03 r36 owns the Web Capture card, so its teal card, number, picture and ⋯ stay.
   S15's capture button and notes sit below them, narrower than the sample.
2. **1a to 1c, 3a, 4a, 4b.** S15 draws these in Research. Here they are on the card, in the
   card's light colours, with S15's words. There is no "Use a picture you supplied" (no such
   control in Authoring) and no step name while capturing (the host doesn't report one).
3. **Refresh capture** is in the card's details, because a page added here isn't in Research.
4. **Compare** shows the whole page only. The app can't tell which part changed, so the
   "Reader comment" and "Advertisement" tabs and their sentences are left out, and it names
   no other placements or builds.
5. **Title.** A page added here has no title or P-number, so the card says "Saved web page"
   with its address below.
6. **"Cues and framing"** is left out. The Producer replaced it on 2026-12-22 with the shared
   editor's button.
7. **3d Cued placement** can't happen: a page added here has no cues, and choosing a newer
   Research revision isn't in this change.
8. **5a and 5b** are still images, not pages.
