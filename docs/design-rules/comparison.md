# Every color, size and corner in use, sorted

Made for [the design rules](../design-rules.md) from main on 2026-12-22 (Authoring `2544283c`, Research `2082e96`). It is a snapshot, not a live list. Nothing here has been changed in either app.

Each value is one of four things:

| | Meaning |
| --- | --- |
| **Approved** | Already in the set Matthew approved in [#21](https://github.com/mbelinkie/vera-script-to-timeline/issues/21#issuecomment-5519228299) and [#32](https://github.com/mbelinkie/vera-script-to-timeline/issues/32#issuecomment-5544374807) |
| **Add** | Not in that set, but it has a job the set doesn’t cover. It gets a name here, with the reason |
| **Switch** | A near-copy or a leftover. A later ticket changes it to the value shown |
| **Exception** | Stays as it is, for the reason given |

## Totals

| Colors | Different values | Approved | Add | Switch | Exception |
| --- | --- | --- | --- | --- | --- |
| Authoring | 231 | 23 | 72 | 125 | 11 |
| Research | 229 | 52 | 35 | 140 | 2 |
| **Both, counted once** | **400** | 58 | 81 | 249 | 12 |

**Snapshot correction (#1952).** The eight distinct Library label-dot colors assembled at runtime were omitted from the original count. They are Authoring-only exceptions; no other snapshot values have been recounted.

**How this was counted.** Style files and the styles written inside code files, for the new Authoring editor (`browser/next/`) and the Research web app and Chrome extension. Research keeps most of its styles in code files, so its totals are higher than the ones in #1952, which counted style files only. The same color at a different strength counts as its own value. Generated files list a border color for edges that draw nothing; those are left out. Two generated Research files that nothing loads (`research-app`, `capture-frame`) are left out.

**The old Authoring editor** (`browser/*.css`) has 318 colors of its own and is being replaced by the new one ([#1853](https://github.com/mbelinkie/vera-script-to-timeline/issues/1853)). Don’t restyle it. It is not sorted here.


## Colors to add

Mostly the light script page and the colors for kinds of visual, which were designed after the approved set. All come from designs Matthew accepted. The names are proposals for the ticket that adds them; the values are what the apps use today.

| Color | Name | Used for | Where it comes from | Where |
| --- | --- | --- | --- | --- |
| `#08090c/70%` | `--scrim` | Dims the app behind a dialog | Research r14 | Research: add-source, styles |
| `#1d1130` | `--avatar-violet-ink` | Dark initials on violet | VERA shell r2/r3 | Authoring: z10-header, z10-header-authoring-not-available, z10-header-base +1; Research: vera-header |
| `#16181c` | `--page-ink` | Titles, names and buttons on light surfaces | S03 r36 | Authoring: z20-section, z20-section-viewer, z23-face +50; Research: video-transcript, web-page-article, web-page-body |
| `#211c10` | `--chip-warn-surface` | Fill of a gold chip on dark | Research r14 | Research: sources-row, video-transcript, web-page-failed |
| `#2a1a1c` | `--problem-surface` | Failed and destructive box on dark | VERA shell r2/r3 | Authoring: countdown-settings, z10-report-failed, z10-sync-retry; Research: styles, vera-header, vera-home +2 |
| `#1d2129` | `--toolbar-control` | Fill of header row 2 buttons | VERA shell r2/r3 | Authoring: z11-row2-base, z11-row2-comments, z11-row2-default +3 |
| `#2e2717` | `--selected-surface` | Fill of the selected mode and view | VERA shell r2/r3 | Authoring: z10-header-base, z11-row2, z11-row2-comments +4; Research: vera-header |
| `#232833` | `--menu-hover` | Hovered item on dark menus | VERA shell r2/r3 | Authoring: z11-row2, z57-stash-actions; Research: library-item-menu, styles, vera-account-menu +3 |
| `#2a2f38` | `--panel-border` | Edge of dark menus, panels and dialogs | VERA shell r2/r3 | Authoring: z10-account, z10-report-base, z50-undo-menu +8; Research: styles, vera-account-menu, vera-home +3 |
| `#2b2f36` | `--page-text` | Script and body text on light; also the fill of a chosen segment | S03 r36 | Authoring: z20-rowstrip, z20-section, z21-prose-base +39; Research: video-transcript, web-page-article, web-page-body |
| `#2b3038` | `--picture-tile-dark` | Presenter silhouette tile | S03 r36 | Authoring: z30-oc-base, z30-oc-tight, z30-oc-wide +4 |
| `#2f353e` | `--panel-divider` | Quiet edge, chip fill and disabled edge on dark panels | VERA shell r2/r3 | Authoring: countdown-settings, z10-header-authoring-not-available, z10-header-base +8; Research: page-workspace, vera-header, vera-home +1 |
| `#3a414b` | `--control-border` | Header buttons | VERA shell r2/r3 | Authoring: z10-header, z11-row2-base, z11-row2-comments +4 |
| `#3f4650` | `--page-text-soft` | Counts and notes on light | S03 r36 | Authoring: z30-on-camera, z32-still-standalone, z40-library +20 |
| `#3a4b63` | `--avatar` | Avatar fill | VERA shell r2/r3 | Authoring: z10-header-authoring-not-available, z10-header-base; Research: vera-header, vera-home |
| `#244f69` | `--kind-footage-text` | Footage word and number | S03 r36 | Authoring: z21-prose-base, z22-annotations, z22-clip-cap-close-base +8 |
| `#5f3f73` | `--kind-graphic-text` | Graphic word and number | S03 r36 | Authoring: z33-graphic-base, z34-lane-overlay, z34-overlay-close-base +1 |
| `#8c2f26` | `--page-error-text` | Error text on light | Matthew, S17 warning colors 2026-12-03 | Authoring: z44-stash-base, z51-selection-status, z72-template-missing |
| `#1f5a33` | `--page-ok-text` | Approved on light | Matthew, TL1278 decision 20 | Authoring: z62-history |
| `#4a5060` | `--picture-tile` | Drawn picture tile when there is no image | S03 r36 | Authoring: z31-footage-viewer-wordless-comment, z31-footage-wordless-comment, z32-capture +5 |
| `#1d5960` | `--kind-still-text` | Still Image word and number | S03 r36 | Authoring: z22-cap-close-base, z22-cap-open-base, z32-capture +5 |
| `#4b525d` | `--page-text-muted` | Labels and small controls on light | S03 r36 | Authoring: z20-rowmarks, z30-oc-base, z31-footage-base +15 |
| `#4a5260` | `--control-border-strong` | VERA mark, role chip and tooltip edge | VERA shell r2/r3 | Authoring: z10-gear-tip, z10-header, z10-header-authoring-not-available +3; Research: research-frame-header, vera-header, vera-onboarding +1 |
| `#6d5316` | `--page-gold-text` | Gold text and links on light, where --gold is too pale to read | S03 r36 | Authoring: z31-footage, z31-footage-viewer-wordless-comment, z31-footage-wordless-comment +9 |
| `#725619` | `--kind-camera-text` | On Camera word | S03 r36 | Authoring: z30-oc-base |
| `#6e4b8f` | `--audio-violet` | Audio brackets and spine | S03 r36 | Authoring: z23-cap-end, z23-cap-start, z23-face +4 |
| `#6b5a2c` | `--chip-warn-border` | Edge of a gold chip on dark | Research r14 | Research: sources-row, video-transcript, web-page-failed |
| `#5b626c` | `--page-text-faint` | Quietest readable text on light | S03 r36 | Authoring: z21-prose-base, z30-oc-tight, z30-oc-wide +11; Research: library-detail, library-row, page-workspace +5 |
| `#7a6334` | `--notice-border` | Edge of the dark amber notice | VERA shell r2/r3 | Authoring: countdown-settings |
| `#7a5a8f` | `--kind-graphic-lane` | Graphic connector | S03 r36 | Authoring: z34-lane-overlay |
| `#2f7d46` | `--others-badge` | Count of other people’s contributions | VERA shell r2/r3 | Authoring: z11-row2-base, z11-row2-comments, z11-row2-default +2; Research: vera-header |
| `#6b727c` | `--page-text-disabled` | Disabled text on light | S03 r36 | Authoring: z45-comments-list, z56-sort-tile-none, z58-composer-open +1 |
| `#4f7fa0` | `--kind-footage-lane` | Footage connector | S03 r36 | Authoring: z34-lane-footage |
| `#3f8791` | `--kind-still-lane` | Still Image connector | S03 r36 | Authoring: z34-lane-primary |
| `#7b828c` | `--panel-text-disabled` | Disabled text on dark | VERA shell r2/r3 | Authoring: z10-header-authoring-not-available, z10-report-empty, z10-report-offline +3; Research: vera-header |
| `#9879ad` | `--kind-graphic-border` | Graphic edge | S03 r36 | Authoring: z33-graphic-base, z33-graphics, z35-visual-chrome |
| `#a8863a` | `--page-gold-border` | Gold edge on light | S03 r36 | Authoring: z32-reselect, z40-library-no-footage, z41-footage-base +5 |
| `#4f9aa3` | `--kind-still-border` | Still Image edge | S03 r36 | Authoring: z32-capture, z32-cards, z32-still-base +2; Research: library-detail, library-row, sources-row +1 |
| `#6b98b5` | `--kind-footage-border` | Footage edge | S03 r36 | Authoring: z31-footage, z31-footage-base, z31-footage-narrated +3; Research: add-source-web-file, library-detail, library-row +2 |
| `#e07a7a` | `--problem-dot` | Sync failed dot | VERA shell r2/r3 | Authoring: z10-header, z10-header-signin-unavailable-in-app; Research: vera-header |
| `#6f9bd1` | `--person-blue` | A person’s color | VERA shell r2/r3 | Authoring: author-presentation, z62-history |
| `#a98bd0` | `--person-violet` | A person’s color | VERA shell r2/r3 | Authoring: author-presentation, z10-header, z10-header-authoring-not-available +3; Research: vera-header |
| `#c98a82` | `--page-error-border` | Error edge on light | Matthew, S17 warning colors 2026-12-03 | Authoring: z51-selection-status, z72-template-missing |
| `#c98a8a` | `--problem-border` | Edge of failed and destructive | VERA shell r2/r3 | Authoring: countdown-settings, z10-report-failed, z10-sync-retry; Research: styles, vera-header, vera-home +1 |
| `#9aa1ab` | `--panel-text` | Secondary text on dark panels (easier to read than --text-muted) | VERA shell r2/r3 | Authoring: countdown-settings, dfz-footer, z10-account +15; Research: add-source, add-source-desktop-file, library-detail-export +17 |
| `#ee8a3c` | `--sort-moved` | Moved rows and +N in Sorting | S03 r36 | Authoring: z56-sort-row-footage, z56-sort-row-later, z56-sort-row-split +1 |
| `#6fbf8a` | `--ok-dot` | Saved and Synced dot; green check | VERA shell r2/r3 | Authoring: z10-header-authoring-editor, z10-header-authoring-long-name, z10-header-authoring-not-available +5; Research: vera-header, vera-home |
| `#c9ab68` | `--kind-camera-border` | On Camera edge | S03 r36 | Authoring: z30-oc-base, z30-on-camera, z35-return-base +1 |
| `#a9afb8` | `--mark-others-page` | Dotted underline: teammates’ logged words on the white page | Research r11 (R11-5) | Research: video-transcript, web-page-article |
| `#a9b0b9` | `--nesting-guide` | Thin line down the side of nested Stash items | Matthew, S03 decision 81 | Authoring: z44-stash-base |
| `#8fb8d6` | `--kind-footage-dark` | Footage tag on dark | S03 r36 / Research r8 (R8-1) | Research: library-detail, library-row, sources-row +1 |
| `#7cc3ca` | `--kind-still-dark` | Still tag on dark | S03 r36 / Research r8 (R8-1) | Research: library-detail, library-row, sources-row +1 |
| `#b9bfc7` | `--page-border-field` | Fields on light | S03 r36 | Authoring: z20-rowmarks, z32-still-standalone, z40-library-controls-base +7 |
| `#d9bf7f` | `--comment-mark-line` | Underline of commented words | S03 r36, kept by TL1278 | Authoring: z22-highlight-continuation, z22-highlight-head |
| `#c9cdd3` | `--page-border-strong` | Buttons and tags on light | S03 r36 | Authoring: z20-rowstrip, z20-section, z30-oc-base +42 |
| `#c9ced6` | `--reader-match-current` | The current search match | Research r14 | Research: video-transcript |
| `#b9d3f5` | `--selection-page` | Selected words on a white reading page (R11-3) | S03 r36 / Research r14 | Research: styles, video-transcript |
| `#bfe3c9` | `--ok-text` | Saved and Synced words | VERA shell r2/r3 | Authoring: z10-header-authoring-editor, z10-header-authoring-long-name, z10-header-authoring-not-available +4; Research: vera-header, vera-home |
| `#d8dbdf` | `--page-border` | Panels and tags on light | S03 r36 | Authoring: dfz-page-shell, z30-oc-base, z31-footage-base +11; Research: page-workspace, video-transcript, web-page-article +1 |
| `#f6d4d4` | `--problem-text` | Text of failed and destructive | VERA shell r2/r3 | Authoring: countdown-settings, z10-header, z10-header-signin-unavailable-in-app +2; Research: styles, vera-header, vera-home +3 |
| `#e6dcf5` | `--avatar-violet-text` | Initials on violet | VERA shell r2/r3 | Authoring: z10-header-authoring-not-available, z10-header-base, z10-presence; Research: vera-header |
| `#dfe3e8` | `--reader-playing` | The word now playing on a white transcript; also the gray behind the window’s rounded corners | Research r14 | Authoring: foundation-frame; Research: styles, video-transcript |
| `#e2e5e8` | `--page-divider` | Card edges and dividers on light | S03 r36 | Authoring: dfz-side-panel, z30-oc-base, z31-footage-base +16 |
| `#e4e7eb` | `--page-hover` | Hover and pressed rows on light | S03 r36 | Authoring: z44-stash, z44-stash-base, z57-stash-actions +2 |
| `#e6e8eb` | `--reader-match` | Other search matches | Research r14 | Research: video-transcript |
| `#e9ecef` | `--kind-none-text` | Title on a drawn picture tile | S03 r36 | Authoring: z32-capture, z32-need-to-find, z32-placeholder +3 |
| `#e8eef7` | `--avatar-text` | Avatar initials | VERA shell r2/r3 | Authoring: z10-header-authoring-not-available, z10-header-base; Research: vera-header, vera-home |
| `#f2ecf7` | `--audio-violet-surface` | Audio tint | S03 r36 | Authoring: z23-face |
| `#faefcc` | `--comment-mark` | Words with a comment | S03 r36, kept by TL1278 | Authoring: z22-highlight-continuation, z22-highlight-head |
| `#eef0f2` | `--page-disabled` | Disabled fill on light | S03 r36 | Authoring: z58-composer-open, z58-composer-resolved, z58-discussion +1 |
| `#f0f1f3` | `--page-panel` | Stash and Library sidebar (Stash decision 23) | S03 r36 | Authoring: dfz-side-panel |
| `#eaf5ed` | `--page-ok-surface` | Approved tint on light; production notes | Matthew, TL1278 decision 20 | Authoring: z62-history |
| `#f7f0fa` | `--kind-graphic-surface` | Graphic card | S03 r36 | Authoring: z33-graphic-base, z35-visual-chrome |
| `#fbf1ef` | `--page-error-surface` | Error tint on light | Matthew, S17 warning colors 2026-12-03 | Authoring: z51-selection-status, z72-template-missing |
| `#fbf3e2` | `--page-gold-surface` | Gold tint on light | S03 r36 | Authoring: z32-reselect, z40-library-media, z40-library-no-footage +7 |
| `#ebf7f8` | `--kind-still-surface` | Still Image card | S03 r36 | Authoring: z32-capture, z32-still-base, z32-still-standalone +1 |
| `#eef7fc` | `--kind-footage-surface` | Footage card | S03 r36 | Authoring: z31-footage-base, z31-footage-narrated, z31-footage-viewer-narrated +6 |
| `#f5f6f7` | `--kind-none-surface` | Need to Find, placeholder and undefined cards | S03 r36 | Authoring: z32-need-to-find, z32-placeholder, z32-undefined +1 |
| `#f7f8f9` | `--page-inset` | Read-only and inset areas on light | S03 r36 | Authoring: z30-oc-viewer-tight, z30-oc-viewer-wide, z35-return-viewer +4 |
| `#fff8e7` | `--kind-camera-surface` | On Camera card | S03 r36 | Authoring: z30-oc-base, z35-return-base, z35-visual-chrome |
| `#fbfbfa` | `--page-dialog` | Comments sidebar and light dialogs | S03 r36 | Authoring: z45-comments, z57-place-dialog |

Three of the light “caution” colors, one graphic color and the colors for citations and open production notes are decided but not in the running apps yet:

| Color | Name | Used for | Decided |
| --- | --- | --- | --- |
| `#fdf6e6` | `--page-caution-surface` | Caution tint on light | Matthew, S17 warning colors 2026-12-03 |
| `#c9a35a` | `--page-caution-border` | Caution edge on light | Matthew, S17 warning colors 2026-12-03 |
| `#6b4508` | `--page-caution-text` | Caution text on light | Matthew, S17 warning colors 2026-12-03 |
| `#9a3f7c` | `--graphic-berry` | Lower third and other word-anchored graphics | Matthew, S17 graphics 2026-12-03 |
| `#56609a` | `--citation` | Double underline of a citation | Matthew, [#1278](../prototypes/issue-1278/README.md) 2026-12-09 |
| `#e6e7f0` | `--citation-surface` | Words with a citation, and its pill | Matthew, [#1278](../prototypes/issue-1278/README.md) 2026-12-09 |
| `#d3d6e5` | `--citation-surface-open` | Words with a citation while it is open | The approved #1278 r2 design |
| `#353d6e` | `--citation-text` | Text of the Citation pill, and the underline while it is open | The approved #1278 r2 design |
| `#dcefe0` | `--page-ok-surface-open` | Words with a production note while it is open | Matthew, [#1278](../prototypes/issue-1278/README.md) 2026-12-09 |

## Colors that are exceptions

| Color | Why it stays | Where |
| --- | --- | --- |
| `#000000` | Black behind video and pictures, native text defaults and text shadows. Not a surface color. | Authoring: dfz-body-row, dfz-change-shell, dfz-doc-body-shell +121; Research: video-transport |
| `#111111` | Shadow drawn over video, so a box stays visible on any picture. | Authoring: youtube-viewport |
| `#2f6fd0` | The typing caret on Research’s white reading page. Gold there already means “you logged this”, and the selection is light blue. | Research: video-transcript, web-page-article |
| `#efefef` | The browser’s own button gray, under a clip thumbnail. Nothing shows it once a picture loads. | Authoring: z41-footage-base, z41-footage-multiple-labels-default, z41-footage-unlabeled-default +3 |
| `#e0bd76` | Link hover. One of #21’s written exceptions | Approved rule |
| `#5a4724` | Selected text on dark. One of #21’s written exceptions | Approved rule |

The Library label-dot palette follows r36 R13_HUES in first-logged order (E5 accepted in [#1152](https://github.com/mbelinkie/vera-script-to-timeline/issues/1152#issuecomment-7585821994)). These categorical dots distinguish labels alongside their text, not semantic status; keep the exact existing values. The palette is assembled in `z41-library-data.js` and painted by `z41-library-footage.js`.

| Color | Why it stays | Where |
| --- | --- | --- |
| `oklch(0.56 0.12 235)` | Library label-dot palette (first-logged order) | Authoring: z41-library-data, z41-library-footage |
| `oklch(0.56 0.12 75)` | Library label-dot palette (first-logged order) | Authoring: z41-library-data, z41-library-footage |
| `oklch(0.56 0.12 20)` | Library label-dot palette (first-logged order) | Authoring: z41-library-data, z41-library-footage |
| `oklch(0.56 0.12 150)` | Library label-dot palette (first-logged order) | Authoring: z41-library-data, z41-library-footage |
| `oklch(0.56 0.12 300)` | Library label-dot palette (first-logged order) | Authoring: z41-library-data, z41-library-footage |
| `oklch(0.56 0.12 195)` | Library label-dot palette (first-logged order) | Authoring: z41-library-data, z41-library-footage |
| `oklch(0.56 0.12 110)` | Library label-dot palette (first-logged order) | Authoring: z41-library-data, z41-library-footage |
| `oklch(0.56 0.12 350)` | Library label-dot palette (first-logged order) | Authoring: z41-library-data, z41-library-footage |

## Colors to switch

**Change** is how far apart the two colors look: under 2 can’t be seen, 2 to 5 shows side by side, over 5 is a visible change that needs before-and-after pictures. **Made from a design** means the value is in a generated file, so follow [the steps for generated styles](../design-rules.md#changing-a-style-that-was-generated).

| Now | Switch to | Change | Made from a design | Where |
| --- | --- | --- | --- | --- |
| `#000000/67%` | The approved scrim, #08090c at 70% | | No | Research: styles |
| `#000000/30%` | One of the four approved shadows | | Yes | Authoring: z62-history |
| `#000000/14%` | One of the four approved shadows | | Yes | Authoring: z20-rowstrip, z57-stash-menu |
| `#000000/40%` | One of the four approved shadows | | Yes | Authoring: youtube-timeline; Research: video-source-head, web-page-body |
| `#000000/35%` | One of the four approved shadows | | Yes | Authoring: dfz-footer |
| `#000000/34%` | One of the four approved shadows | | Yes | Authoring: dfz-page-shell, z56-sort-page; Research: page-workspace, video-transcript, web-page-body |
| `#000000/55%` | One of the four approved shadows | | Yes | Authoring: foundation-frame, z10-account, z10-report-base +3; Research: styles, vera-account-menu, vera-home +2 |
| `#000000/20%` | One of the four approved shadows | | No | Authoring: highlight-appearance-settings |
| `#000000/53%` | One of the four approved shadows | | No | Authoring: youtube-footage-entry, z56-sorting; Research: styles |
| `#000000/45%` | One of the four approved shadows | | Yes | Authoring: z10-gear-tip, z10-header, z10-na-tip +2; Research: library-item-menu, research-frame-header, styles +2 |
| `#000000/28%` | One of the four approved shadows | | Yes | Authoring: z51-selection-strip, z53-card-drag |
| `#000000/22%` | One of the four approved shadows | | No | Authoring: z54-quote-placement |
| `#000000/58%` | One of the four approved shadows | | Yes | Authoring: z55-library-player, z70-floating-shell |
| `#000000/46%` | One of the four approved shadows | | Yes | Authoring: z64-toast-undo |
| `#000000/60%` | One of the four approved shadows | | Yes | Research: library-row, styles |
| `#000000/18%` | One of the four approved shadows | | No | Research: styles |
| `#000000/24%` | One of the four approved shadows | | No | Research: styles |
| `#000000/44%` | One of the four approved shadows | | No | Research: styles |
| `#0a0c10/66%` | The scrim, #08090c at 70% | | No | Authoring: z55-library-player |
| `#0a0c10/55%` | The scrim, #08090c at 70% | | Yes | Authoring: z57-place-scrim; Research: page-picture-workspace |
| `#0b0d10` | `#0a0b0d` `--desk` | 0.9 | Yes | Authoring: z51-selection-group |
| `#0f1115` | `#0f1116` `--surface-app` | 0.7 | No | Research: styles |
| `#0c1314` | `#0c0e12` `--surface-field` | 2.9 | Yes | Research: library-row |
| `#101216` | `#0f1116` `--surface-app` | 0.7 | No | Authoring: youtube-footage-entry, youtube-presentation-editor |
| `#101318` | `#101217` `--surface-thead` | 0.6 | No | Authoring: footer, z11-row2, z20-row-frame +18; Research: styles |
| `#111318` | `#101217` `--surface-thead` | 0.4 | No | Research: index, styles |
| `#0d1418` | `#131519` `--surface-panel` | 2.0 | Yes | Research: library-detail |
| `#15130f` | `#17120a` `--gold-ink` | 2.2 | No | Research: styles |
| `#17130d` | `#17120a` `--gold-ink` | 0.9 | No | Research: styles |
| `#111419` | `#131519` `--surface-panel` | 0.9 | No | Research: styles |
| `#15140f` | `#1a1710` `--warn-surface` | 2.5 | No | Research: styles |
| `#12151a` | `#131519` `--surface-panel` | 0.9 | Yes | Authoring: countdown-settings; Research: vera-project-settings |
| `#12151b` | `#131519` `--surface-panel` | 1.6 | No | Research: styles |
| `#13151a/20%` | `#131519` `--surface-panel` | 0.8 | No | Authoring: youtube-timeline |
| `#13151a/33%` | `#131519` `--surface-panel` | 0.8 | No | Authoring: youtube-timeline |
| `#17150f` | `#1a1710` `--warn-surface` | 1.5 | Yes | Research: offline-source-quotes |
| `#13161b` | `#131519` `--surface-panel` | 1.0 | No | Research: styles |
| `#14171c` | `#16191f` `--divider-row` | 1.3 | Yes | Authoring: z56-sort-page; Research: page-workspace, styles |
| `#15171b` | `#131519` `--surface-panel` | 1.0 | No | Research: styles |
| `#171717` | `#131519` `--surface-panel` | 3.2 | No | Authoring: youtube-viewport |
| `#14181e/22%` | One of the four approved shadows | | Yes | Authoring: z51-menu |
| `#14181e/28%` | One of the four approved shadows | | No | Authoring: z54-quote-placement |
| `#15181c` | `#131519` `--surface-panel` | 1.5 | Yes | Authoring: dfz-footer |
| `#15181d` | `#16191f` `--divider-row` | 0.9 | Yes | Authoring: z70-side-shell; Research: styles |
| `#15181e` | `#16191f` `--divider-row` | 0.5 | No | Research: library-detail-export |
| `#16191c` | `#131519` `--surface-panel` | 2.0 | Yes | Research: sources-row |
| `#16191e` | `#16191f` `--divider-row` | 0.8 | Yes | Authoring: z72-fields-base |
| `#161920` | `#16191f` `--divider-row` | 0.8 | Yes | Authoring: z10-header-shell, z55-library-player, z70-floating-shell; Research: vera-header, vera-home |
| `#17191e` | `#16191f` `--divider-row` | 0.9 | No | Research: styles |
| `#1c1a13` | `#1a1710` `--warn-surface` | 1.5 | Yes | Research: video-transcript |
| `#171b20` | `#171a20` `--surface-raised` | 1.0 | No | Research: styles |
| `#181b21` | `#171a20` `--surface-raised` | 0.5 | Yes | Research: page-workspace, styles, video-rail-list +1 |
| `#181b21/96%` | `#171a20` `--surface-raised` | 0.5 | No | Research: styles |
| `#191c22` | `#1b1e24` `--surface-chrome` | 1.0 | No | Authoring: z56-sorting |
| `#151f1a` | `#1b1e17` `--row-selected` | 3.6 | No | Research: styles |
| `#1a1d23` | `#1b1e24` `--surface-chrome` | 0.5 | Yes | Authoring: z56-sort-head-base; Research: video-source-head, web-page-failed-head |
| `#201d16` | `#1a1710` `--warn-surface` | 3.1 | No | Research: styles |
| `#2a191a` | `#2a1a1c` `--problem-surface` | 1.1 | No | Research: styles |
| `#172131` | `#1a2430` `--info-surface` | 3.3 | No | Research: styles |
| `#1d2128` | `#1e2229` `--divider` | 0.5 | No | Research: styles |
| `#242117` | `#262117` `--gold-surface` | 1.1 | No | Research: styles |
| `#222222` | `#16181c` `--page-ink` | 5.9 | No | Authoring: highlight-appearance-settings, youtube-viewport |
| `#202228` | `#1e2229` `--divider` | 1.1 | No | Authoring: youtube-timeline |
| `#1f232a` | `#1e2229` `--divider` | 0.5 | Yes | Authoring: z56-sort-row-base, z56-sorting |
| `#202329` | `#1e2229` `--divider` | 1.0 | No | Research: styles |
| `#1a2433` | `#1a2430` `--info-surface` | 2.2 | Yes | Research: page-workspace |
| `#292317` | `#262117` `--gold-surface` | 1.8 | No | Research: styles |
| `#20242b` | `#1e2229` `--divider` | 1.0 | Yes | Authoring: z70-side-shell; Research: styles |
| `#29231a` | `#16181c` `--page-ink` | 11.8 | No | Authoring: z57-stash-actions |
| `#2a2318` | `#262117` `--gold-surface` | 1.7 | No | Authoring: z55-library-player |
| `#22252b` | `#1e2229` `--divider` | 1.7 | No | Authoring: youtube-presentation-editor |
| `#22262e` | `#1e2229` `--divider` | 2.1 | No | Authoring: youtube-footage-entry |
| `#222630` | `#232833` `--menu-hover` | 1.2 | No | Authoring: z55-library-player |
| `#1c2921` | `#1a2a21` `--success-surface` | 1.5 | No | Research: styles |
| `#29261f` | `#262117` `--gold-surface` | 3.4 | No | Research: styles |
| `#232831` | `#232833` `--menu-hover` | 1.4 | Yes | Authoring: z41-footage-unlabeled-plain-default, z41-footage-used-single-plain-default, z44-stash-base +2 |
| `#302719` | `#2e2717` `--selected-surface` | 1.7 | No | Authoring: youtube-timeline |
| `#30291e` | `#332c1c` `--warn-surface-strong` | 3.5 | No | Research: styles |
| `#332a19` | `#332c1c` `--warn-surface-strong` | 1.6 | No | Research: page-workspace |
| `#302b23` | `#262117` `--gold-surface` | 5.1 | No | Authoring: z56-sorting |
| `#292c32` | `#262b33` `--border` | 1.7 | No | Authoring: youtube-timeline |
| `#292c33` | `#262b33` `--border` | 1.2 | No | Authoring: youtube-timeline |
| `#292d34` | `#262b33` `--border` | 1.3 | No | Research: styles |
| `#292e36` | `#2a2f38` `--panel-border` | 0.8 | No | Research: styles |
| `#2a2f37` | `#2b2f36` `--page-text` | 0.8 | Yes | Research: library-detail, still-detail, video-transport |
| `#332f26` | `#4b4330` `--warn-border` | 11.2 | No | Research: styles |
| `#2c3038` | `#2a2f38` `--panel-border` | 0.9 | No | Research: styles |
| `#303030` | `#262b33` `--border` | 6.4 | No | Authoring: youtube-viewport |
| `#2c3139` | `#2a2f38` `--panel-border` | 1.1 | No | Research: styles |
| `#2f343d` | `#2f353e` `--panel-divider` | 0.6 | Yes | Authoring: z56-sort-head-base |
| `#30343c` | `#2f353e` `--panel-divider` | 1.1 | No | Authoring: youtube-presentation-editor |
| `#3a3424` | `#332c1c` `--warn-surface-strong` | 3.6 | Yes | Research: video-transcript |
| `#32353d` | `#2f353e` `--panel-divider` | 1.4 | No | Authoring: youtube-timeline |
| `#39352e` | `#332c1c` `--warn-surface-strong` | 7.7 | No | Authoring: youtube-timeline |
| `#303640` | `#2f3540` `--border-field` | 0.8 | No | Research: styles |
| `#403521` | `#3a3016` `--gold-surface-strong` | 4.6 | No | Authoring: youtube-timeline |
| `#333943` | `#2f3540` `--border-field` | 1.9 | No | Authoring: youtube-footage-entry |
| `#343942` | `#2f353e` `--panel-divider` | 1.9 | No | Authoring: youtube-presentation-editor |
| `#343943` | `#2f3540` `--border-field` | 2.0 | No | Research: styles |
| `#333a44` | `#2f353e` `--panel-divider` | 2.3 | Yes | Authoring: dfz-footer |
| `#343a44` | `#2f3540` `--border-field` | 2.3 | No | Research: styles |
| `#343b46` | `#2f353e` `--panel-divider` | 3.0 | No | Authoring: youtube-footage-entry |
| `#353b45` | `#3a4048` `--control-track` | 2.6 | No | Research: page-workspace |
| `#363b44` | `#3a4048` `--control-track` | 2.3 | No | Research: styles |
| `#4d3a10` | `#6b4508` `--page-caution-text` | 15.3 | Yes | Authoring: z40-library-media, z43-media |
| `#4a3c24` | `#3a3016` `--gold-surface-strong` | 6.3 | No | Research: styles |
| `#3a404a` | `#3a414b` `--control-border` | 0.5 | No | Research: styles |
| `#444444` | `#3a4048` `--control-track` | 6.1 | No | Authoring: youtube-viewport |
| `#3d4552` | `#3f4753` `--border-strong` | 1.1 | Yes | Authoring: z56-sort-tile-on-camera |
| `#41454e` | `#3a414b` `--control-border` | 2.4 | No | Authoring: youtube-presentation-editor |
| `#3d4653` | `#3f4753` `--border-strong` | 0.9 | No | Research: styles |
| `#564324` | `#3a3016` `--gold-surface-strong` | 10.6 | No | Authoring: youtube-timeline |
| `#414854` | `#3f4753` `--border-strong` | 0.6 | No | Authoring: youtube-footage-entry |
| `#354964` | `#1a2430` `--info-surface` | 19.0 | No | Authoring: youtube-timeline |
| `#444851` | `#3a4048` `--control-track` | 3.8 | No | Authoring: youtube-timeline |
| `#514934` | `#4b4330` `--warn-border` | 2.8 | No | Research: styles |
| `#4b4378` | `#5f3f73` `--kind-graphic-text` | 8.8 | Yes | Authoring: z72-template-missing |
| `#444b55` | `#3f4753` `--border-strong` | 2.2 | No | Research: styles |
| `#693f3f` | `#724342` `--error-border` | 3.3 | No | Research: styles |
| `#484c55` | `#3f4753` `--border-strong` | 3.4 | No | Research: styles |
| `#4a515b` | `#4b525d` `--page-text-muted` | 0.8 | Yes | Authoring: z23-face |
| `#4a515c` | `#4a5260` `--control-border-strong` | 1.9 | Yes | Authoring: z56-sort-row-later |
| `#4b515b` | `#4a5260` `--control-border-strong` | 2.6 | No | Authoring: z55-library-player |
| `#175b50` | `#c49b50` `--gold` | 62.4 | No | Research: popup |
| `#4a525e` | `#4a5260` `--control-border-strong` | 1.3 | Yes | Research: capture-frame-tools, video-source-head, video-transport |
| `#4b525c` | `#4b525d` `--page-text-muted` | 0.6 | No | Authoring: z30-on-camera |
| `#40536d` | `#5c7590` `--mark-search` | 13.7 | No | Research: styles |
| `#4b5360` | `#4a5260` `--control-border-strong` | 0.8 | No | Research: styles |
| `#6b4f12` | `#6d5316` `--page-gold-text` | 1.9 | No | Authoring: z53-card-drag |
| `#9c2b24` | `#8c2f26` `--page-error-text` | 8.9 | No | Authoring: z58-discussion |
| `#555555` | `#3f4753` `--border-strong` | 10.3 | No | Authoring: youtube-viewport |
| `#4d566a` | `#3a4048` `--control-track` | 12.1 | No | Authoring: youtube-timeline |
| `#665426` | `#5d5036` `--gold-border-quiet` | 12.0 | No | Research: styles |
| `#3b604b` | `#2f5c44` `--success-border-badge` | 4.2 | No | Research: styles |
| `#65573f` | `#5d5036` `--gold-border-quiet` | 3.4 | No | Research: styles |
| `#555a63` | `#4a5260` `--control-border-strong` | 4.8 | No | Authoring: youtube-presentation-editor |
| `#555c67` | `#3a4048` `--control-track` | 12.1 | No | Research: styles |
| `#6b5a33` | `#5d5036` `--gold-border-quiet` | 8.8 | Yes | Research: page-workspace |
| `#555d68` | `#4a5260` `--control-border-strong` | 4.9 | No | Research: styles |
| `#735b2f` | `#806a3f` `--gold-dim` | 6.2 | No | Authoring: z55-library-player |
| `#4d664f` | `#2f5c44` `--success-border-badge` | 9.1 | No | Research: styles |
| `#5a616b` | `#4a5260` `--control-border-strong` | 6.8 | Yes | Authoring: footer, z11-row2; Research: vera-header |
| `#5b636e` | `#5b626d` `--text-dim` | 0.5 | Yes | Authoring: z40-library-controls-base, z42-quote-base, z54-quote-placement |
| `#756035` | `#806a3f` `--gold-dim` | 4.1 | No | Research: styles |
| `#75633f` | `#806a3f` `--gold-dim` | 5.3 | No | Research: styles |
| `#626974` | `#656c78` `--text-faint` | 1.4 | No | Research: styles |
| `#626b78` | `#656c78` `--text-faint` | 1.1 | No | Authoring: z30-on-camera |
| `#526d91` | `#5c7590` `--mark-search` | 6.3 | No | Research: styles |
| `#2563eb` | `#c49b50` `--gold` | 122.5 | No | Authoring: highlight-appearance-settings |
| `#ad5151` | `#724342` `--error-border` | 23.0 | No | Research: styles |
| `#4a6fa5` | `#5c7590` `--mark-search` | 16.4 | Yes | Research: page-workspace |
| `#a45b42/12%` | `#2a1a1c` `--problem-surface` | 47.6 | No | Research: styles |
| `#8a6a2a` | `#a8863a` `--page-gold-border` | 12.1 | No | Authoring: z54-quote-placement |
| `#6a7380` | `#5c7590` `--mark-search` | 9.5 | Yes | Research: vera-header |
| `#64748b` | `#5c7590` `--mark-search` | 3.6 | No | Research: styles |
| `#6f7682` | `#6b727c` `--page-text-disabled` | 2.0 | Yes | Research: capture-frame-tools, page-workspace |
| `#777777` | `#b9bfc7` `--page-border-field` | 27.5 | No | Authoring: highlight-appearance-settings |
| `#a46c10` | `#a8863a` `--page-gold-border` | 16.2 | No | Authoring: z57-stash-actions |
| `#8f753c` | `#806a3f` `--gold-dim` | 8.8 | No | Authoring: youtube-timeline |
| `#c2584f` | `#c98a8a` `--problem-border` | 27.3 | Yes | Research: capture-frame-tools |
| `#8d7850` | `#806a3f` `--gold-dim` | 6.0 | No | Research: styles |
| `#777b85/27%` | `#8b929e` `--text-muted` | 8.9 | No | Authoring: youtube-timeline |
| `#53857d` | `#d1ad67` `--gold-border` | 51.9 | No | Research: popup |
| `#777e8b` | `#7b828c` `--panel-text-disabled` | 2.3 | No | Research: styles |
| `#9a7a2f` | `#a8863a` `--page-gold-border` | 4.8 | Yes | Authoring: z35-return-base |
| `#9c7e3c` | `#806a3f` `--gold-dim` | 14.9 | No | Research: styles |
| `#3b82f6` | `#c49b50` `--gold` | 110.0 | No | Research: styles |
| `#9a825d` | `#a8863a` `--page-gold-border` | 21.4 | No | Authoring: z57-stash-actions |
| `#a68142` | `#a8863a` `--page-gold-border` | 6.3 | No | Authoring: z57-stash-actions |
| `#a28454` | `#a08748` `--mark-mine` | 7.8 | No | Authoring: youtube-footage-entry |
| `#748cac` | `#6c88a6` `--mark-others` | 2.6 | No | Authoring: youtube-timeline |
| `#858c97` | `#8b929e` `--text-muted` | 2.4 | No | Research: styles |
| `#4e9b70` | `#6fbf8a` `--ok-dot` | 13.7 | No | Research: styles |
| `#ac8a4a` | `#a08748` `--mark-mine` | 4.6 | No | Authoring: youtube-timeline |
| `#b4893b` | `#c49b50` `--gold` | 7.1 | No | Authoring: z57-stash-actions |
| `#bd883b` | `#c49b50` `--gold` | 9.0 | No | Research: styles |
| `#8d949e` | `#8b929e` `--text-muted` | 1.3 | Yes | Research: research-account-pages, vera-first-project, vera-home +1 |
| `#8d95a2` | `#8b929e` `--text-muted` | 1.3 | No | Research: styles |
| `#8f96a2` | `#8b929e` `--text-muted` | 1.5 | No | Research: styles |
| `#b8933f` | `#c49b50` `--gold` | 5.6 | Yes | Authoring: z50-typing, z52-cap-close-focus, z52-cap-open-focus +2; Research: vera-new-project |
| `#b99552` | `#c49b50` `--gold` | 5.3 | No | Research: styles |
| `#9ba1aa` | `#9aa1ab` `--panel-text` | 0.7 | No | Research: styles |
| `#b78aff` | `#c49b50` `--gold` | 102.5 | No | Authoring: youtube-viewport |
| `#9ca2ad` | `#9aa1ab` `--panel-text` | 0.8 | No | Research: styles |
| `#a6a299` | `#9aa1ab` `--panel-text` | 11.3 | No | Authoring: youtube-footage-entry |
| `#caa24e` | `#c49b50` `--gold` | 4.7 | No | Authoring: youtube-footage-entry |
| `#7ca7ff` | `#c49b50` `--gold` | 92.7 | No | Research: styles |
| `#a3a9b2` | `#9aa1ab` `--panel-text` | 3.1 | Yes | Authoring: z56-sort-row-base |
| `#c9a55a` | `#c9a35a` `--page-caution-border` | 1.3 | Yes | Authoring: z40-library-media, z43-media |
| `#a9b0ba` | `#c3c8d0` `--text-body-soft` | 9.0 | No | Research: styles |
| `#e3a18a` | `#c98a8a` `--problem-border` | 14.8 | No | Research: styles |
| `#aeb4bf` | `#c3c8d0` `--text-body-soft` | 7.5 | No | Research: styles |
| `#9fb8da` | `#9fb6cc` `--info` | 6.6 | Yes | Research: page-workspace, video-transcript, web-page-body |
| `#b9b6ae` | `#c3c8d0` `--text-body-soft` | 11.0 | Yes | Authoring: z56-sort-row-visual-only, z56-sort-tile-none |
| `#b1b7c1` | `#c3c8d0` `--text-body-soft` | 6.3 | No | Authoring: youtube-footage-entry, youtube-presentation-editor |
| `#f0a3a3` | `#efb0ad` `--error` | 6.8 | No | Research: styles |
| `#d7b56f` | `#d8bd86` `--gold-hover` | 9.2 | No | Research: styles |
| `#aebccc` | `#9fb6cc` `--info` | 5.1 | No | Research: styles |
| `#b7bdc8` | `#c3c8d0` `--text-body-soft` | 4.3 | No | Research: styles |
| `#b9bec7` | `#c3c8d0` `--text-body-soft` | 3.6 | No | Research: styles |
| `#e4bc77` | `#d8bd86` `--gold-hover` | 9.6 | No | Authoring: youtube-footage-entry |
| `#e9bc51/22%` | `#c49b50` `--gold` | 18.6 | No | Research: styles |
| `#e9bc51` | `#c49b50` `--gold` | 18.6 | No | Research: styles |
| `#c9c5be` | `#c3c8d0` `--text-body-soft` | 8.6 | No | Research: styles |
| `#c9c6bf` | `#c3c8d0` `--text-body-soft` | 8.5 | Yes | Authoring: z56-sort-head-base |
| `#fbbf24/45%` | `#c49b50` `--gold` | 35.8 | No | Research: styles |
| `#d1c9ba` | `#e2dfd7` `--text-clip` | 8.7 | No | Research: styles |
| `#e4c792` | `#e0c58e` `--gold-text` | 1.6 | No | Authoring: youtube-footage-entry, youtube-presentation-editor |
| `#ffb9b9` | `#efb0ad` `--error` | 4.9 | No | Research: styles |
| `#f0c56c` | `#d8bd86` `--gold-hover` | 19.1 | No | Authoring: youtube-timeline |
| `#e2c995` | `#e0c58e` `--gold-text` | 2.3 | No | Research: styles |
| `#c8cdd6` | `#c3c8d0` `--text-body-soft` | 1.9 | No | Research: styles |
| `#f0c86f` | `#c49b50` `--gold` | 17.0 | No | Research: styles |
| `#f1cb81` | `#d8bd86` `--gold-hover` | 12.1 | No | Research: styles |
| `#e8cf95` | `#f0d39b` `--warn-text` | 2.6 | Yes | Research: library-web-export, source-status, sources-row +2 |
| `#f0c9c5` | `#f6d4d4` `--problem-text` | 4.7 | Yes | Research: library-detail, library-item-menu, sources-row +3 |
| `#d8d2c8` | `#d8dbdf` `--page-border` | 8.5 | No | Authoring: z62-history |
| `#f1d097` | `#f0d39b` `--warn-text` | 2.0 | No | Authoring: youtube-footage-entry |
| `#d9d5cc` | `#e2dfd7` `--text-clip` | 3.6 | No | Research: styles |
| `#d9d6cf` | `#e2dfd7` `--text-clip` | 3.2 | Yes | Authoring: z56-sort-row-base, z56-sort-row-footage, z56-sort-row-later +8 |
| `#abe3c1` | `#9ed6b4` `--success` | 4.6 | No | Research: styles |
| `#f3d398` | `#f0d39b` `--warn-text` | 2.1 | No | Research: styles |
| `#c5d9f5` | `#9fb6cc` `--info` | 13.4 | No | Authoring: youtube-timeline |
| `#d5d9de` | `#d8dbdf` `--page-border` | 1.0 | No | Authoring: z58-discussion |
| `#d4dae2` | `#d9dce2` `--text-body` | 1.7 | No | Authoring: youtube-footage-entry |
| `#d6dade` | `#d8dbdf` `--page-border` | 0.6 | Yes | Authoring: z44-stash-base |
| `#f0d9aa` | `#f4e1b9` `--gold-text-strong` | 4.9 | No | Research: styles |
| `#dfe2e6` | `#e2e5e8` `--page-divider` | 1.2 | Yes | Authoring: z40-library-controls-base, z41-library, z42-quote-base +2 |
| `#efe3c6` | `#f4e1b9` `--gold-text-strong` | 6.4 | Yes | Research: video-transcript |
| `#f1e4c2` | `#faefcc` `--comment-mark` | 3.8 | No | Authoring: z41-library |
| `#e4e6e9` | `#e2e5e8` `--page-divider` | 0.6 | Yes | Authoring: z42-quote-article-unavailable, z42-quote-book-unavailable, z42-quote-interview +1 |
| `#e6e8ea` | `#e4e7eb` `--page-hover` | 1.1 | Yes | Authoring: z20-row, z20-section, z20-section-viewer |
| `#ece9e2` | `#e7e4dd` `--text` | 1.8 | No | Research: styles |
| `#e8eaed` | `#e4e7eb` `--page-hover` | 1.3 | Yes | Research: video-transcript, web-page-article, web-page-body |
| `#e9ebee` | `#e4e7eb` `--page-hover` | 1.6 | No | Authoring: z41-library |
| `#ececf0` | `#f2efe8` `--text-strong` | 5.8 | No | Authoring: youtube-footage-entry, youtube-presentation-editor |
| `#eeeeee` | `#e7e4dd` `--text` | 5.1 | No | Authoring: youtube-viewport |
| `#edeff1` | `#e2e5e8` `--page-divider` | 3.6 | Yes | Authoring: z20-row |
| `#fff0be` | `#d8bd86` `--gold-hover` | 18.5 | No | Research: styles |
| `#f1f2f4` | `#f0f1f3` `--page-panel` | 0.3 | Yes | Authoring: z20-row-frame, z45-comments, z57-stash-actions +1; Research: video-transcript, web-page-article, web-page-body |
| `#f2f2f2` | `#f2efe8` `--text-strong` | 3.9 | No | Research: styles |
| `#f6f3ec` | `#f2efe8` `--text-strong` | 1.4 | Yes | Authoring: z56-sort-word-bold |
| `#f3f4f6` | `#f0f1f3` `--page-panel` | 1.0 | Yes | Authoring: z42-quote-article-unavailable, z42-quote-book-unavailable, z42-quote-interview +3 |
| `#fbf4e3` | `#fbf3e2` `--page-gold-surface` | 0.5 | Yes | Authoring: z31-footage, z31-footage-viewer-wordless-comment, z31-footage-wordless-comment |
| `#f5f5f5` | `#f7f8f9` `--page-inset` | 1.2 | No | Authoring: highlight-appearance-settings |
| `#f4f7fb` | `#ffffff` `--badge-ink-bright` | 3.7 | No | Research: styles |
| `#fff8e8` | `#fbf3e2` `--page-gold-surface` | 1.8 | No | Authoring: z57-stash-actions |
| `#f8f9fa` | `#f7f8f9` `--page-inset` | 0.3 | Yes | Authoring: z44-stash-base |
| `#fdfdfc` | `#fbfbfa` `--page-dialog` | 0.7 | No | Authoring: z31-footage |

## Text sizes

| Size | Authoring | Research | Result |
| --- | --- | --- | --- |
| 8.5px | 4 | – | **Switch.** 9.5 px (“No thumbnail” in Stash) |
| 9px | 57 | 2 | **Add.** `--type-dot-size`. Only for one or two characters inside a numbered dot or avatar |
| 9.5px | 2 | 1 | Approved |
| 10px | 66 | 17 | Approved |
| 10.5px | 95 | 24 | Approved |
| 11px | 376 | 42 | Approved |
| 11.5px | 408 | 125 | Approved |
| 12px | 418 | 228 | Approved |
| 12.5px | 325 | 134 | Approved |
| 0.8em | – | 1 | **Exception.** Follows the size of the text around it |
| 13px | 148 | 48 | Approved |
| 13.3333px | 4 | – | **Switch.** 13 px. The browser’s own field size |
| 13.5px | 73 | 9 | Approved |
| .85rem | 2 | – | **Switch.** 13.5 px |
| 0.85em | – | 1 | **Exception.** Follows the size of the text around it |
| 14px | 34 | 24 | Approved |
| 0.88rem | – | 1 | **Switch.** 14 px |
| 0.9em | – | 1 | **Exception.** Follows the size of the text around it |
| 14.5px | 80 | 1 | Approved |
| 15px | 4 | 13 | Approved |
| 16px | 893 | 10 | **Add.** `--type-project-title`. The project title in the header is 16 px in the approved shell design. Everywhere else it is the browser’s default showing through: Research’s Topic, Export status, Logger and Text size controls, and the Project settings and “Loading saved History…” text in Authoring. Those switch to 13 px (controls) or 14 px (panel titles) |
| 1rem | – | 1 | **Switch.** 15 px |
| 18px | – | 1 | **Switch.** 15 px |
| 18.125px | 1 | – | **Switch.** 21 px, or 14.5 px at a larger text size |
| 19px | – | 1 | **Switch.** 21 px |
| 21px | 8 | 6 | Approved |
| 22px | – | 4 | **Switch.** 21 px |
| 1.45rem | – | 1 | **Switch.** 23 px |
| 28px | – | 2 | **Switch.** 23 px |
| 30px | – | 2 | **Exception.** The large quote mark drawn in place of a picture |
| 2rem | – | 1 | **Switch.** 23 px |
| 34px | – | 1 | **Switch.** 23 px. The clock in Research’s older player |

The numbers count style rules, not screens. Authoring’s 893 rules at 16 px are nearly all the browser’s default recorded on boxes that hold no text. On the screens photographed for this ticket, 16 px text was seen in the header title and the places named above.

## Corners

| Size | Authoring | Research | Result |
| --- | --- | --- | --- |
| 2px | 161 | 9 | Approved |
| .18rem | 2 | – | **Switch.** 3 px |
| 3px | 424 | 6 | Approved |
| .2rem | 1 | – | **Switch.** 3 px |
| .22em | 1 | – | **Switch.** 3 px |
| 0.25rem | – | 1 | **Switch.** 5 px |
| 4px | 136 | 21 | **Switch.** 5 px. Small tags and the audio brackets |
| .3rem | 3 | – | **Switch.** 5 px |
| 5px | 1238 | 72 | Approved |
| 0.35rem | – | 1 | **Switch.** 6 px |
| 6px | 1988 | 172 | Approved |
| 7px | 96 | 34 | Approved |
| 8px | 326 | 53 | Approved |
| 9px | – | 11 | **Switch.** 8 px |
| 10px | 37 | 14 | Approved |
| 12px | – | 8 | **Switch.** 10 px |
| 13px | – | 1 | **Switch.** 10 px |
| 14px | – | 2 | **Switch.** 10 px |
| 18px | – | 4 | **Switch.** 10 px. Research’s outer workspace boxes |
| 50% | 32 | – | **Exception.** Circles, such as the status dot and avatars |
| 99px | 1 | – | **Switch.** 999 px |
| 999px | 820 | 33 | Approved |

## Control heights on screen

Measured on the screens photographed for this ticket (buttons, fields and drop-downs).

| Height | Where it shows | Result |
| --- | --- | --- |
| 34 px | Add note, Create, main actions | Approved: main button |
| 32 px | Time fields | Approved: toolbar |
| 30 px | Header buttons, project title row | Add `--control-h-header`. Matthew approved 30 px controls in the shared header ([shell r3](https://github.com/mbelinkie/vera-script-to-timeline/tree/main/docs/prototypes/issue-1395)) |
| 28 px | View tabs, inline buttons | Approved: inline |
| 26 px | Library drop-downs | Approved |
| 24 px | Close, ⋯, chips | Approved: smallest |
| 17 to 22 px | WIDE/TIGHT, + Label, ⋯ on a card, “+ Comment on row” | Exception: small controls inside a card. The clickable area should still be at least 24 × 24 px |
| 27, 29 px | Authoring’s Project settings | Switch to 28 px |
| 36 to 46 px | Research’s filters, page tabs, Load video | Switch to 28 px inline or 34 px main |

## Spacing

The approved steps are 2, 3, 4, 5, 6, 7, 8, 10, 12, 14, 16, 17 and 24 px, plus 9, 11, 13 and 15 px for side margins and gaps (`--gutter-*`, `--table-gap-*`, `--header-gap-*` and similar). #1952 asks for colors, sizes and corners, so spacing wasn’t sorted value by value. Use the steps in the rules.

