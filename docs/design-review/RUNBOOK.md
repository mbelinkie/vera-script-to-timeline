# Design review in Chrome

How to compare the running VERA apps with the approved designs, one screen at a time. The pixel
gate checks crops; this review checks whole screens and behavior, which is where the misses have
been. What to review is in [INVENTORY.md](INVENTORY.md).

## When the full review starts

Start when every line is true. Check with `gh`, not from a status report.

1. mbelinkie/vera-research-video-clips#626 is closed (old Review workbench gone).
2. The screen tickets are closed:
   - Research: #519, #630, #733, #734, #735
   - Authoring: #1148, #1149, #1150, #1151, #1157, #1170, #1171, #1174, #1184, #1658, #1768, #1856
3. mbelinkie/vera-research-video-clips#287 is closed: both modes open from one address. It waits on
   mbelinkie/vera-script-to-timeline#1256.

```bash
for n in 626 519 630 733 734 735 287; do gh issue view $n -R mbelinkie/vera-research-video-clips --json number,state,title -q '"RS#\(.number) \(.state) \(.title)"'; done
for n in 1148 1149 1150 1151 1157 1170 1171 1174 1184 1658 1768 1856; do gh issue view $n -R mbelinkie/vera-script-to-timeline --json number,state,title -q '"TL#\(.number) \(.state) \(.title)"'; done
```

**Fallback: 6:00 pm ET, December 25, 2026.** If anything is still open, start anyway and review each
app at its own address with the commands below. Skip screens whose ticket is open and list them as
not reviewed. When #287 lands, recheck only sign-in, Home, the header and the Research | Authoring
switch at the shared address.

## Set up

Synthetic data only. Use the Node version in `.nvmrc`; the Authoring seed hangs on Node 26. Run
`npm ci` and `uv sync --frozen` here. For Research, make a separate worktree of its repository, then
run `npm ci` and `npm run build:web` there. Never switch branches in a main checkout.

```bash
node docs/design-review/serve.mjs --designs --design-port 4701 --port 4704 --viewer-port 4705 --authoring
node docs/design-review/serve.mjs --designs --design-port 4702 --port 4703 --research <Research worktree>
```

Run one app and one browser at a time, and stop both when done. Leave test and fidelity suites to
CI. Authoring takes about 5 minutes to seed. Each command prints a designs address (every locked design,
hash-checked) and an app address that signs in by itself. Authoring also prints the Viewer's own
address, `http://127.0.0.1:4705/sign-in/viewer`. Both can be open in one browser: keep `localhost`
for the Producer and `127.0.0.1` for the Viewer, because cookies ignore ports.
`--mode` picks a Research fixture, such as `home-many` or `library-export`.

## Review one screen

1. **Confirm the design.** Use the revision in the inventory. If a newer approval exists, update the
   inventory first. The bar with a dot and an address at the top of a mock-up is a drawn browser
   window, not part of the app.
2. **Capture both sides** at 1280×800 and 1024×768, then open the sheets.
   ```bash
   node docs/design-review/capture.mjs authoring --app http://localhost:4704 --designs http://localhost:4701 --out <dir> --only stash
   node docs/design-review/capture.mjs research --root <Research worktree> --app http://localhost:4703 --designs http://localhost:4702 --out <dir> --only sources
   ```
   Add a missing screen to `pairs.json`. If the app side is empty or half loaded, check
   `uptime` and capture again when the load is below the number of cores. Record it only if it repeats.
3. **Whole screen first.** Write down where the first content row starts on each side. Then check
   layout, spacing, wasted space, missing or extra controls, copy, type size and color.
4. **Then use it** in Chrome, with the design open in the next tab at the same size: every button and
   menu, hover, keyboard focus, empty, no results, loading, error, long text. Scroll down, then open
   a panel: the place must be kept.
5. **Then sizes:** 1920×1080, and 760 wide. The designs stop at 1024, so below that only check that
   nothing is unreachable or overlapping.
6. **Class each difference:**

   | Class | Means | Do |
   | --- | --- | --- |
   | Fix | The design is clear and the app differs | Fix, or comment on the owning ticket |
   | Already approved | Listed in `design/fidelity/exceptions.json` with a Producer link | Cite it, move on |
   | Real data | Names, counts, dates or pictures differ because the seed differs | Move on |
   | Producer question | Designs disagree, or the app has something no design shows | Ask, with a recommendation |

7. **Fix** in one small PR per screen, only when no Zodex ticket or open PR owns the file. Otherwise
   comment on that ticket with sizes, measurements and the cause.
8. **Recheck** the same screen, same sizes, after the fix merges. The review of a screen is done when
   its new sheets show no unclassed difference.

## Scripted, and not

- **Scripted:** hash-checked designs, seeded apps, sign-in, side-by-side sheets. The tools judge nothing.
- **Needs eyes on the images:** steps 3 and 6. Read every sheet, even when CI is green.
- **Needs hands in Chrome:** step 4. Claude in Chrome if it is connected; otherwise a short Playwright
  script with `channel: "chrome"`.

## Why the pixel gate misses things

- Whole-window ("overview") regions only report. They can never be locked.
- Locked crops cover single parts. Space between parts belongs to nobody.
- The gate compares positions with the drawn browser window included, so it can reward a wrong
  layout. That is how Authoring got a 30 px blank band under its header.
- It captures after loading ends, so it cannot see a slow or blank screen.
