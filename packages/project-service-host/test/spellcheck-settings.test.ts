import { describe, expect, it, vi } from "vitest";
import { confirmedRemoval, createSpellcheckSettings, dictionaryPath, dictionaryWords } from "../browser/next/spellcheck-settings-model.js";
import { createProjectSettings } from "../browser/next/project-settings.js";

const projectId = "11111111-1111-4111-8111-111111111111";
const receipt = (words: string[], id = projectId) => ({ schemaVersion: "authoring-project-dictionary/v1", projectId: id, words });
const removed = (word = "José", changed = true) => ({ projectId, word, changed });
const deferred = () => {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
};
function setup(role = "producer") {
  const request = vi.fn<typeof fetch>(), changed = vi.fn();
  const options = { projectId, role, headers: { "X-VERA-CSRF": "old", "X-VERA-Local": "local" }, request };
  const model = createSpellcheckSettings(options, changed);
  return { model, request, changed, options };
}

describe("dictionary receipts", () => {
  it("sorts original words and compares canonical spelling", () => {
    expect(dictionaryWords(receipt(["Zorvellan", "José", "Alba", "JOSE\u0301"]), projectId)).toEqual(["Alba", "José", "Zorvellan"]);
    expect(dictionaryPath(projectId, "José")).toBe("/authoring/projects/" + projectId + "/dictionary/words/Jos%C3%A9");
    expect(confirmedRemoval(removed("José", false), projectId, "JOSE\u0301")).toBe(true);
  });
  it("rejects wrong project, schema, invalid words and oversized lists", () => {
    for (const invalid of [receipt(["Alba"], "other"), receipt(["bad word"]), receipt(Array<string>(5001).fill("Alba")),
      { ...receipt([]), schemaVersion: "other" }, { ...receipt([]), words: null }]) {
      expect(() => dictionaryWords(invalid, projectId)).toThrow();
    }
    for (const invalid of [{ ...removed(), projectId: "other" }, removed("Other"), { projectId, word: "José" }, removed("bad word")]) {
      expect(confirmedRemoval(invalid, projectId, "José")).toBe(false);
    }
    expect(() => dictionaryPath(projectId, "bad/word")).toThrow();
  });
});

describe("settings dictionary", () => {
  it.each(["editor", "viewer", "researcher", "unknown"])("allows a %s to read but never remove", async role => {
    const { model, request, changed } = setup(role);
    request.mockResolvedValueOnce(Response.json(receipt(["José"])));
    await model.open();
    expect(model.state()).toMatchObject({ phase: "ready", words: ["José"], writable: false });
    expect(await model.remove("José")).toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
    expect(changed).not.toHaveBeenCalled();
    model.dispose();
  });
  it("uses the existing routes and headers and only announces confirmed idempotent removal", async () => {
    const { model, request, changed, options } = setup();
    request.mockResolvedValueOnce(Response.json(receipt(["José", "Alba"])));
    await model.open();
    expect(request.mock.calls[0]).toEqual([dictionaryPath(projectId), expect.objectContaining({
      method: "GET", headers: options.headers, credentials: "same-origin", cache: "no-store", redirect: "error",
    })]);
    const response = deferred();
    request.mockReturnValueOnce(response.promise);
    const removal = model.remove("JOSE\u0301");
    expect(model.state()).toMatchObject({ phase: "saving", words: ["Alba", "José"], removing: "José" });
    expect(await model.remove("Alba")).toBe(false);
    expect(changed).not.toHaveBeenCalled();
    expect(request.mock.calls[1]).toEqual([dictionaryPath(projectId, "José"), expect.objectContaining({ method: "DELETE", headers: options.headers })]);
    request.mockResolvedValueOnce(Response.json(receipt(["Alba"])));
    response.resolve(Response.json(removed("José", false)));
    expect(await removal).toBe(true);
    expect(model.state()).toMatchObject({ phase: "ready", words: ["Alba"], removing: null });
    expect(changed.mock.calls).toEqual([[projectId]]);
    model.dispose();
  });
  it("reads the current list when a delayed removal receipt arrives", async () => {
    const { model, request, changed } = setup();
    let words = ["José"];
    const response = deferred();
    request.mockImplementation(async (_path, init) => {
      if (init?.method === "DELETE") {
        words = [];
        return response.promise;
      }
      return Response.json(receipt(words));
    });
    await model.open();
    const removal = model.remove("José");
    expect(words).toEqual([]);
    words.push("José", "Alba");
    response.resolve(Response.json(removed()));
    expect(await removal).toBe(true);
    expect(model.state()).toMatchObject({ phase: "ready", words: ["Alba", "José"], removing: null });
    expect(changed.mock.calls).toEqual([[projectId]]);
    model.dispose();
  });
  it("keeps failed and malformed removals visible with no notification", async () => {
    const { model, request, changed } = setup();
    request.mockResolvedValueOnce(Response.json(receipt(["José"])));
    await model.open();
    for (const response of [new Response(null, { status: 403 }), Response.json({ ...removed(), projectId: "other" }),
      Response.json({ projectId, word: "José" }), Response.json(removed("Alba"))]) {
      request.mockResolvedValueOnce(response);
      expect(await model.remove("José")).toBe(false);
      const state = model.state();
      expect(state).toMatchObject({ phase: "ready", words: ["José"], removing: null });
      expect(state.message).toMatch(/confirm/);
    }
    expect(changed).not.toHaveBeenCalled();
    model.dispose();
  });
  it("reports failed read instead of an empty dictionary", async () => {
    const { model, request } = setup();
    request.mockResolvedValueOnce(Response.json(receipt(["José"], "other")));
    await model.open();
    const state = model.state();
    expect(state.phase).toBe("unavailable");
    expect(state.message).toBe("Could not load the project dictionary.");
    model.dispose();
  });
  it("discards an old read across close/reopen and renewed access", async () => {
    const { model, request } = setup();
    const old = deferred(), oldAccess = deferred();
    request.mockReturnValueOnce(old.promise).mockReturnValueOnce(oldAccess.promise);
    const first = model.open();
    model.close();
    const second = model.open();
    request.mockResolvedValueOnce(Response.json(receipt(["Alba"])));
    await model.setAccess({ role: "editor", headers: { "X-VERA-CSRF": "new" } });
    oldAccess.resolve(Response.json(receipt(["Old"])));
    old.resolve(Response.json(receipt(["Older"])));
    await Promise.all([first, second]);
    expect(model.state()).toMatchObject({ phase: "ready", words: ["Alba"], writable: false });
    expect(request.mock.calls[2]![1]!.headers).toEqual({ "X-VERA-CSRF": "new" });
    model.dispose();
  });
  it("reconciles a confirmed removal after live demotion using fresh headers", async () => {
    const { model, request, changed } = setup();
    request.mockResolvedValueOnce(Response.json(receipt(["José", "Alba"])));
    await model.open();
    const response = deferred();
    request.mockReturnValueOnce(response.promise);
    const removal = model.remove("José");
    await model.setAccess({ role: "editor", headers: { "X-VERA-CSRF": "new" } });
    expect(model.state().writable).toBe(false);
    expect(await model.remove("Alba")).toBe(false);
    request.mockResolvedValueOnce(Response.json(receipt(["Alba"])));
    response.resolve(Response.json(removed()));
    expect(await removal).toBe(true);
    expect(model.state()).toMatchObject({ phase: "ready", words: ["Alba"], writable: false });
    expect(changed.mock.calls).toEqual([[projectId]]);
    expect(request.mock.calls[2]![1]!.headers).toEqual({ "X-VERA-CSRF": "new" });
    model.dispose();
  });
  it("notifies after closing the card, but never after page disposal", async () => {
    const { model, request, changed } = setup();
    request.mockResolvedValueOnce(Response.json(receipt(["José"])));
    await model.open();
    const response = deferred();
    request.mockReturnValueOnce(response.promise);
    const removal = model.remove("José");
    model.close();
    response.resolve(Response.json(removed()));
    expect(await removal).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(model.state()).toMatchObject({ open: false, words: [] });
    request.mockResolvedValueOnce(Response.json(receipt(["Alba"])));
    await model.open();
    const later = deferred();
    request.mockReturnValueOnce(later.promise);
    const second = model.remove("Alba");
    const listener = vi.fn(), release = model.subscribe(listener);
    release();
    model.dispose();
    expect(request.mock.calls.at(-1)![1]!.signal!.aborted).toBe(true);
    later.resolve(Response.json(removed("Alba")));
    expect(await second).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledTimes(1);
  });
  it("is integrated with the settings access and page callback", async () => {
    const { request, changed, options } = setup();
    const settings = createProjectSettings({ ...options, onDictionaryChanged: changed });
    request.mockResolvedValueOnce(Response.json(receipt(["José"])));
    await settings.dictionary.open();
    request.mockResolvedValueOnce(Response.json(removed())).mockResolvedValueOnce(Response.json(receipt([])));
    expect(await settings.dictionary.remove("José")).toBe(true);
    expect(changed.mock.calls).toEqual([[projectId]]);
    request.mockResolvedValueOnce(Response.json(receipt([])));
    settings.setAccess({ role: "viewer", headers: { "X-VERA-CSRF": "new" } });
    expect(settings.dictionary.state().writable).toBe(false);
    settings.dispose();
  });
  it("keeps the dictionary readable and blocks removal when Producer access is archived", async () => {
    const { request, changed, options } = setup();
    const settings = createProjectSettings({ ...options, archived: true, onDictionaryChanged: changed });
    request.mockImplementation(() => Promise.resolve(Response.json(receipt(["José"]))));
    try {
      await settings.dictionary.open();
      expect(settings.dictionary.state()).toMatchObject({ phase: "ready", words: ["José"], writable: false });
      expect(await settings.dictionary.remove("José")).toBe(false);
      settings.setAccess({ role: options.role, headers: options.headers, archived: false });
      await vi.waitFor(() => expect(settings.dictionary.state()).toMatchObject({ phase: "ready", writable: true }));
      settings.setAccess({ role: options.role, headers: options.headers, archived: true });
      await vi.waitFor(() => expect(settings.dictionary.state()).toMatchObject({ phase: "ready", words: ["José"], writable: false }));
      expect(await settings.dictionary.remove("José")).toBe(false);
      expect(request.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "GET", "GET"]);
      expect(changed).not.toHaveBeenCalled();
    } finally {
      settings.dispose();
    }
  });
});
