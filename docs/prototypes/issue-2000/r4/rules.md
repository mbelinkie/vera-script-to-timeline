# Released, and YouTube comments: mockup r4

For [#2000](https://github.com/mbelinkie/vera-script-to-timeline/issues/2000). **Not approved yet.** Nothing in VERA was changed.

r4 changes which comments appear, from the Producer's note of December 25, 2026. Every rule in [r3](../r3/rules.md), and in [r2](../r2/rules.md) as r3 left it, still stands except where this page replaces it.

**Decided** = the Producer decided it. **Suggested** = Claude's, for approval.

## Which comments appear

| Rule | Whose |
| --- | --- |
| Only a comment posted in the past hour can appear. ([picture](pictures/homecard-1280.png)) | Decided |
| It must be on a video this person was involved with. | Decided |
| "Involved with" means being a member of that video's project, in any role. | Suggested |
| If there is no such comment, nothing appears and nothing says so. | Decided |
| VERA checks once an hour. | Decided |
| If several arrived in that hour, the newest one appears and the others are not shown later. | Suggested |
| A comment that waits for someone to stop typing or playing is dropped once it is more than an hour old. | Suggested |
| The same comment never appears twice for one person. | Suggested |
| The card says "New YouTube comment". The first-time note and Your settings say only new comments appear. ([note](pictures/panel-1280.png), [settings](pictures/on-1280.png)) | Suggested wording |

## For the build

From YouTube's documentation, read December 25, 2026:

- Reading a page of a video's comments (`commentThreads.list`) costs 1 unit. The default allowance is 10,000 units a day for the whole app, apart from searches and uploads, which have their own limits.
- One check an hour is 24 units a day per video, so the default allowance covers about 400 released videos. Check each video once for everyone, not once per person. More can be requested from YouTube.
- Comments on public videos need only an API key. No one has to sign in to YouTube.
- The comment list has no date filter, so VERA reads the latest page and keeps what is under an hour old. No way to be notified of new comments was found in those pages.
- Searching for a video (`search.list`) has its own default limit of 100 a day.
- **Still to check:** how replies are returned, what comes back when comments are turned off, and the display and storage rules in YouTube's developer policies. That last page was only partly read.

## In the mockup

Each sample comment is now about the video named on its card, and is under an hour old. In r2 and r3 a comment about a lighthouse could appear on the River Flood video. "1 hour later, nothing new" shows an hour when nothing appears.

## Still to decide

1. Which RELEASED! animation? Recommended: 2 Clapperboard.
2. Who can mark a project released? Recommended: Producers of that project, including its owner.
3. Timings? Recommended: a card fades after 12 seconds, and typing counts as finished after 30 seconds without a key.
4. If several comments arrive in one hour, show only the newest? Recommended: yes.

## Checked

In Chromium, with real mouse and keyboard input: 166 checks, all passing, with no errors and no network requests. They include all 43 states at 1280 × 800 and 1024 × 768. Not checked with a screen reader, in Safari or Firefox, or against real YouTube.

SHA-256 of `vera-released-r4.html`: `176800e62b1c26ef21036fff5f699308a6cea2e1c8107cf157b70204c2c2c39c`
