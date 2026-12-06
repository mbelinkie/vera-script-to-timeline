// Mount order follows the generated index; cascade order is independent.
export function orderedStyles(regions) {
  const ids = new Set(), orders = new Set(), assets = new Set();
  for (const region of regions) {
    if (typeof region.id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(region.id) || ids.has(region.id)
      || typeof region.mount !== "function"
      || (region.prepare !== undefined && typeof region.prepare !== "function")) {
      throw new Error("Invalid or duplicate region: " + region.id);
    }
    ids.add(region.id);
    if (!Number.isSafeInteger(region.styleOrder) || orders.has(region.styleOrder)
      || !Array.isArray(region.styles) || !region.styles.length) {
      throw new Error("Invalid or duplicate style order: " + region.styleOrder);
    }
    orders.add(region.styleOrder);
    for (const file of region.styles) {
      if (typeof file !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)*\.css$/u.test(file)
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

export function createRegionRuntime({ document, frame, status, compact, params }, regions) {
  const slots = new Map();
  const disposals = [];
  const resizes = [];
  let mounted = false;
  const resize = () => { for (const render of resizes) render(); };
  const ctx = {
    document, frame, compact, params, slots,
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
    mount(savedProject) {
      if (mounted) throw new Error("Regions already mounted");
      ctx.savedProject = savedProject;
      compact.addEventListener("change", resize);
      try {
        for (const region of regions) region.mount(ctx);
        mounted = true;
      } catch (error) {
        try { dispose(); } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], "Region mount failed");
        }
        throw error;
      }
    },
    dispose,
  };
}
