// #793: what other people changed since this person last marked it reviewed.
//
// One object for the page's life. It reads through the signed-in gateway, which decides
// afresh each time who is asking and what they may see. It never touches the script. The
// bar and the highlights (#1186) draw from it; `setFilter` and `acknowledge` are the two
// calls browser/contributions-panel.js (#779) makes, and take exactly what it passes.

export const LOOK_AGAIN_MS = 20_000;
const saveMs = 12_000;
// The first look after a long time away reads all of it.
const readMs = 60_000;
// Looking takes no more than this share of the time, however long it has come to take.
const restFor = 20;
const longestRestMs = 300_000;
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
  // One opening of the page. Opening again after a lost answer or a changed role is still this visit.
  const visit = crypto.randomUUID();
  let latest = null, refused, looking, timer, epoch = 0, ends = 0, rest = lookAgainMs;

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
    ends++;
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
        redirect: "error", signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(body ? saveMs : readMs)]),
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
    const access = ends;
    const result = await send("?" + new URLSearchParams(query));
    // Refused meanwhile: what this answer says may no longer be shown.
    if (access !== ends) throw failure("Contributions were refused.", 403);
    // Never show one person's catch-up to another, whatever the browser's sign-in has become.
    if (result?.selfActorId !== actorId || typeof result.boundaryToken !== "string" || typeof result.viewToken !== "string" ||
        result.unchanged !== true && (!count(result.pendingCount) || !Array.isArray(result.visibleReferences))) throw failure("Contributions were not readable.", 502);
    views.set(result.boundaryToken, result.viewToken);
    return result;
  }
  /** Every page of one view. Each continues the view the first returned, so an acknowledgment meanwhile can't shift it. */
  async function readAll(query) {
    const first = await read({ ...query, limit: pageLimit });
    if (first.unchanged) return first;
    const { refresh: _once, visit: _opening, ...same } = query, all = { visibleReferences: [], removedSummaries: [], overwrittenSummaries: [] };
    for (let page = first; ;) {
      for (const key of Object.keys(all)) all[key].push(...page[key]);
      if (!page.nextReferenceId) return { ...first, ...all, nextReferenceId: null };
      page = await read({ ...same, limit: pageLimit, viewToken: first.viewToken, afterReferenceId: page.nextReferenceId });
    }
  }
  const failed = error => {
    if (state.status !== "ended") publish({ status: error?.status === 0 ? "offline" : "failed" });
  };

  /** The first page alone goes with the visit: the server refuses `visit` beside a view. */
  async function openView() {
    const opened = await read({ visit });
    return opened.nextReferenceId ? await readAll({ viewToken: opened.viewToken, range: "rev" }) : opened;
  }

  /** Look for what has arrived. The first look of a page is this person's visit; later ones are not. */
  function look() {
    if (lifetime.signal.aborted) return Promise.resolve(false);
    if (looking) return looking.done;
    if (refused !== undefined) {
      if (headers() === refused) { schedule(); return Promise.resolve(false); }
      refused = undefined;
    }
    const mine = looking = {}, started = epoch, began = performance.now();
    clearTimeout(timer);
    mine.done = (async () => {
      try {
        let next;
        try {
          next = await (latest ? readAll({ viewToken: latest.viewToken, refresh: "true", range: "rev" }) : openView());
          if (next.unchanged && !state.projection) next = await readAll({ viewToken: next.viewToken, range: "rev" });
        } catch (error) {
          // This person's role changed, or the host's key did: that view is over, so open another.
          if (error?.status !== 400 || !latest) throw error;
          if (started !== epoch) return false;
          latest = null;
          views.clear();
          next = await openView();
        }
        // Something was marked reviewed meanwhile: this answer may be from before it.
        if (started !== epoch) return false;
        latest = next;
        if (next.unchanged) { publish({ status: "ready", pendingCount: state.projection.pendingCount }); return true; }
        // The same boundary with the same count left is the same news: keep what is drawn.
        const same = state.projection?.boundaryToken === next.boundaryToken && state.projection.pendingCount === next.pendingCount;
        publish({ status: "ready", pendingCount: next.pendingCount, projection: same ? state.projection : next });
        return true;
      } catch (error) {
        if (!lifetime.signal.aborted && started === epoch) failed(error);
        return false;
      } finally {
        rest = Math.max(lookAgainMs, Math.min(longestRestMs, restFor * (performance.now() - began)));
        if (looking === mine) {
          looking = undefined;
          if (mine.reconnect && !doc.hidden) void look();
          else schedule();
        }
      }
    })();
    return mine.done;
  }
  function schedule() {
    clearTimeout(timer);
    if (!lifetime.signal.aborted) timer = setTimeout(() => { if (doc.hidden) schedule(); else void look(); }, rest);
  }

  /**
   * The projection for a timeframe, person and Show removed, at the boundary the caller is
   * showing (else the newest). Looking this way never acknowledges and never moves the count.
   */
  async function setFilter({ range = "rev", actorId: author = null, showRemoved, from = null, to = null, valid = true, boundaryToken = null } = {}) {
    if (!valid) return undefined;
    const viewToken = boundaryToken ? views.get(boundaryToken) : latest?.viewToken;
    if (!viewToken) throw failure("That view is over.", 409);
    const query = { viewToken, range, ...(author && { actorId: author }),
      ...(showRemoved !== undefined && { showRemoved: String(showRemoved) }), ...(from && { from }), ...(to && { to }) };
    try {
      return await readAll(query);
    } catch (error) {
      if (!lifetime.signal.aborted) failed(error);
      throw error;
    }
  }

  /**
   * Mark everything up to `boundaryToken` reviewed, and nothing after it. Rejects when the
   * save was not confirmed. Resolves to a fresh projection, or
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
    const mine = ++epoch;
    looking = undefined;
    if (await look() || epoch !== mine) return state.projection ?? undefined;
    if (state.status !== "ended") publish({ pendingCount: null, projection: null });
    return undefined;
  }

  const back = () => { if (!doc.hidden) void look(); };
  const online = () => {
    if (looking) looking.reconnect = true;
    else back();
  };
  const lost = () => { if (state.status !== "ended") publish({ status: "offline" }); };
  view.addEventListener("online", online);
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
      view.removeEventListener("online", online);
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
