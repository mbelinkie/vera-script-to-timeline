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
- Stored in a nullable column, `production_notes_json`. With no notes it is
  NULL, and the snapshot fingerprint, the agent's manifest and `submission.json`
  leave the field out, so their bytes are today's. If the comment history holds
  no production note at all, it is not replayed.
- Over 512 KiB of notes (the document's own limit) the submission is refused
  with `production_notes_too_large`. Nothing is dropped silently.
- Migration **009**. 006 is #785 (PR #1999), 007 is #76, 008 is #1317.

### With PR #1999 (#785)

A Release there freezes an approved checkpoint, which can be older than the
script the comments are attached to. The reader therefore takes the frozen
document. If it is the saved head, the panel's status is used. If not, a note
counts as attached only when exactly the same words (token IDs and values) or
card are in the frozen document. The fingerprint uses the same "add the key only
when present" pattern, so both additions compose.

## 2. Compile

- The agent puts the frozen notes in `compiler-dependencies/v2` as an optional
  `productionNotes` array. Supplied metadata can never set it: the submission
  overrides or removes it, as with `hideEncodedBars`. The report's
  `dependenciesHash` and the signed package then cover the notes.
- Position: a word anchor is the first frame of its first word that has a time
  (a note on a stage direction takes the next spoken word in the row); a card is
  the card's first frame; a row is the row's first frame; a section break or a
  gap between rows is the start of the next timed row.
- Event: `script_marker`, `eventId = stableId("production-note:<document>:<thread>")`,
  `marker = {supportingItemId: threadId, text: note}`, `provenance.blockId` null.
  Text, position and version are not in the ID.
- A stale note, or one with no place in the programme, emits no event and one
  warning, `PRODUCTION_NOTE_OMITTED`. It never blocks a build.
- Resolve holds one marker per frame. Existing markers keep their frames and
  priority. A note whose frame is taken goes to the next free frame, so a note
  on a section's first word is not lost. Frame order, then creation order,
  decides between notes.

## 3. Package

`v2_package.py` recognises a note by recomputing its ID from the frozen
`productionNotes`, checks the text, and uses the first nonempty line as the name
and GREEN as the colour. Green is VERA's production-note colour; script markers
stay YELLOW. Every frozen note must have exactly one of a marker or a warning.

## 4. Update a finished timeline

- A fresh build makes a new timeline, so it cannot double a marker.
- The in-place update finds VERA's note markers by the ID in their custom data,
  at any frame. It removes those whose note is gone or stale, replaces changed
  ones and adds new ones. A marker without such an ID is never read as VERA's.
- If a person's marker is on the wanted frame, the note takes the next free one.
- A note that did not change is left as the editor has it. If the editor deleted
  its marker, it stays deleted. If only its position changed, the marker moves
  and keeps the editor's own wording and colour.
- Same length: notes are one more line in the update plan, agreed to like a row
  and recorded like a row (`production-notes`). It is offered only when every
  clip keeps its time; otherwise the plan says the notes were not updated.
- Length change: notes go with the grouped change, after the script's markers.
- Both paths read the markers back, before and after reopening.
- Row comparison ignores note markers, so editing a note never makes a row look
  changed.

## Not covered

Durations, assignees, status. Command-line builds have no comment store: they
write notes only when `compiler-dependencies.json` already carries them.
