# Add a file from this Mac (#85)

An Editor or Producer on the Mac install can choose a video, picture or sound,
see it checked, add it to the Library, and place a video or picture in the
script. The original is only ever read. Nothing copies, moves, uploads or
deletes it.

## How it works

1. **Choose.** `+ Add file` asks the host to open the Mac's own Open window
   (`src/local-file-chooser.ts`, the one replaceable Mac function). The browser
   gets back a one-use token and the file's name. No request can carry a path:
   any extra field is refused.
2. **Check.** The host reads the whole file for its SHA-256 and size, then has
   FFmpeg read its format, size and length and make small copies
   (`src/local-file-check.ts`). For a video, only the first 15 seconds of
   picture are decoded, so later damage is not noticed here. A sound is decoded
   in full, up to 30 minutes.
3. **Add.** Research records the file through its own registration routes
   (`src/local-file-research.ts`): name, fingerprint, sizes, a thumbnail and a
   short preview. The host keeps the location in a private folder beside its
   identity file, `local-files-<database name>`.
4. **Place.** The script stores a `media_reference` with the file's ID, in a row
   of its own. A video keeps its whole frame range.
5. **Find original.** After a move, the picked file must have the same SHA-256
   and size (the #945 rule). The script does not change: every clip that uses
   the file, in Stash or the script, keeps its identity and trim. The answer
   carries an `undo` ID. Sending it to `.../relink/undo` puts the previous
   location back as one step, also after a restart, and answers the ID that
   redoes it. No screen calls this yet (#592).

It is on only when the host runs on macOS with `VERA_RESEARCH_BEARER` set. The
account pilot never offers it. `FFMPEG_PATH` and `FFPROBE_PATH` override the
tools; FFmpeg must be version 6 or newer.

## Still to check on the Mac

Use a test project and throwaway files. None of this has been run on a Mac.

1. Start Research locally, set `VERA_RESEARCH_BEARER` (and `VERA_RESEARCH_URL`
   if it is not on port 43111), run `npm run serve:authoring` from a clean
   checkout, and open the project at `/next/?project=<id>`.
2. Click **+ Add file**. The Open window must appear **in front of** the
   browser, with no permission prompt. If it opens behind, only
   `local-file-chooser.ts` needs changing.
3. Press Cancel in the Open window. The Library returns to **+ Add file** with
   no message.
4. Open it again and press Cancel in VERA. The Open window closes.
5. Add one MOV, one JPEG taken on a phone held sideways, and one WAV. Each shows
   its details, then appears in the Library. The photo's thumbnail is upright.
6. Try files in Desktop, Documents, an external drive and an iCloud folder.
   macOS may ask to let Terminal read them; allow it and choose again.
7. In Research, open the same project's Sources. All three are there, once each.
8. Compare `shasum -a 256` and the modified date of each original before and
   after. Both are unchanged.
9. Place the video, then press Undo once. Place it again, reload, and check it
   is still there.
10. Quit the host, move the MOV to another folder, restart. The card says
    **Original not found on this Mac**. **Find original…** refuses a different
    file with the same name, and accepts the moved one.
