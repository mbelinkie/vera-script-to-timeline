# Timeline #780 / #781 review and follow-ups

Reviewed 2026-11-29. This file holds review findings only. No code, issue or PR state was changed.

## What was reviewed

| Item | State | Exact SHA | Status of behavior |
|---|---|---|---|
| `main` (fetched) | — | `5b894c0694721145e946610557d7d9127be73806` (merge of #822) | Baseline |
| #780 Secure browser collaboration session → PR #822 | Issue closed; PR merged 14:43Z | head `e60d15b6eb9fe52d1578ba7fa9cffa313362dea6`, base `e8da7b1144875972dd96ffcd512102dac702672a` | **Merged** |
| #781 Bind the editor to one live head → PR #823 | Issue open; PR **open, draft** | head `eb8c48020fcacd54b7de52bbaa4fb2919a4bd917` (commits `13fd29e`, `ee6dfef`, `6e4eaf0`, `eb8c480`), base `5b894c0` = current `main` | **Proposed** |

At `eb8c480`, #823's required **TypeScript and Python** check and its shards passed (completed 15:33Z). The PR body still says CI is "running", so it needs updating. Nobody has commented on or reviewed #823 yet.

Sources read: the #780 and #781 issue briefs and comments, `AGENTS.md`/`CLAUDE.md`, both PR diffs, current `main`, and #73, #782, #785, #792, #776, #786, #790 and #794.

Method:
- Traced the server and browser paths by hand.
- Ran four **throwaway** Chromium probes against #823 at `eb8c480`, using the repository's `test/account-fixture.ts` with PGlite and the real `startQaServer`. They were not committed. Their essentials are in the appendix.
- Did not run the full suites.

Labels used below:
- **Demonstrated**: reproduced in Chromium at `eb8c480`.
- **Traced**: follows from the code, but was not executed.
- **Evidence gap**: the behavior may be correct, but no test proves it.

---

## Findings (most severe first)

Unless marked #780, each path below is in the #823 worktree at `eb8c480`. #780 paths are on `main` at `5b894c0`.

### 1. High — Concurrent typing in the same row is refused, and the editor is blocked (#823, Demonstrated)

- **Where:**
  - `packages/project-service-host/browser/app.js:3116-3125`: the `expectedRow` check throws "The script changed while you were typing."
  - `app.js:153-160`: `observeLiveAuthoring` replaces `scriptDocument` as soon as a remote update arrives.
  - `app.js:1172-1175`: re-rendering is deferred, and skipped entirely while `composingRows.size` is non-zero.
  - `browser/narration-editor.js:1261,1275`: `expectedRow` comes from the mounted editor's local row snapshot.
  - `narration-editor.js:1636-1651`: on `compositionend`, the IME commit is diffed against that same snapshot.
- **Sequence, plain typing:**
  1. A and B both type in row 1.
  2. A's keystroke reaches B and changes B's `scriptDocument` row text.
  3. B's next keystroke arrives before B's editor re-mounts. B's local snapshot is now stale.
  4. `expectedRow.text` no longer equals the live row text, so the edit is refused and `editRefused = true`.
- **Sequence, IME:**
  1. B starts a composition. Rendering is suppressed for the whole composition.
  2. Any remote edit to the same row means the commit is always refused.
- **User-visible failure:** a red status reads "The script changed while you were typing. Your unsaved text is still here. Your unsaved text is still here; copy it or discard it to continue." (the sentence is duplicated). Typing in the row stops working.
  - In account mode, **Discard** routes to `account-discard` (`app.js:3661`). That reopens the whole project and destroys the live client, so the refused text is lost unless it was copied.
  - Another actor's accepted text is never overwritten. The safety property holds, but this is the core outcome of #781 ("two actors' same-paragraph edits").
- **Observed at `eb8c480`:**
  - IME probe: B committed `か` after A prepended text. Result: `discardVisible: true`. B's DOM showed `helloか`, without A's text. The saved document had A's text but not `か`.
  - Interleaved-typing probe: A and B typed about 20 characters each in the same row, about 110–120 ms per key. In both runs, one actor was refused within about 3 s.
- **Test evidence:** the #823 fixture `live-authoring.browser.test.ts` covers same-row edits only as an **offline merge**. It has no live interleaving and no IME. The acceptance criterion is therefore not met.
- **Smallest regression test:** two `editorPage`s, both with the caret in row 1.
  - Typing case: `Promise.all` of `keyboard.type(…, {delay: 110})` on both pages. Assert that `#discard-edit` is hidden on both and that both strings are in the saved document.
  - IME case: CDP `Input.imeSetComposition` on B, `fill` on A, then `Input.insertText` on B. Assert the same.

### 2. High — Undo after a Stash move undoes the earlier typing instead of the move (#823, Demonstrated)

- **Where:**
  - `app.js:3013-3016`: on the live path, a successful Extras write returns before any Undo entry is recorded.
  - `app.js:3418`: Undo always goes to `liveAuthoring.undo()`, which is the Yjs `UndoManager`.
  - `project-collaboration/src/service.ts`, `reconcile`: the Stash move reaches the editor as a server `document_save` fold. The editor's tracked origin never authored it, so the `UndoManager` does not track it.
- **Sequence:**
  1. Type " typed" in row 1 and let it save.
  2. **Stash row** on row 2.
  3. Press **Undo**.
- **Observed:** the Undo button read "↶ Undo", with no action name. Undo deleted " typed" from row 1. Row 2 stayed in Stash.
- **Impact:** Undo changes text the person did not mean to undo, and a Stash move cannot be undone. In local mode, Stash moves are undoable ("Undo Stash row"), so this is a regression in account mode. Footage replace/trim and Research binding commit through the same server CAS path, so they likely behave the same way (Traced).
- **Smallest regression test:** the appendix probe "Undo after Stash row". Assert that the stashed row returns to the Draft and the row 1 text is unchanged.

### 3. Medium — Reading back the saved head forces a save per round trip and defeats the 2 s batching (#823, Demonstrated)

- **Where:**
  - `app.js:166-181`: every new `documentRevision` in `LiveStatus` triggers `GET …/document`.
  - `packages/project-service-host/src/serve.ts:157-161`: any GET runs while text is pending forces `collaboration.flush()`.
  - Both defeat `materializeDelayMs: 2_000` (`serve.ts:134`).
- **Sequence:**
  1. A materialization produces revision R+1.
  2. Every connected browser GETs `/document`.
  3. If anyone typed in the meantime, that GET materializes R+2. The resulting status triggers the next GET, and so on.
- **Observed:** one typist at 150 ms per key for 7 s, with a second browser connected. The owner page alone issued 15 `GET /document` requests, and the project gained **15 saved revisions**. A 2 s cadence would give about 4–5.
- **Impact:**
  - History (#75/#790) and the revisions table fill with near-keystroke revisions. Batching was added specifically to prevent that (see the `materializeDelayMs` comment in `service.ts`).
  - The readback only adopts a head whose revision equals the current status, so while anyone types it keeps chasing. `liveHeadReady()` then stays false, the status shows "Saving…", and Stash, Sorting and Prompter stay blocked (Traced).
- **Smallest regression test:** the appendix churn probe. Assert `revisions <= ceil(typingSeconds / 2) + 2` and that the page issues at most one readback per materialization.
- **Likely fix:** carry the saved digest in `LiveStatus`, which the server knows when it materializes or reconciles, and drop the readback GET. Alternatively, give the readback a non-flushing read.

### 4. Medium — A retried Stash edit can lock the editor until the page reloads (#823, Traced)

- **Where:**
  - `app.js:2999`: on the live path, the basis check is skipped when retrying an uncertain delivery.
  - `app.js:3060-3079`: the first branch is skipped because `pending.uncertain` is true, so a 409 lands in the "unconfirmed" branch again. `pendingExtras` stays set, and `lockExtrasEditor(true)` keeps the script, Stash and Footage panels inert.
  - `app.js:2952`: the **VERA** home link is blocked while `pendingExtras` is set.
  - `project-documents/src/service.ts` (`applyExtrasOperation`): the saved-head guard runs **after** the duplicate-delivery check. A 409 on a retry therefore proves the first request never committed.
- **Sequence:**
  1. A Stash action's request fails without a status: a network drop, or the 12 s `AbortSignal.timeout`.
  2. A collaborator types, so `liveSequence` moves.
  3. Each **Retry** returns 409 `liveHead: conflict`, and the status stays "Stash delivery is unconfirmed. Retry the same change."
  4. The only way out is to reload the page.
- **Smallest regression test:**
  1. `page.route("**/extras-operations", r => r.abort())` once.
  2. The peer types and waits for "Saved".
  3. Click Retry.
  4. Assert that `#script-rows` is not inert and that a definite refusal message is shown.

### 5. Medium — Any collaborator edit forces a Sorting trial to be discarded (#823, Traced)

- **Where:**
  - `app.js:2507-2512`: `sortingBaselineCurrent` requires `scriptDocument === trial.baseline` and the same revision and digest.
  - `app.js:158,171`: any remote change, or any materialization, replaces them.
  - `app.js:2871`: every later move or Accept reports "The saved script changed. Discard this trial and reload before sorting again."
- **Impact:** with two Editors, one keystroke anywhere in the script throws away a Sorting trial's work. The refusal is explicit and safe, but it does not meet "Preserve provisional Sorting" in practice. Rebase, lock, or warn-on-first-change is a **product choice for Matthew**.
- **Smallest regression test:** the owner opens Sorting and moves a row. The editor types in another row. The owner presses Accept. Assert the agreed outcome, and that the editor's text survives.

### 6. Low–Medium — Stash edits are mostly unavailable while someone else types (#823, Traced)

- **Where:**
  - `app.js:2961-2964`: `startExtrasWrite` needs `prompterReady()` → `liveHeadReady()`, a materialized head whose sequence matches exactly.
  - `service.ts:587-600`: `assertSavedHead` needs the exact `liveSequence`.
  - `app.js:3064-3066`: a 409 leaves "Try again after the current script is saved", with no automatic retry.
- **Impact:** together with finding 3, a Stash move succeeds only during pauses in everyone's typing. This matches the brief's "or refuses" wording, so it is not a correctness bug, but it will be a common annoyance.
- **Smallest regression test:** the peer types continuously for 5 s while the owner clicks Stash once. Assert either one success after typing stops or an automatic retry.

### 7. Low — One member can block every collaboration ticket (#780, merged, Traced)

- **Where:** `packages/project-service-host/src/account-session.ts:37,82`. There is a global `MAX_TICKETS = 1_000` per 15 s, and no per-session limit. Any member who can view, including a Viewer, can mint tickets.
- **Impact:** one script can make every other user's ticket request return 503 for 15 s, repeatably. The #823 client retries every second, so editors fall to "offline" (`live-authoring.js` `retryLater`). Edits are buffered, not lost.
- **Smallest regression test:** mint 1,000 tickets from the Viewer session. Assert that the Editor can still mint one.

### 8. Low — A provider or database blip disconnects every browser socket (#780, merged, Traced)

- **Where:** `packages/project-collaboration/src/hub.ts:112-126`. Any error that is not a `ProjectAuthError`, including `authorization_unavailable` (503), closes the socket with 1011. The check runs on every 5 s revalidation (`hub.ts:164`).
- **Impact:** a one-second outage disconnects everyone. Reconnecting needs a new ticket, which fails for the same reason. Raw bearer sockets deliberately stay connected in this case (see the `recheck` comment). No data is lost.
- **Smallest regression test:** make `mode.sessions.session` throw once during `revalidateAll()`. Assert the socket stays open and the next tick succeeds.

### 9. Low — Authority is rechecked on every non-edit frame, and each reconnect leaks a write session (#780, merged, Traced)

- **Where:**
  - `hub.ts:71`: every awareness or state-vector frame runs a full account-session lookup and a membership query.
  - `service.ts` `open`: each connection inserts a `vera_project_write_sessions` row that is never revoked. A 1 s reconnect loop (finding 8) adds a row every second.
- **Impact:** load and table growth, not correctness. The cost will matter once #782 sends cursor presence on every caret move.
- **Smallest regression test:** send 50 awareness frames. Assert that at most one provider lookup occurs within the revalidation interval.

### 10. Low — No WebSocket keepalive, and offline evidence is synthetic (#780/#823, Evidence gap)

- Neither side pings (`grep ping|pong` finds nothing in `project-collaboration/src`).
- A dead TCP path leaves a ghost entry in the roster, and the client shows "syncing" instead of "offline" until the OS times out.
- #823's offline test closes a patched `WebSocket` by hand. Real network loss is not exercised.

### Nits

- The refusal message is duplicated: `app.js:3124` plus `app.js:3369` produce "…still here. Your unsaved text is still here; copy it…". Seen in every probe above.
- `project-authorization/src/service.ts:433` says "socket gateways LISTEN", but nothing does. The real bound is the 5 s `revalidateAll` timer. This predates #780.

---

## Checked behavior that holds

### #780 (merged at `e60d15b`, in `main` `5b894c0`)

- **Ticket expiry and single use: OK.**
  - The ticket is 256-bit, opaque and lives 15 s.
  - It is consumed only after the session is reverified, and the check is synchronous after that `await`. Two parallel redeems give one 101 and one 403.
  - Expired, reused, wrong-project and wrong-session tickets are refused (`account-collaboration.test.ts`).
- **Origin, Host and session binding: OK.**
  - The upgrade requires an exact `Origin` and a single `Host`.
  - `Sec-Fetch-Site` must be same-origin when present, and an `Authorization` header is rejected.
  - The proof travels in a subprotocol, not the URL. Only the cookie and origin are forwarded to the account port.
  - Session ID, actor and membership version are rechecked on redeem and through `assertCurrent`.
- **Viewer permissions: OK.**
  - Viewers can read, and see the roster and awareness.
  - A `clientUpdate` is refused with `action_not_allowed` in the committing transaction.
- **Sign-out and removal: OK.**
  - Sign-out through the gateway removes that session's tickets and closes its sockets with 4401, both immediately.
  - Removal through `PATCH …/members` → `live.revalidate` closes with 4403.
  - Expiry or revocation outside the gateway is caught within the 5 s revalidation.
- **Quick demotion and regrant with a queued write: OK, in two layers.**
  - `changeMembership` revokes the old write session in the same transaction (`project-authorization/src/service.ts:418`), so the committing `withAuthorizedMutation(…, writeSessionId)` refuses it.
  - Browser sockets never re-lease in place (`hub.ts:101`) and close with 4409.
  - The fixture holds the frame across both role changes, with no HTTP callback.
- **Raw bearer socket: OK.** The upgrade, re-lease and retry behavior are unchanged.
- **Local launch: OK.** It is unaffected because `browserUpgrade` exists only when account sessions are configured.

### #823 (proposed at `eb8c480`)

- **Project switch: OK (Traced).**
  - `showScript` aborts `projectLifetime`, bumps `accountGeneration` and closes the client.
  - `accountFetch` drops late results by generation, and queued commands check generation.
  - In the UI, a switch is a full page load through `#project-home`, so `beforeunload` protects pending edits. The fixture's hidden-form switch is synthetic.
- **Offline reconnect across a Draft→Stash move: OK** (fixture, synthetic disconnect).
- **Per-editor Undo for text: OK.** Yjs `UndoManager` with the client's own tracked origin, and a separate step for structural commands. Stash is not covered (finding 2).
- **Caret mapping on remote edits: OK for a single changed span.**
  - This is `changedRange` in `renderEditor`.
  - When the remote edit has two separate spans, a caret between them jumps to the end of the second.
  - A non-collapsed selection collapses (Traced, minor).
- **Stale command results: refused, never applied.**
  - `adoptCommandDocument` checks basis identity and runs a full JSON compare in `live-authoring.js` `change`.
  - The fixture proves a held Add-row is refused. Nothing recomputes the command instead.
- **Saved-head guard:**
  - It runs inside the committing transaction, after the duplicate-delivery check.
  - Lock order is live head → document head, the same order live writes use.
  - It distinguishes pending, unstorable and conflict, all proven in `collaboration.test.ts`.
  - The unavailable branch exists but is untested.
- **Restore: service-level proof only.** The new head reaches a connected peer and that peer's Undo is cleared, through `restoreRevision` (`client.ts:163`).
- **Raw bearer `/v1`: compatible.** `liveHead` is optional, and the flush-before-route behavior is kept when it is absent.
- **Account gateway write rules: OK.**
  - The gateway requires `liveHead` and replaces `writeSessionId` with the lease it verified (`account-session.ts:218`).
  - No account-mode browser path still issues a whole-document PUT: `saveDocument` returns early, and the legacy Sorting and Extras-undo branches are unreachable.
- **Local authoring: path unchanged (Traced).** Every new branch is gated on `accountPanel.accountMode()`. No new test asserts this.

---

## Evidence gaps (unverified, not shown to be defects)

1. #781's own acceptance list is incomplete in the tests:
   - There is no live interleaved same-row typing and no IME (finding 1 shows these fail).
   - There is no "my Undo does not undo the other actor's move".
   - Local-mode fallback relies only on the existing suites.
2. Restore over HTTP is never exercised:
   - Nothing goes through `/authoring/…/checkpoints/:id/restore` (the `accountRestore` allowance, `live_head_required`, the lease rewrite).
   - No browser caller sends `liveHead` for Restore. That caller belongs to #792.
3. Preview has no server guard. #823 only says Preview "can reuse" `assertSavedHead`. Today Preview is gated by client-side `liveHeadReady()` plus flush-then-CAS. This is **unverified** and owned by #785.
4. These #780 paths are untested:
   - the ticket cap (finding 7)
   - the 1011 path (finding 8)
   - bundle build failure: `/collaboration-client.js` is built by esbuild on first request (`account-session.ts:152`), and if it fails, account authoring cannot open at all under #823
   - WebKit/Safari handling of `connect-src 'self'` for `ws:`
5. An offline peer that reconnects **after** a Restore replays its pre-restore edits on top of the restored head. The brief allows this ("ordered after"), but nobody has decided whether the Producer should see it.

---

## Recommended follow-ups (ranked)

Items 1–4 belong in **#823 before it leaves draft**, because they are #781's own acceptance or regressions it introduces. No new issues are needed for them.

### 1. Rebase same-row typing and IME commits onto live text (in #823)

- **Rationale:** finding 1. It fails #781's headline criterion.
- **Scope:** `app.js` queue/observe and `narration-editor.js`.
  - When the `expectedRow` mismatch comes only from accepted remote live changes, transform the local edit's offsets against the remote delta and apply it, instead of refusing. Yjs relative positions or `changedRange` against the last rendered text both work.
  - During composition, keep the DOM untouched and rebase once, on `compositionend`.
  - Fix the duplicated message.
- **Acceptance:**
  - Both probes in the appendix pass with no `#discard-edit`.
  - Both actors' text is saved.
  - The caret stays after the local insertion.
  - The existing r29 IME/caret tests stay green.
- **Dependencies:** none. Blocks #782.

### 2. Put Stash/Extras moves in per-editor Undo (in #823)

- **Rationale:** finding 2, a regression in account mode against local behavior.
- **Scope:** either:
  - apply Extras through the live path as a tracked local change, keeping the server's validation; or
  - keep a durable "Undo Stash …" entry and route Undo to it while it is the newest local action.
  
  Also restore the action name on the Undo button.
- **Acceptance:** after typing in row 1, Stashing row 2 and pressing Undo, row 2 is back in the Draft, row 1 is unchanged, and a peer's text is untouched.
- **Dependencies:** none.

### 3. Read the saved head without forcing materialization (in #823)

- **Rationale:** finding 3. It also feeds findings 5 and 6, and later #785 and #792.
- **Scope:**
  - Add the saved `documentDigest` to `LiveStatus` (`service.ts` `finish`), and remove the readback GET in `observeLiveAuthoring`.
  - Alternatively, add a non-flushing readback.
- **Acceptance:**
  - In the churn probe, revisions are at most ⌈typing s / 2⌉ + 2, with no per-revision GET.
  - `acknowledgedSavedHead()` is non-null within 3 s after everyone stops typing.
- **Dependencies:** none.

### 4. Clear an uncertain Stash retry when the guard definitely refuses it (in #823)

- **Rationale:** finding 4.
- **Scope:** `retryExtrasWrite` catch. Because the guard runs after the duplicate check, a 409 carrying `liveHead` metadata (or `version_conflict`) means nothing was committed. Clear `pendingExtras` and show the refusal.
- **Acceptance:** the finding 4 test leaves the editor unlocked, and the Stash is unchanged.
- **Dependencies:** none.

### 5. Keep a Sorting trial usable across collaborator edits (new issue, after #823; needs Matthew)

- **Rationale:** finding 5.
- **Scope:** decide between rebasing the trial when remote changes do not touch moved rows, holding others off rows while a trial is open, or a first-change warning. Then implement it in `app.js` Sorting.
- **Acceptance:** owner sorts, editor types elsewhere, owner accepts. The agreed outcome happens and the editor's text survives.
- **Dependencies:** #823, and Matthew's choice. Related to #786 (Sorting comments).

### 6. Harden browser collaboration socket lifetime (new small #780 follow-up)

- **Rationale:** findings 7–10.
- **Scope:**
  - Add a per-session ticket cap.
  - Treat `authorization_unavailable` as keep-and-retry.
  - Throttle `checkBrowserAuthority` for non-edit frames to the revalidation interval.
  - Reuse or revoke the write session per socket.
  - Add server ping/pong with a timeout.
  - Fix the LISTEN comment.
- **Acceptance:** each corresponding test in findings 7–9 passes, and a socket whose network is cut with no close event is evicted from the roster within 30 s.
- **Dependencies:** none (the code is merged). Should land before #782 adds cursor presence traffic.

### 7. Additions to existing issues (do not duplicate)

- **#782** (Wire and verify the live browser panel). Its criteria already name "simultaneous text" and "Undo that leaves remote text intact". Add:
  - Simultaneous text must be **live interleaved in the same row**, and must include **IME** through CDP `Input.imeSetComposition`.
  - Undo after a Stash move.
  - A real network drop using `setOffline` with no patched socket, with no ghost presence afterward.
  - Show that cursor presence traffic does not trigger a provider lookup per frame.
- **#792** (Restore as a new live head). Add:
  - The browser Restore must send `liveHead`.
  - Exercise the account gateway route end to end: `live_head_required`, the lease rewrite and the `accountRestore` allowance.
  - Include the `unavailable` refusal.
  - Record Matthew's expectation for an offline peer that reconnects after a Restore (evidence gap 5).
- **#785** (Freeze the authorized Preview or Release source; deferred to R3). Add:
  - Preview has no server guard yet, so call `assertSavedHead` in the build submission transaction.
  - Prove Preview is obtainable within a few seconds after all typing stops. This depends on follow-up 3.
- **#73** (parent). Before returning to acceptance, require follow-ups 1–4 merged and the appendix probes green.
- **#794** (deployed evidence). Add WebKit/Safari `ws:` under the authoring CSP and a real network drop.

---

## Appendix: probe essentials (throwaway, run at `eb8c480`)

All four probes use the same `editorPage(browser, h, who)` helper as `live-authoring.browser.test.ts`: cookie, then `goto /?project=…`, then wait for "Saved".

```ts
// IME same-row (finding 1)
await first(editor).click(); await editor.keyboard.press("End");
const cdp = await editor.context().newCDPSession(editor);
await cdp.send("Input.imeSetComposition", { text: "ka", selectionStart: 2, selectionEnd: 2 });
await first(owner).fill("Owner prefix. " + original); await first(owner).blur();
await expect.poll(() => owner.locator("#save-status").innerText()).toBe("Saved");
await cdp.send("Input.insertText", { text: "か" });
// observed: #discard-edit visible; saved document lacks "か"

// Interleaved typing (finding 1) — refusal on one side in 2/2 runs
await Promise.all([owner.keyboard.type("ownerwordsownerwords", { delay: 120 }),
                   editor.keyboard.type("editorwordseditorwords", { delay: 110 })]);

// Churn (finding 3) — observed 15 GET /document and 15 revisions in 7 s
await owner.keyboard.type("abcdefghijklmnopqrstuvwxyzabcdefghijklmn", { delay: 150 });

// Undo after Stash (finding 2) — observed row 1 lost " typed"; row 2 stayed in Stash
// add row → fill "Second row." → type " typed" in row 1 → Stash row 2 → click #undo
```
