import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createYouTubeCommentsSettings } from "../browser/next/youtube-comments-settings.js";

// Light state/lifetime test; actual dialog, keyboard, focus and production
// integration are covered separately by next-youtube-comments.browser.test.ts.
class Element extends EventTarget {
  children: Element[] = [];
  checked = false;
  disabled = false;
  hidden = false;
  textContent = "";
  constructor(readonly tag: string, private readonly owner: FixtureDocument) { super(); }
  append(...children: Element[]) { this.children.push(...children); }
  setAttribute() { /* Not a browser/accessibility test. */ }
  focus() { this.owner.activeElement = this; }
  showModal() { this.focus(); }
  close() { /* Removal is explicit. */ }
  remove() { this.owner.body.children = this.owner.body.children.filter(child => child !== this); }
}
class FixtureDocument {
  body = new Element("body", this);
  activeElement = this.body;
  createElement(tag: string) { return new Element(tag, this); }
  find(tag: string) {
    const walk = (element: Element): Element | undefined => element.tag === tag ? element :
      element.children.map(walk).find(Boolean);
    const found = walk(this.body);
    if (!found) throw new Error("Missing " + tag);
    return found;
  }
}
const endpoint = "/api/session/youtube-comments";
const actorId = randomUUID();
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(settle => { resolve = settle; });
  return { promise, resolve };
}
function fixture() {
  const document = new FixtureDocument();
  const trigger = document.createElement("button");
  let current = true, sessionActor = actorId;
  const receipt = deferred<Response>();
  const request = vi.fn<typeof fetch>(async (path, options) => {
    if (path === "/api/session") return Response.json({
      authenticated: true, registered: true, youtubeComments: true, user: { id: sessionActor }, csrfToken: "synthetic",
    });
    expect(path).toBe(endpoint);
    expect(new Headers(options?.headers).get("X-VERA-CSRF")).toBe("synthetic");
    if (options?.method === "GET") return Response.json({ enabled: true });
    expect(options?.method).toBe("PATCH");
    expect(options?.body).toBe('{"enabled":false}');
    return receipt.promise;
  });
  const onConfirmed = vi.fn(), onDispose = vi.fn();
  const settings = createYouTubeCommentsSettings({
    document: document as unknown as Document,
    actorId, current: () => current, onConfirmed, onDispose, request,
  });
  return { document, trigger, request, settings, receipt, onConfirmed, onDispose,
    changeActor() { sessionActor = randomUUID(); }, end() { current = false; },
    open() { settings.open(() => trigger as unknown as HTMLElement); return document.find("input"); } };
}

it("reads on open only and applies a confirmed change, never an optimistic checkbox", async () => {
  const f = fixture();
  expect(f.request).not.toHaveBeenCalled();
  const toggle = f.open();
  expect(toggle.disabled).toBe(true);
  await vi.waitFor(() => expect(toggle.disabled).toBe(false));
  expect(toggle.checked).toBe(true);
  expect(f.onConfirmed.mock.calls).toEqual([[true]]);
  toggle.checked = false;
  toggle.dispatchEvent(new Event("change"));
  expect(toggle.checked).toBe(true);
  expect(toggle.disabled).toBe(true);
  await vi.waitFor(() => expect(f.request).toHaveBeenCalledTimes(4));
  expect(f.onConfirmed.mock.calls).toEqual([[true]]);
  f.receipt.resolve(Response.json({ enabled: false }));
  await vi.waitFor(() => expect(toggle.disabled).toBe(false));
  expect(toggle.checked).toBe(false);
  expect(f.onConfirmed.mock.calls).toEqual([[true], [false]]);
  f.settings.close();
  expect(f.document.body.children).toEqual([]);
  expect(f.document.activeElement).toBe(f.trigger);
});

it("refuses a changed Research identity before PATCH and refuses late callbacks after disposal", async () => {
  const f = fixture();
  const toggle = f.open();
  await vi.waitFor(() => expect(toggle.disabled).toBe(false));
  f.changeActor();
  toggle.checked = false;
  toggle.dispatchEvent(new Event("change"));
  await vi.waitFor(() => expect(f.request).toHaveBeenCalledTimes(3));
  await vi.waitFor(() => expect(f.document.find("dialog").children[3]?.textContent).toContain("Couldn’t confirm"));
  expect(toggle.disabled).toBe(true);
  expect(f.request.mock.calls.filter(([, options]) => options?.method === "PATCH")).toEqual([]);
  expect(f.onConfirmed.mock.calls).toEqual([[true]]);
  f.settings.dispose();
  expect(f.onDispose).toHaveBeenCalledTimes(1);
  expect(f.settings.available()).toBe(false);
  expect(f.document.body.children).toEqual([]);

  const g = fixture();
  const next = g.open();
  await vi.waitFor(() => expect(next.disabled).toBe(false));
  next.checked = false;
  next.dispatchEvent(new Event("change"));
  await vi.waitFor(() => expect(g.request).toHaveBeenCalledTimes(4));
  g.end();
  g.settings.dispose();
  g.receipt.resolve(Response.json({ enabled: false }));
  // Drain the pending response; no confirmation from a retired account.
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(g.onConfirmed.mock.calls).toEqual([[true]]);
  expect(g.document.body.children).toEqual([]);
});
