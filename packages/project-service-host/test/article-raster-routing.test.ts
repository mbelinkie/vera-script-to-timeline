import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createProjectApiWiring } from "../src/serve.js";

it("reads a pinned article without saving or revalidating another writer's pending edits", async () => {
  const route = vi.fn<(request: Request) => Promise<Response>>(() => Promise.resolve(Response.json({ ok: true })));
  const hasPending = vi.fn(() => true), isActive = vi.fn(() => true);
  const flush = vi.fn(() => Promise.resolve(null)), revalidate = vi.fn(() => Promise.resolve());
  const mayAsk = vi.fn(() => Promise.resolve(true));
  const { handleApi } = createProjectApiWiring(route, { hasPending, isActive, flush }, { revalidate }, mayAsk);
  const root = "http://127.0.0.1/v1/projects/" + randomUUID();
  const read = new Request(root + "/document/page-authoring/article-raster", { method: "POST", body: "{}" });
  expect((await handleApi(read)).status).toBe(200);
  expect(route).toHaveBeenCalledWith(read);
  expect(mayAsk).not.toHaveBeenCalled();
  expect(hasPending).not.toHaveBeenCalled();
  expect(isActive).not.toHaveBeenCalled();
  expect(flush).not.toHaveBeenCalled();
  expect(revalidate).not.toHaveBeenCalled();
  // Existing page writes must still materialize and revalidate the saved script.
  await handleApi(new Request(root + "/document/page-authoring/operations", { method: "POST", body: "{}" }));
  expect(flush).toHaveBeenCalledTimes(2);
  expect(revalidate).toHaveBeenCalledTimes(1);
});
