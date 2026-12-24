import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import type { NarrationBlockV2 } from "@vera/contracts/v2";
import { accountFixture } from "./account-fixture.js";
import { caret, narration, savedTexts, studio } from "./next-live-studio.js";

it("#690 compares two immutable checkpoints in rebuilt History for all three roles at both sizes", async () => {
  const h = await accountFixture();
  try {
    const owner = h.actors.owner!;
    const original = await h.documents.getDocument(h.projectId, owner);
    const draft = structuredClone(original.document);
    const rows = Array.from({ length: 24 }, (_, i) => narration("Original word " + i));
    // Use stable ordered row positions for this disposable fixture.
    rows.forEach((row, i) => { row.orderKey = String(i + 100); });
    const boundary = (row: NarrationBlockV2, i: number) => ({
      kind: "spoken_word" as const, anchor: { blockId: row.id, tokenId: row.tokens[i]!.id,
        affinity: "before" as const, quotedWord: row.tokens[i]!.value, anchorVersion: 1 },
    });
    rows[0]!.primaryVisualSequence!.slots.push({
      id: randomUUID(), kind: "content", relation: { kind: "sequential" }, boundaryBefore: boundary(rows[0]!, 1),
      payload: { kind: "visual", payloadId: randomUUID(), pictureKind: "intentional_placeholder",
        source: { kind: "intentional_placeholder", text: "Map to come" }, sourceUsage: null,
        audioPolicy: "mute", framingPolicy: "contain" },
      playoutPolicy: "match_structural_interval", version: 1,
    });
    draft.activeDraft.blocks = rows;
    const save = (expectedRevision: number, document: typeof draft) => h.documents.putDocument(h.projectId, owner,
      { expectedRevision, clientMutationId: randomUUID(), document });
    const first = await save(original.revision, draft);
    const cut = (name: string, sourceRevision: number) => h.documents.createCheckpoint(h.projectId, owner,
      { checkpointId: randomUUID(), clientMutationId: randomUUID(), name, sourceRevision });
    const a = await cut("Earlier cut", first.revision);
    await h.documents.approveCheckpoint(h.projectId, owner, a.checkpointId, { clientMutationId: randomUUID() });
    const edited = structuredClone(draft);
    const changed = structuredClone(rows).map(row => ({ ...row, text: row.text.replace("Original", "Modified"),
      tokens: row.tokens.map((token, i) => i === 0 ? { ...token, value: "Modified" } : token), version: row.version + 1 }));
    const visual = changed[0]!.primaryVisualSequence!.slots[1]!;
    if (visual.kind !== "content") throw Error("Expected the saved visual slot");
    visual.boundaryBefore = boundary(changed[0]!, 2);
    changed.splice(2, 0, changed.pop()!);
    changed.forEach((row, i) => { row.orderKey = String(i + 100); });
    edited.activeDraft.blocks = changed;
    const second = await save(first.revision, edited);
    const b = await cut("Current cut", second.revision);
    const head = await h.documents.getDocument(h.projectId, owner);
    const frozen = await Promise.all([a, b].map(cp => h.documents.getCheckpoint(h.projectId, owner, cp.checkpointId)));
    const browser = await chromium.launch();
    try {
      for (const who of ["owner", "editor", "viewer"] as const) {
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        try {
          await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11),
            url: h.origin, httpOnly: true, sameSite: "Strict" }]);
          const page = await context.newPage();
          const writes: string[] = [], errors: string[] = [];
          page.on("pageerror", error => errors.push(error.message));
          page.on("request", request => {
            const path = new URL(request.url()).pathname;
            if (request.method() !== "GET" && (path.endsWith("/document") || path.includes("/checkpoints"))) writes.push(path);
          });
          await page.goto(h.origin + "/next/?project=" + h.projectId + "&float=history");
          const root = page.locator('[data-z62-history="available"]');
          const compare = root.locator("[data-z62-comparison]");
          const button = (id: string) => root.locator('[data-r32cp-compare="' + id + '"]');
          await button(a.checkpointId).click();
          const picker = compare.getByRole("combobox", { name: "Saved checkpoint", exact: true });
          await expect.poll(() => compare.innerText()).toContain("25 changes");
          expect(await picker.inputValue()).toBe(a.checkpointId);
          expect(await picker.evaluate(el => document.activeElement === el)).toBe(true);
          const facts = compare.locator(".history-visual-fact-pair");
          const factText = async () => (await facts.allInnerTexts()).join("\n");
          await expect.poll(factText).toContain("Original word 0");
          expect(await factText()).toContain("Modified word 0");
          expect(await factText()).toContain("Boundary: before “word”");
          expect(await factText()).toContain("Boundary: before “0”");
          const next = compare.getByRole("button", { name: "Next passage" });
          await next.click();
          await expect.poll(factText).toContain("Modified word 1");
          const before = compare.locator('[data-history-visual-side="before"]');
          const after = compare.locator('[data-history-visual-side="after"]');
          const rowSelector = '[data-z20-block="' + rows[1]!.id + '"]';
          await expect.poll(() => before.locator(rowSelector).count()).toBe(1);
          await expect.poll(() => after.locator(rowSelector).count()).toBe(1);
          await expect.poll(() => before.locator(rowSelector + ' [data-review-mark="changed-words"]').count()).toBe(1);
          await expect.poll(() => after.locator(rowSelector + ' [data-review-mark="words"]').count()).toBe(1);
          expect(await before.locator(rowSelector + ' :is([data-review-mark="words"], del)').count()).toBe(0);
          const pairedGeometry = () => compare.locator(".history-visual-pair").evaluate(el => {
            const [oldSide, newSide] = Array.from(el.querySelectorAll(".history-visual-canvas"));
            if (!oldSide || !newSide) return false;
            const left = oldSide.getBoundingClientRect(), right = newSide.getBoundingClientRect();
            return left.width > 0 && right.width > 0 && left.right <= right.left &&
              Math.abs(left.top - right.top) <= 1 && right.right <= innerWidth + 1;
          });
          expect(await pairedGeometry()).toBe(true);
          // Reaching either end turns the pressed button off; the keyboard stays in the dialog.
          const previous = compare.getByRole("button", { name: "Previous passage" });
          await previous.focus();
          await page.keyboard.press("Enter");
          await expect.poll(() => previous.isDisabled()).toBe(true);
          expect(await next.evaluate(el => document.activeElement === el)).toBe(true);
          const passage = compare.getByRole("combobox", { name: "Changed passage" });
          const moved = passage.locator("option").filter({ hasText: "Moved" });
          expect(await moved.count()).toBeGreaterThan(0);
          await passage.selectOption(await moved.first().getAttribute("value"));
          await expect.poll(() => compare.locator(".history-visual-fact").first().innerText()).toContain("Moved");
          const surrounding = compare.getByRole("button", { name: "Show surrounding rows" });
          await surrounding.click();
          await compare.getByRole("button", { name: "Hide surrounding rows" }).focus();
          await page.setViewportSize({ width: 1024, height: 768 });
          await expect.poll(() => root.getAttribute("data-df-variant")).toBe("1024x768");
          await expect.poll(() => compare.getByRole("button", { name: "Hide surrounding rows" }).getAttribute("aria-pressed")).toBe("true");
          expect(await compare.getByRole("button", { name: "Hide surrounding rows" }).evaluate(el => document.activeElement === el)).toBe(true);
          expect(await pairedGeometry()).toBe(true);
          expect(await root.evaluate(el => {
            const box = el.getBoundingClientRect();
            return box.left >= 0 && box.top >= 0 && box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1;
          })).toBe(true);
          expect(await root.locator("[data-r32cp-restore], [data-r32cp-approve], [data-r32cp-save]").count()).toBe(0);
          await picker.focus();
          await picker.selectOption(b.checkpointId);
          await expect.poll(() => compare.innerText()).toContain("No supported saved Script changes between these revisions.");
          expect(await picker.evaluate(el => document.activeElement === el)).toBe(true);
          await page.keyboard.press("Escape");
          await expect.poll(() => button(b.checkpointId).evaluate(el => document.activeElement === el)).toBe(true);
          expect(writes).toEqual([]);
          expect(errors).toEqual([]);
        } finally { await context.close(); }
      }
    } finally { await browser.close(); }
    expect(await h.documents.getDocument(h.projectId, owner)).toEqual(head);
    for (const cp of frozen) expect(await h.documents.getCheckpoint(h.projectId, owner, cp.checkpointId)).toEqual(cp);
  } finally { await h.stop(); }
}, 120_000);

it("#690 marks what is new on the current side and what has gone on the checkpoint side", async () => {
  const h = await accountFixture();
  try {
    const owner = h.actors.owner!;
    const original = await h.documents.getDocument(h.projectId, owner);
    const row = narration("One two three four five six");
    row.orderKey = "100";
    const slots = row.primaryVisualSequence!.slots;
    const picture = (text: string, i: number): (typeof slots)[number] => ({
      id: randomUUID(), kind: "content", relation: { kind: "sequential" },
      boundaryBefore: { kind: "spoken_word", anchor: { blockId: row.id, tokenId: row.tokens[i]!.id,
        affinity: "before", quotedWord: row.tokens[i]!.value, anchorVersion: 1 } },
      payload: { kind: "visual", payloadId: randomUUID(), pictureKind: "intentional_placeholder",
        source: { kind: "intentional_placeholder", text }, sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain" },
      playoutPolicy: "match_structural_interval", version: 1,
    });
    const gone = picture("Old harbor map", 4), fresh = picture("New tide chart", 3);
    // One word and one card go; one word and one card arrive.
    const later = structuredClone(row);
    later.version = 2;
    slots.push(gone);
    later.primaryVisualSequence!.slots.push(fresh);
    later.text = "One three quickly four five six";
    const kept = row.tokens.filter(token => token.value !== "two");
    const words = [...kept.slice(0, 2), { ...kept[0]!, id: randomUUID(), value: "quickly" }, ...kept.slice(2)];
    let offset = 0;
    later.tokens = words.map(token => {
      const placed = { ...token, startOffset: offset, endOffset: offset + token.value.length };
      offset = placed.endOffset + 1;
      return placed;
    });
    const save = (expectedRevision: number, blocks: NarrationBlockV2[]) => {
      const document = structuredClone(original.document);
      document.activeDraft.blocks = blocks;
      return h.documents.putDocument(h.projectId, owner, { expectedRevision, clientMutationId: randomUUID(), document });
    };
    const first = await save(original.revision, [row]);
    const cut = await h.documents.createCheckpoint(h.projectId, owner,
      { checkpointId: randomUUID(), clientMutationId: randomUUID(), name: "Earlier cut", sourceRevision: first.revision });
    await save(first.revision, [later]);
    const browser = await chromium.launch();
    try {
      for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
        const context = await browser.newContext({ viewport });
        await context.addCookies([{ name: "qa_account", value: h.cookies.viewer!.slice(11),
          url: h.origin, httpOnly: true, sameSite: "Strict" }]);
        const page = await context.newPage();
        await page.goto(h.origin + "/next/?project=" + h.projectId + "&float=history");
        await page.locator('[data-r32cp-compare="' + cut.checkpointId + '"]').click();
        const checkpoint = page.locator('[data-history-visual-side="before"]');
        const current = page.locator('[data-history-visual-side="after"]');
        const card = (side: typeof current, slot: { id: string }) => side.locator('[data-next-card-slot="' + slot.id + '"][data-slot]');
        const badges = (side: typeof current) => side.locator(".review-new").allInnerTexts();

        await expect.poll(() => card(current, fresh).getAttribute("data-review-mark")).toBe("card");
        expect((await badges(current)).map(text => text.toLowerCase())).toEqual(["new"]);
        expect(await card(current, fresh).getAttribute("aria-label")).toMatch(/^New\. /u);
        expect(await current.locator('[data-review-mark="words"]').allInnerTexts()).toEqual(["quickly"]);
        expect((await current.locator("del").allInnerTexts()).map(text => text.trim())).toEqual(["two"]);
        expect(await card(current, gone).count()).toBe(0);

        await expect.poll(() => card(checkpoint, gone).getAttribute("data-review-mark")).toBe("gone-card");
        expect((await badges(checkpoint)).map(text => text.toLowerCase())).toEqual(["removed"]);
        expect(await card(checkpoint, gone).getAttribute("aria-label")).toMatch(/^Removed since this checkpoint\. /u);
        expect(await checkpoint.locator('[data-review-mark="gone-words"]').allInnerTexts()).toEqual(["two"]);
        // The checkpoint shows its own words only, and nothing there is green or called new.
        expect(await checkpoint.locator("[data-prose]").innerText()).not.toContain("quickly");
        expect(await checkpoint.locator('del, [data-review-mark="card"], [data-review-mark="words"], [data-review-mark="edge"]').count()).toBe(0);
        expect(await card(checkpoint, gone).evaluate(el => getComputedStyle(el).outlineColor)).toBe("rgb(163, 38, 29)");
        expect(await card(current, fresh).evaluate(el => getComputedStyle(el).outlineColor)).toBe("rgb(45, 106, 69)");

        // Each badge shows whole inside its half-width column.
        for (const side of [checkpoint, current]) expect(await side.evaluate(el => {
          const edge = el.querySelector(".history-visual-stage")!;
          const sheet = edge.shadowRoot!.querySelector(".review-sheet")!.getBoundingClientRect();
          const badge = edge.shadowRoot!.querySelector(".review-new")!.getBoundingClientRect();
          return badge.width > 0 && badge.left >= sheet.left && badge.right <= sheet.right;
        })).toBe(true);

        // The drawn rows are hidden from a screen reader, so the same facts are a named list.
        const said = (name: string) => page.getByRole("list", { name }).getByRole("listitem").allInnerTexts();
        const old = await said("Removed or changed since this checkpoint"), now = await said("New or changed since the checkpoint");
        expect(old).toContain("Visual removed since: Onscreen Placeholder 1, Old harbor map");
        expect(old).toContain("Words removed since: “two”");
        expect(old.join(" ")).not.toMatch(/new|quickly/iu);
        expect(now).toContain("New visual: Onscreen Placeholder 1, New tide chart");
        expect(now).toContain("New words: “quickly”");
        expect(now).toContain("Words cut, shown struck through: “two”");
        await context.close();
      }
    } finally { await browser.close(); }
  } finally { await h.stop(); }
}, 120_000);

it("#690 compares a checkpoint with a script that was edited live since", async () => {
  await studio(["The tide turns"], async ({ h, rows, open }) => {
    const owner = h.actors.owner!;
    const { revision } = await h.documents.getDocument(h.projectId, owner);
    const cut = await h.documents.createCheckpoint(h.projectId, owner,
      { checkpointId: randomUUID(), clientMutationId: randomUUID(), name: "Before typing", sourceRevision: revision });
    const page = await open("owner");
    await caret(page, rows[0]!, 14);
    await page.keyboard.type(" slowly");
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["The tide turns slowly"]);
    // Live saves stamp fields that the page's own copy of the script never receives.
    expect((await h.documents.getDocument(h.projectId, owner)).document.liveHeadSequence).toBeGreaterThan(0);
    const compared = async () => {
      await page.locator('[data-r32cp-compare="' + cut.checkpointId + '"]:not([disabled])').click();
      const current = page.locator('[data-history-visual-side="after"]');
      await expect.poll(() => current.locator('[data-review-mark="words"]').allInnerTexts(), { timeout: 10_000 }).toEqual(["slowly"]);
      expect(await page.locator("[data-z62-comparison]").innerText()).not.toContain("Saved comparison unavailable");
    };
    await page.getByRole("button", { name: "History", exact: true }).click();
    await compared();
    await page.goto(h.origin + "/next/?project=" + h.projectId + "&float=history");
    await compared();
  });
}, 120_000);
