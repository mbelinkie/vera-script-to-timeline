const stylePattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)*\.css$/u;

// Mount order follows the generated index; cascade order is independent.
export function orderedStyles(regions) {
  const ids = new Set(), orders = new Set(), assets = new Set();
  for (const region of regions) {
    if (typeof region.id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(region.id) || ids.has(region.id)
      || typeof region.mount !== "function"
      || (region.prepare !== undefined && typeof region.prepare !== "function")
      || (region.shouldLoadStyles !== undefined && typeof region.shouldLoadStyles !== "function")) {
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

export async function loadStyles(document, files, before = () => null) {
  const links = [];
  try {
    await Promise.all(files.map(file => new Promise((resolve, reject) => {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = "./" + file;
      link.addEventListener("load", resolve, { once: true });
      link.addEventListener("error", () => reject(new Error("Could not load " + file)), { once: true });
      links.push(link);
      const anchor = before(file);
      if (anchor) anchor.before(link);
      else document.head.append(link);
    })));
  } catch (error) {
    for (const link of links) link.remove();
    throw error;
  }
}

const stateStyles = new WeakMap();
// A family's states share one base stylesheet; the live page loads only the delta of
// the state it renders. The delta goes right after the base, where the previous
// per-state stylesheet sat, so it stays ahead of the region's handwritten CSS.
export function loadStateStyles(document, template) {
  const files = template?.styleFiles;
  if (!files || typeof files.base !== "string" || !(files.delta === null || typeof files.delta === "string")) {
    throw new Error("Not a family template");
  }
  if (files.delta === null) return Promise.resolve();
  if (!stylePattern.test(files.delta)) throw new Error("Invalid CSS: " + files.delta);
  const loaded = stateStyles.get(document) ?? new Map();
  stateStyles.set(document, loaded);
  if (loaded.has(files.delta)) return loaded.get(files.delta);
  const anchor = document.head.querySelector(`link[href="./${files.base}"]`);
  if (!anchor) throw new Error("Base stylesheet is not loaded: " + files.base);
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = "./" + files.delta;
  const ready = new Promise((resolve, reject) => {
    link.addEventListener("load", resolve, { once: true });
    link.addEventListener("error", () => {
      link.remove();
      loaded.delete(files.delta);
      reject(new Error("Could not load " + files.delta));
    }, { once: true });
  });
  loaded.set(files.delta, ready);
  anchor.after(link);
  return ready;
}

export function createRegionRuntime({ document, frame, status, compact, params, edits }, regions) {
  const slots = new Map();
  const disposals = [];
  const resizes = [];
  let mounted = false;
  let allStyles;
  const loadedBases = new Set();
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
  function forProject(savedProject, action) {
    const previous = ctx.savedProject;
    ctx.savedProject = savedProject;
    try { return action(); }
    finally { ctx.savedProject = previous; }
  }
  function styleRegions() {
    return regions.filter(region => region.shouldLoadStyles === undefined
      || (ctx.savedProject != null && region.shouldLoadStyles(ctx)));
  }
  // Initial load and edit remounts are sequential. Keep successful bases for
  // the life of this runtime; insert missing ones ahead of any later base
  // (and its family delta) so a late mount cannot change the cascade.
  async function loadBaseStyles(savedProject) {
    if (!allStyles) throw new Error("Regions not prepared");
    const wanted = forProject(savedProject, () => new Set(styleRegions().flatMap(region => region.styles)));
    const missing = allStyles.filter(file => wanted.has(file) && !loadedBases.has(file));
    await loadStyles(document, missing, file => {
      for (const later of allStyles.slice(allStyles.indexOf(file) + 1)) {
        const anchor = document.head.querySelector(`link[href="./${later}"]`);
        if (anchor) return anchor;
      }
      return null;
    });
    // Only cache the whole batch after all links load. loadStyles removes
    // the new batch on failure, leaving earlier bases and deltas untouched.
    for (const file of missing) loadedBases.add(file);
  }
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
      allStyles = orderedStyles(regions);
      for (const region of regions) region.prepare?.(ctx);
      return allStyles;
    },
    loadBaseStyles,
    // Regions name the family templates their live mount will render; load just those deltas.
    loadStateStyles(savedProject) {
      const templates = forProject(savedProject, () =>
        styleRegions().flatMap(region => region.styleStates?.(ctx) ?? []));
      return Promise.all(templates.map(template => loadStateStyles(document, template))).then(() => undefined);
    },
    mount(savedProject) {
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
  };
}
