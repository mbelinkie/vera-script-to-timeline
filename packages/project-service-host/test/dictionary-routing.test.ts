import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createAuthoringHandler } from "../src/authoring.js";
import { createProjectApiWiring } from "../src/serve.js";

it("forwards only exact dictionary methods and paths through local browser enrollment", async () => {
  const origin = "http://127.0.0.1:38429";
  const authorization = "Bearer synthetic-dictionary";
  const projects = vi.fn<(request: Request) => Promise<Response>>(() => Promise.resolve(Response.json({ accepted: true })));
  const host = createAuthoringHandler(origin, authorization, projects);
  const headers = { Origin: origin, "Sec-Fetch-Site": "same-origin", "X-VERA-Authoring": "1",
    "Content-Type": "application/json" };
  const enrolled = await host.handle(new Request(origin + "/authoring/session", {
    method: "POST", headers: { ...headers, "X-VERA-Launch": host.launchCode }, body: "{}",
  }));
  expect(enrolled?.status).toBe(200);
  const { sessionProof } = await enrolled!.json() as { sessionProof: string };
  const path = "/projects/" + randomUUID() + "/dictionary";
  const wordPath = path + "/words/" + encodeURIComponent("José");
  const send = (target: string, method: string, overrides: Record<string, string> = {}) =>
    host.handle(new Request(origin + "/authoring" + target, {
      method, headers: { ...headers, "X-VERA-Session": sessionProof, ...overrides },
      ...(method === "POST" ? { body: JSON.stringify({ word: "José" }) } : {}),
    }));
  for (const [target, method] of [[path, "POST"], [path + "/words", "GET"],
    [path + "/words", "DELETE"], [wordPath, "POST"], [wordPath + "/extra", "DELETE"],
    [path, "PATCH"], [path + "?other=1", "GET"], [path + "/words", "PUT"]] as const) {
    expect((await send(target, method))?.status).toBe(404);
  }
  expect((await send(path, "GET", { "X-VERA-Session": "bad" }))?.status).toBe(401);
  expect((await send(path + "/words", "POST", { Origin: "https://other.test" }))?.status).toBe(403);
  expect((await send(wordPath, "DELETE", { "Sec-Fetch-Site": "cross-site" }))?.status).toBe(403);
  expect(projects).not.toHaveBeenCalled();
  const routes = [[path, "GET"], [path + "/words", "POST"], [wordPath, "DELETE"]] as const;
  for (const [target, method] of routes) {
    expect((await send(target, method))?.status).toBe(200);
  }
  expect(projects).toHaveBeenCalledTimes(3);
  for (const [index, [target, method]] of routes.entries()) {
    const forwarded = projects.mock.calls[index]![0];
    expect(forwarded.url).toBe(origin + "/v1" + target);
    expect(forwarded.method).toBe(method);
    expect(forwarded.headers.get("authorization")).toBe(authorization);
    if (method === "POST") expect(await forwarded.json()).toEqual({ word: "José" });
    else expect(forwarded.body).toBeNull();
  }
});

it("dispatches dictionary sidecar without materializing or revalidating pending script edits", async () => {
  const path = "http://127.0.0.1/v1/projects/" + randomUUID();
  const route = vi.fn<(request: Request) => Promise<Response>>(() => Promise.resolve(Response.json({ accepted: true })));
  const hasPending = vi.fn(() => true), isActive = vi.fn(() => true);
  const flush = vi.fn(() => Promise.resolve(null)), revalidate = vi.fn(() => Promise.resolve());
  const { handleApi } = createProjectApiWiring(route, { hasPending, isActive, flush }, { revalidate });
  for (const [suffix, method] of [["/dictionary", "GET"], ["/dictionary/words", "POST"],
    ["/dictionary/words/Jos%C3%A9", "DELETE"]] as const) {
    const request = new Request(path + suffix, { method });
    expect((await handleApi(request)).status).toBe(200);
    expect(route).toHaveBeenLastCalledWith(request);
  }
  expect(route).toHaveBeenCalledTimes(3);
  expect(hasPending).not.toHaveBeenCalled();
  expect(isActive).not.toHaveBeenCalled();
  expect(flush).not.toHaveBeenCalled();
  expect(revalidate).not.toHaveBeenCalled();
  // A neighboring document read and write retain the existing collaboration behavior.
  await handleApi(new Request(path + "/document"));
  expect(flush).toHaveBeenCalledTimes(1);
  await handleApi(new Request(path + "/document", { method: "PUT", body: "{}" }));
  expect(flush).toHaveBeenCalledTimes(3);
  expect(revalidate).toHaveBeenCalledTimes(1);
});
