import assert from "node:assert/strict";

// The seeded session is the Producer's, who can edit and must never see the note.
// next-roles.browser.test.ts checks all four roles with real accounts.
export default {
  id: "z60-read-only-note",
  async afterLoad({ next }) {
    assert.equal(await next.locator("[data-r32ro-note]").count(), 0);
  },
};
