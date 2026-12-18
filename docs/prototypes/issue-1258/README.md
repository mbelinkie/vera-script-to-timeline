# Import from other projects, approved design r3

Approved by the Producer on 2026-12-08 (mbelinkie/vera-script-to-timeline#1258, with Research RS#276).
It is the source for importing items from one VERA project's Library into another, in both modes: the import dialog (search, filters, ticks, Show ticked, preview), importing and its outcomes (success toast and "Imported just now", all already here, failed, connection dropped with Check again, items changed or deleted before import), the "From <project> · <name> · <date>" mark on cards and in the item detail, Research's arrivals strip, and Authoring's Library sidebar with imported stills and audio and placing from results.

Rules settled with the Producer during the three rounds:
- Importing needs Producer, Editor or Researcher in both projects, checked on the server at import time. A Viewer of the other project can search and open its items but can't tick them.
- On success the dialog closes; the Library filters to "Imported just now (N)" and a toast gives the count. There is no Done step.
- If the connection drops, VERA says the import may have finished and offers Check again. Repeating an import never adds anything twice.
- An item changed in its own project before Import is imported at its latest version; a deleted one is skipped. Both are counted in the toast.
- Closing the dialog clears the ticks. One import takes up to 500 items.
- Imported audio is placed on selected words as one audio cue, exactly as S17 Audio cues r11 places a Library sound. A still is placed as r36's Still Image visual. A quote is placed as a quote.
- Proposals accepted with r3: Show gains Stills and Audio in Authoring; at 1024 Authoring's sidebar folds Logged by, Label, From and Usage into a Filters button; placing from results uses two layers (the import dialog steps aside for r36's Place in script card).

Checks: the harness's own Run checks passed 362 of 362 in both modes at 1280×800 and 1024×768, including the keyboard-focus checks, run independently on 2026-12-08 from a fresh unzip.

[Handoff ZIP](tl1258-import-r3-approved.zip), SHA-256 `92274ef69c0cc00a54f453818a554cd13addc117e1d6f28a07aa2f36db6bf104`.
Open `exports/TL1258-r3/source/TL1258 Import from other projects r3.dc.html` (SHA-256 `9826d4587bbfe3b75a57da6f7e2c0dbfe45e5925452a8f4413c4c837fc0220b6`). It loads `support.js` and `assets/` from the same folder. The standalone `TL1258 Import from other projects r3.html` opens offline. The script column in Authoring is a labelled stand-in; r36 governs it.

A locked file is never edited. A revision is a new file.
