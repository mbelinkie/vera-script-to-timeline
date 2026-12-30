# Help inside VERA, mockup r1

**How Help works: approved by the Producer on December 23, 2026** ([#2008](https://github.com/mbelinkie/vera-script-to-timeline/issues/2008)), with all four recommendations below.

**The help text in it: not approved.** It is sample text. Don't copy it into VERA. For one, the quick start's last step, "Use it", teaches copying an excerpt and citation, which is a rare need. The Producer approves the topic outline and then the final text separately, before launch.

Nothing in either app was changed.

Open [vera-help-r1.html](vera-help-r1.html) in a browser. It works offline. The pale bar at the top isn’t part of VERA: it jumps to any screen, changes the size, and compares the choices below. Every project, person and quote is made up.

## What each part does

| Part | What it does |
| --- | --- |
| **? button** | Sits left of the bug button, on Projects and in both Research and Authoring. Opens and closes Help. ([picture](pictures/help-button-1280.webp)) |
| **Help panel** | Opens on the right. The work gets narrower, so nothing is covered. Stays open while you work. ([Research](pictures/log-clip-1280.webp), [Authoring with the Library open at 1024](pictures/help-both-1024.webp)) |
| **Help for this screen** | The list starts with pages about the screen you’re on. If you’re reading a page and move to another screen, the page stays and a small button offers the new screen’s help. ([Library](pictures/help-library-1280.webp), [Project settings](pictures/invite-1280.webp)) |
| **Search** | Finds pages and single handy features as you type. If nothing matches, it says so and offers to clear. ([results](pictures/search-1280.webp), [nothing found](pictures/search-none-1280.webp)) |
| **Quick starts** | One real job each: [log your first clip](pictures/quick-start-1280.webp) and [write your first scene](pictures/first-scene-1280.webp). |
| **Handy features** | One sentence and one small picture each, then the shortcuts. Shows ⌘ on a Mac and Ctrl elsewhere. ([Research](pictures/handy-1280.webp), [Authoring](pictures/handy-authoring-1280.webp)) |
| **Empty screens** | One line, one button and one help link. Today an empty Research project says “No sources match this view.” ([Sources](pictures/empty-sources-1280.webp), [Library](pictures/empty-library-1280.webp), [script](pictures/empty-script-1280.webp)) |
| **Web address** | The same pages on their own, for reading or sending. **Copy link** and **Open in its own tab** are at the end of each page. ([picture](pictures/web-1280.webp)) |

Keyboard: opening Help puts you in its search box. `Esc` clears a search first, then closes Help and returns you to the **?** button.

Someone who can only open Research sees no Authoring help, in the panel or in search. Try it with **Person can open** in the top bar.

## What the Producer decided

All four as recommended, December 23, 2026.

1. **Should Help sit beside the work, or on top of it?**
   Recommended: beside. On top keeps the work full width, but hides the video, the clip buttons or the Library, often the very thing you need help with. ([on top, at 1024](pictures/over-the-work-1024.webp))
2. **Who can open the web address?**
   Recommended: anyone with the link, kept out of search engines. Help has nothing from anyone’s project. Asking people to sign in first means they can’t read it before they have an account, when sign-in fails, or when VERA is down.
3. **When should Authoring’s help appear?**
   Recommended: Research’s help now, Authoring’s when the rebuilt editor takes over. The two editors have different buttons, so writing it now means writing it twice. The cost of waiting is that anyone using Authoring before then has no help.
4. **Should the pictures be small drawings or real screenshots?**
   Recommended: drawings, as shown. They fit the narrow panel and only need changing when that one feature changes. Screenshots look more exact, but go out of date with any change to the screen.

## What building it would take

- The help pages as text files, kept in one place and used by both the panel and the web pages.
- The **?** button and panel in the shared header, and the screens making room for the panel. This is the biggest piece, because every screen has to work about 340 px narrower (320 at 1024).
- A short list of which pages go with which screen.
- Search inside the browser. It needs no server or paid service.
- A place for the web pages away from the Mac that runs VERA, so they open when VERA is down.
- New text for the empty screens.
- The rule from #2008: a ticket that changes what people see also updates its help page.

## Where the help text comes from

[The feature list](../../../help/feature-list.md) at `475acdc6`. Nothing it calls missing, broken or read only in the code is described.

These lines rest on automated checks, not on someone trying them. Try them by hand before publishing: closest matches first, **Restore** a checkpoint, and **Discard all**. Fetching a real video’s words and reading a real web page also weren’t tried.

**Export prompter…** works today, but the approved header has no place for it, so help leaves it out. The Chrome extension and the Mac app are left out too.

## Simplified in this mockup

- The header is the approved shell r3 ([#1395](../../issue-1395/README.md)), which is #1104 plus the bug button. **?** is the only addition.
- **Research | Authoring** switches here so both can be reviewed. In VERA it isn’t connected yet.
- **View settings** and **Build** are off, as they are today.
- Project settings shows Members only. Bulk add skips the check of the list. The video is a drawing with a moving clock.

## Checked

In Chromium at 1280 × 800 and 1024 × 768: every button was clicked in all 22 screens, and the main jobs were done by mouse and by keyboard. There were no errors and no network requests. Not checked with a screen reader, or in Safari or Firefox.

SHA-256 of `vera-help-r1.html`: `1a4c1acd06f34f29652749fee32d3372eb55198a710f384bd6537ca5f420d93d`
