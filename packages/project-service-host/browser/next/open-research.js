// The way from Authoring to Research (#2460), for the header's mode switch and the
// Add visual picker. The front door both modes share (Research #287) serves them
// beside each other, /p/<project>/authoring and /p/<project>/research, so the page's
// own address is the only thing that says where Research is. Anywhere else, such as
// /next/ on someone's own computer, there is no Research to open and none is guessed.
import { addressParams } from "./sidebar-navigation.js";
import { requestSortExit, sortingRequested } from "./z56-sorting.js";

/** What a control says when this page doesn't know where Research is. */
export const researchMissing = "Research isn’t connected to this page";

/** Research's address for this script's project, or null. */
export function researchAddress(href, projectId) {
  if (!href || !projectId) return null;
  const { origin, pathname } = new URL(href);
  return pathname === `/p/${projectId}/authoring` ? `${origin}/p/${projectId}/research` : null;
}

/** Give the script's own saves a moment to finish. The page's leave warning covers what they don't. */
export async function waitForSaves(edits, limitMs = 5000) {
  let timer;
  const saves = async () => { await (edits?.live ? edits.settledHead() : edits?.settled?.()); };
  await Promise.race([saves().catch(() => {}), new Promise(resolve => { timer = setTimeout(resolve, limitMs); })]);
  clearTimeout(timer);
}

/**
 * Make `link` open Research in this tab, once the script's saves have finished.
 * `saved` reads the page's current receipt at the click: Sorting opens in place, after the header has mounted.
 */
export function connectResearch(link, { address, edits, saved }) {
  let leaving = false;
  link.setAttribute("href", address);
  link.removeAttribute("aria-disabled");
  link.addEventListener("click", async event => {
    // A new tab or window leaves this page, and its work, where it is.
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (leaving) return;
    leaving = true;
    await waitForSaves(edits);
    leaving = false;
    const view = link.ownerDocument.defaultView, go = () => view.location.assign(address);
    if (sortingRequested(addressParams(view.location.href))) requestSortExit(view, saved() ?? {}, go);
    else go();
  });
}
