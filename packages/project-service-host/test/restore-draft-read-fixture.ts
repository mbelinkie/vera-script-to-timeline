import type { Page } from "playwright";

/** Fail just the next two opens of the real Restore draft database on reload.
 * Other IndexedDB databases, network, and the subsequent read remain real. */
export async function failRestoreDraftReadsOnReload(page: Page) {
  await page.addInitScript(() => {
    const native = indexedDB.open.bind(indexedDB);
    const observed = { attempts: 0 };
    Object.defineProperty(window, "restoreDraftReadFixture", { value: observed });
    indexedDB.open = (name, version) => {
      if (name === "vera-authoring-restore-drafts" && ++observed.attempts <= 2)
        throw new DOMException("Fixture storage temporarily unavailable", "UnknownError");
      return native(name, version);
    };
  });
}

export const restoreDraftReadAttempts = (page: Page) => page.evaluate(() =>
  (window as Window & { restoreDraftReadFixture?: { attempts: number } }).restoreDraftReadFixture?.attempts);

/** Inspect actual persisted records, without going through the client load projection. */
export const storedRestoreDrafts = (page: Page) => page.evaluate(async () => {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("vera-authoring-restore-drafts", 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error("Fixture could not open Restore draft storage", { cause: request.error }));
  });
  try {
    return await new Promise<unknown[]>((resolve, reject) => {
      const transaction = db.transaction("drafts", "readonly");
      const request = transaction.objectStore("drafts").getAll();
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(new Error("Fixture Restore draft read aborted", { cause: transaction.error }));
    });
  } finally { db.close(); }
});
