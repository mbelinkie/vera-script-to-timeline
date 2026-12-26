// #793: what other people changed since this person last marked it reviewed.
//
// One object for the page's life. It reads through the signed-in gateway, which decides
// afresh each time who is asking and what they may see. It never touches the script. The
// bar and the highlights (#1186) draw from it; `setFilter` and `acknowledge` are the two
// calls browser/contributions-panel.js (#779) makes, and take exactly what it passes.

export const LOOK_AGAIN_MS = 20_000;
const requestMs = 12_000;
const pageLimit = "500";
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const failure = (message, status) => Object.assign(new Error(message), { status });

/**
 * `headers` returns the page's current request headers. A refused read is not repeated until
 * they change, as when the page renews this same person's access.
 *
 * State: `status` is "opening", "ready", "offline", "failed" (the server did not answer
 * properly) or "ended" (this person may no longer look). `pendingCount` is null when unknown.
 * Offline and failed keep the last known count: nothing was reviewed. Ended keeps nothing.
 */
export function createCatchUp({ projectId, actorId, headers, request = fetch, document: doc = document, lookAgainMs = LOOK_AGAIN_MS }) {
  const lifetime = new AbortController(), listeners = new Set();
  const view = doc.defaultView, path = "/authoring/projects/" + projectId + "/contributions";
  // Boundary token -> the view token it came with. An open bar holds the boundary it showed
  // while later looks go on, so every boundary this page was given stays usable.
  const views = new Map();
  // One request ID for each acknowledged boundary: trying again after a lost answer is the same request.
  const mutations = new Map();
  let state = Object.freeze({ status: "opening", pendingCount: null, projection: null });
  let latest = null, refused, looking, timer, epoch = 0;

  function publish(next) {
    if (lifetime.signal.aborted) return;
    const before = state;
    state = Object.freeze({ ...state, ...next });
    if (before.status === state.status && before.pendingCount === state.pendingCount && before.projection === state.projection) return;
    for (const notify of [...listeners]) if (listeners.has(notify)) notify(state);
  }
  function end(sent) {
    refused = sent;
    epoch++;
    latest = null;
    views.clear();
    mutations.clear();
    publish({ status: "ended", pendingCount: null, projection: null });
  }

  async function send(suffix, body) {
    const sent = headers() ?? {};
    let response, data;
    try {
      response = await request(path + suffix, { method: body ? "POST" : "GET", credentials: "same-origin", cache: "no-store",
        redirect: "error", signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(requestMs)]),
        headers: { ...sent, ...(body && { "Content-Type": "application/json" }) }, ...(body && { body: JSON.stringify(body) }) });
      data = await response.json();
    } catch (error) {
      // An answer that isn't JSON still has a status worth reporting.
      if (!response || !(error instanceof SyntaxError)) throw failure("Contributions could not be reached.", 0);
    }
    lifetime.signal.throwIfAborted();
    if (!response.ok) {
      // A refused acknowledgment alone (a Viewer, an archived project) does not end reading.
      if (!body && [401, 403, 404].includes(response.status)) end(sent);
      throw failure("Contributions were refused.", response.status);
    }
    return data;
  }
  async function read(query) {
    const result = await send(query ? "?" + new URLSearchParams(query) : "");
    // Never show one person's catch-up to another, whatever the browser's sign-in has become.
    if (result?.selfActorId !== actorId || typeof result.boundaryToken !== "string" || typeof result.viewToken !== "string" ||
        !count(result.pendingCount) || !Array.isArray(result.visibleReferences)) throw failure("Contributions were not readable.", 502);
    views.set(result.boundaryToken, result.viewToken);
    return result;
  }
  const failed = error => {
    if (state.status !== "ended") publish({ status: error?.status === 0 ? "offline" : "failed" });
  };

  /** Look for what has arrived. The first look of a page is this person's visit; later ones are not. */
  function look() {
    if (lifetime.signal.aborted) return Promise.resolve(false);
    if (looking) return looking.done;
    if (refused !== undefined) {
      if (headers() === refused) { schedule(); return Promise.resolve(false); }
      refused = undefined;
    }
    const mine = looking = {}, started = epoch;
    clearTimeout(timer);
    mine.done = (async () => {
      try {
        let next;
        try {
          next = await read(latest && { viewToken: latest.viewToken, refresh: "true", range: "rev" });
        } catch (error) {
          // This person's role changed, or the host's key did: that view is over, so open another.
          if (error?.status !== 400 || !latest) throw error;
          if (started !== epoch) return false;
          latest = null;
          views.clear();
          next = await read();
        }
        // Something was marked reviewed meanwhile: this answer may be from before it.
        if (started !== epoch) return false;
        latest = next;
        // The same boundary with the same count left is the same news: keep what is drawn.
        const same = state.projection?.boundaryToken === next.boundaryToken && state.projection.pendingCount === next.pendingCount;
        publish({ status: "ready", pendingCount: next.pendingCount, projection: same ? state.projection : next });
        return true;
      } catch (error) {
        if (!lifetime.signal.aborted && started === epoch) failed(error);
        return false;
      } finally {
        if (looking === mine) { looking = undefined; schedule(); }
      }
    })();
    return mine.done;
  }
  function schedule() {
    clearTimeout(timer);
    if (!lifetime.signal.aborted) timer = setTimeout(() => { if (doc.hidden) schedule(); else void look(); }, lookAgainMs);
  }

  /**
   * The projection for a timeframe, person and Show removed, at the boundary the caller is
   * showing (else the newest). Looking this way never acknowledges and never moves the count.
   */
  async function setFilter({ range = "rev", actorId: author = null, showRemoved, from = null, to = null, valid = true, boundaryToken = null } = {}) {
    if (!valid) return undefined;
    const viewToken = boundaryToken ? views.get(boundaryToken) : latest?.viewToken;
    if (!viewToken) throw failure("That view is over.", 409);
    const query = { viewToken, range, limit: pageLimit, ...(author && { actorId: author }),
      ...(showRemoved !== undefined && { showRemoved: String(showRemoved) }), ...(from && { from }), ...(to && { to }) };
    let page;
    try {
      page = await read(query);
      const first = page, all = { visibleReferences: [], removedSummaries: [], overwrittenSummaries: [] };
      for (;;) {
        for (const key of Object.keys(all)) all[key].push(...page[key]);
        // Each page continues the view the first one returned, so an acknowledgment meanwhile can't shift it.
        if (!page.nextReferenceId) return { ...first, ...all, nextReferenceId: null };
        page = await read({ ...query, viewToken: first.viewToken, afterReferenceId: page.nextReferenceId });
      }
    } catch (error) {
      if (!lifetime.signal.aborted) failed(error);
      throw error;
    }
  }

  /**
   * Mark everything up to `boundaryToken` reviewed, and nothing after it. Rejects when the
   * save was not confirmed; the changes then stay pending. Resolves to a fresh projection, or
   * to nothing when it was saved but what is left could not be read (the count is then unknown).
   */
  async function acknowledge(boundaryToken) {
    if (!views.has(boundaryToken)) throw failure("That view is over.", 409);
    if (!mutations.has(boundaryToken)) mutations.set(boundaryToken, crypto.randomUUID());
    try {
      await send("/review", { boundaryToken, clientMutationId: mutations.get(boundaryToken) });
    } catch (error) {
      if (!lifetime.signal.aborted) {
        if (error?.status === 0) failed(error);
        // Refused: find out whether this person may still look at all.
        else void look();
      }
      throw error;
    }
    epoch++;
    looking = undefined;
    if (await look()) return state.projection;
    if (state.status !== "ended") publish({ pendingCount: null, projection: null });
    return undefined;
  }

  const back = () => { if (!doc.hidden) void look(); };
  const lost = () => { if (state.status !== "ended") publish({ status: "offline" }); };
  view.addEventListener("online", back);
  view.addEventListener("offline", lost);
  doc.addEventListener("visibilitychange", back);
  void look();
  return Object.freeze({
    get state() { return state; },
    subscribe(notify) { listeners.add(notify); return () => listeners.delete(notify); },
    look, setFilter, acknowledge,
    dispose() {
      lifetime.abort();
      clearTimeout(timer);
      listeners.clear();
      views.clear();
      view.removeEventListener("online", back);
      view.removeEventListener("offline", lost);
      doc.removeEventListener("visibilitychange", back);
    },
  });
}

/** Only for someone signed in, on a host that has contributions turned on. */
export function startCatchUp({ enabled, access, ...options }) {
  return enabled === true && uuid(options.projectId) && uuid(access?.actorId) ?
    createCatchUp({ ...options, actorId: access.actorId }) : undefined;
}
