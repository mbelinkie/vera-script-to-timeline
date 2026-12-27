VERA · S03 INTEGRATED AUTHORING · RECORDING STATUS R6.3 · STATIC 

# Recording status r6.3: the script after the presenter records

 What still needs recording, and what happens when you change a line that is already recorded. Revised from r6.2, which is unchanged. Every picture here is redrawn from the same r36 window, wide (1400 × 1000) and small (1024 × 768), at 100%. **Status: approved by Matthew, 22 Dec 2026.** 
 CHANGES FROM R6.2 
## What’s different

- **OC RESUMES uses the empty picture slot.** Options A and B are gone, and the older, taller chip is replaced everywhere.
- **Only the missing words.** “Presenter video needed” quotes, and highlights in the script, just the words with no picture.
- **Nothing cut off without “…”.** Changed words stay visible when the list is filtered.
- **Three new states:** before the first shoot, everything recorded, and no matches.
- **First and last words** for passages with no recording, instead of only the first sentence.
- **No presenter name** in VERA’s messages.
- **Jump cuts:** deleting an on-camera sentence now follows the Presenter takes rules (Part 4).
- **A roomier Recording list** with one short line under each quote, filtered or not.
- **Gold outline** around the selected entry, instead of a gold edge on one side.
- **The confirmation shows your edit** as you type it.
- **The margin marker explains itself** on hover or focus.
- **Written rules** for fast typing, several sentences at once, and typing the original words back. PART 1 · CHANGING A RECORDED SENTENCE 
## Confirm first, then the edit applies

- The first change to the words of a recorded sentence is held, and a confirmation opens under it. A light tint shows the whole sentence that would switch to temporary voiceover.
- After Continue, the whole sentence is underlined and a marker appears in the margin. Hover or focus it to see that temporary voiceover is in use. Click it to compare or restore, as designed in r5.1.
- “Don’t warn me again” is personal and applies to this project. It can be turned back on in View settings. C1 
**Before · 1400** Recorded 14 Nov. 
(`assets/rs63/before-1400.png`)
 C1 
**Before · 1024** 
(`assets/rs63/before-1024.png`)

 C2 
**Typing “third” over “second” · 1400** The edit is held. The line under the title shows it, and updates as you type. 
(`assets/rs63/attempt-1400.png`)
 C2 
**Typing “third” over “second” · 1024** 
(`assets/rs63/attempt-1024.png`)

 C3 
**After Continue editing · 1400** Recording goes from 9 to 10. 
(`assets/rs63/after-1400.png`)
 C3 
**After Continue editing · 1024** 
(`assets/rs63/after-1024.png`)

 C4 
**Hovering the margin marker · 1400** New in r6.3. It opens above, so the sentence stays readable. 
(`assets/rs63/bead-1400.png`)
 C4 
**Hovering the margin marker · 1024** 
(`assets/rs63/bead-1024.png`)

 C5 
**Warnings off · 1400** A second edit applies at once. Recording goes to 11. 
(`assets/rs63/warnoff-1400.png`)
 C5 
**Warnings off · 1024** 
(`assets/rs63/warnoff-1024.png`)

 PART 2 · RECORDING PANEL 
## What still needs the presenter

- One entry for each passage, in script order, with a count for each section.
- A row that was never recorded is one entry, however long the list gets. If any part of it is on camera, it’s listed as On camera, because presenters record whole rows.
- Passages with no visual chosen don’t count as On camera or Voice only. Picture-change counts and runtime don’t appear in this view. F1 
**All passages · 1400** 
(`assets/rs63/A1-1400.png`)
 F1 
**All passages · 1024** 
(`assets/rs63/A1-1024.png`)

 F2 
**Filtered to On camera, first entry selected · 1400** Only the words with no picture are quoted and highlighted. 
(`assets/rs63/A2-1400.png`)
 F2 
**Filtered to On camera, first entry selected · 1024** 
(`assets/rs63/A2-1024.png`)

 F3 
**No matches · 1400** Clear stays in the count bar. 
(`assets/rs63/none-1400.png`)
 F3 
**No matches · 1024** 
(`assets/rs63/none-1024.png`)

 F4 
**Everything recorded · 1400** Filters are hidden because there’s nothing to filter. 
(`assets/rs63/done-1400.png`)
 F4 
**Everything recorded · 1024** 
(`assets/rs63/done-1024.png`)

 F5 
**Before the first shoot · 1400** Each entry shows the first and last words of its passage. One line of introduction goes away after the first recording. 
(`assets/rs63/unshot-1400.png`)
 F5 
**Before the first shoot · 1024** 
(`assets/rs63/unshot-1024.png`)

 PART 3 · OC RESUMES 
## When the presenter’s picture is missing

- Here a cutaway now ends earlier, so the presenter is back on screen for words recorded as voice only. The voice is still valid. Only the video is missing.
- The photo becomes an empty dashed slot with a warning. The chip keeps its size and its Wide / Tight control.
- “Review takes…” appears when there are takes for these words, and “Reselect cutaway range” when a cutaway caused the gap. N 
**Nothing missing · 1400** For comparison. 
(`assets/rs63/normal-rest-1400.png`)
 N 
**Nothing missing · 1024** 
(`assets/rs63/normal-rest-1024.png`)

 W1 
**Picture missing · 1400** 
(`assets/rs63/C-rest-1400.png`)
 W1 
**Picture missing · 1024** 
(`assets/rs63/C-rest-1024.png`)

 W2 
**Picture missing, hover or focus · 1400** 
(`assets/rs63/C-hover-1400.png`)
 W2 
**Picture missing, hover or focus · 1024** 
(`assets/rs63/C-hover-1024.png`)

 PART 4 · RULES 
## Behavior the pictures can’t show

- **Fast typing.** Anything typed while the confirmation is open joins the held edit, including spaces. Continue applies all of it once. Cancel discards all of it. Both return the cursor to the script. Pasting, cutting, deleting and autocorrect work the same way.
- **What’s changing.** The line under the title shows the held edit, with the old words and then the new ones, and updates with every keystroke. It shows whole words. If you only add words, it says Adding and quotes them. If you only delete words, it says Removing and quotes them. It takes up to two lines, and longer text is shortened in the middle with “…”.
- **Several sentences at once.** One edit gets one confirmation, and every affected sentence is tinted. Wording: “Change 3 recorded sentences? These sentences were recorded on 14 Nov. If you change them, all three switch to temporary voiceover until they’re recorded again. The original recordings are kept, and you can restore each one from the margin.” If the recording dates differ, leave the date out.
- **Deleting a whole recorded sentence.** Wording: “Remove a recorded sentence? The recording is kept, and you can put the sentence back from the row menu.” That’s “Removed recorded sentence…” in the row’s ⋯ menu, as designed in r5.1. It adds nothing to the Recording list.
- **Jump cuts from deleting.** Deleting a recorded sentence between two on-camera sentences follows the same rules as Presenter takes. With Avoid jump cuts on, VERA changes the framing on one side to hide the cut, in the same Undo step, and never changes framing set by hand. If it can’t hide the cut, or the setting is off, “⚠ jump cut” appears in the script before the next sentence, and the cut is counted under To fix in Presenter takes. There’s no warning when a cutaway covers the cut or the words are voice only. It isn’t in the Recording list, because nothing needs recording.
- **Presenter’s name.** VERA’s messages never use it. They say “the presenter” or “This sentence was recorded”.
- **Edits that don’t change the spoken words.** Capitalization, punctuation and spacing never open the confirmation or affect the recording, even when they split or join sentences (r4.1).
- **Typing the original words back.** If the spoken words match the recording again and the recording is available, it returns by itself: the underline, marker and list entry go away. If the recording is offline, the sentence stays Rewritten.
- **Restoring.** The comparison, playback, Undo, and the message for an offline recording are as designed in r5.1 and r5.
- **Margin line.** Green runs beside every line of text with a recording, including rewritten sentences, because their original recording is kept. The amber underline and marker show what needs recording again. No line means there’s no usable recording.
- **Margin marker.** Its label opens above, so it doesn’t cover the sentence, or below if there’s no room. It can be reached by keyboard, and its click target is at least 24 × 24 even though the icon is smaller. If the recording is offline, the label says so instead of offering to restore it.
- **OC RESUMES explanation.** It opens on hover or keyboard focus. It stays open while the pointer or focus moves into it, and clicking the warning holds it open. Esc closes it.
- **Entry details.** Each entry has one short line under its quote. The full explanation is in the margin marker and the OC RESUMES popover, and isn’t repeated in the list.
- **Long quotes.** An entry shows up to two lines. A passage with no recording shows its first words, “…”, and its last words, so you can see where it starts and ends. If it fits, it’s shown in full. Other entries end in “…” if there’s more. If the changed words would be cut off, the quote starts later, with “…” in front, so they stay visible.

## Decisions behind this design (Matthew, 21-22 Dec 2026)

- OC RESUMES uses option C, the empty dashed slot with a warning. The chip keeps its size.
- Picture-change counts and runtime stay out of this view.
- Visual not chosen is neither On camera nor Voice only.
- One entry per never-recorded row, even in a very long list.
- Don't warn me again is personal, per project, and reversible in View settings.
- Quotes and highlights cover only the words missing video.
- Unrecorded passages show first words, an ellipsis, then last words.
- The selected entry has a full gold outline, not a gold edge.
- The confirmation shows the held edit and updates as you type.
- Jump cuts from deleting an on-camera sentence follow the Presenter takes (TL#124) rules.
- No interactive prototype. Matthew tries the edit confirmation in the running app.
