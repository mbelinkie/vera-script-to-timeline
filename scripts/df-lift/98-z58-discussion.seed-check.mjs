import assert from "node:assert/strict";
import { URL } from "node:url";
import { seedId } from "../seed-design-script.mjs";
import { selectText } from "./select-text.mjs";
import { assertStatusKeepsPlace } from "./status-line.mjs";
import { assertNamedFocus } from "./z81-focus-order.mjs";

export function unusedWord(saved, threads) {
  for (const row of saved.document.activeDraft.blocks) {
    if (row.type !== "narration" || row.state !== "active" || row.plainDirection) continue;
    for (const token of row.tokens.filter(token => token.spoken !== false).slice(1,-1)) {
      if (!threads.some(thread => {
        const a = thread.attachment.anchor;
        return a.kind === "text" && a.blockId === row.id && a.startTokenId === token.id && a.endTokenId === token.id;
      })) return {row,token};
    }
  }
  throw Error("No unused saved spoken token for Z58 seed");
}

async function selectWord(next, row, token) {
  await selectText(next,next.locator(`[data-prose="${row.id}"]`),token.startOffset,token.endOffset);
  const button = next.locator('[data-cmt-selbtn="comment"]');
  await button.waitFor();
  return button;
}

// Executed inside the signed-in synthetic browser, just like readProjectSession.
// Never export the session proof or bypass the authoring route's CSRF guard.
export async function readSeedComments(path, request = globalThis.fetch) {
  const headers = {"X-VERA-Authoring":"1"};
  const account = await request("/authoring/account",{headers,credentials:"same-origin",cache:"no-store"});
  const identity = await account.json();
  if (!account.ok || identity?.mode !== "account" || typeof identity.csrfToken !== "string" || !identity.csrfToken) {
    throw Error("Comment seed account unavailable: "+account.status);
  }
  const response = await request(path,{headers:{...headers,"X-VERA-CSRF":identity.csrfToken},credentials:"same-origin",cache:"no-store"});
  if (!response.ok) throw Error("Comment seed read failed: "+response.status);
  return response.json();
}

async function openSavedDiscussion(page, thread, context, group) {
  assert.ok(thread, "expected seeded discussion");
  if (group) await page.locator(`[data-cmt-grp="${group}"]`).click();
  const item = page.locator(`[data-cmt-item="${thread.id}"]`);
  assert.equal(await item.getAttribute("data-z45-unwired"), null);
  await item.focus();
  await page.keyboard.press("Enter");
  const panel = page.locator(`[data-cmt-panel="${thread.id}"]`);
  await panel.locator("[data-cmt-echo]").getByText(context).waitFor();
  for (const message of thread.messages) {
    await panel.locator("[data-cmt-msgs]").getByText(message.body, { exact: true }).waitFor();
  }
  return panel;
}

// The account journeys run once all reference measurements are finished:
// comment writes must not alter another owner's seeded badge/count fixture.
export async function accountDiscussionSeed({browser,account,projectId,viewports,orphanSeedThread}) {
  const context = await browser.newContext({storageState:account.storageState});
  // Comment writes and their follow-up reads can take longer than 30s on the
  // seeded host. Allow those transitions to finish in this signed-in journey.
  context.setDefaultTimeout(90_000);
  try {
    const page = await context.newPage();
    const address = account.origin+"/next/?project="+projectId;
    const path = "/authoring/projects/"+projectId+"/comments";
    const read = async () => await page.evaluate(readSeedComments,path);
    const writes = [];
    page.on("request",request=>{
      if (request.method()==="POST" && new URL(request.url()).pathname===path+"/operations")
        writes.push({body:request.postDataJSON(),leased:!!request.headers()["x-vera-write-session"]});
    });
    for (const [viewport,size] of Object.entries(viewports)) {
      await page.setViewportSize(size);
      await page.goto(address);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      const saved = await page.evaluate(async()=> (await import("/next/app.js")).currentProject().head);
      const before = await read();
      const {row,token} = unusedWord(saved,before.threads);
      const count = writes.length;
      const button = await selectWord(page,row,token);
      assert.equal(await button.getAttribute("data-z51-unwired"),null);
      const draft = page.locator('[data-cmt-panel="new"]');
      await button.click();
      await draft.waitFor();
      await page.locator("[data-gear]").click();
      const settings = page.locator("#highlight-appearance-dialog");
      await settings.locator('[data-set-nav="video"]').click();
      assert.equal(await settings.getByRole("heading", { name: "Wall of Text countdown" }).count(), 1);
      await settings.getByRole("button", { name: "Close", exact: true }).click();
      assert.equal(writes.length,count,"selection opens a draft without posting");
      assert.equal(await draft.locator("[data-cmt-echo]").innerText(),"“"+token.value+"”");
      const note = "Synthetic selected words "+viewport;
      await draft.locator("[data-cmt-composer]").fill(note);
      await draft.locator("[data-cmt-post]").click();
      await page.locator("[data-cmt-msgs]").getByText(note,{exact:true}).waitFor();
      const after = await read();
      const thread = after.threads.find(t=>t.messages.some(m=>m.body===note));
      assert.ok(thread);
      const anchor = {kind:"text",blockId:row.id,startTokenId:token.id,endTokenId:token.id};
      assert.deepEqual(thread.attachment.anchor,anchor);
      assert.equal(thread.attachment.status,"attached");
      assert.equal(thread.attachment.quotedText,token.value);
      assert.equal(after.commentRevision,before.commentRevision+1);
      assert.equal(writes.length,count+1);
      assert.equal(writes.at(-1).leased,false);
      assert.deepEqual(writes.at(-1).body.operation.anchor,anchor);
      assert.deepEqual(writes.at(-1).body.operation.anchorCapture.anchor,anchor);
      assert.equal(writes.at(-1).body.operation.anchorCapture.documentRevision,saved.revision);
      assert.equal(writes.at(-1).body.operation.anchorCapture.liveText.quote,token.value);
      await page.reload();
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      const savedItem = page.locator(`[data-cmt-item="${thread.id}"]`);
      await savedItem.focus();
      await page.keyboard.press("Enter");
      const composer = page.locator("[data-cmt-composer]");
      await composer.waitFor();
      await assertNamedFocus(page, { locator: composer, role: "textbox", name: "Reply…" }, "Comments reply");
      await assertStatusKeepsPlace(page, "Comments reply");
      assert.ok((await page.locator("[data-cmt-msgs]").innerText()).split("\n").includes(note));
      const beforeBlank = await read();
      await page.keyboard.press("ControlOrMeta+Enter");
      assert.deepEqual(await read(), beforeBlank, "blank keyboard reply makes no comment mutation");
      assert.equal(writes.length,count+1);
      await page.keyboard.press("Escape");
      await composer.waitFor({ state: "detached" });
      assert.equal(await savedItem.evaluate(el => el === el.ownerDocument.activeElement), true);
      assert.deepEqual(await read(), beforeBlank, "Escape does not write");
      const same = await selectWord(page,row,token);
      await same.click();
      // TL1278 r2: one open thread per type on the same words. The type already there is greyed out.
      const again = page.locator('[data-cmt-panel="new"]');
      await again.waitFor();
      assert.equal(await again.locator('[data-cmt-typeopt="ordinary"]').getAttribute("aria-disabled"),"true");
      await again.locator(`[data-cmt-also-go="${thread.id}"]`).click();
      await page.locator(`[data-cmt-panel="${thread.id}"]`).waitFor();
      assert.equal(writes.length,count+1,"choosing words again posts nothing");
      // The seeded account is an editor/producer; status uses an editing lease.
      await page.locator("[data-cmt-resolve]").click();
      await page.locator('[data-cmt-resolve]').getByText("Reopen",{exact:true}).waitFor();
      assert.equal((await read()).threads.find(t=>t.id===thread.id).resolved,true);
      await page.reload();
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      await page.locator('[data-cmt-grp="res"]').click();
      await page.locator(`[data-cmt-item="${thread.id}"]`).click();
      await page.locator("[data-cmt-resolve]").click();
      await page.locator('[data-cmt-resolve]').getByText("Resolve",{exact:true}).waitFor();
      assert.equal((await read()).threads.find(t=>t.id===thread.id).resolved,false);
      assert.deepEqual(writes.slice(count+1).map(w=>[w.body.operation.kind,w.leased]),[["resolve",true],["reopen",true]]);
      await page.reload();
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      await page.locator(`[data-cmt-item="${thread.id}"]`).click();
      assert.equal(await page.locator("[data-cmt-resolve]").innerText(),"Resolve");
      assert.deepEqual(await page.evaluate(async()=> (await import("/next/app.js")).currentProject().head),saved);
      await page.locator("[data-cmt-close]").click();
      const card = await openSavedDiscussion(page, before.threads.find(t => t.id === seedId("comment-thread", "d2")), "Harbor caretaker");
      const close = card.locator("[data-cmt-close]");
      await close.focus();
      await page.keyboard.press("Enter");
      await card.waitFor({ state: "detached" });
      assert.equal(await page.locator(`[data-cmt-item="${seedId("comment-thread", "d2")}"]`).evaluate(el =>
        el === el.ownerDocument.activeElement), true);
      const gap = await openSavedDiscussion(page, before.threads.find(t => t.id === seedId("comment-thread", "d3")), "Start of");
      await gap.locator("[data-cmt-close]").click();
    }
    const orphanId = seedId("comment-thread", "d6");
    const original = (await read()).threads.find(t => t.id === orphanId);
    assert.equal(original?.attachment.status, "attached");
    await orphanSeedThread(original.attachment);
    for (const size of Object.values(viewports)) {
      await page.setViewportSize(size);
      await page.goto(address+"&panel=comments");
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      const before = await read();
      const orphan = before.threads.find(t => t.id === orphanId);
      assert.equal(orphan?.attachment.status, "stale");
      assert.equal(orphan.attachment.quotedText, original.attachment.quotedText);
      const panel = await openSavedDiscussion(page, orphan, "“"+original.attachment.quotedText+"”", "orph");
      await panel.locator("[data-cmt-status]").getByText("Orphaned", { exact: true }).waitFor();
      await panel.locator("[data-cmt-loc]").getByText(/selected words were edited/).waitFor();
      await panel.locator("[data-cmt-close]").click();
      assert.deepEqual(await read(), before, "opening the orphan leaves saved comments unchanged");
    }
  } finally {await context.close();}
}
// DF-58 (#1165): the seeded browser is a local enrollment and cannot read
// comments; the signed-in journey above is independent of that local enrollment.
export default {
  id: "z58-discussion",
  async afterLoad({next}) {assert.equal(await next.locator("[data-z58-discussion]").count(),0);},
  async perViewportStates({next, url, frame, saved}) {
    try {
      await next.goto(url+"&panel=comments");
      await next.locator(frame+'[data-state="ready"]').waitFor();
      await next.locator("[data-z45-comments-panel]").waitFor();
      assert.equal(await next.locator("[data-z58-discussion]").count(),0);
      const receipt=await next.evaluate(async()=> (await import("/next/app.js")).currentProject());
      assert.equal(receipt.commentDiscussions ?? null,null,"local enrollment reads no comments");
      const {row,token}=unusedWord(saved,[]);
      const button=await selectWord(next,row,token);
      assert.equal(await button.getAttribute("data-z51-unwired"),"","local comment action stays inert");
      await button.focus();
      await next.keyboard.press("Enter");
      await next.keyboard.press("Space");
      assert.equal(await next.locator("[data-z58-discussion]").count(),0);
      assert.deepEqual(await next.evaluate(async()=> (await import("/next/app.js")).currentProject().head),saved);
    } finally {
      await next.goto(url);
      await next.locator(frame+'[data-state="ready"]').waitFor();
    }
  },
};
