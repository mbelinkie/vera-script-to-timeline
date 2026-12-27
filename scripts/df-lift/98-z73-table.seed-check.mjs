import assert from "node:assert/strict";
import { VIEWPORTS } from "../visual-fidelity.mjs";
import { assertReceipt } from "./measure-seed.mjs";
import { states, key, card, tableData, title, prepareState, verifyState, provisionNew, provisionSaved, provisionUnticked, provisionPlaced } from "./z73-table-fixture.mjs";

const panel = "[data-z73-panel]";
export default {
  id: "z73-table",
  async afterLoad({ next }) {
    assert.equal(await next.locator(panel).count(), 0);
    assert.equal(await next.locator("[data-z73-graphic-menu]").count(), 0);
  },
  async afterStates({ next, page, origin, projectId, saved, url }) {
    const size = next.viewportSize();
    const fixtures = {
      new: await provisionNew(page, { baseProjectId: projectId }),
      saved: await provisionSaved(page, { baseProjectId: projectId }),
      placed: await provisionPlaced(page, { baseProjectId: projectId }),
      unticked: await provisionUnticked(page, { baseProjectId: projectId }),
    };
    async function open(fixture) {
      await next.goto(origin + "/next/?project=" + fixture.projectId);
      await assertReceipt(next, fixture.projectId, fixture.saved);
    }
    try {
      for (const viewport of Object.values(VIEWPORTS)) {
        await next.setViewportSize({ width: viewport.width, height: viewport.height });
        for (const state of states) {
          const fixture = state === "unticked" ? fixtures.unticked : state === "saved" ? fixtures.placed :
            ["main", "paste", "groups", "refuse"].includes(state) ? fixtures.new : fixtures.saved;
          await open(fixture);
          await prepareState(next, state, fixture.saved);
          await verifyState(next, state);
          if (["edit", "expanded", "unticked"].includes(state)) {
            // The full-size preview goes back to the fields before anything closes.
            if (state === "expanded") {
              await next.keyboard.press("Escape");
              assert.equal(await next.locator(panel).getAttribute("data-expanded"), "false");
            }
            await next.locator(key("title")).focus();
            assert.equal(await next.locator(key("title")).evaluate(el => el === el.ownerDocument.activeElement), true);
            await next.locator(panel + " button[data-f=fclose]").click();
            await next.locator(panel).waitFor({ state: "detached" });
            assert.equal(await next.locator("[data-z73-edit]").evaluate(el => el === el.ownerDocument.activeElement), true);
          }
          assert.deepEqual(await fixture.readSaved(), fixture.saved, state + " preserves saved head");
        }
        // Actual placement on a separate copy, never the read-only capture fixtures.
        const writable = await provisionNew(page, { baseProjectId: projectId });
        await open(writable);
        await prepareState(next, "paste", writable.saved);
        await next.locator(key("place")).click();
        await next.locator(card).waitFor({ state: "visible", timeout: 30_000 });
        await next.waitForFunction(async revision => {
          const edits = (await import("/next/app.js")).currentEdits();
          return edits.save === "saved" && edits.revision > revision;
        }, writable.saved.revision, { timeout: 30_000 });
        const placed = await writable.readSaved();
        const events = placed.document.activeDraft.blocks.flatMap(row => (row.overlayEvents ?? []).filter(event => event.table));
        assert.equal(events.length, 1);
        assert.equal(events[0].table.values.title, title);
        assert.deepEqual(events[0].table.values.tableData, tableData);
        assert.deepEqual(events[0].table.values.highlightRows, [2]);
        await open({ ...writable, saved: placed });
        await next.locator("[data-z73-edit]").click();
        await next.locator(panel).waitFor();
        assert.equal(await next.locator(key("title")).inputValue(), title);
        assert.equal(await next.locator(key("row-2")).isChecked(), true);
      }
    } finally {
      await next.setViewportSize(size);
      await next.goto(url);
      await assertReceipt(next, projectId, saved);
    }
  },
};
