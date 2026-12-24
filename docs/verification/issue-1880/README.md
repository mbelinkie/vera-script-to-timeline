# Do the Authoring checks catch real visual faults? (#1880)

**Result.** Three of four deliberate faults were already caught. Hiding the empty Library's only button was caught by nothing.
The Library check now catches it. Looking at the full windows turned up no new defect.

## Faults and what catches them

Each fault was added to `frame.css` in a throwaway copy of `7ca99044`. The checks were the seeded page checks for the area, the
whole-window check from #1856, and the 17 locked regions of the script rows, Library, side panel, menus and footer, at both sizes.

| Fault | Rule added | Caught by | Not caught by |
|---|---|---|---|
| Clipped card action | `[data-z31-footage] [data-vmore]{clip-path:inset(0 70% 0 0)}` | Footage card check (`z31`): it cannot hover the ⋯ button | Locked regions |
| Cut-off row control | `#z20-script [data-rowmenu]{clip-path:inset(0 0 70% 0)}` | Row check (`z20`): it cannot hover the ⋯ button | Locked regions |
| Covering side panel | `#next-side-panel{transform:translate(-420px,0);z-index:9999}` | Whole-window check: "script scroller overlaps side panel". Locked region `s03.dfz-z20-section.default`, both sizes | The row and Library checks ran without noticing |
| Missing empty-state button | `[data-z43-status="empty"] button{opacity:0}` | **Nothing before. Now the Library check (`z43`)** | Its old text, size, focus and key checks; the whole-window check; locked regions |

The rules carried `!important`. Every copy was thrown away, and no fault reached a branch.

The first two are caught because the cut removes the middle of the button, where the test points. A smaller cut that leaves
the middle would still pass those two checks.

## The new check

`shown-control.mjs` asks two things of a control: is it painted, counting every parent's opacity, and do nine points belong to it:
its middle, and 1 px inside each side and each rounded corner? The Library check asks this of **Open in VERA Research** at both sizes
and after each resize. It also hides the real button, then cuts 70% and then 3 px off it, confirms each fault is caught, and puts the
button back. With the fault above, the check fails; without it, it passes.

## What the pictures show

Real app at `7ca99044`, Producer role, generated Harbor Lights project, Chromium 159. Claude looked at each picture beside the approved
design (`s03-r36`) at the same size. This is not the Producer's visual acceptance.

| Picture | What is there | Against the design |
|---|---|---|
| [Script, 1280x800](script-1280x800.png) | Header, script, cards and Library fit. Nothing overlaps or is cut off. The pointer is on the first footage card, so its ⋯, the row's ⋯, "+ Comment on row" and "+ Visual" show. | A blank strip of about 30 px sits below the header, where the design's header is taller (#1768). |
| [Script, 1024x768](script-1024x768.png) | Everything fits. The Library's Thumbnails slider moves to its own line. The still's small picture shows only "ENTRA" from its title. | Same blank strip. The slider and the cropped still match the design. |
| [Empty Library, 1280x800](library-empty-1280x800.png) | The message and its button are whole, the count is 0, and the filters are gone. | The card matches. Same blank strip. |
| [Empty Library, 1024x768](library-empty-1024x768.png) | The same, with the message on three lines. | The card matches. Same blank strip. |
| [Button hidden, 1024x768](fault-empty-button-1024x768.png) | A gap at the bottom of the card is the only sign that the button is gone. | This is the fault nothing caught. |

- At both sizes the search hint is cut off ("speakers, so…"), Comments and Show contributions show "—" in place of a count, and the
  On Camera card's ⋯ sits left of the footage card's. The design has the same cut-off hint and the same ⋯ position. This seeded page is not signed in,
  and comments need a signed-in session.
- The window was also viewed at 1152x784. Everything fits; the footage name shortens to "channel-light-…".

## The red Design fidelity run

[The run](https://github.com/mbelinkie/vera-script-to-timeline/actions/runs/51073885849/job/157720192627) failed on one state, the collapsed
Clip player at 1024x768: "page.screenshot: Timeout 30000ms exceeded". It was not this ticket's change. To photograph below the fold, Chromium briefly
makes the window 1x1, and the design spent up to 30 s laying itself out for that. `main` fixed this in `6fe1cd1f`, which the failing commit did not
have. Bringing in `main` brings the fix; that state then rendered twice with 0 px difference here. No threshold, reference or exception changed.

## What was dropped

The separate browser sweep repeated #1856's full-window pictures and ran only by hand, so it is gone. What is new stays: the painted-and-whole check,
its unit tests and this table.

## The full gate

A green hosted Validate run on the pull request's head commit replaces a local `npm run validate:fast`. This is the delivery rule: green required
CI on the exact head substitutes for the equivalent local gate, and only what CI lacks is run separately. The run is required, and review waits for it.
Results are in the pull request, because a commit cannot record its own checks.

`.github/workflows/validate.yml`, compared with `scripts/validate-fast-lib.mjs`, for this pull request, whose files select every area:

| `validate:fast` | Hosted Validate |
|---|---|
| Generated contracts, TypeScript lint and types, Python lint and types | The same commands, in the Fast gate |
| Fast TypeScript tests | Every workspace's full tests, including those the fast set leaves out, and the same root script tests |
| Fast Python tests | The full Python suite in six parts, slow tests included |

What it does not cover:
- **27 macOS sandbox tests** in `tools/mac-bridge/test_sandbox_core.py` are skipped, because the hosted machines run Linux. This ticket does not touch that code.
- It runs on Linux, not a Mac, and tests the head commit merged with `main`, as GitHub does for pull requests.
- It does not run `scripts/verify-fast-workspaces.mjs`, which only checks that each workspace has a fast test script.

## Not proven

- Only the regions and page checks named above met the faults, not every check in CI.
- Only the empty Library's button has the new check. Other controls can still be hidden this way unless their own check tests opacity.
- The Viewer role, menus, dialogs, large text and real footage were not looked at.

```sh
node --test scripts/df-lift/shown-control.test.mjs
npm run test:ci
npm run df:next-acceptance:only -- z43-library-states
npm run fidelity:gate -- --region s03.dfz-z55-player.collapsed --viewport 1024x768 --workers 1
```
