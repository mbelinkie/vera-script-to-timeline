# Released, and YouTube comments: mockup r6

For [#2000](https://github.com/mbelinkie/vera-script-to-timeline/issues/2000). **Not approved yet.** Nothing in VERA was changed.

r6 answers the Producer's notes on r5, December 25, 2026. Every rule in [r5](../r5/rules.md), and in the rounds before it as later ones left them, still stands except where this page replaces it.

**Decided** = the Producer decided it. **Suggested** = Claude's, for approval.

| Rule | Whose |
| --- | --- |
| The RELEASED! animation is Theater lights. The other two are gone. ([picture](pictures/window-1280.png)) | Decided |
| If a video got several comments in the past hour, the card shows the most recent and says how many more there were, such as "+8 more". | Decided |
| The number counts only that video's comments from the past hour, not other videos'. | Suggested |
| With no others, nothing is added. Above 99 it says "99+ more". | Suggested |
| Clicking it opens the video on YouTube, like the rest of the card. | Suggested |

## Three treatments

1. **Tag:** a small tag beside "New YouTube comment". The card stays the same height. ([picture](pictures/a-8-more.png), [long comment](pictures/a-long.png))
2. **Strip with faces:** a strip along the bottom, with up to three faces of others who commented, and "+8 more in the past hour". **Recommended.** ([picture](pictures/b-8-more.png), [long comment](pictures/b-long.png))
3. **Stack of cards:** more cards peek out from underneath, with the same words. ([picture](pictures/c-8-more.png), [long comment](pictures/c-long.png))

## For the build

The hourly check already reads up to 100 of a video's latest comments for 1 unit, so counting them costs nothing extra. If all 100 are under an hour old, the count is "99+".

## Still to decide

Which treatment. The other suggestions in r2 to r5 (who can mark a project released, the timings, Archive and Delete only on the projects list) got no objection, and are settled when the mockup is approved.

## Checked

In Chromium, with real mouse and keyboard input: 236 checks, all passing, with no errors and no network requests. They include all 57 states at 1280 × 800 and 1024 × 768. Not checked with a screen reader, or in Safari or Firefox.

SHA-256 of `vera-released-r6.html`: `f99fe7919bea30789b505cf0d16ff0a8b98fa3694bc89e99679c81a18da57210`
