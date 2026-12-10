# Comment types, editing and delete, approved design r2

Approved by the Producer on 2026-12-09 (mbelinkie/vera-script-to-timeline#1278, with #1075 and #1351).
It is the source for three comment types in Authoring's comment rail and script (comment, citation, production note), for editing your own messages with earlier versions kept, and for deleting your own messages. Everything else about comments is as S03 Integrated Authoring r36 draws it.

Rules settled with the Producer in r1 and r2:

- The type is chosen in the composer before the first post and can't change afterwards. To change it, delete the comment and add it again. Replies have no type.
- Citation: indigo `#56609a` (wash `#e6e7f0`), double underline, "Citation" pill, no reply box. Production note: the green "Approved" token (`#1f5a33` on `#eaf5ed`, open `#dcefe0`), dashed underline, "Production note" pill. Comments keep r36's yellow and solid underline. Colour is never the only cue.
- Citations and production notes can be open, resolved or stale. A stale one still shows Reattach… to Editors and Producers.
- All three types are open to every role, Viewers included.
- One open thread per type on the same words; a type already there is greyed out in the composer. Two types on the same words stack their underlines, stripe their washes, open the older thread on click, and link to each other with "Also on these words".
- Everyone edits only their own messages, in any state. "edited" opens earlier versions, newest first, for anyone who can see the thread. A failed save keeps the text. Editing sends no notifications.
- Everyone deletes only their own messages, after "Delete this comment?". A deleted message goes with its earlier versions. A deleted first message with replies becomes "Comment deleted"; a reply disappears; a thread with no replies leaves the rail and the script.
- No type filter in the rail.

Checks: the harness's own Run checks passed 70 of 70 at 1280×800 and 1024×768 (2 notes: the citation wash is near r36's held-selection blue, ΔE 4.1, and both show at once only while reattaching a citation; header, toolbar, Library, Stash and visual cards are inert), run independently on 2026-12-09 from a fresh unzip. Focus moves are checked as requested only; check them in a focused browser window during the build.

[Handoff ZIP](tl1278-comment-types-r2-approved.zip), SHA-256 `23322c644c832b5fa93c6737be81a041d2187d0e034dd96189740b4363d88240`.
Open `exports/TL1278-r2/TL1278 Comment types r2.dc.html` (SHA-256 `4fc3a29e2a07f115062a8366e2a9f187cd4faa79c700d7bb26ce1c635e70f12b`). It loads `support.js` from the same folder. `DESIGN DECISIONS.md` in the ZIP has the full decision log (1–28) and spec entry.

A locked file is never edited. A revision is a new file.
