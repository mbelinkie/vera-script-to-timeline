# DF-65 (#1174) — cutover inventory

Phase 1, 2026-12-22. Fresh fetched baseline: `5013af8ca14433e5abcd8243cf430a77eba82e31`. New locked worktree; no prior branch, handoff or retained implementation for #1174 was present. This is a static inventory, not an acceptance result. Do not change the default URL or remove a working surface on the basis of this document alone.

## Decision and ownership

The December 22 Producer comment approves option (b): cut over **when everyday actions work and checks pass**; same-change retirement is optional. No second day-of permission is necessary. #1933 is the separate fresh-eyes polish prerequisite for the Producer's own use, not authorization to delete missing workflows. The five listed prerequisites #1173 (closed Dec 22), #1172, #1168, #1167 and #1166 are all closed in the live issue API. Closure does not establish parity of other features or imply a fresh integrated run. #1132 is the downstream real-script M3 acceptance, not a prerequisite to itself.

The current M3 scope comes from #1132: start a new script, write/split/join/Undo, On Camera Wide/Tight, footage/quote/still via menus and drag, trim, move, Stash/return, sorting, self-comment, checkpoint/compare/restore, reload. Advanced audio, full transitions, Table and web captures may remain designed unavailable controls in M3; M5 collaboration and M6 Resolve are separate. That does not grant deletion of their existing working entry points. Dec 20 parity findings additionally identify gap controls, section editing and row-range operations. No new product decisions are made here.

## Route and deployment map

| Consumer | Current entry/contract | Cutover treatment |
| --- | --- | --- |
| Direct Authoring host (default port 38429) | GET `/` -> classic `browser/index.html` via ASSETS in `src/authoring.ts:58,959`; classic root `/app.js` | Phase 2 preserve; phase 3 make rebuilt root work, including root without project; phase 4 retire only when safe. A bare rebuilt page currently does not select a project. |
| Rebuilt / bookmarked / test entry | `/next` 308 -> `/next/` preserving query; `/next/?project=<uuid>`, optional panel/state params. `next-assets.ts`, `browser/next/index.html`, `app.js:184`, `read-project.js:83` | Preserve existing deep links/query and supported panel navigation. Rebuilt HTML currently uses relative `./app.js`/CSS, so serving it unmodified at root collides with classic paths. Keep its asset base explicitly stable; do not introduce a second shell. |
| Project data / account | `/authoring/projects/<uuid>`, document, projection, history/checkpoints, settings, research, session/account and existing collaboration/comment routes; `account-session.ts`, `authoring.ts` | Not UI retirement targets. Preserve project identity, authenticated cookies/local enrollment, data and error semantics; never silently fall back to another project. |
| One VERA public front door | Dec 7 #1174 comment says `/p/<project>/script`; current `vera-conductor/docs/ONE-VERA-PROJECT.md` sec 7 (lines 477–485) specifies `/p/<project>/authoring`, assets and data routed by front door. | Canonical public plan is **authoring**, not script. This host has no corresponding public path handler in inspected authoring dispatch; do not pretend it is deployed. Confirm front-door mapping and existing legacy links with #1133/#1256 owners; separate from changing direct host root. No broad routing/auth change or new public alias without evidence. |
| Local/seeded fixtures | scripts/design-seed*, scripts/df-lift/next-seed.test.mjs, host browser suites, scripts/visual-fidelity-capture.mjs | Keep explicit old/new fixture routes during migration; migrate tests by the behavior they cover, not blind search/replace. |

## Assets — inspected at pinned main

Host root ASSETS is a fixed allowlist; next-assets serves /next/ HTML, single-basename JS/CSS, generated regions-index.js and Inter font faces. The rebuilt shell's relative imports resolve against the next directory. A static recursive scan of all next JS import/from/import() literals (including transitive relative imports) found these **15 root modules still needed**:

- `rows-editor.js` (Z20 gap controls/model, Z54 quote placement, Z57 placement/range); `stash-actions.js` (Z50, Z57); `visual-selection.js` (Z51, Z53, Z54); `visual-only-actions.js` (Z53).
- `comments-client.js`, `comments-composer.js`, `comments-panel.js`, `live-authoring.js` (Z31 comment count, Z58 and account comment capability); `history-compare.js` (Z62).
- `research-panel.js`, `footage-player.js`, `footage-trim-timing.js`, `lower-third.js`, `research-search.js`, `research-still-panel.js` (YouTube occurrence entry and its transitive imports).
- `stash-row-editor.*`, `narration-editor.*`, `view.js` and `rows-editor.css` (#2229: Edit row on a Stash item, loaded when it opens).
- Also retain `/contracts/browser/authoring-v2-json.js` used by Z50 and YouTube editor/model. The browser module's source is in packages/contracts. Keep generated JS, CSS, type declarations and fonts needed by the retained consumers.

Classic-only **shell candidates**, not a deletion list: `index.html`, `app.js`, `authoring.css`, `account-panel.*`, `collaboration-panel.*`, `history-panel.*`, `history-restore.js`, `comments-authoring.js`, `stash-panel.js`, `history-compare.css`, `comments-panel.css`, `range-proposal.js`, `sorting-rebase.js`. Audit imports, DOM/CSS dependencies and external/test callers before removal; absence from the static import closure is not proof of no runtime consumer. Preserve the shared Clip Breaker assets and the independent Table paste and contributions modules and tests.

Preserve existing response MIME, no-store/session behavior where present, same-origin resource policy, referrer and CSP restrictions. Root's HTML CSP differs from next HTML (root permits YouTube iframe and image origin; next is tighter). Do not relax next policy merely to serve shared code. Maintain next asset method/name checks, generated region index, font allowlist and nosniff. `next-assets.test.ts`, host `serve.test.ts` and actual browser load/console/network checks are the evidence for phase 2; deferred browser comparisons to final phase.

## M3 workflow map

| Workflow | Rebuilt code / owner at main | Remaining evidence or stop |
| --- | --- | --- |
| Project entry, reload, sign-in/role | next/app.js and read-project.js, Z10 header, Z11 row2, Z60 read-only note; #1138/#1169/#1187 | Bare root/project chooser not implemented in next start(); preserve classic ability to open/create. Front-door integration owned separately. Test actual authenticated Producer/Editor writing, Viewer/Researcher read-only. |
| Narration typing, split/join, Undo | Z50 writer/typing, Z20 row frame; #1157 | **Authenticated write gap**: next-roles.browser.test.ts:48 asserts zero editable rows for every account role; #1979 comment confirms Producer/Editor cannot type on main. Local proof-backed seed tests are not evidence of signed-in editing. Resolve through #1979/authorized owner, not by weakening tests here. |
| Between-row add row/transition | Z20 gap-controls/model; #1853 closed | Recheck hover and keyboard, focus, Undo, saved neighbors, Viewer no edit. Full transition settings #1178 M4. |
| Add/rename/delete section | Z20 renders headings; #1854 open, PR #1976 open (not merged at inspection) | Actual everyday regression; keep working classic route until #1976 lands and verified or explicit scope decision. |
| Delete row/select range/group Stash and Delete | Z57 row-range/stash-actions; #1855 closed (PR #1864) | Verify blank/populated confirm, section-local range, group actions, Undo and reload; #1199 remains known comment reattachment issue, manually reattach; do not change its contract here. |
| On Camera Wide/Tight, footage/still/quote, card menus | Z30/Z31/Z32/Z33, Z51 visual menus, Z53 card drag, Z54 quote placement, Z40–43 Library, Z55 player, Z72 lower third | Menu and drag real sources to words/gaps, selected words, trim and reorder; coverage in next seeded journeys, actual auth and project binding still required. |
| Stash/return and sorting | Z44 Stash, Z57 placement/actions, Z56 sorting trial | Exercise actual row and clip move, original/alternate destination, save/reload, cancel/commit sorting and Undo. |
| Comments/self note | Z45 Comments and Z58 discussion, comment-account-capability, existing comments-client | Open, post, reload, resolve/reply as supported; preserve account role restrictions and known #1199 issue. |
| Save/reload/failure | Z50 save receipt, next-save-receipt.browser.test.ts, #1166 | Reopen, failed save keeps unsaved text, retry clears error, authenticated reload; no duplicate write. |
| History/checkpoint/compare/restore | Z62 region/actions, shared history-compare, #1167 closed; #896 / PR #1736 separate integrated role walk; PR #1981 performance | Exercise real named checkpoint/compare/restore and persistence, not just dialog. |
| Accessibility and long script | #1173 and #1172 closed; #1168 overlays closed | Keep existing keyboard names/focus, native VoiceOver acceptance and long-script budget. No assumption that a new entry preserves it. |

## Classic-only or deferred features that constrain retirement

- **Live editing**: #1979 (M5) is open, explicitly says do not remove classic before this works; classic `app.js` uses live-authoring, rebuilt uses presence and guarded local saved edits. Issue comment identifies retained `claude/1979-live-edits` f8ba1e8c5404927172c6df48e9a747f21eb27819, no PR in that comment, two existing account-role assertions require decision, further coverage remains. Treat as external owner, not code to cherry-pick here. Preserve classic entry until resolved; authenticated solo edit is already M3, so do not equate M5 deferral with a pass.
- **Table**: browser/table-paste.js parser has direct tests (table-paste.test.ts, serve.test.ts); no next runtime parser consumer found. #1055/#1056 backend and #1054 parser closed; DF-73 #1177 (M4; #1225 read-only draft) owns actual UI. Do not assert classic table paste is an end-to-end live journey solely from parser/backend tests; preserve assets/contracts and verify actual caller before retirement.
- **Contributions**: root contributions-panel/annotations modules exist and have standalone tests; not in root ASSETS or classic app mount at this baseline. Next Z11 displays unknown count (z11-row2-data.js:45), no real read; #1186 DF-63 M5, #356/#784 own work. Don't claim classic or rebuilt end-to-end availability. Preserve code/tests; do not block M3 on downstream #1186 absent a scope change.
- **Audio bed placement/removal**: classic app.js add audio bed command, rebuilt Z23 renders existing brackets; #1124 (M4, blocked on #1175) owns placement/preview/edit, classic #764. Do not delete only working entry merely because rendering exists. Full transition defaults/occurrence editing #1178, Table/web capture M4, and build/Resolve M6 remain with owners. Avoid dependency cycles via #1175 and #1132; use named retained legacy route or explicit Producer-approved deferral before removal.

## Open PR / retained work reconciliation

Live PR search on Dec 22: #1976 section breaks; #1900/#1791 catalog/roles (#1256); #1968 changed Research range; #1981 History performance, #1980 Library performance, #1831 structural performance; #1736 History role walk, #1687 Viewer fidelity, #1777 region CSS, #1779 next-frame strip, #1953 cutaway layout, #1860/#1882/#1959 visual recheck/stress/coverage; #1883 PDF capture, #1862 Harbor Lights build, #1916 Resolve review. These are other owners' work, not incorporated in the baseline; avoid conflicting edits, verify fresh main before each later phase. #1174 had no matching open PR in this search. PR #1976 was open, non-draft, mergeable per live PR details, not merged. #1979 retained SHA reported by issue author, not independently checked out or tested. No hosted workflow conclusion is asserted for these open PRs. Check the exact current heads and required CI before switch.

## DF-02 state list — C9 People

Authority: conductor plan sec 6 line 476 (Viewer/Editor/Producer, sync and failed save, presence, History, Show contributions), sec 9 line 640 adds DF-64 menus/dialogs/toasts. The whole-window overview is explicitly pending and never locked (regions.json); don't fake a lock across different authorities. Use the exact state ids below, generated from the checked-in state book. Include relevant TL1104 shell revisions rather than using obsolete r36 header-row-1 authority. For menus/dialogs the basic M3 states are included; advanced and M5 states remain visible in evidence scope with actual missing wiring recorded, not represented as passed.
- `s03.default` — Default: Editor, Library open, sample script (s03-r36; 1280x800, 1024x768)
- `s03.role-producer` — Role: Producer (s03-r36; 1280x800, 1024x768)
- `s03.role-viewer` — Role: Viewer (no editing controls, no + Visual) (s03-r36; 1280x800, 1024x768)
- `s03.sync-offline` — Sync: offline (s03-r36; 1280x800, 1024x768)
- `s03.sync-hold` — Sync: saving held (s03-r36; 1280x800, 1024x768)
- `s03.presence-jonah` — Presence: Jonah edits row 1 (s03-r36; 1280x800, 1024x768)
- `s03.presence-live` — Presence during the row 1 edit (s03-r36; 1280x800, 1024x768)
- `s03.presence-reveal` — Full recent edit on keyboard focus (s03-r36; 1024x768)
- `s03.long-title` — Long project title (s03-r36; 1280x800, 1024x768)
- `s03.made-viewer` — Dana makes you a Viewer (s03-r36; 1280x800, 1024x768)
- `s03.removed` — Dana removes you from the project (s03-r36; 1280x800, 1024x768)
- `s03.project-settings` — Project settings open (s03-r36; 1280x800, 1024x768)
- `s03.view-settings` — View settings open (s03-r36; 1280x800, 1024x768)
- `s03.history` — History open (s03-r36; 1280x800, 1024x768)
- `s03.undo-menu` — Undo menu open (s03-r29; 1280x800, 1024x768)
- `s03.comments.discussion` — Comment discussion open (s03-r29; 1280x800, 1024x768)
- `s03.comments.reply` — Comment reply typed (s03-r29; 1280x800, 1024x768)
- `s03.comments.resolved` — Comment thread resolved (s03-r29; 1280x800, 1024x768)
- `s03.contributions` — Show contributions (option B) (s03-r29; 1280x800, 1024x768)
- `s03.contributions-a` — Show contributions (option A) (s03-r29; 1280x800, 1024x768)
- `s03.contributions-later` — Show contributions: later arrival (Dana) (s03-r29; 1280x800, 1024x768)
- `s03.add-menu` — More ways to add a visual, row 2 (s03-r29; 1280x800, 1024x768)
- `s03.add-visual` — + Visual type menu, first row (s03-r36; 1280x800, 1024x768)
- `s03.card-menu` — Visual card menu (⋯) (s03-r29; 1280x800, 1024x768)
- `s03.card-menu-camera` — Visual card menu (⋯), first row's On Camera (s03-r29; 1280x800, 1024x768)
- `s03.card-menu-footage` — Visual card menu (⋯), first row's Footage (s03-r29; 1280x800, 1024x768)
- `s03.card-menu-still` — Visual card menu (⋯), second row's first Still Image (s03-r29; 1280x800, 1024x768)
- `s03.change-type` — Change type, second row's first Still Image (s03-r29; 1280x800, 1024x768)
- `tl1104.authoring-producer` — Producer (tl1104-shell-r3; 1280x800, 1024x768)
- `tl1104.authoring-editor` — Editor (tl1104-shell-r3; 1280x800, 1024x768)
- `tl1104.authoring-researcher` — Researcher · read only (tl1104-shell-r3; 1280x800, 1024x768)
- `tl1104.authoring-viewer` — Viewer · read only (tl1104-shell-r3; 1280x800, 1024x768)
- `tl1104.authoring-long-name` — Very long project name (tl1104-shell-r3; 1280x800, 1024x768)
- `tl1104.authoring-long-sync-failed` — Long name · sync failed · presence (tl1104-shell-r3; 1280x800, 1024x768)
- `tl1104.authoring-researcher-long-sync` — Researcher · long name · sync failed (tl1104-shell-r3; 1280x800, 1024x768)
- `tl1104.authoring-sync-failed` — Sync failed (tl1104-shell-r3; 1280x800, 1024x768)
- `tl1104.authoring-not-available` — Invited person opens Authoring (Not available yet) (tl1104-shell-r3; 1280x800, 1024x768)
- `tl1104.authoring-not-available-tip` — Invited person hovers Authoring: Not available yet tooltip (tl1104-shell-r3; 1280x800, 1024x768)
- `tl1104.other-demoted` — Demoted while editing · Copy or Discard (tl1104-shell-r3; 1280x800, 1024x768)
- `tl1104.signin-session-expired` — Session expired · edits kept (Jonah) (tl1104-shell-r3; 1280x800, 1024x768)
- `tl1104.signin-reconnect-checking` — VERA is back · checking before saving (tl1104-shell-r3; 1280x800, 1024x768)
- `tl1104.signin-unavailable-in-app` — VERA is unavailable · open tab (Jonah) (tl1104-shell-r3; 1280x800, 1024x768)
- `tl1104.account-menu` — Account menu open (dark) (tl1104-shell-r3; 1280x800, 1024x768)
- `s03.selected-words-menu` — Selection visual menu (s03-r36; 1280x800, 1024x768)
- `s03.selected-words-menu-single` — Single word visual menu (s03-r36; 1280x800, 1024x768)
- `s03.z64-toast-undo` — Row stashed, with Undo (s03-r36; 1280x800, 1024x768)
- `s03.z57-stash-saved-row-menu` — Stash: saved row menu (s03-r29; 1280x800, 1024x768)
- `s03.z57-stash-note-menu` — Stash: note menu (s03-r29; 1280x800, 1024x768)
- `s03.z57-stash-note-with-footage-menu` — Stash: note with footage menu (s03-r29; 1280x800, 1024x768)
- `s03.z57-stash-clip-menu` — Stash: clip menu (s03-r29; 1280x800, 1024x768)
- `s03.z57-stash-saved-row-chooser` — Stash: saved row chooser (s03-r29; 1280x800, 1024x768)
- `s03.z57-stash-copy-chooser` — Stash: copy chooser (s03-r36; 1280x800, 1024x768)
- `s03.z57-stash-note-with-descendants-chooser` — Stash: note with descendants chooser (s03-r29; 1280x800, 1024x768)
- `s03.z57-stash-clip-chooser` — Stash: clip chooser (s03-r29; 1280x800, 1024x768)
- `s03.z57-stash-saved-row-provenance` — Stash: saved row provenance (s03-r36; 1280x800, 1024x768)

For exact C9 sign-off, use existing region mappings in regions.json and state setups in states.json, plus named pending exceptions in exceptions.json. Do not edit reference images, comparator, existing locks, or another region's authority to get a pass. Copy the state list to the issue through Conductor's authorized handoff path, not a direct comment from this phase.

## Evidence and checkpoints

1. Phase 2 may separate shared assets while default classic remains. Audit every actual runtime import, CSS and URL consumer; check next-assets.test.ts and serve.test.ts, root and /next/ loads, unchanged generated index/font/security headers, and code review. No live state or publication changes in this phase.
2. Before phase 3: confirm #1854/PR #1976 has landed; identify real authenticated edit route and project selection/creation replacement (currently local-only seed is insufficient); verify One VERA deployment mapping with integration owner. Keep existing direct host links/query parameters, and keep the classic route if #1979 or other supported workflows are not delivered. If a retained route is needed, name follow-up and test its access rather than silently deleting. Preserve explicit Producer decision gates.
3. Phase 4: only remove routes/assets whose supported consumers have a verified replacement/explicit retirement. Recheck open PRs against latest main. Retain shared modules plus independently useful code/tests. No cycle-inducing blanket dependency on M4/M5.
4. Final phase: seeded actual Chrome journeys at root and backward-compatible link, with real generated project data and signed-in Producer/Editor, Viewer/Researcher, membership change, reload, all M3 actions above, failed-save/retry, History, accessibility and long-script behavior. Preserve prior native evidence; require fresh image-capable independent Opus review for exact final SHA. C9 design/app pairs at 1280x800 and 1024x768, gate report (`npm run df:gate-report`, `npm run fidelity:gate` and existing `df:next-acceptance`), zero differing pixels or named Producer exceptions; do not mark an overview locked. CI + managed pinned `validate:fast` required. No real data, paid calls or native Resolve run for this inventory; real-script #1132 is downstream.

Phase 1 exit: docs only. No route, asset, guard, fixture or test change. No browser comparison, aggregate validation, preflight or screenshot run (deferred to final phase as instructed). Zodex cannot visually inspect images; independent image-capable review required. All listed dependencies closed, but conditional cutover acceptance is **not met** by this inventory: #1854, authenticated writing/entry, #1979 legacy retention, advanced legacy-only callers and canonical public routing need verified resolution. Phase 2 can proceed independently while these remain owned elsewhere.

## Phase 2 — shared assets

The default classic `/` and explicit `/next/` entry are unchanged. The host now has separate fixed shared and legacy asset allowlists; all 44 existing static path/file/MIME mappings and their response-header code are retained. The rebuilt module graph uses `/row-model.js`, `/comment-model.js` and `/history-comparison-model.js` instead of importing the classic row editor, comments panel/composer and History compare view. The classic modules re-export the same function objects; no command, identity or History comparison guard logic changed. The existing Research occurrence player and its helpers remain shared because the rebuilt footage entry actively mounts them; their removal is not authorized. Generated account collaboration and lower-third schema endpoints retain their existing routing and configuration.

The static scan from the rebuilt app through the generated region index and literal lazy imports reached 364 modules, including 17 shared root paths (including the two generated endpoints). No classic-only module is in this closure. The new host regression walks the served module graph and verifies the allowed dependencies, actual responses and existing header contracts. The real account role browser test now also checks that History and comments navigation requests the shared modules but not classic views. The local focused model tests passed; hosted/seeded browser and host graph execution remain deferred to the final phase (shared validation slot occupied, no dependencies installed or other owner's job interrupted). Retain the explicit classic comparison oracle in the Z31 fidelity seed: it is a test-only import, not a runtime dependency. Before retiring that view in phase 4, migrate the oracle to the shared model while retaining equivalent assertions.

Deferred focused checks, to run with the managed shared slot on the exact final candidate before cutover acceptance:
- `npm run test -w @vera/project-service-host -- test/next-assets.test.ts test/serve.test.ts test/history-compare.test.ts test/comments-panel.test.ts test/comments-composer.test.ts test/stash-actions.test.ts`
- `npm run test -w @vera/project-service-host -- test/next-roles.browser.test.ts test/next-save-receipt.browser.test.ts`
- Final seeded browser journeys and locked C9 comparison, including actual saved edits/navigation, security headers, legacy-retention decisions, and the full pinned gate. The phase-one stop conditions and ownership remain in force.

## Phase 3 recovery — December 23

Reconciled retained phase 2 with main b6c1d79b4e7d83297997d71ad247206121e6b5ca, including merged PR #1976 (section controls, e8cb36eb) and #1990 (live account editing, aa969854). Preserved both sides' role/style and asset checks; new section controller uses the shared row model and Sorting rebase is a shared pure module. Static source graph (all region modules included): 377 paths, 18 shared root dependencies, no classic view dependency. Three focused unit files: 35 passed, including the explicit local-only checkpoint rule.

Q13 remains conditional: signed-in Producer/Editor typing and History restore are now wired; signed-in **Save checkpoint** is still explicitly disabled in next-roles.browser.test.ts and savedBasis in z62-history-actions.js, while classic History offers create_checkpoint to writers. #1979's Dec 22 comment explicitly records this missing action. Its remaining signed-in Research quote/trim/bind/presentation path also depends on accountResearchCatalog (not configured by any production host here); Research #287 (open, held front door) owns shared entry and is a separate integration dependency. Bare /next/ still exits start() without a project, unlike classic New script/Open a saved script. These are distinct from the two now-merged PRs; do not claim either PR is still open, change role restrictions, or replace the working root. No route changes or legacy deletion; focused host/browser checks and aggregate/visual acceptance deferred to final phase. Existing working classic entry remains available.

### Phase 3 — approved cutover (Director decision, 2026-12-25 01:22:51 UTC)

The earlier Q13 blocker above is superseded. #2060, #1976 and #1990 are merged; the Director explicitly released this ticket without activating Research #287 or completing #2055. Reconciled retained 1b42e8830 with main 9f16db57fc9a1d7716051b0f9b9366edf9c6a4a3 in merge 7fe4e33b3. Kept ordinary-only comment thread selection, presenter History comparison labels, signed-in checkpoint settling and structured visual comparison. Reclassified range-proposal as shared, and updated three newer shared model imports to avoid loading classic views. The source graph now covers 403 paths with exactly 19 shared root dependencies and no classic view import.

Direct-host routes: bare `/` is still the project chooser; New/Open now navigate to `/?project=<uuid>`, which serves the rebuilt shell with the existing next headers. Existing `/next/` project URLs and panel/history query state remain valid. The production rebuilt header returns to `/?open=<uuid>`, which prefills the chooser and links to the same project at `/classic?project=<uuid>`. The classic home and editor are explicitly retained at `/classic`; create/open/reload and classic saved-script links remain usable there. The default and classic chooser accept same-origin root/classic/next project links. A failed direct-root load links back to the chooser; no account or API authorization changes, no front-door activation, no legacy-only deletion. Existing design-locked /next/ presentation and the shared VERA front-door home contract are untouched.

Named follow-up (Conductor to file/link): **DF-65 follow-up: retire the classic Authoring route after Prompter, Clip Breaker and audio-bed parity.** Retain all supported callers, including #1181 and #1124, and the classic Clip Breaker route until this follow-up has verified replacements or explicit retirement decisions. Do not add a dependency cycle through #1175.

Evidence in phase 3: focused model/navigation tests (106/106), actual rebuilt asset-handler synthetic requests (root/next equality of body and headers, chooser/classic delegation, non-GET rejection and next redirect), static source graph and syntax/whitespace checks. Updated classic-specific browser tests and seed consumers to the explicit classic address rather than weakening selectors. Added a real local create/type/save/reload/home/classic/compatibility journey and changed four-role History/comments coverage to the production root at both viewports. These browser tests, full host tests, aggregate gate, C9 visual pairs and independent review are **deferred to final phase** by assignment; they have not passed yet. No push from Pipeline worker; Conductor owns the draft PR publication.

### Phase 4 — approved retirement boundary (2026-12-25)

The Director's December 25 decision explicitly defers classic editor removal. The retirement in this change is therefore **the classic editor's default project entry**, not deletion of its shell, route or assets. The retained chooser itself still uses classic HTML and JS. No source files or legacy asset mappings are removed. The replacement for the former classic `/?project=<uuid>` entry is the rebuilt editor at that same URL; the former editor remains accessible at `/classic?project=<uuid>` via the project-prefilled chooser. `/next/` and its existing project/panel links remain supported. The shared front-door flag and API routes are unchanged.

| Retained caller | Current implementation and existing regression evidence | Retirement prerequisite |
| --- | --- | --- |
| Project chooser | `index.html`, `app.js` New/Open, `other-editor` link; root/next/classic entry contract in `next-assets.test.ts`, local project-entry browser journey in `authoring.browser.test.ts` | A replacement chooser that creates and opens projects, with project identity preserved. |
| Prompter export | The rebuilt **Prompter** button opens saved text and sidecar export. Coverage is in `next-prompter.browser.test.ts` and `next-prompter-button.browser.test.ts`. | Retain the saved-revision export route and rebuilt browser tests. |
| Clip Breaker | Both shells use `mountClipBreaker` and the shared game assets. `clip-breaker.browser.test.ts` covers the rebuilt project entry and the classic fidelity fixture. | Move the classic fidelity fixture to the rebuilt entry before removing its caller. |
| Audio bed placement/removal | `rows-editor.js` row menu and dialog, `app.js` structural Add audio bed command; existing `authoring.browser.test.ts` add, remove, Undo and reload journeys | #1124: verified rebuilt placement/editing, not just bracket rendering. |
| Member management on hosts whose members are not kept in the VERA catalog | In rebuilt **Project settings → Members**, Producers can add by member code, change roles and remove access. A signed-in non-member can see their code on a denied project link. `project-settings.browser.test.ts` covers both. | Retain the rebuilt management and access-denied journeys. |
| Other classic views and shared helpers | Classic shell and its imports/styles, shared asset allowlist and rebuilt graph test; Table/contributions code and tests remain | Audit transitive/runtime callers when removing the classic shell; shared code stays if either shell or another supported caller uses it. |

At phase entry HEAD `26e2f3839a93ba3f86c88f5c2854899e4bc95d27`, compared to pinned `origin/main` `9f16db57fc9a1d7716051b0f9b9366edf9c6a4a3`: all 44 baseline literal asset mappings are identical (four additive paths: `/classic` and the three shared model modules); all 31 explicit legacy route/asset mappings resolve to existing files. The classic markup, Prompter handler, Clip Breaker mount, audio-bed row menu/command and same-project chooser link are present. No tracked file deletion relative to main. Static evidence is in `phase4-retention-static-corrected.log` (exit 0); the first audit looked for the audio-bed menu label in the wrong source file, corrected by inspecting `rows-editor.js`. This is source-level evidence, not a browser or hosted acceptance result. Prior phase 3 focused results are retained, not rerun or attributed to a new SHA. Live branch/PR searches at phase entry found no published #1174 branch or PR, hence no candidate hosted checks to reconcile.

**Named follow-up (Conductor to file/link): DF-65 follow-up: retire the classic Authoring route after Prompter, Clip Breaker and audio-bed parity.** Include replacement project chooser, classic callers and asset audit, existing locked Clip Breaker evidence and same-project navigation. Do not close that follow-up on mere visual parity; demonstrate supported journeys or obtain a specific retirement decision. This is not a new blocking dependency of #1174; the Director has approved retention and #1175 must not be caught in a dependency cycle.

Phase 5 owns actual supported journey execution, including the existing classic Prompter/audio-bed tests and `clip-breaker.browser.test.ts` alongside root entry/roles, full host and managed aggregate checks, C9 screenshots/locked report and fresh independent review. These are **deferred to final phase**, not claimed passing by this phase. No additional product behavior, scope, lock or gate change was needed in phase 4.

## Takeover — December 25

Claude took this over at `eec122a7`. An independent tester tried ordinary ways into a script and proved six problems; five are fixed and covered by `cutover-entry.browser.test.ts`:

- Pressing Start again while the editor page was still arriving made a second project. It now opens the first one.
- A signed-out person got no Sign in on a project link, and every failure had the same message. The page now says which it is, and offers Sign in.
- `/?project=<id>#launch=<code>` ignored the code. It now connects the browser and opens the script.
- Empty or malformed project links opened the rebuilt shell. They stay on the chooser, which says what to enter.
- Home from the classic editor forgot the project, and the Open form refused a `/?open=<id>` address.

The sixth was classic-only member management. #2218 moved the controls to the rebuilt Members section. #2147 covers the member code on a denied link and feedback after a pending add fails.

## Retired (#2147)

Everything above is the record of the cutover as it happened; paths such as `browser/app.js` and `/classic` in it no longer exist.

- `/` is the home page: `browser/index.html`, `home.js` and `home.css`. It starts a script, opens a saved one, connects a private launch link and, on account hosts, signs in and out and shows the member code.
- `/classic` answers 308 to `/` with its query, so a saved link opens the same script in the rebuilt editor. No other old address is served.
- Removed: the old shell and its views (`app.js`, `authoring.css`, `rows-editor.js`, `typed-drafts.js`, the account, collaboration, comments, History and Stash panels), `research-search.js`, and the parts of `research-panel.js`, `research-still-panel.js`, `narration-editor.js` and `row-model.js` that only those views used.
- Kept, because the rebuilt editor imports them: every module listed in `next-assets.test.ts` ("serves every module the editor reaches").
- Clip Breaker's design captures, the design seed's inventory and the Footage comment count now read the rebuilt editor.

**Lost with it, with no replacement in the rebuilt editor:** sending a Research quote, still or sound to Stash (rebuilt Stash takes clips and notes); "Show credit on screen" for a Research still (`set_research_still_credit`); and the sound warnings read from the latest build (`music-warnings`). The commands and routes behind all three are still in the service.
