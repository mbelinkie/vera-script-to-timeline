# #1888 spell check: what was seen

Full-window Chromium pictures from `49460d81fbb4714c486ea9b024259a67352e1ab1`, taken by the browser tests with
`VERA_SPELLCHECK_SHOTS=<folder>` set. All words are made up. Pictures 1 to 3 are the
rebuilt editor at 1280x800; picture 4 is the classic editor at 1280x720.

1. `1-squiggles.png`: red wavy lines under Zorvellan, Zorvellan's and both qwindles, and nothing else.
2. `2-menu.png`: right-click on "harbr" offers harbor, Add to project dictionary and Ignore, inside the window.
3. `3-after-adding.png`: both forms of Zorvellan are clear after one Add; both qwindles stay marked.
4. `4-classic-lower-third.png`: "quiett" is underlined in the Bottom Line box, under its own letters.

Typing in a 5,000-word script (100 rows), key press to next drawn frame, three rounds per run, runs alternated:

| Build | Median, ms | 95th percentile, ms | Long tasks per round |
| --- | --- | --- | --- |
| main, run 1 | 86, 99, 83 | 164, 167, 141 | 26, 26, 27 |
| with spell check, run 1 | 81, 77, 77 | 125, 113, 110 | 26, 26, 26 |
| main, run 2 | 77, 79, 80 | 111, 143, 139 | 26, 27, 26 |
| with spell check, run 2 | 85, 98, 89 | 143, 135, 157 | 26, 26, 26 |

The two builds overlap, so no slowdown was measured. This was the first commit of the takeover;
the later one only changed when the menu closes, where zoomed underlines sit, and dictionary retries.

Not checked: the right-click and the menu on a real Mac.
