import { randomUUID } from "node:crypto";
import { applyRowEditV2 } from "@vera/contracts/authoring-v2-rows";
import { chromium, type Browser, type Page, type Locator } from "playwright";
import { expect, it } from "vitest";
import { commentDesignFixture, openThread, ready, SIZES, type Size } from "./comment-design.js";
import { caret, narration } from "./next-live-studio.js";

// #2230: real account host and persisted orphaned attachments, not route mocks.
async function inFixture(work: (f: Awaited<ReturnType<typeof commentDesignFixture>>, browser: Browser) => Promise<void>) {
  const f = await commentDesignFixture();
  try {
    const browser = await chromium.launch();
    try { await work(f, browser); } finally { await browser.close(); }
  } finally { await f.h.stop(); }
}
const focused = (target: Locator) => expect.poll(() => target.evaluate(node => document.activeElement === node)).toBe(true);
const marked = (page: Page) => page.locator("[data-comment-destination]");
async function reattachmentLine(panel: Locator, body: string) {
  const event = panel.locator('[data-df-lift="z58-message-system"]').filter({ hasText: "Reattached to " });
  await expect.poll(() => event.count()).toBe(1);
  expect(await event.locator("p").innerText()).toBe(body);
  expect(await event.locator("p").evaluate(node => getComputedStyle(node).fontStyle)).toBe("italic");
  expect(await event.locator('[data-df-node="0.0.1"]').innerText()).toBe("Just now");
}
const usefulView = (target: Locator, selector: string) => target.evaluate((node, selector) => {
  const root = node.closest(selector);
  if (!root) return false;
  const box = node.getBoundingClientRect(), frame = root.getBoundingClientRect();
  return box.top < Math.min(frame.bottom, window.innerHeight) && box.bottom > Math.max(frame.top, 0);
}, selector);

it.each(Object.keys(SIZES) as Size[])("Show original row reads the exact surviving row without editing at %s", async size => {
  await inFixture(async (f, browser) => {
    const before = await f.read(), document = await f.h.documents.getDocument(f.h.projectId, f.h.actors.owner!);
    for (const who of ["editor", "viewer"] as const) {
      const page = await f.open(browser, who, size);
      try {
        const panel = await openThread(page, f.threads.t10!);
        const row = page.locator(`#z20-script [data-z20-block="${f.rows.s05!.id}"]`);
        await page.locator("#next-page-scroller").evaluate(node => { node.scrollTop = 0; });
        const action = panel.getByRole("button", { name: "Show original row" });
        await action.focus();
        await action.press("Enter");
        await focused(row);
        expect(await marked(page).count()).toBe(1);
        expect(await marked(page).getAttribute("data-z20-block")).toBe(f.rows.s05!.id);
        expect(await usefulView(row, "#next-page-scroller")).toBe(true);
        expect(await f.read()).toEqual(before);
        expect(await f.h.documents.getDocument(f.h.projectId, f.h.actors.owner!)).toEqual(document);
        await panel.locator("[data-cmt-close]").focus();
        expect(await marked(page).count()).toBe(0);
      } finally { await page.context().close(); }
    }
  });
}, 120_000);

it.each(Object.keys(SIZES) as Size[])("Show in Stash reveals the exact parked item, not From the script, at %s", async size => {
  await inFixture(async (f, browser) => {
    const head = await f.h.documents.getDocument(f.h.projectId, f.h.actors.owner!);
    const sectionId = randomUUID(), rowId = f.rows.s04!.id;
    const section = applyRowEditV2(head.document, head.document.rowEditRevision ?? 0,
      {kind: "create_stash_section", sectionId, title: "Parked rows"});
    expect(section.ok).toBe(true);
    const parked = applyRowEditV2(section.document, section.document.rowEditRevision ?? 0,
      {kind: "stash_rows", rowIds: [rowId], bundleId: randomUUID(),
        destination: {sectionId, parentRowId: null, afterRowId: null, beforeRowId: null}});
    expect(parked.ok).toBe(true);
    await f.h.documents.putDocument(f.h.projectId, f.h.actors.owner!, {
      expectedRevision: head.revision, clientMutationId: randomUUID(), document: parked.document});
    const before = await f.read(), document = await f.h.documents.getDocument(f.h.projectId, f.h.actors.owner!);
    const page = await f.open(browser, "editor", size, "&panel=comments&stash-view=script");
    try {
      const panel = await openThread(page, f.threads.t12!);
      await panel.getByRole("button", {name: "Show in Stash"}).click();
      await ready(page);
      const item = page.locator(`#next-side-panel [data-sitem="${rowId}"]`);
      await focused(item);
      expect(await marked(page).count()).toBe(1);
      expect(await marked(page).getAttribute("data-sitem")).toBe(rowId);
      expect(new URL(page.url()).searchParams.get("panel")).toBe("stash");
      expect(new URL(page.url()).searchParams.has("stash-view")).toBe(false);
      expect(await usefulView(item, "#next-side-panel")).toBe(true);
      expect(await f.read()).toEqual(before);
      expect(await f.h.documents.getDocument(f.h.projectId, f.h.actors.owner!)).toEqual(document);
    } finally { await page.context().close(); }
    const viewer = await f.open(browser, "viewer", size);
    try {
      const panel = await openThread(viewer, f.threads.t12!);
      expect(await panel.getByRole("button", {name: "Show in Stash"}).count()).toBe(0);
      expect(await panel.getByRole("button", {name: "Show original row"}).count()).toBe(0);
    } finally { await viewer.context().close(); }
  });
}, 120_000);

it.each([false, true])("Show in Stash unfolds only the folds that hold the parked item (grouped: %s)", async grouped => {
  await inFixture(async (f, browser) => {
    const head = await f.h.documents.getDocument(f.h.projectId, f.h.actors.owner!);
    const target = {sectionId: randomUUID(), rowId: f.rows.s04!.id, firstId: f.rows.s03!.id, groupId: randomUUID()};
    const other = {sectionId: randomUUID(), rowId: f.rows.s02!.id, firstId: f.rows.s01!.id, groupId: randomUUID()};
    let edited = head.document;
    for (const [title, {sectionId, rowId, firstId, groupId}] of [["Parked rows", target], ["Other rows", other]] as const) {
      const commands: Parameters<typeof applyRowEditV2>[2][] = [{kind: "create_stash_section", sectionId, title},
        grouped
          ? {kind: "stash_group_rows", rowIds: [firstId, rowId], bundleId: randomUUID(), groupId,
            sectionId, parentRowId: null, afterRowId: null}
          : {kind: "stash_rows", rowIds: [rowId], bundleId: randomUUID(),
            destination: {sectionId, parentRowId: null, afterRowId: null, beforeRowId: null}}];
      for (const command of commands) {
        const result = applyRowEditV2(edited, edited.rowEditRevision ?? 0, command);
        expect(result.ok).toBe(true);
        edited = result.document;
      }
    }
    await f.h.documents.putDocument(f.h.projectId, f.h.actors.owner!, {
      expectedRevision: head.revision, clientMutationId: randomUUID(), document: edited});
    const before = await f.h.documents.getDocument(f.h.projectId, f.h.actors.owner!);
    const page = await f.open(browser, "editor", "1280x800", "&panel=stash");
    try {
      const fold = (id: string) => page.locator(`#next-side-panel [data-z44-section-fold="${id}"]`);
      const groupFold = (id: string) => page.locator(`#next-side-panel [data-z44-group-fold="${id}"]`);
      const item = (id: string) => page.locator(`#next-side-panel [data-sitem="${id}"]`);
      for (const {sectionId, rowId, groupId} of [target, other]) {
        if (grouped) {
          await groupFold(groupId).click();
          expect(await groupFold(groupId).getAttribute("aria-expanded")).toBe("false");
          expect(await item(rowId).count()).toBe(0);
          if (sectionId === other.sectionId) continue;
        }
        await fold(sectionId).click();
        await expect.poll(() => fold(sectionId).getAttribute("aria-expanded")).toBe("false");
        expect(await item(rowId).count()).toBe(0);
      }
      await page.getByRole("button", {name: /^Comments/u}).first().click();
      await ready(page);
      const panel = await openThread(page, f.threads.t12!);
      await panel.getByRole("button", {name: "Show in Stash"}).click();
      await focused(item(target.rowId));
      expect(await marked(page).getAttribute("data-sitem")).toBe(target.rowId);
      expect(await usefulView(item(target.rowId), "#next-side-panel")).toBe(true);
      expect(await fold(target.sectionId).getAttribute("aria-expanded")).toBe("true");
      if (grouped) {
        expect(await groupFold(target.groupId).getAttribute("aria-expanded")).toBe("true");
        expect(await groupFold(other.groupId).getAttribute("aria-expanded")).toBe("false");
      } else {
        expect(await fold(other.sectionId).getAttribute("aria-expanded")).toBe("false");
      }
      expect(await item(other.rowId).count()).toBe(0);
      expect(await page.getByText("The original location is no longer available.").count()).toBe(0);
      expect(await f.h.documents.getDocument(f.h.projectId, f.h.actors.owner!)).toEqual(before);
    } finally { await page.context().close(); }
  });
}, 120_000);

it("#2429 Show in Stash opens every note ancestor, its group and section, but not other folds", async () => {
  await inFixture(async (f, browser) => {
    const head = await f.h.documents.getDocument(f.h.projectId, f.h.actors.owner!);
    const sectionId = randomUUID(), groupId = randomUUID(), otherGroupId = randomUUID();
    const outer = narration("Outer note"), inner = narration("Inner note");
    const other = narration("Other note"), otherLeaf = narration("Other leaf");
    const target = f.rows.s04!.id, first = f.rows.s03!.id;
    let edited = head.document;
    const apply = (command: Parameters<typeof applyRowEditV2>[2]) => {
      const result = applyRowEditV2(edited, edited.rowEditRevision ?? 0, command);
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      edited = result.document;
    };
    apply({ kind: "create_stash_section", sectionId, title: "Parked rows" });
    const note = (row: ReturnType<typeof narration>, parentRowId: string | null, afterRowId: string | null) =>
      apply({ kind: "create_stash_note", row, bundleId: randomUUID(), sectionId, parentRowId, afterRowId });
    note(outer, null, null);
    note(inner, outer.id, null);
    apply({ kind: "stash_group_rows", rowIds: [first, target], bundleId: randomUUID(),
      groupId, sectionId, parentRowId: inner.id, afterRowId: null });
    note(other, null, outer.id);
    note(otherLeaf, other.id, null);
    apply({ kind: "stash_group_rows", rowIds: [f.rows.s01!.id, f.rows.s02!.id], bundleId: randomUUID(),
      groupId: otherGroupId, sectionId, parentRowId: null, afterRowId: other.id });
    await f.h.documents.putDocument(f.h.projectId, f.h.actors.owner!, {
      expectedRevision: head.revision, clientMutationId: randomUUID(), document: edited });
    const before = await f.h.documents.getDocument(f.h.projectId, f.h.actors.owner!), comments = await f.read();
    const page = await f.open(browser, "editor", "1280x800", "&panel=stash");
    try {
      const fold = (kind: "note" | "group" | "section", id: string) =>
        page.locator(`#next-side-panel [data-z44-${kind}-fold="${id}"]`);
      const item = (id: string) => page.locator(`#next-side-panel [data-sitem="${id}"]`);
      for (const control of [fold("group", groupId), fold("note", inner.id), fold("note", outer.id),
        fold("note", other.id), fold("group", otherGroupId), fold("section", sectionId)]) {
        await control.click();
        await expect.poll(() => control.getAttribute("aria-expanded")).toBe("false");
      }
      expect(await item(target).count()).toBe(0);
      await page.getByRole("button", { name: /^Comments/u }).first().click();
      await ready(page);
      const panel = await openThread(page, f.threads.t12!);
      await panel.getByRole("button", { name: "Show in Stash" }).click();
      await focused(item(target));
      expect(await marked(page).count()).toBe(1);
      expect(await marked(page).getAttribute("data-sitem")).toBe(target);
      expect(await usefulView(item(target), "#next-side-panel")).toBe(true);
      for (const control of [fold("section", sectionId), fold("note", outer.id),
        fold("note", inner.id), fold("group", groupId)])
        expect(await control.getAttribute("aria-expanded")).toBe("true");
      expect(await fold("note", other.id).getAttribute("aria-expanded")).toBe("false");
      expect(await fold("group", otherGroupId).getAttribute("aria-expanded")).toBe("false");
      expect(await item(otherLeaf.id).count()).toBe(0);
      expect(await item(f.rows.s02!.id).count()).toBe(0);
      expect(await page.getByText("The original location is no longer available.").count()).toBe(0);
      expect(await f.read()).toEqual(comments);
      expect(await f.h.documents.getDocument(f.h.projectId, f.h.actors.owner!)).toEqual(before);
    } finally { await page.context().close(); }
  });
}, 120_000);

it.each(Object.keys(SIZES) as Size[])("previews words and card, cancels without a mutation, confirms explicitly and survives reload at %s", async size => {
  await inFixture(async (f,browser)=>{
    const {selectText} = await import(new URL("../../../scripts/df-lift/select-text.mjs",import.meta.url).href) as {
      selectText:(page:Page,locator:Locator,start:number,end:number)=>Promise<void>};
    const before = await f.read(), page = await f.open(browser,"editor",size);
    const id = f.threads.t10!, row = f.rows.s01!, slot = row.primaryVisualSequence!.slots[0]!;
    const original = before.threads.find(thread=>thread.id===id);
    try {
      let panel = await openThread(page,id);
      await panel.getByRole("button",{name:"Reattach…"}).click();
      expect(await panel.getByRole("button",{name:"Attach to selected words"}).getAttribute("aria-disabled")).toBe("true");
      const word = row.tokens[0]!;
      await selectText(page,page.locator(`[data-prose="${row.id}"]`),word.startOffset,word.endOffset);
      await expect.poll(()=>page.getByRole("button",{name:"Attach discussion here"}).count()).toBe(1);
      await expect.poll(()=>panel.locator("[data-cmt-reat]").innerText()).toContain("Selected: “"+word.value+"”");
      expect(await f.read()).toEqual(before);
      await expect.poll(()=>page.evaluate(()=>CSS.highlights.get("vera-reattach-selection")?.size ?? 0)).toBe(1);
      await panel.getByRole("button",{name:"Cancel",exact:true}).click();
      expect(await page.evaluate(()=>CSS.highlights.has("vera-reattach-selection"))).toBe(false);
      expect(await panel.locator("[data-cmt-reat]").count()).toBe(0);
      expect(await f.read()).toEqual(before);
      await panel.getByRole("button",{name:"Reattach…"}).click();
      await panel.getByRole("button",{name:"Choose a card"}).click();
      const card = page.locator(`[data-rowband="${row.id}"] [data-slot="${slot.id}"]`);
      await card.focus();
      await card.press("Enter");
      await expect.poll(()=>panel.locator("[data-cmt-reat]").innerText()).toContain("Selected:");
      expect(await f.read()).toEqual(before);
      await panel.getByRole("button",{name:"Attach to selected card"}).click();
      await expect.poll(async()=>(await f.read()).threads.find(t=>t.id===id)?.attachment).toMatchObject({
        status:"attached",anchor:{kind:"card",blockId:row.id,cardId:slot.id}});
      await focused(panel.locator("[data-cmt-composer]"));
      const attachedCard = await f.read();
      expect(attachedCard.commentRevision).toBe(before.commentRevision+1);
      expect(attachedCard.threads.find(t=>t.id===id)?.messages).toEqual(original?.messages);
      const undo = page.locator("[data-undo]");
      await expect.poll(()=>undo.getAttribute("aria-label")).toContain("Reattach discussion");
      await undo.click();
      await expect.poll(async()=>(await f.read()).threads.find(t=>t.id===id)?.attachment).toEqual(original?.attachment);
      expect((await f.read()).commentRevision).toBe(attachedCard.commentRevision+1);
      await undo.focus();
      await page.keyboard.press("ControlOrMeta+Shift+z");
      await expect.poll(async()=>(await f.read()).threads.find(t=>t.id===id)?.attachment).toEqual(attachedCard.threads.find(t=>t.id===id)?.attachment);
      const after = await f.read();
      expect(after.commentRevision).toBe(attachedCard.commentRevision+2);
      expect(after.documentRevision).toBe(before.documentRevision);
      expect(after.threads.find(t=>t.id===id)?.messages).toEqual(original?.messages);
      await page.reload(); await ready(page);
      panel = await openThread(page,id);
      expect(await panel.locator("[data-cmt-loc]").count()).toBe(0);
      await reattachmentLine(panel, "Reattached to “Footage”.");
      expect(await f.read()).toEqual(after);
      const wordsId = f.threads.t11!;
      await panel.locator("[data-cmt-close]").click();
      panel = await openThread(page,wordsId);
      await panel.getByRole("button",{name:"Reattach…"}).click();
      await selectText(page,page.locator(`[data-prose="${row.id}"]`),word.startOffset,word.endOffset);
      await expect.poll(()=>page.getByRole("button",{name:"Attach discussion here"}).count()).toBe(1);
      await expect.poll(()=>panel.locator("[data-cmt-reat]").innerText()).toContain("Selected: “"+word.value+"”");
      expect(await f.read()).toEqual(after);
      await page.getByRole("button",{name:"Attach discussion here"}).click();
      await expect.poll(async()=>(await f.read()).threads.find(t=>t.id===wordsId)?.attachment).toMatchObject({
        status:"attached",anchor:{kind:"text",blockId:row.id,startTokenId:word.id,endTokenId:word.id}});
      const wordsAfter = await f.read();
      expect(wordsAfter.commentRevision).toBe(after.commentRevision+1);
      expect(wordsAfter.threads.find(t=>t.id===wordsId)?.messages).toEqual(after.threads.find(t=>t.id===wordsId)?.messages);
      await expect.poll(()=>undo.getAttribute("aria-label")).toContain("Reattach discussion");
      await undo.click();
      await expect.poll(async()=>(await f.read()).threads.find(t=>t.id===wordsId)?.attachment).toEqual(after.threads.find(t=>t.id===wordsId)?.attachment);
      await undo.focus();
      await page.keyboard.press("ControlOrMeta+Shift+z");
      await expect.poll(async()=>(await f.read()).threads.find(t=>t.id===wordsId)?.attachment).toEqual(wordsAfter.threads.find(t=>t.id===wordsId)?.attachment);
      const wordsRedone = await f.read();
      expect(wordsRedone.commentRevision).toBe(wordsAfter.commentRevision+2);
      expect(wordsRedone.documentRevision).toBe(before.documentRevision);
      expect(wordsRedone.threads.find(t=>t.id===wordsId)?.messages).toEqual(after.threads.find(t=>t.id===wordsId)?.messages);
      await page.reload(); await ready(page);
      panel = await openThread(page,wordsId);
      expect(await panel.locator("[data-cmt-loc]").count()).toBe(0);
      await reattachmentLine(panel, "Reattached to “" + word.value + "” in “When the harbor bell sounded…”.");
      expect(await f.read()).toEqual(wordsRedone);
    } finally { await page.context().close(); }
    const viewer = await f.open(browser,"viewer",size);
    try {
      const panel = await openThread(viewer,f.threads.t12!);
      expect(await panel.getByRole("button",{name:"Reattach…"}).count()).toBe(0);
    } finally { await viewer.context().close(); }
  });
}, 120_000);

it("refuses a confirmation when another actor resolves the orphan while the target is staged", async()=>{
  await inFixture(async(f,browser)=>{
    const page = await f.open(browser,"editor","1280x800");
    const id = f.threads.t10!, before = await f.read();
    try {
      const panel = await openThread(page,id);
      await panel.getByRole("button",{name:"Reattach…"}).click();
      await panel.getByRole("button",{name:"Choose a card"}).click();
      await panel.locator("[data-cmt-reat-opt]").first().click();
      await expect.poll(()=>panel.locator("[data-cmt-reat]").innerText()).toContain("Selected:");
      await f.service.applyOperation(f.h.projectId,f.h.actors.owner!,{
        expectedCommentRevision:before.commentRevision,clientMutationId:randomUUID(),operation:{kind:"resolve",threadId:id}});
      // Either the live read invalidates the chooser, or the immutable CAS rejects the confirmation.
      const attach = panel.getByRole("button",{name:"Attach to selected card"});
      if (await attach.count()) await attach.click({force:true,timeout:2000}).catch(async error=>{
        if (await attach.count()) throw error;
      });
      await expect.poll(()=>panel.locator("[data-cmt-status]").innerText(),{timeout:10000})
        .toBe("Resolved by Unknown author · Just now");
      const after = await f.read();
      expect(after.commentRevision).toBe(before.commentRevision+1);
      expect(after.threads.find(t=>t.id===id)?.attachment).toEqual(before.threads.find(t=>t.id===id)?.attachment);
    } finally { await page.context().close(); }
  });
},120_000);

it("lets a locked Editor undo and redo only the saved comment, not an earlier script edit", async()=>{
  await inFixture(async(f,browser)=>{
    const page=await f.open(browser,"editor","1280x800");
    const id=f.threads.t10!, row=f.rows.s01!, slot=row.primaryVisualSequence!.slots[0]!;
    const undo=page.locator("[data-undo]");
    try {
      await caret(page,f.rows.s03!.id,f.rows.s03!.text.length);
      await page.keyboard.type("!");
      await expect.poll(()=>undo.getAttribute("aria-label")).toContain("Edit narration");
      await expect.poll(async()=>(await f.h.documents.getDocument(f.h.projectId,f.h.actors.owner!)).document.activeDraft.blocks
        .find(b=>b.id===f.rows.s03!.id)).toMatchObject({text:expect.stringContaining("!") as unknown});
      const lock=await f.h.request(`/authoring/projects/${f.h.projectId}/script-lock`,"owner",{
        method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({locked:true})});
      expect(lock.status).toBe(200);
      await expect.poll(()=>page.locator("#next-script-lock").innerText()).toContain("You can read and comment");
      await expect.poll(()=>undo.getAttribute("aria-disabled")).toBe("true");
      const document=await f.h.documents.getDocument(f.h.projectId,f.h.actors.owner!);
      const before=await f.read();
      const panel=await openThread(page,id);
      await panel.getByRole("button",{name:"Reattach…"}).click();
      await panel.getByRole("button",{name:"Choose a card"}).click();
      const card=page.locator(`[data-rowband="${row.id}"] [data-slot="${slot.id}"]`);
      // Use the exact card's chooser option while the script itself is read-only.
      await expect.poll(()=>card.count()).toBe(1);
      const option=panel.locator("[data-cmt-reat-opt]").first();
      await option.click();
      await expect.poll(()=>panel.locator("[data-cmt-reat]").innerText()).toContain("Selected:");
      await panel.getByRole("button",{name:"Attach to selected card"}).click();
      await expect.poll(async()=>(await f.read()).threads.find(t=>t.id===id)?.attachment).toMatchObject({
        status:"attached",anchor:{kind:"card",blockId:row.id,cardId:slot.id}});
      const attached=await f.read();
      expect(attached.commentRevision).toBe(before.commentRevision+1);
      await expect.poll(()=>undo.getAttribute("aria-label")).toContain("Reattach discussion");
      await expect.poll(()=>undo.getAttribute("aria-disabled")).toBe("false");
      await undo.click();
      await expect.poll(async()=>(await f.read()).threads.find(t=>t.id===id)?.attachment).toEqual(before.threads.find(t=>t.id===id)?.attachment);
      await expect.poll(()=>undo.getAttribute("aria-disabled")).toBe("true");
      // The next chronological entry is the script edit; it cannot be undone by either path.
      await expect.poll(()=>undo.getAttribute("aria-label")).toContain("Edit narration");
      const undone=await f.read();
      await undo.dispatchEvent("click");
      await undo.focus();
      await page.keyboard.press("ControlOrMeta+z");
      expect(await f.read()).toEqual(undone);
      expect(await f.h.documents.getDocument(f.h.projectId,f.h.actors.owner!)).toEqual(document);
      await page.keyboard.press("ControlOrMeta+Shift+z");
      await expect.poll(async()=>(await f.read()).threads.find(t=>t.id===id)?.attachment).toEqual(attached.threads.find(t=>t.id===id)?.attachment);
      const redone=await f.read();
      expect(redone.commentRevision).toBe(attached.commentRevision+2);
      expect(redone.documentRevision).toBe(before.documentRevision);
      expect(redone.threads.find(t=>t.id===id)?.messages).toEqual(before.threads.find(t=>t.id===id)?.messages);
      expect(await f.h.documents.getDocument(f.h.projectId,f.h.actors.owner!)).toEqual(document);
      expect(await page.locator("#next-script-lock").innerText()).toContain("You can read and comment");
      await page.reload(); await ready(page);
      await openThread(page,id);
      expect(await f.read()).toEqual(redone);
    } finally { await page.context().close(); }
  });
},120_000);

it("attaches to selected words in one click while the panel is offering cards", async()=>{
  await inFixture(async(f,browser)=>{
    const {selectText} = await import(new URL("../../../scripts/df-lift/select-text.mjs",import.meta.url).href) as {
      selectText:(page:Page,locator:Locator,start:number,end:number)=>Promise<void>};
    const page=await f.open(browser,"editor","1280x800");
    const id=f.threads.t10!, row=f.rows.s01!, word=row.tokens[0]!;
    try {
      const before=await f.read();
      const panel=await openThread(page,id);
      await panel.getByRole("button",{name:"Reattach…"}).click();
      await panel.getByRole("button",{name:"Choose a card"}).click();
      await panel.locator("[data-cmt-reat-opt]").first().click();
      await expect.poll(()=>panel.locator("[data-cmt-reat]").innerText()).toContain("Selected:");
      await selectText(page,page.locator(`[data-prose="${row.id}"]`),word.startOffset,word.endOffset);
      const here=page.getByRole("button",{name:"Attach discussion here"});
      await here.waitFor();
      expect(await here.getAttribute("data-z51-unwired")).toBeNull();
      // Selecting words alone neither saves nor drops the chosen card.
      expect(await panel.getByRole("button",{name:"Attach to selected card"}).getAttribute("aria-disabled")).not.toBe("true");
      expect(await f.read()).toEqual(before);
      await here.click();
      await expect.poll(async()=>(await f.read()).threads.find(t=>t.id===id)?.attachment).toMatchObject({
        status:"attached",anchor:{kind:"text",blockId:row.id,startTokenId:word.id,endTokenId:word.id}});
      const after=await f.read();
      expect(after.commentRevision).toBe(before.commentRevision+1);
      expect(after.threads.find(t=>t.id===id)?.messages).toEqual(before.threads.find(t=>t.id===id)?.messages);
    } finally { await page.context().close(); }
  });
},60_000);
