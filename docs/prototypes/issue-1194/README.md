# S17 audio cues, approved design r11

Approved by the Producer on 2026-12-08 (mbelinkie/vera-script-to-timeline#1194).
It replaces S17 r10 (#61) as the source for audio cue screens: placing a cue, trim and timing, fades and level, and the supplied graphics panels.

r11 is r10 with the old role markup removed and nothing else changed. That markup was left over from r2 to r9 and no state could reach it: the role chooser, the SFX/AMB/♪/DLG roles, the word-pick bar, the MUSIC / A5 audio card, the "Overlaps narration" box and the per-role mix notes. An independent check rendered every state, 14 states at 1280×800 and 1024×768, and r11 matches r10 on screen
(see the ticket comment of 2026-12-08). The author never picks a sound type ("audio is just audio").

Levels as drawn: ♪ cues offer Full / Low, default Full. Footage offers Full / Low / Off, default Off.

The component still names a ♪ cue's internal kind `"music"`. That word never appears on screen, and it is not a sound type: don't build on it as one.

[Handoff ZIP](s17-audio-cues-r11-approved.zip), SHA-256 `3fe849d5f477e0279dd453b81cbb42d6d7c7dd2674db9487c21c8420fa2c3ee1`.
Open `exports/S17 Audio cues r11/S17 Audio cues r11.dc.html`. It loads `support.js` from the same folder, which is byte-identical to r10's. `SHA256SUMS` inside the ZIP covers both files.

A locked file is never edited. A revision is a new file.
