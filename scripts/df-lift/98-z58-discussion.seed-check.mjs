import assert from "node:assert/strict";
import { selectText } from "./select-text.mjs";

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

// The account journeys run once all reference measurements are finished:
// comment writes must not alter another owner's seeded badge/count fixture.
export async function accountDiscussionSeed({browser,account,projectId,viewports}) {
  const context = await browser.newContext({storageState:account.storageState});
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
      await button.click();
      const draft = page.locator('[data-cmt-panel="new"]');
      await draft.waitFor();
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
      await page.locator(`[data-cmt-item="${thread.id}"]`).click();
      assert.equal(await page.locator("[data-cmt-msgs]").innerText(),note);
      await page.locator("[data-cmt-close]").click();
      const same = await selectWord(page,row,token);
      await same.click();
      await page.locator(`[data-cmt-panel="${thread.id}"]`).waitFor();
      assert.equal(writes.length,count+1,"same active anchor opens existing discussion");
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
      await next.goto(url+"&z11-state=comments");
      await next.locator(frame+'[data-state="ready"]').waitFor();
      await next.locator("[data-z45-comments-panel]").waitFor();
      assert.equal(await next.locator("[data-z58-discussion]").count(),0);
      const receipt=await next.evaluate(async()=> (await import("/next/app.js")).currentProject());
      assert.equal(receipt.commentDiscussions ?? null,null,"local enrollment reads no comments");
      const {row,token}=unusedWord(saved,[]);
      const button=await selectWord(next,row,token);
      assert.equal(await button.getAttribute("data-z51-unwired"),"","local comment action stays inert");
      await button.click();
      assert.equal(await next.locator("[data-z58-discussion]").count(),0);
    } finally {
      await next.goto(url);
      await next.locator(frame+'[data-state="ready"]').waitFor();
    }
  },
};
