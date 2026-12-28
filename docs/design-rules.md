# VERA design rules

One set of rules for both apps, Authoring and Research. Every fresh-eyes pass ([#1933](https://github.com/mbelinkie/vera-script-to-timeline/issues/1933)) works from this page. It takes about ten minutes to read.

- **[Side by side](design-rules/side-by-side.md)**: the same things in both running apps, and where they don’t match yet.
- **[Every value sorted](design-rules/comparison.md)**: each color, size and corner in use, and what to do with it.

**Settled** means it is in the set Matthew approved ([#21](https://github.com/mbelinkie/vera-script-to-timeline/issues/21#issuecomment-5519228299), [#32](https://github.com/mbelinkie/vera-script-to-timeline/issues/32#issuecomment-5544374807)), or he decided it since. **Current practice** means it is what most screens do, and can change through [#1933](https://github.com/mbelinkie/vera-script-to-timeline/issues/1933). Found a problem? Use the table in #1933: fix the screen, add an exception below, or propose a rule change there.

Numbers like 74, R5-5 or S17 are entries in the design decision logs. [S03][s03] has 1 to 193. The [full log][log] and the [shell][shell] log are inside the ZIP files those links describe.

The approved values are in [the shared style file](prototypes/issue-140/issue32-shared-system-v1.0.0.css). Use its names (`--gold`), not copied values. Each pull request’s **Zodex DF draft guard** job lists new colors, text sizes and corners that aren’t in these files. The list is for the reviewer and never blocks a merge.

## Color

**1. Gold means “this one” or “do this”.** The main button, the chosen item, keyboard focus, and where something will land when you drag it. One filled gold button for each panel or dialog. Not for decoration, and not for a sorted column heading.
<br><img src="design-rules/pictures/a-gold.webp" width="210" alt="Gold Add note button beside a plain Add section button">
<br>*Why:* if gold is everywhere, it stops pointing at anything. **Settled** ([4a][shell], [R5-2, R5-5][log]). Research also uses gold for new comments and for passages you logged yourself (R18-8, R11-5).

**2. Each other color has one job.**

| Color | Job | |
| --- | --- | --- |
| Green | Saved or done, and other people’s contributions | Settled ([74][s03]) |
| Red | Something is missing, broken or about to be removed | Settled (S17, [log][log]) |
| Amber | Be careful: estimated, incomplete or not checked | Settled (S17, [log][log]) |
| Blue, teal | Footage, still images | Settled ([R8-1][log]) |
| Cream, purple | On Camera, S03 r36’s Graphic cards | Current practice |
| Violet, berry | Audio; graphics anchored to words, lower thirds included | Settled (S17, [log][log]) |

<img src="design-rules/pictures/a-cards.webp" width="320" alt="Cream On Camera card and blue Footage card">

*Why:* a writer can tell what a card is before reading it. In comments, yellow is a comment, indigo a citation and green a production note ([#1278](prototypes/issue-1278/README.md)).

**3. Color is never the only sign.** Add a word, a shape or a different line.
<br><img src="design-rules/pictures/r-marks.webp" width="420" alt="Article with dotted underlines on teammates’ passages and bold keywords">
<br>*Why:* some people can’t tell the colors apart. Here teammates’ passages are dotted and yours are solid. **Settled** ([#1278](prototypes/issue-1278/README.md), R11-5).

**4. The frame is dark and the page is light.** The header, and anything opened from it, is dark: menus, Project settings, New project. The script page, its sidebars and Research’s reading pages are light. A menu opened from a light page is light.
<br><img src="design-rules/pictures/r-settings.webp" width="420" alt="Dark Project settings in Research">
<br>*Why:* it separates the work from the tools around it. Dark header panels are **settled** ([5b][shell]). Light menus on the light page are **current practice**: most are light, but the row ⋯ menu and the selection toolbar are dark.

**5. Text must be easy to read on its background.** On light surfaces use the light-page colors, with `#6d5316` for gold text. Use `--text-faint` and `--text-dim` only for things nobody needs to read, such as a separator.
<br><img src="design-rules/pictures/a-libcard.webp" width="330" alt="Library card with black, dark gray and gray text">
<br>*Why:* `--gold` on white has a contrast of only 2.6 to 1, and `--text-dim` on dark 3 to 1. Normal text needs 4.5. **Current practice.**

## Text, space and shape

**6. Use the approved text sizes. Don’t round them.**

| Use | Size |
| --- | --- |
| Page title, section title | 23, 21 px |
| Project title in the header | 16 px |
| Panel title | 14 or 15 px |
| Script and transcript text | 14.5 px |
| Rows and body text | 13.5 px |
| Buttons and fields | 13, 12.5 or 12 px |
| Notes under something | 11.5 or 11 px |
| Small capital labels, tags | 10.5 or 10 px |
| Smallest caption | 9.5 px |
| Inside a numbered dot | 9 px |

<img src="design-rules/pictures/r-filters.webp" width="560" alt="Research filters: one row at 12 px, the row below at 16 px">

*Why:* sizes like 11.5 are deliberate. A 16 px label or menu is nearly always the browser’s default showing through, like Topic, Export status and Logger here. **Settled**, except 16 px (from the approved [shell][shell]) and 9 px, which are **current practice**.

**7. Inter for everything, a fixed-width font for times and lengths.** Research shows quotes from articles and books in a serif font.
<br><img src="design-rules/pictures/r-row.webp" width="480" alt="Serif quote row above an Inter clip row in Research">
<br>*Why:* times line up and don’t jump as they change. Serif shows the words belong to someone else. The two fonts are **settled** (#21); serif is **current practice**.

**8. Space things in the approved steps:** 2, 3, 4, 5, 6, 7, 8, 10, 12, 14, 16, 17 and 24 px. Side margins and the gaps between columns or header items may also be 9, 11, 13 or 15 px; most of these come in pairs, the larger at 1280 px wide and the smaller at 1024. Keep related things closer together than unrelated ones.
<br><img src="design-rules/pictures/a-rowmenu.webp" width="300" alt="Row menu with small gaps inside an item and larger gaps between items">
<br>*Why:* even gaps show what belongs together. The steps are **settled** (#21).

**9. The corner shows what kind of thing it is.** Tag, chip or segment 5 px. Button or field 6. Grouped fields 7. Card, menu or panel 8. Window or large dialog 10. Pill 999. Thumbnail 3. Text mark 2.
<br><img src="design-rules/pictures/r-createfail.webp" width="380" alt="New project dialog with fields and buttons">
<br>*Why:* a thing inside another has the smaller corner, so they fit. Shadows also come from the approved four: window, dialog, menu and field glow. **Settled** (#21).

**10. Control heights:** main button 34 px, toolbar 32, header 30, inline 28 or 26, smallest 24. Everything you can click is at least 24 × 24 px, even if it looks smaller.
<br><img src="design-rules/pictures/a-buttons.webp" width="445" alt="Row of equal-height header buttons">
<br>*Why:* controls in one row line up and are easy to hit. **Settled** (#21; 30 px in [shell r3][shell]; 24 × 24 was decided for the recording marker in [#1531](https://github.com/mbelinkie/vera-script-to-timeline/issues/1531#issuecomment-7939761832), and is **current practice** elsewhere). The shared style file also has a 42 px height (`--control-h-42`).

## Chosen and focused

**11. The chosen item in a list has a full gold outline.** Never a gold edge on one side.
<br><img src="design-rules/pictures/a-cardsel.webp" width="325" alt="Chosen comment with a full gold outline">
<br>*Why:* a one-sided edge looks like a kind marker, which is what the blue and teal edges on visual cards are. **Settled** ([#1531](https://github.com/mbelinkie/vera-script-to-timeline/issues/1531#issuecomment-7939761832), 2026-12-22).

**12. The chosen tab or switch is filled.** On dark: gold tint, gold text and a gold line below. On light: dark fill, white text.
<br><img src="design-rules/pictures/a-tabs.webp" width="245" alt="Comments tab chosen, on dark"> <img src="design-rules/pictures/a-seg.webp" width="175" alt="All chosen, on light">
<br>*Why:* joined buttons share edges, so an outline around one would look broken. Dark is **settled** ([4a][shell]). Light is **current practice**. The Research | Authoring switch is the exception: it has its own two colors ([rule 30](#logo)).

**13. Keyboard focus is a 2 px gold outline**, 2 px away from the control, or 1 px for a field. On a gold button the outline is dark. Whatever hover shows, focus shows too. Home’s project rows get the gold outline on hover as well ([shell][shell]).
<br><img src="design-rules/pictures/r-focus.webp" width="560" alt="Project row with a gold focus outline">
<br>*Why:* someone using the keyboard must always see where they are. **Settled** (#21). The dark outline on gold is **current practice**.

**14. Selected words on a white page are light blue** (`#b9d3f5`), and the words stay dark.
<br><img src="design-rules/pictures/r-selection.webp" width="520" alt="First word of a Research transcript selected in light blue">
<br>*Why:* yellow and gold already mean comments and logged passages. **Settled** ([R11-3][log]).

## Buttons, menus and tips

**15. A button says what it does, in one to three words.** Add “…” when it will ask something first. A button that removes something for good has a red edge.
<br><img src="design-rules/pictures/r-buttons.webp" width="440" alt="Try reading it again, Open original, Type a quote instead">
<br>*Why:* people read buttons before they read text. The red edge is **settled** ([shell][shell]). The rest is **current practice**.

**16. Menus list actions, not explanations.** Hide actions that don’t apply. Add a second line only when the result would surprise someone. The menu on a visual never has one.
<br><img src="design-rules/pictures/a-vismenu.webp" width="350" alt="Visual menu: Change type, Comment, Delete">
<br>*Why:* a short menu is quicker to scan. **Settled** for visuals and selected words ([120, 123][s03]). **Current practice** elsewhere.

**17. If something isn’t built yet, show it disabled, with “Not available yet”.** If a person’s role doesn’t allow it, leave it out. Project settings is different: everyone sees all of it, with “Only a Producer can change project settings.” Something planned for later there is a row with a gray “Later” chip and disabled controls ([#1106](prototypes/issue-1106/README.md), r7).
<br><img src="design-rules/pictures/a-view.webp" width="340" alt="Not available yet tip in Authoring">
<br>*Why:* a dead button with no reason looks like a bug. **Settled** ([shell][shell], [#1106](prototypes/issue-1106/README.md), P59 in the [log][log]).

**18. A button with only an icon has a tip.** Dark box, a few words, on hover and focus. Escape closes it.
<br><img src="design-rules/pictures/a-tip.webp" width="250" alt="Project settings tip under the gear">
<br>*Why:* few icons explain themselves. **Settled** ([shell][shell]).

## Messages

**19. If it can be undone, do it and offer Undo. Otherwise ask first.** Ask when it can’t be undone, when someone loses access, or when several rows go at once. Ask inside VERA, not in the browser’s own box. Say what will happen, and put the action on the button: “Remove”, not “OK”.
<br><img src="design-rules/pictures/r-remove.webp" width="390" alt="Remove Wren Okafor? They lose access at once. Remove, Cancel">
<br>*Why:* people stop reading questions they see too often. Each case is **settled**: Stash items ([26][s03]), groups ([42][s03]), comments ([#1278](prototypes/issue-1278/README.md)), members ([shell][shell]). Asking inside VERA is **current practice** in the newer screens.

**20. After an action, a short message says what happened and offers Undo.** It goes after 6 seconds, and waits while you point at it. Errors stay until dealt with.
<br><img src="design-rules/pictures/r-toast.webp" width="430" alt="Quote hidden from Library and Authoring pickers. Undo">
<br>*Why:* you can tell it worked without stopping. **Settled** ([170][s03]).

**21. An error says what happened, what is safe, and what to do next.** Red for broken, amber for caution (rule 2). No codes or inside words such as “preflight” or “revision hash”.
<br><img src="design-rules/pictures/a-fail.webp" width="350" alt="Report a problem: Couldn’t send. Your text is kept. Try again">
<br>*Why:* the first worry is lost work, so answer it. **Current practice**, matching messages Matthew approved: “Couldn’t send. Your text is kept.” ([shell r3][shell]) and “The video didn’t load.” ([Research #716](https://github.com/mbelinkie/vera-research-video-clips/issues/716#issuecomment-7929887174)).

**22. An empty list says it’s empty and gives one next step.** A search that finds nothing says so and offers to clear it.
<br><img src="design-rules/pictures/r-firstrun.webp" width="490" alt="You haven’t been added to a project yet. New project">
<br>*Why:* a blank space looks broken. **Settled** ([133][s03]).

**23. While something loads, name it:** “Loading comments…”. Keep the panel’s title and Close button in place. A count is 0 when there is nothing, “—” when it isn’t known yet, and left out when the person has no access.
<br><img src="design-rules/pictures/a-loading.webp" width="400" alt="History panel: Loading saved History">
<br>*Why:* a blank panel or a false 0 misleads. 0 and “left out” are **settled** (2026-11-22, [log][log]). The rest is **current practice**.

## Wording

**24. Sentence case and American spelling.** “Add section”, “color”. Small labels such as ON CAMERA may be in capitals.

The word “stash” depends on where it is:

| Where | Write | Examples |
| --- | --- | --- |
| Button, menu item, tab, heading, tag, or a control’s name for screen readers | **stash**, like any other word. Capital only as the first word | “Return to stash”, “Show stash”, “Stash words”, “Stash” |
| The name of the place, in a sentence: a message, a tip, the line under a menu item | **Stash** | “The note stays in Stash”, “Nothing in Stash” |

<br><img src="design-rules/pictures/a-stashmenu.webp" width="330" alt="Stash menu in sentence case">
<br>*Why:* it reads like normal writing. **Settled** ([104][s03], [#1106](prototypes/issue-1106/README.md)).

**25. Say it once, and briefly.** One short line under a quote. No line that repeats the button beside it. Use “couldn’t” and “can’t”.
<br><img src="design-rules/pictures/a-empty.webp" width="325" alt="No items yet. Drag items here, or use + Note.">
<br>*Why:* Matthew has cut extra help text again and again. **Settled** ([27][s03], R11-6, #1531). “Couldn’t” is **current practice** in the approved designs; the code still says “could not” more often.

**26. Shorten long text with “…”, and show all of it on hover and focus.** A shortened passage keeps its first and last words. The exception is a changed recorded passage in the Recording panel: it keeps the changed words in view, so it ends in “…”, and starts with “…” too if those words would be cut off ([#1531 r6.3](prototypes/issue-1531/r6.3/rules.md), “Long quotes”). Roles, dates and times are never shortened. People’s names wrap in Members and its popup. In tighter places a name does shorten: in Home’s “Last update”, a long name shortens first and the date and time never do; in the header at 1024 px, the account name shortens after the title ([shell][shell]).
<br><img src="design-rules/pictures/a-cardsel.webp" width="325" alt="Words in “When the harbor… a decision still bein…”">
<br>*Why:* the ends of a passage tell you which one it is. For a changed recording, the changed words tell you what to record again. **Settled** ([167][s03], [shell][shell], #1531).

**27. Point to a row by its words, never its number.**
<br><img src="design-rules/pictures/a-place.webp" width="360" alt="Place in script list: After “Across the channel, the keeper…”">
<br>*Why:* numbers change as soon as rows move. **Settled** ([61][s03], S17 in the [log][log]).

**28. Use a role when a role will do.** “Ask a Producer”, “This sentence was recorded”. Name a person only when it matters who did something, such as a comment’s author.
<br><img src="design-rules/pictures/r-firstrun.webp" width="490" alt="When a Producer adds you to a project, it appears here">
<br>*Why:* it stays true when people change. **Settled** for the presenter ([#1531](https://github.com/mbelinkie/vera-script-to-timeline/issues/1531#issuecomment-7938637556)). **Current practice** for everyone else.

**29. Use VERA’s own names.** Research and Authoring are two sides of one VERA, so never “VERA Research” or “Script to Timeline” on screen. Stash, not Extras ([rule 24](#wording) says when it has a capital). New, not Unread. “Approved” is only for checkpoints.
<br><img src="design-rules/pictures/a-mode.webp" width="175" alt="Research and Authoring switch">
<br>*Why:* two names for one thing look like two things. **Settled** ([shell][shell]; Extras P59-10, New CD-027, Approved #1278).

## Logo

**30. VERA’s logo has a gold side for Research and a blue side for Authoring.** The mode switch uses the same two colors: Research is always gold and Authoring always blue, whichever is open. The open side also has a tint, a line below and bold text.
<br><img src="design-rules/pictures/logo-login.webp" width="420" alt="The logo, VERA and Video Essay Research and Authoring on the login page">
<br><img src="design-rules/pictures/logo-header.webp" width="440" alt="The logo at the left of the header, and the switch with Research open">

| | On dark | On light |
| --- | --- | --- |
| Logo, Research side | `#c49b50` | `#a87c2e` |
| Logo, Authoring side | `#76a5dc` | `#2f6db0` |
| Word “Research” | `#d1ad67` | not used |
| Word “Authoring” | `#8db6e6` | not used |
| Open side of the switch, tint and line | Research `#3a3016`, `#c49b50`. Authoring `#1c2f47`, `#76a5dc` | not used |

- **Where:** the left of the header (26 px, the link home), the login page (84 px), the browser tab, the extension icon, and beside “Loading…” while a page opens (36 px).
- **Full name:** “Video Essay Research and Authoring” appears on the login page only.
- **Smallest size:** 16 px on its dark tile (`#171a20`), where the logo itself is 12 px. Without the tile, 26 px.
- **Clear space:** at least a quarter of the logo’s width on every side. In the header it is 12 px, or 8 px in a narrow window.
- **Loading:** the two sides fade in turn. They stay still when the computer asks for less motion.
- **Don’t** redraw, tilt or recolor it. The files are in [`design/logo`](https://github.com/mbelinkie/vera-research-video-clips/tree/main/design/logo) in the Research repository.

*Why:* two sides make one V. White made Research look like the only word that mattered, so Authoring has the blue of an editor’s pencil. **Settled** ([Research #848](https://github.com/mbelinkie/vera-research-video-clips/issues/848), 2026-12-25). The sizes and clear space are **current practice**.

## Exceptions

An exception needs a reason about the situation, not about taste. If the same one turns up twice, propose a rule. Add a picture with each new one.

| Where | Rule | What’s different here | From |
| --- | --- | --- | --- |
| The logo and the Research \| Authoring switch | 1, 2, 12 | Gold here means Research and blue means Authoring, not “chosen” or Footage. Nothing else uses this blue ([rule 30](#logo)) | Research #848 |
| Link hover `#e0bd76`, selected text on dark `#5a4724` | 1, 2 | Used in one place each | #21 |
| Page font falls back to the system font | 7 | The two approved font lists differ. Left alone until someone reviews it | #21 |
| Column widths of the Sources and Clips tables | 8 | Columns fold away at 1024 px, so the widths change as a set | #21 |
| Project name width, and padding of the keyword strip, blocker note, duplicate notice and transcript, at 1024 px | 8 | Several sides change together at the narrow size | #21 |
| Layouts that hide or reword things at 1024 px | 8 | A change of layout, not a value | #21 |
| Zero | 8 | Zero is just zero | #21 |
| Shadow of the pop-out player, and three shadows that draw a line or a mark | 9 | They don’t lift anything off the page | #21 |
| Colored edge on one side of a visual card | 11 | Shows the kind of visual, not what is chosen | S03 r36 |
| Outline on a gold button | 13 | Gold on gold can’t be seen | S03 r36 |
| Typing position in Research’s reading page (blue) | 1 | Gold there means “you logged this” | Research r14 |
| Black behind video and pictures | 4 | Anything lighter changes how the picture looks | Both |
| Controls 17 to 22 px high inside a visual card | 10 | The card is one line high. Keep a 24 px click area | S03 r36 |
| “Delete row” asks, although Undo works | 19 | The menu says “Asks first” in the approved design | S03 r36 |
| Archiving a project asks first, although it has Undo and Bring back | 19 | It makes every section of the project read-only. [Picture: “Archive ‘Tidal Survey Shorts’?”](https://github.com/mbelinkie/vera-script-to-timeline/blob/a3e3ae5e7d53230d2e4cb69ce0c63dd00329dce8/docs/prototypes/issue-2000/r2/pictures/archive-1280.png), from the #2000 mockup | [#1106](prototypes/issue-1106/README.md) r7, [#2000](https://github.com/mbelinkie/vera-script-to-timeline/blob/a3e3ae5e7d53230d2e4cb69ce0c63dd00329dce8/docs/prototypes/issue-2000/r7-approved/rules.md#archive-and-delete) |
| The Editor’s request bar (“Dana asked you for a finished video”) is blue | 2 | It is a bar across every page, not a footage card. Blue sets the Editor’s request apart from the Producer’s green “ready to watch” bar. No picture yet: it is still to be taken in the Editor request-bar work (#2048) | [#2048](prototypes/issue-2048/r1/rules.md) |
| “You have no open projects”, in place of the approved “You haven’t been added to a project yet” <br><img src="design-rules/pictures/r-noopen.webp" width="300" alt="You have no open projects. New project"> | 22 | Only when all of someone’s projects are archived. The approved words would be untrue. The Archived link is under it | [Research #286](https://github.com/mbelinkie/vera-research-video-clips/issues/286) |

**About #21’s 15 exceptions.** The numbered table stayed in the Claude Design audit and isn’t in either repository. The #21 rows above come from the records that were kept: [the style file’s manifest](prototypes/issue-122/source/issue32-shared-system-v1.0.0.manifest.json) and [the #32 checkpoint](https://github.com/mbelinkie/vera-script-to-timeline/blob/fd83066/docs/issue-32-checkpoint.md). They can’t be matched to the original 15 one by one.

## When two decisions disagreed

The later one wins.

| Earlier | Now |
| --- | --- |
| White Project settings and header menus (S03 r36) | Dark (5b, 2026-12-07) |
| Cream notices (S03 r36) | Dark amber for problems, plain dark for good news (2026-12-07) |
| Lower thirds and other graphics anchored to words in teal | Berry `#9a3f7c` (2026-12-03). S03 r36’s other Graphic cards stay purple |
| Dark red `#2a1c1b` with `#f6d9d4` (2026-12-03) | `#2a1a1c` with `#f6d4d4` (2026-12-07) |
| Gold edge on the chosen Project settings section (2026-12-07) and recording entry | Full gold outline (2026-12-22) |
| Border `#2f3540` on dark panels (#21) | `#2a2f38` on menus and panels (2026-12-07). Fields keep `#2f3540` |
| “Unopened”, “Unread” | “New” |

## Changing a style that was generated

Most style files are generated from the approved designs (`*.generated.css` in both apps, and `lifted/*.generated.tsx` in Research). **Never edit one.** The next run replaces it, and CI fails if it differs from the design. Instead:

1. **Same value, now with a name:** teach the generator to write `var(--gold)` in place of `#c49b50`. Nothing changes on screen. Authoring: `scripts/df-lift`. Research: `scripts/design-lift`.
2. **A small change to one area:** put it in that area’s hand-written style file. Authoring loads it after the generated ones, for example `z40-library.css` after `z40-library-*.generated.css`. In Research, use the area’s hand-written `*-values.ts` file. `styles.css` often loses to styles written inside the generated code.
3. **A change to the approved look:** add a new design version and generate again. [#1934](https://github.com/mbelinkie/vera-script-to-timeline/issues/1934) covers how the design check accepts it.

If both apps use a value, change it in both.

[shell]: prototypes/issue-1395/README.md
[s03]: prototypes/issue-125/r29/S03%20design%20decisions.md
[log]: prototypes/issue-1258/README.md
