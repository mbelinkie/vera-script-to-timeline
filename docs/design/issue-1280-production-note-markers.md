# Production notes become Resolve markers (#1280)

A production note is a comment thread of type `productionNote`. A build writes
each one as a point marker on the Resolve timeline. Citations and ordinary
comments write nothing. Spec: section 6.13.

## 1. Freeze at submit

- `ProjectBuildSubmissionService.submit` reads the notes in the transaction
  that inserts the job. It is SERIALIZABLE, so script, settings and notes come
  from one snapshot. Nothing reads the comment store again for that job, so a
  later edit cannot change it, and it does not make the job stale.
- Frozen per note, in creation order: `{threadId, note, anchor, status}`.
  `note` is the first message. Replies are not part of the note.
- `status` is the one the comments panel shows: the live check when the thread
  has selection evidence, otherwise the saved one. `getComments` and the build
  share that code.
- A **resolved** note is dismissed: no marker and no warning.
- Stored in a nullable column, `production_notes_json`. If the
  script never had a production note it is NULL, and the snapshot fingerprint, the agent's manifest and `submission.json`
  leave the field out, so their bytes are today's, and the comment history is not even replayed. Once
  the last note is resolved it is `[]`, so an update knows to remove the marker.
- Over 512 KiB of notes (the document's own limit) the submission is refused
  with `production_notes_too_large`. Nothing is dropped silently.
- Migration **009**. 006 is #785 (PR #1999), 007 is #76, 008 is #1317.

### With PR #1999 (#785)

A Release there freezes an approved checkpoint, which can be older than the
script the comments are attached to. The reader therefore takes the frozen
document. If it is the saved head, the panel's status is used. If not, a note
counts as attached only when its own target is in the frozen document: the same
words (token IDs and values), the same card, the same row, or the same two rows
still next to each other. The fingerprint uses the same "add the key only
when present" pattern, so both additions compose.

## 2. Compile

- The agent puts the frozen notes in `compiler-dependencies/v2` as an optional
  `productionNotes` array. Supplied metadata can never set it: the submission
  overrides or removes it, as with `hideEncodedBars`. The report's
  `dependenciesHash` and the signed package then cover the notes.
- Position: a word anchor is the first frame of its first word that has a time
  (a note on a stage direction takes the next spoken word in the row), counted from the start of an accepted
  Resolve trim; a word trimmed away is not in the programme. A card is
  the card's first frame; a row is the row's first frame; a section break or a
  gap between rows is the start of the next timed row.
- Event: `script_marker`, `eventId = stableId("production-note:<document>:<thread>")`,
  `marker = {supportingItemId: threadId, text: note}`, `provenance.blockId` null.
  Text, position and version are not in the ID.
- A stale note, or one with no place in the programme, emits no event and one
  warning, `PRODUCTION_NOTE_OMITTED`. It never blocks a build.
- Resolve holds one marker per frame. Existing markers keep their frames and
  priority. A note whose frame is taken goes to the next free frame, so a note
  on a section's first word is not lost. With none free before the end it takes
  the nearest earlier one; with none at all it is omitted with the warning.
  Frame order, then creation order,
  decides between notes.

## 3. Package

`v2_package.py` recognises a note by recomputing its ID from the frozen
`productionNotes`, checks the text, and uses the first nonempty line as the name
and GREEN as the colour. Green is VERA's production-note colour; script markers
stay YELLOW. Every frozen note must have exactly one of a marker or a warning.

## 4. Update a finished timeline

- A fresh build makes a new timeline, so it cannot double a marker.
- The marker's custom data is the usual stamp plus `"productionNote": true`. The
  in-place update finds VERA's note markers by that, at any frame. A marker
  without it is never treated as a note.
- **No `productionNotes` field means unknown, not none.** The update then leaves
  every note marker alone and says so. An empty array means none.
- Each note is looked up by ID on the live timeline before anything is added. A
  note that did not change is left as the editor has it. If the editor deleted
  its marker, it stays deleted. If only its position changed, the marker moves
  with the editor's own wording, colour and duration. A length change also keeps
  the distance the editor had shifted it by.
- A second live copy of a note marker is removed only after a named "yes".
- A note that is gone, stale, dismissed or changed has its marker removed or
  replaced, and the plan and report name it. If the editor had reworded that
  marker, the plan says so first and the archive copy keeps the old one.
- Every live marker that is not being removed is an occupied frame.
- Same length: notes are one more line in the plan, agreed to like a row and
  recorded as `production-notes`. It is there only when a marker would really
  change and every clip keeps its time. It is "in conflict", so it must be named,
  when it would replace or remove wording the editor changed.
- Length change: notes go with the grouped change. Order: take off the note
  markers that will change, place the script's markers, add the notes.
- Both paths read the note markers back, before and after reopening.
- The next baseline takes its notes from the build whose notes were applied. An
  update that was told nothing about notes carries the earlier ones on.
- Row comparison leaves note events out of both rows and unowned events.

Both command-line tools print `PRODUCTION_NOTE_OMITTED` warnings.

## Not covered

Durations, assignees, status. Command-line builds have no comment store: they
write notes only when `compiler-dependencies.json` already carries them.
Warnings are not shown on the web build status, which only carries music ones.

## Review before coding

A fresh agent attacked the first draft. All eleven findings were accepted.

| Finding | Settled by |
| --- | --- |
| A stale note would block packaging: the diagnostic list is closed | an exact case in `presenter_warning_validation.py` |
| An update without note data would remove every note marker | missing means unknown |
| A length change could fail after clips moved, on a frame an old note holds | the order in section 4, simulated in the precheck |
| The next baseline forgot the notes, so a marker could double | baseline takes the applied notes; look up by ID first |
| Nobody saw the warning; a dismissed note vanished silently | both tools print it; the plan and report name removed notes |
| An older Release lost row and gap notes | all four anchor kinds are checked |
| A shifted note blocked every length change | notes are left out of unowned events too |
| A note could hit an old script marker | every remaining live marker is occupied |
| An update that changed nothing ended as STOPPED | the line exists only for a real change |
| The editor's rewording was lost without notice | conflict line, warning, archive copy |
| The next free frame could pass the end | search backwards, then omit |

## Review of the code

A second fresh agent reviewed the code and found eight defects. All are fixed
and tested: a note over 4,096 characters blocked the build; frames ignored an
accepted narration trim; an extra copy of a marker went without a word; a marker
moved or lengthened by hand was reset; the prompt could not take "Production
notes"; a dismissed last note read as "unknown"; an update without note data
forgot deleted markers; unreadable markers were noticed only after a change.
