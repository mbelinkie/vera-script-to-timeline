# Released, and YouTube comments: mockup r1

For [#2000](https://github.com/mbelinkie/vera-script-to-timeline/issues/2000). **Not approved yet.** This is a design to try. Nothing in VERA was changed, and it connects to nothing.

Open [vera-released-r1.html](vera-released-r1.html) in a browser, on a computer. It works offline. The pale bar at the top isn’t part of VERA: it jumps to any state, switches the RELEASED! animation, and makes a comment come due. Every project, person, channel, video and comment is made up.

**Decided** = the Producer decided it (December 22 or 23, 2026; the later answer wins). **Suggested** = mine, for approval.

## Marking a project released

| Rule | Whose |
| --- | --- |
| “Mark as released” is in the project menu. It doesn’t glow. ([picture](pictures/menu-1280.webp)) | Decided |
| The project menu opens from the project’s name in the header, in Research and in Authoring. See the first question below. | Suggested |
| Owners and Producers can mark a project released, change the video and undo. Everyone else sees that it’s released, without those actions. ([Editor](pictures/editor-1280.webp)) | Suggested |
| It opens a window with a YouTube search bar. Using it is optional. ([picture](pictures/window-1280.webp)) | Decided |
| Below the search are two buttons: RELEASED!, animated, and Cancel. | Decided |
| The search starts when you press Enter or Search, not as you type. Pasting a YouTube link works too, for videos that search can’t find. Any other link is refused with a clear message, and you can still release. ([results](pictures/results-1280.webp), [refused link](pictures/link-1280.webp)) | Suggested |
| If nothing is found, or YouTube can’t be reached, you can still release and add the video later. ([nothing found](pictures/none-1280.webp), [can’t reach it](pictures/down-1280.webp)) | Suggested |
| The window shows the release date before you press RELEASED!. ([picture](pictures/chosen-1280.webp)) | Suggested |
| Releasing publishes nothing, and never locks or changes the project. | From the ticket |

## The RELEASED! button

That it’s animated is **decided**. The three versions are **suggested**; pick one.

| | Waiting | When pressed | Calm version |
| --- | --- | --- | --- |
| **1 Theater lights** | Small bulbs chase around the edge ([picture](pictures/released-button-1-lights-1280.webp)) | All the bulbs come on together, twice | All bulbs lit, nothing moves ([picture](pictures/released-button-1-lights-calm-1280.webp)) |
| **2 Clapperboard** | The striped arm lifts and closes ([picture](pictures/released-button-2-clapper-1280.webp)) | The arm swings up and snaps shut | A closed clapperboard ([picture](pictures/released-button-2-clapper-calm-1280.webp)) |
| **3 Jumping letters** | The letters hop one after another ([picture](pictures/released-button-3-letters-1280.webp)) | The letters jump and confetti flies ([picture](pictures/released-button-3-letters-pressed-1280.webp)) | Still letters with a little printed confetti ([picture](pictures/released-button-3-letters-calm-1280.webp)) |

- People whose computer is set to reduce motion get the calm version. Pressing it shows a check mark, and nothing moves. (From the ticket.)
- The movement rests after about five seconds and starts again when you point at the button. (Suggested.)
- It plays once for each release, not on every visit. (From the ticket.)

## Afterward

| Rule | Whose |
| --- | --- |
| Released projects say Released in the project menu, with the date from the YouTube video. This covers the open project and the others in the list. ([picture](pictures/released-1280.webp)) | Decided |
| With no video, the date is the day it was marked released. ([picture](pictures/releasedtoday-1280.webp)) | Suggested |
| **Change video…** in the project menu swaps or removes the video. The date follows. If the video is removed, the date goes back to the day it was marked released. ([change](pictures/change-1280.webp), [another chosen](pictures/swap-1280.webp), [removed](pictures/removed-1280.webp)) | Suggested |
| Without a video, the menu says **Add YouTube video…** instead. ([picture](pictures/add-1280.webp)) | Suggested |
| **Undo release** is in the project menu. It acts at once, and a message offers **Put it back** for six seconds. The message right after releasing also has **Undo**. ([picture](pictures/undone-1280.webp)) | Suggested |

## The comment card

| Rule | Whose |
| --- | --- |
| It shows the comment, who wrote it and which video it’s on. ([picture](pictures/card-short-1280.webp)) | From the ticket |
| Clicking it opens the YouTube page in a new tab. The mockup says so instead of leaving. | Decided |
| An X closes it at once. So does Esc. | X decided, Esc suggested |
| Comments are on by default. | Decided |
| Once an hour at most for each person, however many tabs or projects are open. | Decided; tabs from the ticket |
| No AI judges whether a comment is kind. | Decided |
| It never appears while someone is typing or playing something. It waits, and then only one comes. | From the ticket; waiting is suggested |
| It also waits while a window or menu is open. | Suggested |
| “Typing” ends 30 seconds after the last key. The mockup uses 5 so you don’t have to sit and wait. | Suggested |
| It fades after 12 seconds. It stays while you point at it or reach it with the keyboard. It never takes the cursor away from what you’re doing. | Fading from the ticket; the rest suggested |
| It sits in the bottom right corner, above the footer. | Corner from the ticket; which one is suggested |
| Everyone who was a member of the project sees its comments. Nobody else does. | Suggested |
| Comments can come from any released video you worked on, whichever project is open. | Suggested |
| Long comments stop after six lines, with “Read the rest on YouTube”. ([picture](pictures/card-long-1280.webp)) | Suggested |
| Other languages appear as written, not translated. Right-to-left languages read right to left. ([Portuguese](pictures/card-pt-1280.webp), [Arabic](pictures/card-ar-1280.webp)) | Suggested |
| Emoji show as they are. With no profile picture, you see the first letter of the name. ([emoji](pictures/card-emoji-1280.webp), [no picture](pictures/card-nopic-1280.webp)) | Suggested |
| If comments are off for the video, or it’s private or removed, or YouTube can’t be reached, nothing appears and nobody sees an error. | From the ticket |
| A comment is shown as plain text and never treated as an instruction. VERA never posts, replies or likes. | From the ticket |

Nothing appears in these three pictures on purpose. The pale bar says why: [typing](pictures/held-typing-1280.webp), [a clip playing](pictures/held-clip-1280.webp), [too soon](pictures/held-too-soon-1280.webp).

## Turning comments off

| Rule | Whose |
| --- | --- |
| The first card is followed by a panel that pops up the same way and says how to turn comments off. ([picture](pictures/panel-1280.webp)) | Decided (“perhaps”) |
| Each person sees that panel once, about a second after the first card goes. It stays until closed. | Suggested |
| Each person has their own switch, in Your settings, in the menu under their name. ([menu](pictures/account-1280.webp)) | Decided |
| It has its own line there, **YouTube comments**, between Reading and This computer. ([on](pictures/on-1280.webp), [off](pictures/off-1280.webp)) | Suggested |

Left out to keep the first version small: leaving out one video at a time, and “Don’t show this one”. Both were ideas in the ticket. (Suggested.)

## What the Producer needs to decide

1. **May the project’s name open a menu again?** The approved header ([#1395](../../issue-1395/README.md)) made the name plain text and dropped the project menu on December 7. “Mark as released” needs that menu. Recommended: yes, for these actions and for switching projects.
2. **Which RELEASED! animation?** Recommended: **2 Clapperboard**. It’s about making videos, and it’s quick. Number 3 is the one with confetti.
3. **Who can mark a project released?** Recommended: owners and Producers.
4. **Who sees the comments?** Recommended: everyone who was a member of the project.
5. **Are the timings right?** Recommended: the card fades after 12 seconds, and typing counts as finished after 30 seconds without a key.

## Before building

What the design promises, and what is known today:

| Promise | Known | Still to prove |
| --- | --- | --- |
| Search YouTube from VERA | Google lists a normal allowance of 100 searches a day for the whole app ([quota page](https://developers.google.com/youtube/v3/determine_quota_cost)), read through a search summary, not tested. That’s why the search waits for Enter. | A real search with VERA’s own key |
| Date, title and picture of the video | Expected from YouTube’s video details; not tested | The same test |
| Read comments | Listed at 1 unit a call, from 10,000 units a day; not tested | Reading comments on a real released video, including one with comments turned off |
| Keep and show comments | Not checked | YouTube’s rules on how long comments may be kept, shortening them, and showing YouTube’s name or logo |
| Research and Authoring agree on Released | Not checked | Which one keeps the status and the link |

## Simplified in this mockup

- The script page is a short stand-in for the approved one. Buttons that aren’t part of this design say so when clicked.
- Any words in the search bring up the same four made-up videos.
- The clock only moves when you press a button in the pale bar.
- Your settings shows the new line. The other lines stay as approved in [#1106](../../issue-1106/README.md).
- The names of the other projects in the menu don’t open anything.

## Checked

In Chromium, at 1280 × 800 and 1024 × 768: 72 checks with real mouse and keyboard input, all passing, no errors and no network requests. Every picture was looked at for overlap and cut-off words. Not checked with a screen reader, or in Safari or Firefox.

[All pictures](pictures) come in both sizes; the name ends in 1280 or 1024. The three “nothing appears” pictures include the pale bar, so they’re taller.

SHA-256 of `vera-released-r1.html`: `c0e1fe38f16ea36d53dc80d206e9e0293090b3d59105e843826eca5271300423`
