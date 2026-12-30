# The same things in both apps

Goes with [the design rules](../design-rules.md). Every picture was taken from the running apps on 2026-12-22 at 1280 × 800, with made-up content: Authoring at main `2544283c`, Research at main `2082e96`. Each app ran on its own test setup, the one the design checks use. None of these pictures is a design mockup.

**Doesn’t match** lists what breaks a rule today. Nothing has been changed: these are for later passes.

## Buttons

| Authoring | Research |
| --- | --- |
| <img src="pictures/a-buttons.webp" width="440"> | <img src="pictures/r-buttons.webp" width="440"> |
| <img src="pictures/a-gold.webp" width="210"> | <img src="pictures/r-gold.webp" width="130"> |

Same in both: outlined buttons, one gold main button. **Doesn’t match (rules 6, 10):** some of Research’s older buttons are 36 to 46 px high with 16 px text.

## Menus

| Authoring | Research |
| --- | --- |
| From the header<br><img src="pictures/a-account.webp" width="330"> | From the header<br><img src="pictures/r-account.webp" width="330"> |
| On a row<br><img src="pictures/a-rowmenu.webp" width="300"> | On a Library item<br><img src="pictures/r-itemmenu.webp" width="300"> |
| On a visual<br><img src="pictures/a-vismenu.webp" width="350"> | |
| Add a visual<br><img src="pictures/a-addvis.webp" width="330"> | |
| On a Stash note<br><img src="pictures/a-stashmenu.webp" width="330"> | |

**Doesn’t match**
- **Rule 4:** in Authoring, the row menu is dark while the visual, Add a visual and Stash menus on the same light page are light. The row menu comes from the approved S03 r36 design, so show before-and-after pictures on #1933 when it changes.
- **Rules 7, 29:** Add a visual uses the fixed-width font for ordinary words, and says “VERA Research”.

## Tabs and switches

| Authoring | Research |
| --- | --- |
| <img src="pictures/a-mode.webp" width="175"> | <img src="pictures/r-mode.webp" width="170"> |
| <img src="pictures/a-tabs.webp" width="245"> | <img src="pictures/r-tabs.webp" width="180"> |
| On a light panel<br><img src="pictures/a-seg.webp" width="175"> | On a dark page<br><img src="pictures/r-seg.webp" width="150"> |

**Doesn’t match (rule 12):** Research’s All / New / Mine has the gold line but gray fill and white text. The header tabs have gold for all three.

## Cards and rows

| Authoring | Research |
| --- | --- |
| <img src="pictures/a-cards.webp" width="320"> | <img src="pictures/r-row.webp" width="480"> |
| <img src="pictures/a-libcard.webp" width="330"> | <img src="pictures/r-group.webp" width="370"> |

Same in both: blue for footage, teal for stills. **Doesn’t match (rule 7):** “Saved text regions” in the Research group is in the serif font, though it isn’t a quote.

## Chips and tags

| Authoring | Research |
| --- | --- |
| Kind of visual: see the cards above | <img src="pictures/r-chips.webp" width="480"> |

Both use small rounded labels with a thin edge.

## Tips

| Authoring | Research |
| --- | --- |
| <img src="pictures/a-tip.webp" width="250"> | <img src="pictures/r-tip.webp" width="250"> |

These match.

## The chosen item

| Authoring | Research |
| --- | --- |
| <img src="pictures/a-cardsel.webp" width="325"> | <img src="pictures/r-rowsel.webp" width="480"> |
| | <img src="pictures/r-nav.webp" width="220"> |

**Doesn’t match (rule 11):** the chosen section in Research’s Project settings has a gold edge on one side only.

## Keyboard focus

| Authoring | Research |
| --- | --- |
| <img src="pictures/a-rowmenu.webp" width="300"> | <img src="pictures/r-focus.webp" width="480"> |

**Doesn’t match (rule 13)**
- Research’s `styles.css` has two blue or yellow outlines (`#7ca7ff`, `#e9bc51`).
- Two problems written down in #21 and never accepted: some fields switch their focus outline off, and some row actions that appear on hover can’t be seen when reached by keyboard. Check each area for both.

## Selected words

| Authoring | Research |
| --- | --- |
| <img src="pictures/a-select.webp" width="440"> | <img src="pictures/r-selection.webp" width="440"> |

**Doesn’t match (rule 14):** Authoring shows the browser’s strong blue with white text, not light blue.

## Marks in text

| Authoring | Research |
| --- | --- |
| <img src="pictures/a-marks.webp" width="440"> | <img src="pictures/r-marks.webp" width="440"> |

These differ on purpose: yellow for comments, gold and dotted lines for logged passages.

## Panels and settings

| Authoring | Research |
| --- | --- |
| Project settings<br><img src="pictures/a-settings.webp" width="420"> | Project settings<br><img src="pictures/r-settings.webp" width="440"> |
| View settings<br><img src="pictures/a-view.webp" width="340"> | Not built yet |

**Doesn’t match**
- **Rule 4:** Authoring’s Project settings is white with a dark box inside it. Matthew chose dark for both apps on 2026-12-07.
- **Rules 6, 9, 10:** its title is 16 px, its buttons are 29 px high, and their corners are 4 px.
- **Rule 1:** the sliders in View settings are the browser’s blue. Sliders in Library and Stash are gold.
- **Rule 17:** things that aren’t built say “Not available yet” in Authoring and “Coming later” in Research.

## Warnings and errors

| Authoring | Research |
| --- | --- |
| Caution<br><img src="pictures/a-foot.webp" width="440"> | Broken<br><img src="pictures/r-createfail.webp" width="440"> |
| Broken<br><img src="pictures/a-fail.webp" width="350"> | <img src="pictures/r-fail.webp" width="420"> |
| | <img src="pictures/r-status.webp" width="440"><br><img src="pictures/r-field.webp" width="440"> |

**Doesn’t match (rules 21, 25):** both apps still say “could not” far more often than “couldn’t”. Some Research messages use inside words, such as “audit tombstone” and “Preflight does not match the selected project”.

## Asking first

| Authoring | Research |
| --- | --- |
| Delete row opens the browser’s own box: “Delete this row?” | <img src="pictures/r-remove.webp" width="390"> |

**Doesn’t match (rule 19):** the browser’s own box still appears in both apps. It can’t be photographed here, but it was seen for Delete row in Authoring and Delete quote in Research. The code also uses it to discard Sorting changes (Authoring), and for comments, highlight groups, batches and older member controls (Research).

## After an action

| Authoring | Research |
| --- | --- |
| Not photographed: the messages exist, but none came up in this run | <img src="pictures/r-toast.webp" width="430"><br><img src="pictures/r-hide.webp" width="480"> |

**Doesn’t match:** Research shows one message as a small box and the other as a bar across the bottom. **Use the small box** near the thing that changed. Both apps already have one.

## Empty lists

| Authoring | Research |
| --- | --- |
| Nothing here<br><img src="pictures/a-empty.webp" width="325"> | Nothing here<br><img src="pictures/r-firstrun.webp" width="440"> |
| Nothing found<br><img src="pictures/a-nomatch.webp" width="330"> | Nothing found<br><img src="pictures/r-nomatch.webp" width="440"> |

**Doesn’t match (rule 22):** when a Library search finds nothing, Authoring only changes the count. It should say nothing matched and offer to clear the search. In Research, “Show all” does that, but the message is far from it and at 16 px.

## Loading

| Authoring | Research |
| --- | --- |
| <img src="pictures/a-loading.webp" width="400"> | <img src="pictures/r-loading.webp" width="440"> |

**Doesn’t match (rules 6, 23):** “Loading saved History…” is 16 px. Before the project arrives, the whole Authoring window is dark and empty.

## Text sizes

| Research, approved sizes above and 16 px below |
| --- |
| <img src="pictures/r-filters.webp" width="560"> |

**Doesn’t match (rule 6):** Topic, Export status, Logger and Text size. [Research #733](https://github.com/mbelinkie/vera-research-video-clips/issues/733) already covers the wasted space around some of them.

## The word “stash”

**Doesn’t match (rule 24).** Checked in Authoring’s code at main `7110b7fa`. Research has not been checked.

| Label | Where | Should be |
| --- | --- | --- |
| Show in Stash | Button on a comment whose row was stashed; screen-reader name of the picker in Stash | Show in stash |
| Row in Stash | Tag on a comment | Row in stash |
| Top of Stash | Screen-reader name of the first group in Stash | Top of stash |
| Add quote to Stash, Add still to Stash, Add audio to Stash, Add audio only to Stash, Close Stash | Older panels | …to stash, Close stash |

The first three are drawn this way in approved designs, but Matthew’s decision covers all buttons and labels. These already match: “Return to stash”, “Stash row”, “Stash words”, “Stash group”, “Stash selected” and the Stash tab. So do sentences such as “The original stays in Stash.”

## For later passes

| Area | What to fix | Pass |
| --- | --- | --- |
| Authoring header and settings | White Project settings, blue sliders | #1935 |
| Authoring script page | Selected words, row menu, Add a visual text, Delete row box | #1936 |
| Authoring Library | No message when a search finds nothing | #1937 |
| Authoring Stash | “Stash” in labels | #1938 |
| Authoring Comments, History, loading | “Stash” in labels, 16 px loading text, empty window while loading | #1939 |
| Authoring Sorting | Browser box for discarding changes | #1940 |
| Research Project settings, home | One-sided gold edge, “Coming later”, browser boxes for members | [Research #770](https://github.com/mbelinkie/vera-research-video-clips/issues/770) |
| Research Sources | 16 px filters, bar instead of box after Hide | [Research #768](https://github.com/mbelinkie/vera-research-video-clips/issues/768) |
| Research reading and logging | Serif label, highlight group browser boxes | [Research #771](https://github.com/mbelinkie/vera-research-video-clips/issues/771) |
| Research Library | 16 px filters, All / New / Mine, Delete quote box | [Research #769](https://github.com/mbelinkie/vera-research-video-clips/issues/769) |
| Research Chrome extension | Green button and teal edge (`#175b50`, `#53857d`) instead of gold | [Research #767](https://github.com/mbelinkie/vera-research-video-clips/issues/767) |
| Colors, sizes and corners | [The full list](comparison.md) | Each area’s pass |
