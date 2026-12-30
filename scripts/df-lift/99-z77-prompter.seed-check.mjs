import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { provisionZ77Base, provisionZ77MissingCamera } from "./z77-prompter-fixture.mjs";

const selector = "[data-z77-prompter]";
const clear = async next => assert.equal(await next.locator(selector).count(), 0);
function exportResponse(next, projectId) {
  return next.waitForResponse(response => new URL(response.url()).pathname ===
    "/authoring/projects/" + projectId + "/prompter-export" &&
    response.request().method() === "POST");
}
async function legacyPair(page, fixture) {
  const { projectId, saved } = fixture;
  const result = await page.evaluate(async ({ projectId, revision, digest }) => {
    const response = await globalThis.fetch("/authoring/projects/" + projectId + "/prompter-export", {
      method: "POST", headers: { "X-VERA-Authoring": "1",
        "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? "",
        "Content-Type": "application/json" },
      body: JSON.stringify({ expectedRevision: revision, expectedDigest: digest,
        settings: { includeSectionNavigation: false, includeBeatNumbers: false } }),
    });
    return { status: response.status, pair: await response.json() };
  }, { projectId, revision: saved.revision, digest: saved.digest });
  assert.equal(result.status, 200);
  return result.pair;
}

export default {
  id: "z77-prompter",
  async afterLoad({ next }) { await clear(next); },
  async perViewportStates({ next, page, origin, url, frame, projectId, requests }) {
    const exported = new Set();
    try {
      for (const missing of [false, true]) {
        const fixture = await (missing ? provisionZ77MissingCamera : provisionZ77Base)(page, { baseProjectId: projectId });
        const legacy = await legacyPair(page, fixture);
        exported.add(origin + "/authoring/projects/" + fixture.projectId + "/prompter-export");
        const entry = origin + "/next/?project=" + fixture.projectId + "&float=prompter";
        const initialResponse = exportResponse(next, fixture.projectId);
        await next.goto(entry);
        const response = await initialResponse;
        assert.equal(response.status(), 200);
        const pair = await response.json();
        assert.equal(pair.text, legacy.text, "rebuilt preview preserves existing exported text");
        assert.deepEqual(pair.warnings, legacy.warnings);
        assert.match(pair.text, /\[OC\] The harbor crew checked the gauge\./u);
        assert.match(pair.text, /\[PAUSE\]/u);
        assert.match(pair.text, /The next tide turned\./u);
        // Use the state attribute itself; never consider a loading/error shell accepted.
        const state = next.locator('[data-z77-prompter="' + (missing ? "missing-camera" : "base") + '"]');
        await state.waitFor({ state: "visible" });
        // Drawn with badges, but the same words and cues, in the same order, as the file.
        const drawn = await state.locator(".z77-row").evaluateAll(rows => rows.map(row => [...row.childNodes].map(node =>
          node.nodeType === 3 ? node.textContent : "[" + node.textContent + "]").join("")));
        assert.equal(drawn.join("\n\n") + "\n", pair.text);
        assert.equal(await state.locator('[data-z77-cue="unresolved"]').count(), Number(missing));
        const simplify = state.getByRole("checkbox", { name: "Simplify brief camera changes" });
        assert.equal(await simplify.getAttribute("aria-checked"), "false");
        assert.equal(await simplify.isEnabled(), true);
        const create = state.getByRole("button", { name: "Create prompter script" });
        assert.equal(await create.isEnabled(), true);
        assert.equal(await state.getByText("1 passage has no OC or VO yet", { exact: true }).count(), Number(missing));
        if (missing) {
          assert.ok((await state.getByRole("alert").textContent()).includes("The next tide turned."));
          assert.ok((await state.getByRole("alert").textContent()).includes("labeled OC (on camera)"));
        }
        const making = exportResponse(next, fixture.projectId);
        await create.click();
        const madeResponse = await making;
        assert.equal(madeResponse.status(), 200);
        const { createdAt, ...madePair } = await madeResponse.json();
        assert.match(createdAt, /^\d{4}-\d{2}-\d{2}T/u);
        assert.ok(Number.isFinite(Date.parse(createdAt)), "Create returns the saved script date");
        assert.deepEqual(madePair, pair, "Create preserves the complete preview payload");
        const downloadText = state.getByRole("button", { name: "Download prompter text" });
        await downloadText.waitFor({ state: "visible" });
        const downloading = next.waitForEvent("download");
        await downloadText.click();
        const download = await downloading;
        assert.equal(await readFile(await download.path(), "utf8"), pair.text);
        await state.getByRole("button", { name: "Technical details" }).click();
        const downloadingSidecar = next.waitForEvent("download");
        await state.getByRole("button", { name: "Download companion data" }).click();
        assert.equal(await readFile(await (await downloadingSidecar).path(), "utf8"), pair.sidecarJson);
        const changing = exportResponse(next, fixture.projectId);
        await state.getByRole("checkbox", { name: /Section labels/u }).click();
        const changedResponse = await changing;
        assert.equal(changedResponse.status(), 200);
        assert.equal(changedResponse.request().postDataJSON().settings.includeSectionNavigation, true);
        await state.getByText("Use this text in your teleprompter.", { exact: false }).waitFor();
        assert.equal(await downloadText.count(), 0, "changing options invalidates prepared files");
        assert.deepEqual(await fixture.readSaved(), fixture.saved, "export does not edit saved script");
        await state.getByRole("button", { name: missing ? "Go to this passage in the script" : "← Back to script" }).click();
        await next.waitForURL(target => !target.searchParams.has("float"));
        await next.locator(frame + '[data-state="ready"]').waitFor();
        await clear(next);
        if (missing) {
          const warning = pair.warnings.find(item => item.code === "PROMPTER_HOST_VISIBILITY_UNRESOLVED");
          assert.ok(warning?.passage);
          const prose = next.locator('[data-prose="' + warning.blockId + '"]');
          assert.equal(await prose.evaluate(el => el.ownerDocument.activeElement === el), true);
        }
      }
    } finally {
      await next.goto(url);
      await next.locator(frame + '[data-state="ready"]').waitFor();
      await clear(next);
      // Every check shares this log, and the others require it to hold only reads. Take out exactly the exports made here.
      requests.splice(0, requests.length, ...requests.filter(req => !(req.method === "POST" && exported.has(req.url))));
    }
  },
  async empty({ next }) { await clear(next); },
  async denied({ denied }) { await clear(denied); },
};
