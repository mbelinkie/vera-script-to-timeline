/* global document */
import assert from "node:assert/strict";

// #85: files from this Mac are switched off on every host but the Mac install. The seeded host
// is not one, so the locked Library must be exactly the Library without them.
const absent = async next => assert.equal(await next.evaluate(() =>
  document.querySelectorAll("[data-z46-bar], [data-z46-list], [data-z46-has-files]").length), 0);

export default {
  id: "z46-local-files",
  async afterLoad({ next }) { await absent(next); },
  async empty({ next }) { await absent(next); },
  async denied({ denied }) { await absent(denied); },
};
