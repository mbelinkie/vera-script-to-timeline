import assert from "node:assert/strict";
// DF-58 (#1165): the seeded browser is a local enrollment and cannot read
// comments, so no discussion opens here; next-z58-account.test.ts opens one in
// an account session.
export default {
  id: "z58-discussion",
  async afterLoad({next}) {assert.equal(await next.locator("[data-z58-discussion]").count(),0);},
  async perViewportStates({next, url, frame}) {
    try {
      await next.goto(url+"&z11-state=comments");
      await next.locator(frame+'[data-state="ready"]').waitFor();
      await next.locator("[data-z45-comments-panel]").waitFor();
      assert.equal(await next.locator("[data-z58-discussion]").count(),0);
      const receipt=await next.evaluate(async()=> (await import("/next/app.js")).currentProject());
      assert.equal(receipt.commentDiscussions ?? null,null,"local enrollment reads no comments");
    } finally {
      await next.goto(url);
      await next.locator(frame+'[data-state="ready"]').waitFor();
    }
  },
};
