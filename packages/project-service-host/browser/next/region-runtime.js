import { createViewPreferences } from "./view-preferences.js";
const stylePattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)*\.css$/u;

// Mount order follows the generated index; cascade order is independent.
export function orderedStyles(regions) {
  const ids = new Set(), orders = new Set(), assets = new Set();
  for (const region of regions) {
    if (typeof region.id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(region.id) || ids.has(region.id)
      || typeof region.mount !== "function"
      || (region.prepare !== undefined && typeof region.prepare !== "function")
      || (region.shouldLoadStyles !== undefined && typeof region.shouldLoadStyles !== "function")
      || (region.read !== undefined && typeof region.read !== "function")
      || (region.release !== undefined && typeof region.release !== "function")
      || (region.persistOnScriptRemount !== undefined && typeof region.persistOnScriptRemount !== "boolean")) {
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
  for (const region of regions) {
    if (region.sharedStyles !== undefined && (!Array.isArray(region.sharedStyles)
      || region.sharedStyles.some(file => !assets.has(file)))) {
      throw new Error("Invalid shared CSS: " + region.id);
    }
  }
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
// One native regex pass: whole comments and strings are skipped, so any remaining
// "/*" or quote is unterminated; brackets must balance.
const cssTokens = /\/\*[\s\S]*?\*\/|"(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'|\\[\s\S]|(\/\*|["'])|([{(\[])|([})\]])/gu;
function isSelfContained(css) {
  let depth = 0;
  for (const match of css.matchAll(cssTokens)) {
    if (match[1]) return false;
    if (match[2]) depth++;
    else if (match[3] && --depth < 0) return false;
  }
  return depth === 0;
}

// The main page and isolated read-only stages each own their cascade.
const styleRoots = new WeakMap();

async function fetchStyle(document, file) {
  // index.html names its folder, because Research also serves it from a project's own address.
  const folder = document.documentElement?.dataset?.nextFiles ?? "./";
  const response = await document.defaultView.fetch(new URL(folder + file, document.baseURI), {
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

function publishStyles(document, state, files, sources, styleRoot = document) {
  const sheet = new document.defaultView.CSSStyleSheet();
  sheet.replaceSync(files.map(file => sources.get(file)).join("\n"));
  const adopted = [...styleRoot.adoptedStyleSheets];
  if (state.sheet) {
    const index = adopted.indexOf(state.sheet);
    if (index < 0) throw new Error("Region stylesheet is not installed");
    adopted[index] = sheet;
  } else adopted.push(sheet);
  styleRoot.adoptedStyleSheets = adopted;
  state.sheet = sheet;
  state.files = files;
  state.sources = sources;
}

export function loadStyles(document, files, eligible = files, styleRoot = document) {
  if (!Array.isArray(files) || !files.length || files.some(file => typeof file !== "string" || !stylePattern.test(file))
    || new Set(files).size !== files.length) throw new Error("Invalid or duplicate CSS");
  if (!Array.isArray(eligible) || new Set(eligible).size !== eligible.length || eligible.some(file => !files.includes(file))) {
    throw new Error("Invalid eligible base stylesheet");
  }
  const wanted = files.filter(file => eligible.includes(file));
  const existing = styleRoots.get(styleRoot);
  if (existing) {
    if (files.length !== existing.bases.length || files.some((file, i) => file !== existing.bases[i])) {
      throw new Error("Region stylesheet order changed");
    }
    // Legacy callers still share the original ready promise. Expand only
    // after the previous transaction settles, retaining its family deltas.
    if (wanted.every(file => existing.initial.includes(file))) return existing.ready;
    const ready = existing.tail.then(async () => {
      const missing = wanted.filter(file => !existing.sources.has(file));
      if (!missing.length) return;
      const ordered = [...existing.files], sources = new Map(existing.sources);
      for (const file of missing) {
        const later = existing.bases.slice(existing.bases.indexOf(file) + 1)
          .find(base => ordered.includes(base));
        ordered.splice(later ? ordered.indexOf(later) : ordered.length, 0, file);
      }
      for (const [file, css] of await fetchStyles(document, missing)) sources.set(file, css);
      publishStyles(document, existing, ordered, sources, styleRoot);
    });
    existing.tail = ready.catch(() => existing.ready);
    void existing.tail.catch(() => {});
    return ready;
  }
  const state = { bases: [...files], initial: wanted, files: [], sources: new Map(), owners: new Map(), pending: new Map() };
  styleRoots.set(styleRoot, state);
  state.ready = fetchStyles(document, wanted)
    .then(entries => publishStyles(document, state, wanted, new Map(entries), styleRoot))
    .catch(error => {
      styleRoots.delete(styleRoot);
      throw error;
    });
  state.tail = state.ready;
  return state.ready;
}

// Serialize batches in request order, not network completion order. A new delta
// is inserted immediately after its base (newest first), exactly as before.
// Publish only after the entire batch is fetched and parsed; a failed batch
// leaves both the previous sheet and its deduplication state intact.
export function loadStateStyleBatch(document, templates, styleRoot = document) {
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
  const state = styleRoots.get(styleRoot);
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
      if (!sources.has(base)) throw new Error("Base stylesheet is not loaded: " + base);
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
    publishStyles(document, state, files, sources, styleRoot);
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

export function createRegionRuntime({ document, frame, status, compact, params, edits, styleRoot = document }, regions) {
  const slots = new Map();
  const viewPreferences = createViewPreferences({ params, storage: () => document?.defaultView?.localStorage });
  // Each mount owns its cleanup stack. On a script-only redraw the header
  // keeps its live DOM, listeners and resize subscription; other owners do not.
  const disposals = new Map();
  const unsavedChanges = new Set();
  // #1979: what a script redraw must not take away. An owner that stays registers
  // how it follows the new script; one that is replaced leaves its view for its successor.
  const redraws = new Map(), carries = new Map();
  let carried = new Map();
  const settles = new Map();
  const resizes = [];
  let mounted = false, closed = false, owner, pendingRemount, allStyles;
  // #1982: set only while another view (panel, Sorting, History) is mounted by a redraw.
  let views, late = [];
  // In mount order, whichever of them a script redraw has mounted again since.
  const resize = () => {
    for (const { render } of [...resizes].sort((a, b) => a.at - b.at)) render();
  };
  const ctx = {
    document, frame, compact, params, slots, edits, viewPreferences, isolated: styleRoot !== document,
    get scriptRemountToken() { return pendingRemount ?? null; },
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
      if (!owner) throw new Error("Cleanup must be registered during region mount");
      disposals.get(owner).push(dispose);
    },
    trackUnsavedChanges(isDirty) {
      ctx.defer(() => unsavedChanges.delete(isDirty));
      unsavedChanges.add(isDirty);
    },
    /** For an owner kept mounted by a script redraw: runs in its place in the mount order. */
    onScriptRedraw(update) {
      const own = owner;
      ctx.defer(() => redraws.delete(own));
      redraws.set(own, update);
    },
    /** What this owner's last mount kept as the script redraw began, or undefined on a first
     * mount. `save` is asked for the same before the next redraw removes anything. */
    carry(save) {
      const own = owner, kept = carried.get(own);
      carried.delete(own);
      ctx.defer(() => carries.delete(own));
      carries.set(own, save);
      return kept;
    },
    /** For an owner whose heights depend on its later siblings: measures again once a script
     * redraw has mounted them all, before anyone's place on the page is given back. */
    onRedrawSettled(measure) {
      const own = owner;
      ctx.defer(() => settles.delete(own));
      settles.set(own, measure);
    },
    /** Whether this mount opens a view the page was not showing: "panel", "float" or "sorting". */
    opensView: name => !!views?.has(name),
    /** While a view opens, readiness waits for `read` but the script's redraw does not. */
    readyAfter(read) {
      if (views) late.push(read);
      return !!views;
    },
    onResize(render) {
      const entry = { render, at: regions.indexOf(owner) };
      ctx.defer(() => resizes.splice(resizes.indexOf(entry), 1));
      resizes.push(entry);
    },
  };
  // An owner that stays through a script redraw is replaced when its own view changes.
  const stays = region => region.persistOnScriptRemount && !views?.has(region.view);
  function cleanOwners(scriptOnly = false) {
    const errors = [];
    for (const region of [...regions].reverse()) {
      if (scriptOnly && stays(region)) continue;
      const stack = disposals.get(region);
      if (!stack) continue;
      while (stack.length) {
        try { stack.pop()(); } catch (error) { errors.push(error); }
      }
      disposals.delete(region);
    }
    ctx.savedProject = undefined;
    if (errors.length) throw new AggregateError(errors, "Region cleanup failed");
  }
  function dispose() {
    compact.removeEventListener("change", resize);
    pendingRemount = undefined;
    mounted = false;
    try { cleanOwners(); } finally { viewPreferences.clear(); }
  }
  function withProject(savedProject, action) {
    const previous = ctx.savedProject;
    ctx.savedProject = savedProject;
    try { return action(); }
    finally { ctx.savedProject = previous; }
  }
  function eligibleRegions(on = ctx) {
    return regions.filter(region => region.shouldLoadStyles === undefined ||
      (on.savedProject != null && region.shouldLoadStyles(on)));
  }
  function loadBaseStyles(savedProject, on = ctx) {
    if (!allStyles) throw new Error("Regions not prepared");
    const files = withProject(savedProject, () => eligibleRegions(on).flatMap(region => [...region.styles, ...(region.sharedStyles ?? [])]));
    return loadStyles(document, allStyles, [...new Set(files)], styleRoot);
  }
  function stateStyles(savedProject, on = ctx) {
    const templates = withProject(savedProject, () => eligibleRegions(on).flatMap(region => region.styleStates?.(on) ?? []));
    return loadStateStyleBatch(document, templates, styleRoot);
  }
  function mountOwners(savedProject, scriptOnly = false) {
    ctx.savedProject = savedProject;
    // A region whose content arrives after its own reads returns their promise.
    // The page is ready only when all of them settle, so a reload never leaves
    // reads in flight after ready (a failed read is that region's own state).
    const reads = [];
    try {
      for (const region of regions) {
        owner = region;
        if (scriptOnly && stays(region)) {
          // Loose ends of an update belong to the mount it updates.
          redraws.get(region)?.();
          continue;
        }
        disposals.set(region, []);
        // While a view opens, no owner's reads may hold the redraw: it puts scroll, focus and typing back.
        (views ? late : reads).push(region.mount(ctx));
      }
      mounted = true;
    } catch (error) {
      // Observe pending reads even on a synchronous failure in a later owner.
      void Promise.allSettled(reads);
      if (!scriptOnly) {
        try { dispose(); } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], "Region mount failed");
        }
      }
      throw error;
    } finally {
      owner = undefined;
    }
    return Promise.allSettled(reads).then(() => undefined);
  }
  function close() {
    if (closed) return;
    closed = true;
    const errors = [];
    try { dispose(); } catch (error) { errors.push(error); }
    for (const region of regions) {
      try { region.release?.(ctx); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, "Region release failed");
  }
  return {
    hasUnsavedChanges: () => [...unsavedChanges].some(isDirty => isDirty()),
    prepare() {
      allStyles = orderedStyles(regions);
      for (const region of regions) region.prepare?.(ctx);
      return allStyles;
    },
    // Ordered pre-reads supply data needed by state styles and early mounts.
    // The shared scope is temporary for this load; neither it nor get enters the receipt.
    async readRegions(savedProject, get, { background } = {}) {
      // Startup catalog reads may outlive the first mount and script redraws.
      const reading = Object.create(ctx, { savedProject: { value: savedProject } });
      const scope = new Map();
      try {
        for (const region of regions) {
          if (background === undefined || Boolean(region.backgroundRead) === background) await region.read?.(reading, get, scope);
        }
      } finally {
        scope.clear();
      }
    },
    /** A dedicated saved command can refresh a region-owned read without a
     * new page session or introducing a projection into the core reader. */
    async refreshRead(id, context) {
      if (closed || !context.current()) return;
      await regions.find(region => region.id === id)?.refreshRead?.(context);
    },
    /** Read and style another view while the present one stays mounted and in use. */
    async prepareView(savedProject, params, get) {
      const next = Object.create(ctx, { savedProject: { value: savedProject }, params: { value: params } });
      const scope = new Map();
      if (get) for (const region of regions) await region.read?.(next, get, scope);
      await loadBaseStyles(savedProject, next);
      await stateStyles(savedProject, next);
    },
    // Regions name the family templates their live mount will render; load just those deltas.
    loadBaseStyles,
    loadStateStyles: stateStyles,
    mount(savedProject) {
      if (closed) throw new Error("Regions are closed");
      if (mounted) throw new Error("Regions already mounted");
      viewPreferences.setActor(savedProject.actorId);
      compact.addEventListener("change", resize);
      return mountOwners(savedProject);
    },
    // A script edit can refresh script-side projections, but not the stable
    // project/session data and services captured by the persistent header.
    // With `changed`, the views in it are opened by the same redraw; `settled` is their readiness.
    async remount(savedProject, changed) {
      if (closed || !mounted || pendingRemount) throw new Error("Regions cannot remount");
      const previous = ctx.savedProject;
      const stable = ["project", "headerContext", "requestHeaders", "actorId", "projectSettings", "pictures"];
      if (stable.some(key => !Object.is(previous[key], savedProject[key]))) {
        throw new Error("Script remount cannot change the project receipt");
      }
      const token = {};
      pendingRemount = token;
      views = changed;
      late = [];
      try {
        carried = new Map([...carries].map(([region, save]) => [region, save()]));
        cleanOwners(true);
        if (regions.some(region => region.shouldLoadStyles)) {
          await loadBaseStyles(savedProject);
          if (pendingRemount !== token) throw new Error("Region remount cancelled");
        }
        await stateStyles(savedProject);
        if (pendingRemount !== token) throw new Error("Region remount cancelled");
        await mountOwners(savedProject, true);
        if (pendingRemount !== token) throw new Error("Region remount cancelled");
        for (const region of regions) settles.get(region)?.();
        return { settled: Promise.allSettled(late) };
      } catch (error) {
        // A style or mount failure is terminal for this project. Do not leave
        // the old header or its captured session alive on a failed redraw.
        if (pendingRemount === token) {
          try { close(); } catch (cleanupError) {
            throw new AggregateError([error, cleanupError], "Region remount failed");
          }
        }
        throw error;
      } finally {
        carried = new Map();
        views = undefined;
        if (pendingRemount === token) pendingRemount = undefined;
      }
    },
    dispose,
    // A real teardown also releases what owners keep across mounts.
    close,
  };
}
