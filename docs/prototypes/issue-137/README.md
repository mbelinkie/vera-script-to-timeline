# #137 Shared S03 Review Foundation: revision record

**r14 is the approved design** (Producer, December 10, 2026). The earlier revisions were
never accepted. [closeout.md](closeout.md) lists what is proved about r14 and why #137
is still open.

## Provenance

- **r6** (`r6.dc.html`, `export r6.html`, `support.js`) was committed earlier.
- **r7 to r11** were exported on December 3, 2026 from the Claude Design project "VERA design feedback" (`011eee38-8b6b-48aa-a154-d6c0060d4f23`). They were taken from a Project archive export (1,411 files; ZIP SHA-256 `8c297e7f678397734c225233f8a2e542499356e79a29ebe0c018da04bd20c668`, 576,814,228 bytes), because standalone Claude Design closes on December 14.
- **Archive check:** the archive's r6 DC, r6 export and `support.js` match the committed copies byte for byte.
- **Runnable exports:** Claude Design produced them only for r7, r8 and r9. r10 and r11 exist only as DC sources.
- **r10 and r11 import other pages:**
  - r10 imports `S03 Outline Sorting Comparison r10`.
  - r11 imports `S03 Outline Sorting Comparison r11`, which imports `Script to Timeline - issue 128 S03 v3 read-only renderer`.

  These pages are included here under their exact names so the imports resolve from this folder. The #128 renderer also links `issue32-shared-system-v1.0.0.css`, copied byte-identical from `issue-140/` (it also matches the archive's copy). r11 differs from r10 only in that import line. Outline r10 also loads thumbnails by dynamic path; those stay in the archive.
- **r12** (`r12 C17 checkpoint.dc.html` and its build note) was downloaded on December 9, 2026 as a single file from the same Claude Design project, using the file's own Download option. Chrome cut the saved name to `.dc.h`; it was renamed back to the project's exact name and the bytes are unchanged. r12 is a C17-only checkpoint built on r11, and its note lists what changed. It imports no other pages and needs only `support.js`, which matches the project's copy byte for byte.
- **r13** (`r13.dc.html` and `Issue 137 r13 build note.md`) was received on December 10, 2026 as `137 r13.zip` from the same Claude Design project. It applies the seven fixes in `docs/investigations/issue-1403/design-fix-brief.md` and the Producer's December 10 decisions, and restores every example and both combined reviews that r12 had hidden. Its `support.js` matches the copy here byte for byte, and it imports no other pages. The zip also held the project's own copies of `S03 spec.md` and `S03 design decisions.md`; they are not archived here, because the repo's spec is the source. The check against the review rules is in `Issue 137 r13 check.md`.
- **r14** (`r14.dc.html` and `Issue 137 r14 build note.md`) was received on December 10, 2026 as `137 r14.zip` from the same Claude Design project. It is r13 with the three fixes in the r13 check's follow-up prompt (I01's neutral row frame, O08's Unbounded copy, C12's S05 offline line) and nothing else: the page differs from r13 in exactly three lines. `support.js` in the zip matches this folder's copy byte for byte; the zip's `S03 spec.md` and `S03 design decisions.md` are r13's reference copies with only an r14 entry appended to each (the three fixes and C07 staying one decision), so they are not archived.
- **Build report:** `Issue 137 build report.md` is the project's own report on the r4 correction pass, kept as written.

## Fresh-checkout smoke check

1. From this folder run `python3 -m http.server 8137 --bind 127.0.0.1`.
2. Open each of `Shared S03 Review Foundation - issue 137 export r7.html`, `export r8.html` and `export r9.html`. Each should show the harness (Surface, Adapter, Viewport, Scenario list C01 onward).
3. Open `Shared S03 Review Foundation - issue 137 r11.dc.html`. The page should list the three surfaces (Review scenarios, Transitions pilot, Outline sorting). Its network log should show `support.js` and `S03 Outline Sorting Comparison r11.dc.html` loading with 200.
4. On the Outline sorting surface, expand a sorting row. The embedded #128 renderer should show narration, and the page should request `Script to Timeline - issue 128 S03 v3 read-only renderer.dc.html` and `issue32-shared-system-v1.0.0.css` with 200.
5. To run the review self-test, open `r10.dc.html` or `r11.dc.html` with `?surface=review&selftest=1` (source line ~4659). The checks start automatically and leave their results in `window.__selftest` and the on-page report. Do not use the outer `Run checks` button at the default URL: r10 and r11 open on the Outline sorting surface by default, so that button tests a hidden review surface and reports false failures. Use `?selftest=pilot` for the transitions pilot checks.

**Run on December 3, 2026:**
- Steps 1–3 passed, with no console errors.
- Step 4: both files return 200 when fetched directly. The in-page row expansion was **not** checked.
- Step 5 was **not** completed: the checks did not finish in a hidden background browser pane.

**r12 check, December 9, 2026:** served from this folder, `r12 C17 checkpoint.dc.html?surface=review&scenario=C17&adapter=s05` showed the C17a outbound Blocked view, matching the Claude Design copy.

**r13 check, December 10, 2026:** served from this folder with `python3 -m http.server`, `r13.dc.html?surface=review&scenario=<ID>&adapter=i123|s05` rendered every example in both adapters with no network request outside this folder.

**r14 check, December 10, 2026:** served the same way, `r14.dc.html?surface=review&scenario=<ID>&adapter=i123|s05` rendered every example in both adapters.

This procedure checks startup and file resolution only. #137's acceptance criteria apply to the successor foundation (r12 onward), not to this archive.

## Known issues in the archived revisions (left as built)

These are recorded on #137 for r12 onward. Fixing them here would break the byte-identical record.
- r10/r11 outer `Run checks` runs against the hidden review surface (see step 5).
- Expanding a sorting row in the imported #128 renderer installs a document-wide horizontal scroll lock. Afterwards, the 1280-wide Review scenarios surface can no longer be scrolled to its right edge at narrower windows.
- r8 dropped r7's transition-check assertions for close-button focus and for the cut-marker count after appending a row.

## Files added

| File | Bytes | SHA-256 |
| --- | --- | --- |
| `Shared S03 Review Foundation - issue 137 export r7.html` | 3817423 | `3e5001728ba95ddae2ee6037c4cf44c02add5c6cdb4ed0ef77d393b7e0eb8dd9` |
| `Shared S03 Review Foundation - issue 137 r7.dc.html` | 3683847 | `10a4fdea26823b089fd39086051f38c212265ca51b6d3b0ce55b574366e69f99` |
| `Shared S03 Review Foundation - issue 137 export r8.html` | 3844608 | `554fe7599543d14b5af5b9855caf2a79c250651c81ec462faedf1cf990374e8a` |
| `Shared S03 Review Foundation - issue 137 r8.dc.html` | 3709153 | `0886d8bd3d840d1da6521e409f98eb92c421e0d1a1b30f53c4dbab7de9773edb` |
| `Shared S03 Review Foundation - issue 137 export r9.html` | 3843634 | `fa73afa0cf2bc7d693512fb8328752a7ea591946a19d1f961ecf766b2420ef5c` |
| `Shared S03 Review Foundation - issue 137 r9.dc.html` | 3708247 | `48cc85f957124b73785922b6164c69e953e7f9b0d9e2fc243d9731ccc5cd347a` |
| `S03 Outline Sorting Comparison r10.dc.html` | 78119 | `6654e36dd521f731d1f7a9689d5cc5d8edc86108ba5229899ddce39853f83987` |
| `Shared S03 Review Foundation - issue 137 r10.dc.html` | 3708849 | `1f1c23210f900a180da7e1f34c3a3e44ca56c9f2f63fa678bfd1056854948561` |
| `S03 Outline Sorting Comparison r11.dc.html` | 136085 | `4b0804b7f7dc0562eaa203983334c8421ebed20839d7cd0cdd977df829941419` |
| `Shared S03 Review Foundation - issue 137 r11.dc.html` | 3708849 | `a76c1b8763dade7bf0ddef4fb3c45d903337a6ab028ea151580fc55354576cf4` |
| `Script to Timeline - issue 128 S03 v3 read-only renderer.dc.html` | 3484966 | `1f4fef3f01b837815a8bbee003adb15e6df3686bc84f5deafb96984da2de576b` |
| `issue32-shared-system-v1.0.0.css` | 12886 | `7c086633b9a5be03c9bcd16f6f8fa909bea216f10019ddcb706c71e5e7370248` |
| `Issue 137 build report.md` | 9202 | `4c922986be39ac086a5b9968a67cfcbf2ea5501442217d387048751a9ec61e2b` |
| `Shared S03 Review Foundation - issue 137 r12 C17 checkpoint.dc.html` | 3710190 | `6bde5d164125450d05b5a47fff3837d1fa41a2f1c1a299874f84cc5573d1b423` |
| `Issue 137 r12 C17 checkpoint note.md` | 4808 | `30c3f1e311b45688085abc857e74e596bf18e131c01951c17513ffd3f7f6379d` |
| `Shared S03 Review Foundation - issue 137 r13.dc.html` | 3718727 | `0e5aa94eba4a76b120b13bff52dfe82363e1ed48309e3c5984b26c90e3ee08a8` |
| `Issue 137 r13 build note.md` | 6377 | `db7144ea73370b4a7aceb43dd2103ad0bc3b8b8d1a3f32c667144194cfa66859` |
| `Shared S03 Review Foundation - issue 137 r14.dc.html` | 3718588 | `e9242e5d8668e45068550852cdef88a00ab665b6c19966fe924aa6e2f63171a0` |
| `Issue 137 r14 build note.md` | 1035 | `5626f65aaa27a41a691dce1827b3cb07c31e32b06af6ad058c03e49ea5fc8f03` |

`derive_r14.py` rebuilds r14 from r29 using `r14-from-r29.json`, and `check_r14.mjs` checks it in a browser.

The transition addendum accepted on December 3 is recorded at https://github.com/mbelinkie/vera-script-to-timeline/issues/137#issuecomment-7385479670.
