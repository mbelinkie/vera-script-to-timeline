import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serveNextAsset } from "../src/next-assets.js";

// #1876: "Couldn't save the script" although the host answered HTTP 200. Real
// Chromium and a real loopback host, because both causes live in the browser:
// what forces a restyle, and which of two due tasks runs first.
const projectId = "11111111-2222-4333-8444-555555555555";
const words = Array.from({ length: 60 }, (_, i) => "word" + i);
const text = words.join(" ");
const row = { id: "row-1", type: "narration", state: "active", text, version: 1,
  tokens: [...text.matchAll(/\S+/gu)].map((match, i) => ({ id: "t" + i, value: match[0],
    startOffset: match.index, endOffset: match.index + match[0].length })) };

type Undo = (() => void)[];
interface WriterState { save: string; message: string; revision: number; document: { activeDraft: { blocks: { text: string }[] } } }
declare global {
  interface Window {
    receipt: {
      createScriptWriter: (options: unknown) => { read(): WriterState; edit(id: string, before: string, after: string): Promise<unknown>; undo(): unknown };
      createNarrationRow: (document: Document, row: unknown, viewport: string, template: undefined, options: unknown) => HTMLElement;
      wordElement: (prose: HTMLElement, id: string, undo: Undo) => HTMLElement | null;
      writer: ReturnType<Window["receipt"]["createScriptWriter"]>;
      prose: HTMLElement;
      seen: Seen[];
      undo: Undo;
    };
  }
}
interface Command { document: Put["document"]; command: { startOffset: number; endOffset: number; insertedText: string } }
interface Put { expectedRevision: number; clientMutationId: string; document: { activeDraft: { blocks: { text: string }[] } } }
// Modules the rebuilt page shares with the classic page, at their host paths.
const sharedModule = (path: string) => /^\/[a-z0-9-]+\.js$/u.test(path) ? new URL("../browser" + path, import.meta.url)
  : path === "/contracts/browser/authoring-v2-json.js" ? new URL("../.." + path, import.meta.url) : null;
interface Seen { save: string; message: string; revision: number; text: string; at: number }

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch(); });
afterAll(async () => { await browser.close(); });

/** The page's own modules, and a host that stores each PUT once per mutation ID. */
async function open(answerPut: (n: number) => boolean) {
  const puts: Put[] = [], stored: Put[] = [];
  const server = createServer((req, res) => {
    void (async () => {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${req.url}`;
      if (req.method === "GET") {
        const shared = sharedModule(req.url ?? "");
        const source = shared && await readFile(shared).catch(() => null);
        if (source) { res.writeHead(200, { "Content-Type": "text/javascript" }); res.end(source); return; }
        const asset = await serveNextAsset(new Request(url));
        if (!asset) { res.writeHead(404).end(); return; }
        res.writeHead(asset.status, Object.fromEntries(asset.headers));
        res.end(Buffer.from(await asset.arrayBuffer()));
        return;
      }
      let raw = "";
      for await (const part of req) raw += String(part);
      const reply = (value: unknown) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); };
      if (req.method === "POST") {
        const { document, command } = JSON.parse(raw) as Command;
        const block = document.activeDraft.blocks[0]!;
        block.text = block.text.slice(0, command.startOffset) + command.insertedText + block.text.slice(command.endOffset);
        reply({ ok: true, document });
        return;
      }
      const body = JSON.parse(raw) as Put;
      puts.push(body);
      if (!stored.some(put => put.clientMutationId === body.clientMutationId)) stored.push(body);
      const revision = stored.length;
      // Let the page become busy first; the answer then arrives while it is.
      if (answerPut(puts.length)) setTimeout(() => reply({ revision, digest: "sha256:" + String(revision).repeat(64) }), 200);
    })();
  });
  await new Promise<void>(resolve => { server.listen(0, "127.0.0.1", resolve); });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/next/`);
  // A string, so Vitest leaves the page's own dynamic imports alone.
  await page.evaluate(`Promise.all([import("/next/z50-script-writer.js"), import("/next/narration-region.js")])
    .then(([a, b]) => { globalThis.receipt = { ...a, ...b, seen: [], undo: [] }; })`);
  return { page, puts, stored, async close() { await page.close(); server.closeAllConnections(); server.close(); } };
}

const startWriter = (page: Page, busyMs: number) => page.evaluate(({ projectId, row, busyMs }) => {
  const { createScriptWriter, seen } = window.receipt;
  let busy = busyMs;
  window.receipt.writer = createScriptWriter({ projectId, headers: {},
    head: { document: { projectId, activeDraft: { blocks: [row] } }, revision: 0, digest: "sha256:" + "0".repeat(64) },
    request: (url: string, init: RequestInit) => {
      const answer = fetch(url, init);
      // The page's own redraw, standing in for a long script on a slow machine.
      if (init.method === "PUT" && busy) {
        const until = performance.now() + busy;
        busy = 0;
        setTimeout(() => { while (performance.now() < until); });
      }
      return answer;
    },
    onChange: (state: WriterState) =>
      seen.push({ save: state.save, message: state.message, revision: state.revision,
        text: state.document.activeDraft.blocks[0]!.text, at: performance.now() }) });
}, { projectId, row, busyMs });
const edit = (page: Page, before: string, after: string) =>
  page.evaluate(({ before, after }) => window.receipt.writer.edit("row-1", before, after), { before, after });
const seen = (page: Page): Promise<Seen[]> => page.evaluate(() => window.receipt.seen);
const until = (page: Page, save: string, revision: number) => page.waitForFunction(({ save, revision }) => {
  const state = window.receipt.writer.read();
  return state.save === save && state.revision === revision;
}, { save, revision }, { timeout: 25_000 });

describe("#1876 a save the host answered in time", () => {
  it("is applied once, in order, when the page is busy past the 12 s deadline", async () => {
    const f = await open(() => true);
    try {
      await startWriter(f.page, 12_600);
      await edit(f.page, text, text + " one");
      await edit(f.page, text + " one", text + " one two");
      await until(f.page, "saved", 2);
      const states = await seen(f.page);
      expect(states.filter(state => state.save === "failed" || state.message)).toEqual([]);
      const revisions = states.map(state => state.revision);
      expect(revisions).toEqual([...revisions].sort((a, b) => a - b));
      expect(f.puts.map(put => [put.expectedRevision, put.document.activeDraft.blocks[0]!.text]))
        .toEqual([[0, text + " one"], [1, text + " one two"]]);
      // Undo is exact: the saved text before each edit, as one more write each.
      await f.page.evaluate(() => window.receipt.writer.undo());
      await until(f.page, "saved", 3);
      expect(f.stored.at(-1)!.document.activeDraft.blocks[0]!.text).toBe(text + " one");
      expect(f.puts).toHaveLength(3);
    } finally { await f.close(); }
  }, 40_000);

  it("still fails at 12 s, keeps the text and replays the same write when the host is silent", async () => {
    const f = await open(n => n > 1);
    try {
      await startWriter(f.page, 0);
      await edit(f.page, text, text + " kept");
      const from = (await seen(f.page)).at(-1)!.at;
      await until(f.page, "failed", 0);
      const failed = (await seen(f.page)).find(state => state.save === "failed")!;
      expect(failed.message).toBe("Couldn’t save the script. Your unsaved changes are still here.");
      expect(failed.text).toBe(text + " kept");
      expect(failed.at - from).toBeGreaterThan(11_500);
      expect(failed.at - from).toBeLessThan(12_500);
      await until(f.page, "saved", 1);
      expect(f.puts).toHaveLength(2);
      expect(f.puts[1]).toEqual(f.puts[0]);
      expect(f.stored).toHaveLength(1);
    } finally { await f.close(); }
  }, 40_000);
});

describe("#1876 splitting saved words for brackets", () => {
  const mount = (page: Page) => page.evaluate(row => {
    const prose = window.receipt.prose = window.receipt.createNarrationRow(document, row, "1280x800", undefined, { editable: true });
    document.body.replaceChildren(prose);
    getSelection()!.removeAllRanges();
  }, row);

  it("does not restyle the page once per word when nothing is selected", async () => {
    const f = await open(() => true);
    try {
      await mount(f.page);
      const cdp = await f.page.context().newCDPSession(f.page);
      await cdp.send("Performance.enable");
      const recalcs = async () => (await cdp.send("Performance.getMetrics")).metrics.find(m => m.name === "RecalcStyleCount")!.value;
      const before = await recalcs();
      await f.page.evaluate(tokens => {
        const { prose, wordElement, undo } = window.receipt;
        for (const token of tokens) if (!wordElement(prose, token.id, undo)) throw new Error("unsplit word");
      }, row.tokens);
      const split = await recalcs();
      await f.page.evaluate(() => { const { undo } = window.receipt; while (undo.length) undo.pop()!(); });
      const joined = await recalcs();
      // One for the pass and a few for painting it, never one for each of 60 words.
      expect(split - before).toBeLessThan(10);
      expect(joined - split).toBeLessThan(10);
      expect(await f.page.evaluate(() => window.receipt.prose.textContent)).toBe(text);
    } finally { await f.close(); }
  });

  it("keeps a caret placed after an unselected split in the same pass", async () => {
    const f = await open(() => true);
    try {
      await mount(f.page);
      const caret = await f.page.evaluate(() => {
        const { prose, wordElement, undo } = window.receipt;
        const at = () => {
          const range = document.createRange();
          range.setStart(prose, 0);
          range.setEnd(getSelection()!.anchorNode!, getSelection()!.anchorOffset);
          return range.toString().length;
        };
        wordElement(prose, "t3", undo);
        const last = document.createTreeWalker(prose, NodeFilter.SHOW_TEXT);
        let node: Node | null = null;
        while (last.nextNode()) node = last.currentNode;
        prose.focus();
        getSelection()!.collapse(node, 9);
        const placed = at();
        wordElement(prose, "t5", undo);
        const split = at();
        while (undo.length) undo.pop()!();
        return { placed, split, joined: at() };
      });
      expect(caret.split).toBe(caret.placed);
      expect(caret.joined).toBe(caret.placed);
    } finally { await f.close(); }
  });
});
