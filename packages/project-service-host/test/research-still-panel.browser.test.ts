import { readFile } from "node:fs/promises";

import { chromium } from "playwright";
import { expect, it } from "vitest";

const PANEL_HTML = `
  <section id="panel" hidden>
    <button data-research-still-close>Close</button>
    <select data-research-still-project></select>
    <div data-research-still-status></div>
    <div data-research-still-results></div>
    <button data-research-still-load-more>Load more</button>
  </section>`;

type StillFixture = { itemId: string; itemVersion: number; title: string };
type FixtureThumbnail = { mimeType: string; bytes: Uint8Array };
type MountPanel = (ports: {
  root: HTMLElement;
  catalog: (projectId?: string, offset?: number) => Promise<unknown>;
  thumbnail: (projectId: string, itemId: string) => Promise<FixtureThumbnail>;
  insert: () => Promise<boolean>;
}) => { open: () => Promise<void>; close: () => void; update: () => void };

declare global {
  interface Window { mountStillPanel?: MountPanel }
}

async function exercisePanel() {
  const root = document.querySelector<HTMLElement>("#panel")!;
  const projects = root.querySelector<HTMLSelectElement>("[data-research-still-project]")!;
  const more = root.querySelector<HTMLButtonElement>("[data-research-still-load-more]")!;
  const mount = window.mountStillPanel;
  if (!mount) throw new Error("Still panel fixture is not mounted");
  const a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const first: StillFixture = { itemId: "11111111-1111-4111-8111-111111111111", itemVersion: 1, title: "First" };
  const second: StillFixture = { itemId: "22222222-2222-4222-8222-222222222222", itemVersion: 1, title: "Second" };
  const data = { mimeType: "image/png", bytes: new Uint8Array([0]) };
  const pending: { projectId: string; release: () => void }[] = [];
  const requests: { projectId: string; itemId: string }[] = [];
  const liveUrls = new Set<string>();
  let created = 0;
  let deferAppend = false;
  let releasePage: () => void = () => { throw new Error("No pending catalog page"); };
  const create = URL.createObjectURL.bind(URL);
  const revoke = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (blob) => {
    const url = create(blob);
    liveUrls.add(url);
    created += 1;
    return url;
  };
  URL.revokeObjectURL = (url) => {
    liveUrls.delete(url);
    revoke(url);
  };
  const panel = mount({
    root,
    catalog: async (projectId, offset) => {
      if (!projectId) return { projects: [{ id: a, name: "A" }, { id: b, name: "B" }] };
      if (projectId === a && offset === 1) {
        if (deferAppend) await new Promise<void>((resolve) => { releasePage = resolve; });
        return { stills: [second], nextOffset: null };
      }
      return projectId === a ? { stills: [first], nextOffset: 1 } : { stills: [first, second], nextOffset: null };
    },
    thumbnail: (projectId, itemId) => {
      requests.push({ projectId, itemId });
      if (itemId === second.itemId) return Promise.resolve(data);
      return new Promise((resolve) => pending.push({ projectId, release: () => resolve(data) }));
    },
    insert: () => Promise.resolve(false),
  });
  // Drain the resolved catalog/thumbnail promise chains before inspecting DOM.
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const select = async (projectId: string) => {
    projects.value = projectId;
    projects.dispatchEvent(new Event("change"));
    await settle();
  };
  const release = async (projectId: string, index: number) => {
    pending.filter((request) => request.projectId === projectId)[index]!.release();
    await settle();
  };
  const cards = () => Array.from(root.querySelectorAll(".research-still-item__thumbnail"),
    (target) => target.firstElementChild?.tagName);
  const count = (projectId: string, itemId: string) => requests.filter((request) =>
    request.projectId === projectId && request.itemId === itemId).length;

  await panel.open();
  await select(a);
  const beforeAppend = cards();
  more.click();
  await settle();
  const whilePending = cards();
  await release(a, 0);
  const afterAppend = cards();
  const firstPageRequests = count(a, first.itemId);
  const secondPageRequests = count(a, second.itemId);

  // Reuse the exact still identity across projects. A stale completion must
  // neither create a URL nor remove the newer project's in-flight marker.
  await select(b);
  await select(a);
  const beforeStale = created;
  await release(b, 0);
  panel.update();
  const afterStale = cards();
  const staleCreated = created - beforeStale;
  const requestsAfterSwitch = count(a, first.itemId);
  // Also complete the thumbnail while the next catalog page is still pending.
  // It must be cached without prematurely rendering or enabling Load more.
  deferAppend = true;
  more.click();
  await settle();
  await release(a, 1);
  const duringCatalog = { disabled: more.disabled, cards: cards() };
  releasePage();
  await settle();
  const afterSwitch = cards();

  // Closing must revoke existing URLs and reject late thumbnail responses.
  await select(b);
  const beforeClose = created;
  const liveBeforeClose = liveUrls.size;
  panel.close();
  await release(b, 1);
  return {
    beforeAppend, whilePending, afterAppend, firstPageRequests, secondPageRequests,
    afterStale, staleCreated, requestsAfterSwitch, duringCatalog, afterSwitch, liveBeforeClose,
    closed: { hidden: root.hidden, cards: cards(), liveUrls: liveUrls.size, created: created - beforeClose },
  };
}

it("#978 keeps pending still thumbnails through Load more and discards stale project/close responses", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(PANEL_HTML);
    const source = await readFile(new URL("../browser/research-still-panel.js", import.meta.url), "utf8");
    await page.addScriptTag({ type: "module", content: source + "\nwindow.mountStillPanel = mountResearchStillPanel;" });
    await page.waitForFunction("typeof window.mountStillPanel === 'function'");
    const result = await page.evaluate(exercisePanel);
    expect(result).toEqual({
      beforeAppend: ["SPAN"],
      whilePending: ["SPAN", "IMG"],
      afterAppend: ["IMG", "IMG"],
      firstPageRequests: 1,
      secondPageRequests: 1,
      afterStale: ["SPAN"],
      staleCreated: 0,
      requestsAfterSwitch: 2,
      duringCatalog: { disabled: true, cards: [] },
      afterSwitch: ["IMG", "IMG"],
      liveBeforeClose: 1,
      closed: { hidden: true, cards: [], liveUrls: 0, created: 0 },
    });
  } finally {
    await browser.close();
  }
}, 30_000);
