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

export async function loadStyles(document, files) {
  const links = [];
  try {
    await Promise.all(files.map(file => new Promise((resolve, reject) => {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = "./" + file;
      link.addEventListener("load", resolve, { once: true });
      link.addEventListener("error", () => reject(new Error("Could not load " + file)), { once: true });
      links.push(link);
      document.head.append(link);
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
      return Promise.all(templates.map(template => loadStateStyles(document, template))).then(() => undefined);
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
