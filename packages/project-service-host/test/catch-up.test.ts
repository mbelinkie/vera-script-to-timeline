import { afterEach, beforeEach, expect, it, vi } from "vitest";
// @ts-expect-error The browser module is plain JavaScript.
import { createCatchUp as create, startCatchUp } from "../browser/next/catch-up.js";

// #793: the order things can happen in, which a real browser can't be made to repeat. The rest is in next-catch-up.browser.test.ts.
interface Projection { boundaryToken: string; viewToken: string; pendingCount: number; visibleReferences: { semanticId: string }[]; nextReferenceId: string | null }
interface CatchUp {
  state: { status: string; pendingCount: number | null; projection: Projection | null };
  subscribe(notify: (state: { pendingCount: number | null }) => void): () => void;
  look(): Promise<boolean>; setFilter(filter?: object): Promise<Projection | undefined>;
  acknowledge(boundary: string): Promise<Projection | undefined>; dispose(): void;
}
const actorId = "11111111-1111-4111-8111-111111111111", projectId = "22222222-2222-4222-8222-222222222222";
const createCatchUp = create as (options: object) => CatchUp;
type Answer = { status?: number; body?: object } | Error;
const view = (boundary: number, pendingCount: number, more: object = {}) => ({ body: { selfActorId: actorId, boundaryToken: "b" + boundary, viewToken: "v" + boundary,
  pendingCount, rangeCount: pendingCount, contributors: [], visibleReferences: [], removedSummaries: [], overwrittenSummaries: [], nextReferenceId: null, ...more } });

let page: EventTarget & { hidden: boolean; defaultView: EventTarget }, sent: { url: string; query: URLSearchParams; body?: { boundaryToken: string; clientMutationId: string } }[];
let answers: ((answer: Answer) => void)[], headers: object, made: CatchUp[];
function open() {
  const catchUp = createCatchUp({ projectId, actorId, headers: () => headers, document: page, lookAgainMs: 1_000,
    request: (url: string, options: { body?: string; signal: AbortSignal }) => new Promise<Response>((resolve, reject) => {
      const at = new URL(url, "http://host.test");
      sent.push({ url: at.pathname.split("/").slice(4).join("/"), query: at.searchParams, ...(options.body && { body: JSON.parse(options.body) as { boundaryToken: string; clientMutationId: string } }) });
      options.signal.addEventListener("abort", () => { reject(options.signal.reason as Error); });
      answers.push(answer => { if (answer instanceof Error) reject(answer); else resolve(Response.json(answer.body ?? {}, { status: answer.status ?? 200 })); });
    }) });
  made.push(catchUp);
  return catchUp;
}
const flush = () => vi.advanceTimersByTimeAsync(0);
const answer = async (value: Answer) => { answers.shift()!(value); await flush(); };
beforeEach(() => {
  vi.useFakeTimers();
  page = Object.assign(new EventTarget(), { hidden: false, defaultView: new EventTarget() });
  sent = []; answers = []; made = []; headers = { "X-VERA-CSRF": "one" };
});
afterEach(() => { made.forEach(item => { item.dispose(); }); vi.useRealTimers(); });

it("opens once, then only looks again, and rests while the page is hidden", async () => {
  const catchUp = open(), heard: unknown[] = [];
  catchUp.subscribe(state => heard.push(state.pendingCount));
  expect(catchUp.state).toMatchObject({ status: "opening", pendingCount: null });
  await answer(view(1, 2));
  await vi.advanceTimersByTimeAsync(1_000);
  await answer({ body: { selfActorId: actorId, boundaryToken: "b1", viewToken: "v1", unchanged: true } });
  await vi.advanceTimersByTimeAsync(1_000);
  await answer(view(2, 3));
  expect(sent.map(item => Object.fromEntries(item.query))).toEqual([{ visit: expect.any(String) as string },
    { viewToken: "v1", refresh: "true", range: "rev", limit: "500" }, { viewToken: "v1", refresh: "true", range: "rev", limit: "500" }]);
  // Nothing new is not announced, so nothing is redrawn for it.
  expect(heard).toEqual([2, 3]);
  page.hidden = true;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(sent).toHaveLength(3);
  page.hidden = false;
  page.dispatchEvent(new Event("visibilitychange"));
  expect(sent).toHaveLength(4);
});

it("does not let an answer from before the acknowledgment bring the old count back", async () => {
  const catchUp = open();
  await answer(view(1, 2));
  void catchUp.look();
  const saving = catchUp.acknowledge("b1");
  answers.pop()!({ body: { reviewed: {} } });
  await flush();
  // The look after the save is answered first, then the one from before it.
  answers.pop()!(view(2, 1));
  await flush();
  expect((await saving)?.pendingCount).toBe(1);
  await answer(view(1, 2));
  expect(catchUp.state).toMatchObject({ status: "ready", pendingCount: 1 });
});

it("looks again once when the interrupted read settles after reconnect", async () => {
  const catchUp = open();
  await answer(view(1, 2));
  void catchUp.look();
  page.defaultView.dispatchEvent(new Event("offline"));
  page.defaultView.dispatchEvent(new Event("online"));
  page.defaultView.dispatchEvent(new Event("online"));
  expect(sent).toHaveLength(2);
  await answer(new TypeError("interrupted"));
  expect(sent).toHaveLength(3);
  expect(Object.fromEntries(sent[2]!.query)).toMatchObject({ viewToken: "v1", refresh: "true" });
  await answer(view(2, 3));
  expect(catchUp.state).toMatchObject({ status: "ready", pendingCount: 3 });
  expect(sent).toHaveLength(3);
});

it("keeps the count when the save fails, and repeats the same request when tried again", async () => {
  const catchUp = open();
  await answer(view(1, 2));
  for (const failure of [new TypeError("offline"), { status: 503 }] as Answer[]) {
    const saving = expect(catchUp.acknowledge("b1")).rejects.toThrow();
    await answer(failure);
    await saving;
    expect(catchUp.state.pendingCount).toBe(2);
    if (answers.length) await answer(view(1, 2));
  }
  const saving = catchUp.acknowledge("b1");
  await answer({ body: {} });
  await answer(view(1, 0));
  await saving;
  const ids = sent.flatMap(item => item.body?.clientMutationId ?? []);
  expect(ids).toHaveLength(3);
  expect(new Set(ids).size).toBe(1);
  await expect(catchUp.acknowledge("b9")).rejects.toThrow("That view is over.");
  expect(sent.filter(item => item.body)).toHaveLength(3);
});

it("does not call a saved acknowledgment failed when what is left cannot be read", async () => {
  const catchUp = open();
  await answer(view(1, 2));
  const saving = catchUp.acknowledge("b1");
  await answer({ body: {} });
  await answer({ status: 503 });
  await expect(saving).resolves.toBeUndefined();
  expect(catchUp.state).toMatchObject({ status: "failed", pendingCount: null, projection: null });
});

it("stops when refused, until this person's access is renewed", async () => {
  const catchUp = open();
  await answer(view(1, 2));
  void catchUp.look();
  await answer({ status: 403 });
  expect(catchUp.state).toEqual({ status: "ended", pendingCount: null, projection: null });
  await expect(catchUp.setFilter()).rejects.toThrow("That view is over.");
  page.defaultView.dispatchEvent(new Event("offline"));
  await vi.advanceTimersByTimeAsync(3_000);
  expect([catchUp.state.status, sent.length]).toEqual(["ended", 2]);
  headers = { "X-VERA-CSRF": "two" };
  await vi.advanceTimersByTimeAsync(1_000);
  // Still the same opening of the page, so still the same visit.
  expect(sent.at(-1)!.query.toString()).toBe(sent[0]!.query.toString());
  await answer(view(3, 4));
  expect(catchUp.state).toMatchObject({ status: "ready", pendingCount: 4 });
});

it("opens another view when this one is no longer accepted, and never takes another person's", async () => {
  const catchUp = open();
  await answer(view(1, 2));
  void catchUp.look();
  await answer({ status: 400 });
  expect(sent.at(-1)!.query.toString()).toBe(sent[0]!.query.toString());
  await answer(view(2, 5));
  expect(catchUp.state.pendingCount).toBe(5);
  void catchUp.look();
  await answer(view(3, 9, { selfActorId: projectId }));
  expect(catchUp.state).toMatchObject({ status: "failed", pendingCount: 5 });
});

it("filters at the boundary on screen, gathers every page of that view, and leaves the count alone", async () => {
  const catchUp = open();
  await answer(view(1, 2));
  void catchUp.look();
  await answer(view(2, 3));
  const filter = catchUp.setFilter({ range: "d1", actorId: projectId, showRemoved: false, from: null, to: null, valid: true, active: true, boundaryToken: "b1" });
  await answer(view(1, 2, { viewToken: "v1b", visibleReferences: [{ semanticId: "x" }], nextReferenceId: "r1" }));
  await answer(view(1, 2, { viewToken: "v1b", visibleReferences: [{ semanticId: "y" }] }));
  expect((await filter)!.visibleReferences.map(item => item.semanticId)).toEqual(["x", "y"]);
  expect(sent.slice(2).map(item => Object.fromEntries(item.query))).toEqual([
    { viewToken: "v1", range: "d1", limit: "500", actorId: projectId, showRemoved: "false" },
    { viewToken: "v1b", range: "d1", limit: "500", actorId: projectId, showRemoved: "false", afterReferenceId: "r1" }]);
  expect(catchUp.state.pendingCount).toBe(3);
  // An unfinished custom range asks for nothing.
  await expect(catchUp.setFilter({ range: "custom", valid: false })).resolves.toBeUndefined();
  expect(sent).toHaveLength(4);
});

it("draws nothing from a filter that is answered after access has ended", async () => {
  const catchUp = open();
  await answer(view(1, 2));
  const filter = expect(catchUp.setFilter()).rejects.toMatchObject({ status: 403 });
  void catchUp.look();
  answers.pop()!({ status: 403 });
  await flush();
  await answer(view(1, 2));
  await filter;
  expect(catchUp.state).toEqual({ status: "ended", pendingCount: null, projection: null });
  await expect(catchUp.acknowledge("b1")).rejects.toThrow("That view is over.");
});

it("keeps the newer count when two acknowledgments overlap", async () => {
  const catchUp = open();
  await answer(view(1, 3));
  void catchUp.look();
  await answer(view(2, 5));
  const older = catchUp.acknowledge("b1");
  await answer({ body: {} });
  const newer = catchUp.acknowledge("b2");
  answers.pop()!({ body: {} });
  await flush();
  answers.pop()!(view(3, 1));
  await flush();
  await answer(view(2, 2));
  expect([(await older)?.pendingCount, (await newer)?.pendingCount, catchUp.state.pendingCount]).toEqual([1, 1, 1]);
});

it("gathers every page of a look, and rests longer after a slow one", async () => {
  const catchUp = open();
  await answer(view(1, 0));
  await vi.advanceTimersByTimeAsync(1_000);
  await answer(view(2, 2, { visibleReferences: [{ semanticId: "x" }], nextReferenceId: "r1" }));
  expect(Object.fromEntries(sent.at(-1)!.query)).toEqual({ viewToken: "v2", range: "rev", limit: "500", afterReferenceId: "r1" });
  await vi.advanceTimersByTimeAsync(500);
  await answer(view(2, 2, { visibleReferences: [{ semanticId: "y" }] }));
  expect(catchUp.state.projection!.visibleReferences.map(item => item.semanticId)).toEqual(["x", "y"]);
  await vi.advanceTimersByTimeAsync(9_000);
  expect(sent).toHaveLength(3);
  await vi.advanceTimersByTimeAsync(1_100);
  expect(sent).toHaveLength(4);
});

it("does not start for a host that has it off, or without a signed-in person", () => {
  const start = startCatchUp as (options: object) => unknown;
  for (const options of [{ enabled: undefined, access: { actorId } }, { enabled: true, access: null }]) {
    expect(start({ ...options, projectId, headers: () => headers, document: page })).toBeUndefined();
  }
});
