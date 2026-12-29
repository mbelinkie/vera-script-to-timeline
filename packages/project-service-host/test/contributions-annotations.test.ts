import { readFile } from "node:fs/promises";

import { chromium, type Page } from "playwright";
import { describe, expect, it, vi } from "vitest";

import type {
  ContributionLocation, ContributionRecord, ContributionText,
} from "../../project-collaboration/src/contribution-evidence.js";
import {
  projectContributions, type ContributionProjection, type CurrentContributionTarget,
} from "../../project-collaboration/src/contribution-projection.js";

vi.setConfig({ testTimeout: 90_000 });

const loc = (collection = "row", surface: ContributionLocation["surface"] = "script",
  parentId: string | null = null, index = 0): ContributionLocation =>
  ({ surface, collection, parentId, sectionId: null, index });
function words(...items: [string, string][]): ContributionText {
  let value = "";
  const tokens = items.map(([id, word]) => {
    if (value) value += " ";
    const startOffset = value.length;
    value += word;
    return { id, startOffset, endOffset: value.length };
  });
  return { value, tokens };
}
type Entity = Extract<ContributionRecord["evidence"], { kind: "entity" }>;
function event(position: number, actorId: string, semanticId: string, changeKind: ContributionRecord["changeKind"],
  evidence: Partial<Entity>, ordinal = 0): ContributionRecord {
  return { sourceCursor: { stream: "live", position, ordinal }, actorId, semanticId, changeKind,
    occurredAt: "2026-11-29T12:00:00.000Z", origin: "user", targetKind: "script",
    evidence: { kind: "entity", fields: [], before: loc(), after: loc(), beforeContentId: null,
      afterContentId: null, beforeText: null, afterText: null, ...evidence } };
}
const target = (semanticId: string, location: ContributionLocation, extra: Partial<CurrentContributionTarget> = {}):
  CurrentContributionTarget => ({ semanticId, collection: location.collection, location, state: "present", ...extra });

function fixtureProjection(showRemoved = true): ContributionProjection {
  const initial = words(["a", "Hello"], ["gone", "old"], ["b", "world"]);
  const dana = words(["a", "Hello"], ["gone", "old"], ["d", "wet"], ["b", "world"]);
  const jonah = words(["a", "Hello"], ["gone", "old"], ["d", "wet"], ["b", "world"], ["j", "today"]);
  const final = words(["a", "Hello"], ["d", "wet"], ["b", "world"], ["j", "today"]);
  const card = loc("visual", "script", "mix");
  const added = words(["x", "New"], ["y", "row"]);
  const records = [
    event(1, "Dana", "added", "added", { before: null, afterText: added }),
    event(1, "Dana", "added-card", "added", { before: null, after: loc("visual", "script", "added") }, 1),
    event(2, "Dana", "mix", "modified", { fields: ["text"], beforeText: initial, afterText: dana }),
    event(3, "Jonah", "mix", "modified", { fields: ["text"], beforeText: dana, afterText: jonah }),
    event(4, "Dana", "card", "modified", { before: card, after: card, fields: ["payload.framing"] }),
    event(5, "Jonah", "mix", "modified", { fields: ["text"], beforeText: jonah, afterText: final }),
    event(6, "Dana", "moved", "moved", { before: loc("row", "script", null, 4), after: loc("row", "stash") }),
    event(7, "Jonah", "card", "modified", { before: card, after: card, fields: ["payload.trim"] }),
    event(8, "me", "card", "modified", { before: card, after: card, fields: ["payload.trim"] }),
    event(9, "Dana", "deleted", "removed", { before: loc("row", "script", null, 5), after: null,
      beforeText: words(["z", "<removed>"]) }),
    { ...event(10, "Dana", "untrusted", "added", { before: null }), origin: "unknown" as const },
    { sourceCursor: { stream: "comment" as const, position: 1, ordinal: 0 }, actorId: "Jonah",
      semanticId: "thread", occurredAt: "2026-11-29T12:01:00.000Z", origin: "user" as const,
      targetKind: "comment" as const, changeKind: "reply" as const,
      evidence: { kind: "comment" as const, documentRevision: 2,
        message: { id: "message", body: "Reply", mentionActorIds: [] } } },
  ];
  return projectContributions({ pages: [{ records, boundaryToken: "frozen",
    cutoff: { liveSequence: 20, documentRevision: 20, commentRevision: 20 },
    coverage: "complete", gaps: [], nextPageToken: null }],
    current: [target("added", loc(), { text: added }), target("added-card", loc("visual", "script", "added")),
      target("mix", loc(), { text: final }), target("card", card), target("moved", loc("row", "stash")),
      target("deleted", loc(), { state: "absent", location: null }), target("thread", loc("comment"))],
    selfActorId: "me", reviewed: { liveSequence: 0, documentRevision: 0, commentRevision: 0 },
    window: { includeSelf: false }, showRemoved, displayNames: { Dana: "Dana Cooper", Jonah: "Jonah Reyes" } });
}

function mixedAddedRowProjection(mode: "replacement" | "insertion" | "all replaced") {
  const before = mode === "replacement" ? words(["a", "Alpha"], ["old", "old"], ["b", "omega"]) :
    mode === "insertion" ? words(["a", "Alpha"], ["b", "omega"]) : words(["old", "old"]);
  const after = mode === "all replaced" ? words(["j", "new"]) : words(["a", "Alpha"], ["j", "new"], ["b", "omega"]);
  const records = [event(1, "Dana", "added", "added", { before: null, afterText: before }),
    event(2, "Jonah", "added", "modified", { fields: ["text"], beforeText: before, afterText: after })];
  const projection = projectContributions({ pages: [{ records, boundaryToken: "frozen",
    cutoff: { liveSequence: 20, documentRevision: 20, commentRevision: 20 },
    coverage: "complete", gaps: [], nextPageToken: null }],
    current: [target("added", loc(), { text: after })], selfActorId: "me",
    reviewed: { liveSequence: 0, documentRevision: 0, commentRevision: 0 },
    window: { includeSelf: false }, actorId: "Dana", showRemoved: true });
  return { projection, addedText: after.value };
}

interface Fixture {
  calls: [string, string][];
  api: { update(context: object): void; refresh(): void; destroy(): void };
  original: string;
  selection: string;
}
const state = (page: Page) => page.evaluate(() => (window as unknown as { fixture: Fixture }).fixture.calls);
const trailStatus = (page: Page) => page.locator(".contribution-trail-status");
async function withFixture(width: number, height: number, exercise: (page: Page) => Promise<void>,
  projection = fixtureProjection(), addedText = "New row") {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("http://annotations.test/**", async route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith(".js") || path.endsWith(".css")) {
        await route.fulfill({ contentType: path.endsWith(".js") ? "text/javascript" : "text/css",
          body: await readFile(new URL("../browser/next" + path, import.meta.url), "utf8") });
      } else {
        await route.fulfill({ contentType: "text/html", body: `<!doctype html>
          <link rel="stylesheet" href="/contributions-annotations.css">
          <style>
          body{margin:12px} #script{height:240px;overflow:auto;border:1px solid;max-width:650px}
          .row{padding:12px} #annotations{max-width:650px} [hidden]{display:none}
          </style>
          <main id="script"><div class="row" id="added"><span contenteditable="true">${addedText}</span>
          <button id="added-card">On Camera</button></div>
          <div class="row" id="mix"><strong contenteditable="true" id="text">Hello wet world today</strong>
          <button id="card">Footage <span id="framing">Tight</span> <span id="trim">2s</span> ✓</button></div>
          <div style="height:600px"></div></main>
          <aside id="stash" hidden><div id="moved">Moved row</div></aside>
          <aside id="comments" hidden><article id="thread">Thread<div id="message">Reply</div></article></aside>
          <section id="annotations"></section>
          <script type="module">
          import {mountContributionAnnotations} from '/contributions-annotations.js';
          const text = document.querySelector('#text');
          const selection = getSelection(); const initialRange = document.createRange();
          initialRange.setStart(text.firstChild,0); initialRange.setEnd(text.firstChild,5);
          selection.removeAllRanges(); selection.addRange(initialRange);
          const state = window.fixture = {calls:[],original:document.querySelector('#script').innerHTML,selection:selection.toString()};
          state.api = mountContributionAnnotations({root:document.querySelector('#annotations'),
            projection:${JSON.stringify(projection)},
            locateTarget(kind,id,part) {
              if(part.interval) {
                const range = document.createRange();
                const narration = document.getElementById(id)?.querySelector('[contenteditable=true]');
                if (!narration?.firstChild) return null;
                range.setStart(narration.firstChild,part.interval.startOffset);
                range.setEnd(narration.firstChild,part.interval.endOffset);
                return range;
              }
              if(part.part === 'field:payload.framing') return document.querySelector('#framing');
              if(part.part.startsWith('field:')) return null;
              return document.getElementById(id);
            },
            revealTarget(kind,id) {
              state.calls.push([kind,id]);
              if(kind==='stash') document.querySelector('#stash').hidden=false;
              if(kind==='comment') document.querySelector('#comments').hidden=false;
              document.getElementById(id)?.scrollIntoView({block:'nearest'});
            }
          });
          </script>` });
      }
    });
    await page.goto("http://annotations.test/");
    await trailStatus(page).waitFor();
    await exercise(page);
    expect(errors).toEqual([]);
  } finally { await browser.close(); }
}

describe("contribution annotations from the trusted projection", () => {
  for (const mode of ["replacement", "insertion", "all replaced"] as const) {
    it(`outlines Dana's added row without tinting Jonah's words after ${mode}`, async () => {
      const { projection, addedText } = mixedAddedRowProjection(mode);
      await withFixture(1280, 800, async page => {
        expect(await trailStatus(page).textContent()).toBe("1 of 1");
        await expect.poll(() => page.evaluate(() => {
          const registry = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights;
          const marks = [...document.querySelectorAll<HTMLElement>(".contribution-mark")];
          return { parts: marks.map(mark => mark.dataset.part),
            whole: marks.filter(mark => mark.classList.contains("contribution-whole")).length,
            words: [...(registry.get("vera-contribution") ?? [])].map(range => range.toString()) };
        })).toEqual({ parts: ["entity"], whole: 0, words: mode === "all replaced" ? [] : ["Alpha", "omega"] });
      }, projection, addedText);
    });
  }

  for (const [width, height] of [[1280, 800], [1024, 768]] as const) {
    it(`keeps evidence inert and traverses exact changed targets at ${width}x${height}`, async () => {
      await withFixture(width, height, async page => {
        expect(await trailStatus(page).textContent()).toBe("1 of 9");
        expect(await page.locator(".contribution-trail-description").textContent()).toContain("Dana Cooper");
        await expect.poll(() => page.evaluate(() => {
          const registry = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights;
          return [...(registry.get("vera-contribution") ?? [])].map(range => range.toString());
        })).toEqual(["wet", "today"]);
        expect(await page.locator(".contribution-mark.contribution-whole[data-part='entity']").count()).toBe(2);
        expect(await page.locator(".contribution-mark[data-part='field:payload.framing']").count()).toBe(1);
        expect(await page.locator(".contribution-mark[data-part='field:payload.trim']").count()).toBe(0);
        expect(await page.locator(".contribution-removed del").allTextContents()).toEqual(["old", "<removed>"]);
        expect(await page.locator(".contribution-overwritten").textContent()).toContain("Jonah Reyes");
        expect(await page.locator(".contribution-move-origin").textContent()).toContain("Former position in Script");
        expect(await page.locator("#annotations [contenteditable=true]").count()).toBe(0);
        expect(await page.evaluate(() => {
          const f = (window as unknown as { fixture: Fixture }).fixture;
          return { same: document.querySelector("#script")?.innerHTML === f.original, selection: getSelection()?.toString() };
        })).toEqual({ same: true, selection: "Hello" });

        const next = page.getByRole("button", { name: "Next change" });
        const prev = page.getByRole("button", { name: "Previous change" });
        await next.focus();
        await page.keyboard.press("Enter");
        expect(await trailStatus(page).textContent()).toBe("2 of 9");
        expect(await state(page)).toEqual([["script", "mix"]]);
        expect(await next.evaluate(el => el === document.activeElement)).toBe(true);
        await next.click(); // Jonah's word
        await next.click(); // property, not whole narration
        await next.click(); // removed word: comparison only
        await next.click(); // moved to Stash
        await next.click(); // overwritten summary: comparison only
        await next.click(); // deleted row: comparison only
        await next.click(); // comment message
        expect(await state(page)).toEqual([["script", "mix"], ["script", "mix"], ["script", "card"],
          ["stash", "moved"], ["comment", "message"]]);
        await next.click(); // wrap to whole added row
        expect(await trailStatus(page).textContent()).toBe("1 of 9");
        expect((await state(page)).at(-1)).toEqual(["script", "added"]);
        await prev.click();
        expect((await state(page)).at(-1)).toEqual(["comment", "message"]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(await page.evaluate(() => {
          const f = (window as unknown as { fixture: Fixture }).fixture;
          return document.querySelector("#script")?.innerHTML === f.original;
        })).toBe(true);
      });
    });
  }

  it("provides reachable offscreen controls, pauses for Sorting and removes highlights on destroy", async () => {
    await withFixture(1024, 768, async page => {
      const other = page.getByRole("button", { name: /offscreen/ });
      await other.waitFor();
      await other.focus();
      await page.keyboard.press("Enter");
      expect((await state(page)).at(-1)).toEqual(["stash", "moved"]);
      await page.evaluate(() => {
        const script = document.querySelector<HTMLElement>("#script")!;
        script.style.height = Math.ceil(document.querySelector("#added")!.getBoundingClientRect().bottom -
          script.getBoundingClientRect().top) + "px";
        script.scrollTop = 0;
        (window as unknown as { fixture: Fixture }).fixture.api.refresh();
      });
      const below = page.getByRole("button", { name: /changes? below/ });
      await below.waitFor();
      await below.click();
      expect((await state(page)).at(-1)).toEqual(["script", "mix"]);
      await page.evaluate(() => { document.querySelector("#script")!.scrollTop = 650; });
      const above = page.getByRole("button", { name: /changes? above/ });
      await above.waitFor();
      await above.click();
      expect((await state(page)).at(-1)).toEqual(["script", "added"]);
      await page.evaluate(() => (window as unknown as { fixture: Fixture }).fixture.api.update({ sorting: true }));
      expect(await page.getByRole("status").textContent()).toContain("Contributions paused");
      expect(await page.locator(".contribution-mark").count()).toBe(0);
      expect(await page.getByRole("button", { name: "Next change" }).isVisible()).toBe(false);
      await page.evaluate(projection => (window as unknown as { fixture: Fixture }).fixture.api.update({
        sorting: false, projection,
      }), fixtureProjection(false));
      expect(await page.locator(".contribution-removed").count()).toBe(0);
      expect(await page.locator(".contribution-overwritten").count()).toBe(1);
      await page.evaluate(() => (window as unknown as { fixture: Fixture }).fixture.api.destroy());
      expect(await page.locator(".contribution-annotations").count()).toBe(0);
      expect(await page.evaluate(() => (CSS as unknown as { highlights: Map<string, unknown> }).highlights.has("vera-contribution"))).toBe(false);
    });
  });
});
