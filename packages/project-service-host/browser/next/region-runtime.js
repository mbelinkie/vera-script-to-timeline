const stylePattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)*\.css$/u;

// Mount order follows the generated index; cascade order is independent.
export function orderedStyles(regions) {
  const ids = new Set(), orders = new Set(), assets = new Set();
  for (const region of regions) {
    if (typeof region.id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(region.id) || ids.has(region.id)
      || typeof region.mount !== "function"
      || (region.prepare !== undefined && typeof region.prepare !== "function")
      || (region.read !== undefined && typeof region.read !== "function")
      || (region.release !== undefined && typeof region.release !== "function")) {
      throw new Error("Invalid or duplicate region: " + region.id);
    }
    ids.add(region.id);
    if (!Number.isSafeInteger(region.styleOrder) || orders.has(region.styleOrder)
      || !Array.isArray(region.styles) || !region.styles.length) {
      throw new Error("Invalid or duplicate style order: " + region.styleOrder);
    }
    orders.add(region.styleOrder);
    for (const file of region.styles) {
      if (typeof file !== "string" || !stylePattern.test(file)
        || assets.has(file)) throw new Error("Invalid or duplicate CSS: " + file);
      assets.add(file);
    }
  }
  if (!ids.size) throw new Error("No regions");
  return [...regions].sort((a, b) => a.styleOrder - b.styleOrder).flatMap(r => r.styles);
}

// Region CSS is served as individual same-origin assets, but installed as one
// ordered sheet after the two static HTML links. Never concatenate sources that
// depend on an individual stylesheet URL or on sheet-scoped preambles.
export function assertAggregateSource(file, css) {
  if (/@(?:import|namespace|charset)\b|\burl\s*\(/iu.test(css)) {
    throw new Error("Unsupported aggregate CSS: " + file);
  }
  if (!isSelfContained(css)) throw new Error("Malformed aggregate CSS: " + file);
}

// A source that ends inside a comment, string or block would swallow the next
// source's rules once joined, so each source must close everything it opens.
function isSelfContained(css) {
  let depth = 0;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === "\\") i++;
    else if (c === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      if (end < 0) return false;
      i = end + 1;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < css.length && css[j] !== c && css[j] !== "\n") j += css[j] === "\\" ? 2 : 1;
      if (css[j] !== c) return false;
      i = j;
    } else if (c === "{" || c === "(" || c === "[") depth++;
    else if (c === "}" || c === ")" || c === "]") { if (--depth < 0) return false; }
  }
  return depth === 0;
}

const styleDocuments = new WeakMap();

async function fetchStyle(document, file) {
  const response = await document.defaultView.fetch(new URL("./" + file, document.baseURI), {
    mode: "same-origin", redirect: "error",
  });
  if (!response.ok || !/^text\/css(?:;|$)/iu.test(response.headers.get("content-type") ?? "")) {
    throw new Error("Could not load " + file);
  }
  const css = await response.text();
  assertAggregateSource(file, css);
  return css;
}

// Wait for all requests to settle, even on failure, so retry cannot overlap an
// outstanding fetch from the failed transaction.
async function fetchStyles(document, files) {
  const results = await Promise.allSettled(files.map(async file => [file, await fetchStyle(document, file)]));
  const failure = results.find(result => result.status === "rejected");
  if (failure) throw failure.reason;
  return results.map(result => result.value);
}

function publishStyles(document, state, files, sources) {
  const sheet = new document.defaultView.CSSStyleSheet();
  sheet.replaceSync(files.map(file => sources.get(file)).join("\n"));
  const adopted = [...document.adoptedStyleSheets];
  if (state.sheet) {
    const index = adopted.indexOf(state.sheet);
    if (index < 0) throw new Error("Region stylesheet is not installed");
    adopted[index] = sheet;
  } else adopted.push(sheet);
  document.adoptedStyleSheets = adopted;
  state.sheet = sheet;
  state.files = files;
  state.sources = sources;
}

export function loadStyles(document, files) {
  if (!Array.isArray(files) || !files.length || files.some(file => typeof file !== "string" || !stylePattern.test(file))
    || new Set(files).size !== files.length) throw new Error("Invalid or duplicate CSS");
  const existing = styleDocuments.get(document);
  if (existing) {
    if (files.length !== existing.bases.length || files.some((file, i) => file !== existing.bases[i])) {
      throw new Error("Region stylesheet order changed");
    }
    return existing.ready;
  }
  const state = { bases: [...files], files: [], sources: new Map(), owners: new Map(), pending: new Map() };
  styleDocuments.set(document, state);
  state.ready = fetchStyles(document, state.bases)
    .then(entries => publishStyles(document, state, state.bases, new Map(entries)))
    .catch(error => {
      styleDocuments.delete(document);
      throw error;
    });
  state.tail = state.ready;
  return state.ready;
}

// Serialize batches in request order, not network completion order. A new delta
// is inserted immediately after its base (newest first), exactly as before.
// Publish only after the entire batch is fetched and parsed; a failed batch
// leaves both the previous sheet and its deduplication state intact.
export function loadStateStyleBatch(document, templates) {
  const requests = [];
  for (const template of templates) {
    const files = template?.styleFiles;
    if (!files || typeof files.base !== "string" || !(files.delta === null || typeof files.delta === "string")) {
      throw new Error("Not a family template");
    }
    if (files.delta === null) continue;
    if (!stylePattern.test(files.delta) || !stylePattern.test(files.base)) throw new Error("Invalid CSS: " + files.delta);
    requests.push({ base: files.base, delta: files.delta });
  }
  if (!requests.length) return Promise.resolve();
  const state = styleDocuments.get(document);
  for (const { base, delta } of requests) {
    if (!state?.bases.includes(base)) throw new Error("Base stylesheet is not loaded: " + base);
    if (state.bases.includes(delta)) throw new Error("Invalid CSS: " + delta);
  }
  const key = JSON.stringify(requests);
  if (state.pending.has(key)) return state.pending.get(key);
  const ready = state.tail.then(async () => {
    const files = [...state.files], owners = new Map(state.owners), sources = new Map(state.sources);
    const additions = [];
    for (const { base, delta } of requests) {
      if (owners.has(delta)) {
        if (owners.get(delta) !== base) throw new Error("Conflicting base stylesheet: " + delta);
        continue;
      }
      files.splice(files.indexOf(base) + 1, 0, delta);
      owners.set(delta, base);
      additions.push(delta);
    }
    if (!additions.length) return;
    const entries = await fetchStyles(document, additions);
    for (const [file, css] of entries) sources.set(file, css);
    publishStyles(document, state, files, sources);
    state.owners = owners;
  }).finally(() => state.pending.delete(key));
  state.pending.set(key, ready);
  // A later state may retry after a failed delta, but must not proceed if the
  // original base installation itself failed.
  state.tail = ready.catch(() => state.ready);
  // Observe the queue's base-failure rejection even when no later batch arrives.
  void state.tail.catch(() => {});
  return ready;
}

export function loadStateStyles(document, template) {
  return loadStateStyleBatch(document, [template]);
}

export function createRegionRuntime({ document, frame, status, compact, params, edits }, regions) {
  const slots = new Map();
  const disposals = [];
  const resizes = [];
  let mounted = false, closed = false;
  const resize = () => { for (const render of resizes) render(); };
  const ctx = {
    document, frame, compact, params, slots, edits,
    viewport: () => compact.matches ? "1024x768" : "1280x800",
    requireSlot(name) {
      if (!slots.has(name)) throw new Error("Missing region slot: " + name);
      return slots.get(name);
    },
    anchor(name, tag, id, beforeStatus = false) {
      if (slots.has(name) || document.getElementById(id)) throw new Error("Duplicate region anchor: " + id);
      const host = document.createElement(tag);
      host.id = id;
      if (beforeStatus) status.before(host);
      else frame.append(host);
      slots.set(name, host);
      return host;
    },
    defer(dispose) {
      if (typeof dispose !== "function") throw new Error("Expected region cleanup");
      disposals.push(dispose);
    },
    onResize(render) {
      resizes.push(render);
      ctx.defer(() => resizes.splice(resizes.indexOf(render), 1));
    },
  };
  function dispose() {
    compact.removeEventListener("change", resize);
    const errors = [];
    while (disposals.length) {
      try { disposals.pop()(); } catch (error) { errors.push(error); }
    }
    mounted = false;
    ctx.savedProject = undefined;
    if (errors.length) throw new AggregateError(errors, "Region cleanup failed");
  }
  return {
    prepare() {
      const styles = orderedStyles(regions);
      for (const region of regions) region.prepare?.(ctx);
      return styles;
    },
    // Ordered pre-reads supply data needed by state styles and early mounts.
    // The shared scope is temporary for this load; neither it nor get enters the receipt.
    async readRegions(savedProject, get) {
      ctx.savedProject = savedProject;
      const scope = new Map();
      try {
        for (const region of regions) await region.read?.(ctx, get, scope);
      } finally {
        scope.clear();
        ctx.savedProject = undefined;
      }
    },
    // Regions name the family templates their live mount will render; load just those deltas.
    loadStateStyles(savedProject) {
      ctx.savedProject = savedProject;
      let templates;
      try { templates = regions.flatMap(region => region.styleStates?.(ctx) ?? []); } finally { ctx.savedProject = undefined; }
      return loadStateStyleBatch(document, templates);
    },
    mount(savedProject) {
      if (closed) throw new Error("Regions are closed");
      if (mounted) throw new Error("Regions already mounted");
      ctx.savedProject = savedProject;
      compact.addEventListener("change", resize);
      // A region whose content arrives after its own reads returns their promise.
      // The page is ready only when all of them settle, so a reload never leaves
      // reads in flight after ready (a failed read is that region's own state).
      const reads = [];
      try {
        for (const region of regions) reads.push(region.mount(ctx));
        mounted = true;
      } catch (error) {
        try { dispose(); } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], "Region mount failed");
        }
        throw error;
      }
      return Promise.allSettled(reads).then(() => undefined);
    },
    dispose,
    // A real teardown (the page will not mount again), unlike a remount's dispose:
    // clean up, then let each region release what it keeps across remounts.
    close() {
      if (closed) return;
      closed = true;
      const errors = [];
      try { dispose(); } catch (error) { errors.push(error); }
      for (const region of regions) {
        try { region.release?.(ctx); } catch (error) { errors.push(error); }
      }
      if (errors.length) throw new AggregateError(errors, "Region release failed");
    },
  };
}
