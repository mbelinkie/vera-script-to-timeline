# Released, and YouTube comments: mockup r2

For [#2000](https://github.com/mbelinkie/vera-script-to-timeline/issues/2000). **Not approved yet.** Nothing in VERA was changed.

r2 answers the Producer's two notes from December 25, 2026. It replaces the r1 rules listed here. Every other rule in [r1](../r1/rules.md) still stands.

**Decided** = the Producer decided it. **Suggested** = Claude's, for approval.

## Where a project is released or archived

| Rule | Whose |
| --- | --- |
| It happens on the projects list, the page behind the VERA button. ([picture](pictures/start-1280.png)) | Decided |
| The project's name in the header is plain text and opens nothing, as in the approved header (#1395). r1's project-name menu is gone, and so is r1's first question. ([picture](pictures/inside-1280.png)) | Follows from the above |
| Each row ends with a ⋯ button. Its menu has **Mark as released** and **Archive project…** ([picture](pictures/menu-1280.png)) | Suggested |
| A released project says "Released" with its date under its name. Its menu has Open on YouTube, Change video… and Undo release. ([picture](pictures/released-1280.png)) | Released label decided; the rest suggested |
| Producers of a project get the whole menu. Everyone else gets only Open on YouTube, and no ⋯ button when there is no video. ([Editor](pictures/editor-1280.png)) | Suggested |
| Archiving asks first, in the wording approved in Project settings r7 (#1106). ([picture](pictures/archive-1280.png)) | Suggested |
| Archived projects leave the list and sit under it in a closed **Archived** section. A Producer can bring one back. ([picture](pictures/archived-1280.png)) | Suggested |
| Archive moves out of Project settings, so there is one place to do it. The "Archived by…" note inside an archived project stays. | Suggested; changes r7 |
| Archiving does not stop comments on a released video. | Suggested |

## The comment card

| Rule | Whose |
| --- | --- |
| The video's name is at the top and is the largest text on the card. ([picture](pictures/card-short-1280.png)) | Decided |
| A long name wraps to three lines, then is cut with "…". ([long name](pictures/card-buses-1280.png)) | Suggested |
| Below it: "YouTube comment", then who wrote it and when, then the comment. | Suggested |
| Cards can also appear on the projects list. ([picture](pictures/homecard-1280.png)) | Suggested |

## Still to decide

1. Which RELEASED! animation? Recommended: 2 Clapperboard.
2. Who can mark a project released? Recommended: Producers of that project, including its owner.
3. Who sees the comments? Recommended: everyone who was a member of the project.
4. Timings? Recommended: a card fades after 12 seconds, and typing counts as finished after 30 seconds without a key.

## Checked

In Chromium, with real mouse and keyboard input: 119 checks, all passing, with no errors and no network requests. They include all 36 states at 1280 × 800 and 1024 × 768. Not checked with a screen reader, or in Safari or Firefox.

SHA-256 of `vera-released-r2.html`: `92e35a13f19fce086dc64a7253c1fe8f5175e02c03613b354ab86d7088e449a3`
