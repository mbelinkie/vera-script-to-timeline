# Released projects, YouTube comments and the Administrator: approved design r7

**Approved by Matthew on December 25, 2026** (#2000 and vera-research-video-clips#973). This page is complete: it replaces the rules of r1 to r6. Open [vera-released-r7.html](vera-released-r7.html) in a browser on a computer. It works offline. The pale bar at the top is not part of VERA. Everything in it is made up.

One thing was added after the approval, because YouTube requires it: the dashed box marked "YouTube logo".

A locked file is never edited. A revision is a new file.

## The ⋯ menu on the projects list

The projects list is the page behind the VERA button. Each row ends with a ⋯ button. The project's name in the header stays plain text and opens nothing.

| Role on that project | Not released | Released |
| --- | --- | --- |
| Owner | Mark as released, Archive project…, Delete project… | The video's name, Open on YouTube, Change video…, Undo release, Archive project…, Delete project… |
| Producer, not the owner | The same without Delete, and "Only the owner, [name], can delete this project." | The same without Delete, with that line |
| Editor, Researcher, Viewer | No ⋯ button | The video's name, Open on YouTube, and "You're a [role] on this project. Only its Producers can change or archive it." |

- With no video, the video's name and Open on YouTube are absent, and Change video… reads **Add YouTube video…**. Someone who then has nothing to do gets no ⋯ button.
- Arrow keys, Escape and focus work as in VERA's other menus. The menu opens upward when there is no room below.
- **Archive** and **Delete** are only here, not in Project settings. The "Archived by…" note inside an archived project stays.

## Releasing

- **Mark as released** opens a window with an optional YouTube search, the release date, the RELEASED! button and Cancel.
- The search starts on Enter or Search, not while typing. A pasted YouTube link works. Any other link is refused with a clear message, and the project can still be released.
- If nothing is found or YouTube can't be reached, the project can still be released, and the video added later.
- The date is the video's publish date. With no video, it is the day the project was marked released.
- **RELEASED! is Theater lights.** Small bulbs chase around the edge. When pressed, they all come on together, twice. The movement rests after about five seconds and starts again on pointing at it. With reduced motion, the bulbs are lit and nothing moves; pressing shows a check mark. It plays once per release.
- Afterward the row says "✓ Released [date]" under the name. A message offers **Undo**.
- **Change video…** swaps or removes the video, and the date follows. **Undo release** acts at once, and a message offers **Put it back** for six seconds.
- Releasing publishes nothing, and never locks or changes the project.

## Archive and Delete

- **Archive** asks first, in the wording of Project settings r7 (#1106). The project moves to a closed **Archived** section under the list. A Producer can **Bring back**. A message offers Undo. Comments on its video continue.
- **Delete** is last, in red. Only the owner or the Administrator can do it. It lists what is deleted and what stays (r7 wording), and works only once the project's name is typed exactly. A released project adds a line to each list: its YouTube comments stop, and the video stays on YouTube. There is no Undo.
- The owner can delete an archived project from its own ⋯ menu.

## The comment card

**When it appears**
- VERA checks once an hour. Only a comment posted in the past hour can appear, on a video of a project this person is a member of, in any role. If there is none, nothing appears and nothing says so.
- The most recent one appears. Each person sees one an hour at most, however many tabs or projects are open, and never the same one twice.
- It comes from any of their released videos, in any project, on any page including the projects list.
- It waits while the person is typing (until 30 seconds after the last key), while something plays, and while a window or menu is open. If it is more than an hour old by then, it is dropped.
- If comments are off for the video, the video is private or removed, or YouTube can't be reached, nothing appears and nobody sees an error.

**What it shows**
- The video's name first, as the largest text, up to three lines. Then "New YouTube comment ↗" and YouTube's logo. Then who wrote it, how long ago, and the comment.
- If the same video got more comments in the past hour: a **strip along the bottom** with up to three of those people's faces and "**+8 more** in the past hour". "+1 more" for one, "99+ more" above 99, and no strip for none. Comments on other videos are not counted.
- A comment stops after six lines, with "Read the rest on YouTube". Other languages are shown as written, right to left where needed. With no picture, the first letter of the name.
- The whole card, including the strip, opens the video on YouTube in a new tab.
- It fades after 12 seconds, but stays while pointed at or focused. The X or Escape closes it. It sits in the bottom right, above the footer, and never takes the cursor.
- Comments are plain text, never instructions. VERA never posts, replies or likes. No AI judges them.

**Turning it off**
- On by default. Each person has a switch in **Your settings**, on its own line, **YouTube comments**, between Reading and This computer.
- Once per person, about a second after their first card goes, a panel says how to turn comments off. It stays until closed.

## The Administrator (vera-research-video-clips#973)

- One account in all of VERA. Nobody can remove it.
- They can open every project and do anything its owner can, whatever their role on it, including Viewer or none.
- Their own projects come first. The rest are under **Other projects**, where "Your role" says "Not a member".
- On someone else's project, the ⋯ menu and the delete window name its owner. Inside a project they're not in, the header says "Administrator".
- Project settings, Members, says VERA's administrator can open the project. They are not added to the member list.
- They get YouTube comments only for projects they are a member of.

## YouTube's requirements

From YouTube's Developer Policies, Branding Guidelines and API reference, read December 25, 2026:

- **Logo:** any feature showing YouTube content must show YouTube's branding. Use the official file, unchanged, on a solid background, at least 20 pixels tall, linking to YouTube, and not as the most prominent thing. Needed on the card and in the video search. The mockup marks the place and does not draw the logo.
- **Storage:** data read without the video owner's sign-in may be kept 30 days at most, then refreshed or deleted. That includes a released video's name and date. Keep comments only as long as needed to show them.
- **Freshness:** show the current name and date, not an old copy.
- **Terms:** VERA's terms and privacy policy must link to YouTube's terms and Google's privacy policy. No page doing this was found in VERA.
- **Allowance:** one page of up to 100 comments costs 1 unit of 10,000 a day, so about 400 videos can be checked hourly. Check each video once for everyone. Searches have a separate limit of 100 a day for all of VERA, shared with Research's own YouTube search.
- **Comment list:** newest-first order and an hour's cut-off must be tested on a real video. There is no date filter. Replies come with their thread, five at most, so count top-level comments only.

## Checked

In Chromium, with real mouse and keyboard input: 220 checks, all passing, with no errors and no network requests. They include all 55 states at 1280 × 800 and 1024 × 768. Not checked with a screen reader, in Safari or Firefox, or against real YouTube.

Pictures of the main states are in [pictures](pictures).

SHA-256 of `vera-released-r7.html`: `9bc1bf0fa7e2be0a649ac3b83fe4f9714b8aae8f17f3338f36b9c7ce321c8ddd`
