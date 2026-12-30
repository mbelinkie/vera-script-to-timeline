// Read-only capture of locked references, using the gate's renderer and clock.
/* global document, getComputedStyle */
import { styling } from "./normalize.mjs";
import { loadFidelityInputs, verifyReferences, stageDesign, designSideOf, validateStateBook, validateRegionPointerStep, VIEWPORTS, REPOSITORY_ROOT } from "../visual-fidelity.mjs";

export function resolveInput({ references, states }, { design: requested, entry = "default", state = "default", setup }) {
  const matches = references.designs.filter((d) => d.id === requested || Object.values(d.entries ?? {}).includes(requested));
  if (matches.length !== 1) throw Error("Expected a unique locked design ID or entry path");
  const design = matches[0];
  if (requested !== design.id) {
    const actual = Object.keys(design.entries).find((key) => design.entries[key] === requested);
    if (entry !== "default" && entry !== actual) throw Error("Entry path and entry flag disagree");
    entry = actual;
  }
  if (!Object.hasOwn(design.entries, entry)) throw Error("Unknown locked entry");
  if (state !== "default" && !states.states.some((s) => s.id === state && s.design === design.id && s.entry === entry)) {
    throw Error("State does not belong to the locked entry");
  }
  const region = { id: "df-lift", reference: { design: design.id, entry }, design: {}, ...(state === "default" ? {} : { state }) };
  const side = designSideOf(region, states);
  // Optional extra synthetic UI steps for a template not present in the state
  // book fixture. Use the same supported actions and validation as a locked
  // state, without changing the book or the reference. Never used by the gate.
  if (setup !== undefined) {
    const base = states.states.find((candidate) => candidate.id === state);
    if (!base || !Array.isArray(setup) || !setup.length) throw Error("Extra setup requires a named state and nonempty steps");
    const pointer = setup.at(-1)?.action === "pointer-preview" ? setup.at(-1) : null;
    if (pointer) validateRegionPointerStep("lift preview", pointer);
    const ordinary = pointer ? setup.slice(0, -1) : setup;
    const extended = { ...base, setup: [...(base.setup ?? []), ...ordinary] };
    validateStateBook({ schemaVersion: 1, states: [extended] }, references);
    side.setup = pointer ? [...extended.setup, pointer] : extended.setup;
  }
  // A design is captured only at the sizes it was designed at (Table: 1280x800).
  const viewports = design.viewports ?? Object.keys(VIEWPORTS);
  if (!viewports.length || viewports.some((viewport) => !Object.hasOwn(VIEWPORTS, viewport))) throw Error("Unknown design viewport");
  return { design, entry, state, side, viewports };
}

// Keep the trial's typed layout values rather than freezing used track sizes.
export const layoutProperties = ["width", "height", "inline-size", "block-size", "grid-template-columns", "grid-template-rows",
  "left", "right", "top", "bottom", "inset-inline-start", "inset-inline-end", "inset-block-start", "inset-block-end", "line-height"];
export const rowSelector = "[data-occ][data-logical], [data-orow]";

export function captureDocument({ selector, allRows, frame, shell = false, layout, rowSelector, propertyPattern, expectedSize, stopAt = [], verifyFrame = false }) {
  const accepted = new RegExp(propertyPattern, "u");
  const styleFor = (element, pseudo, typed = false, custom = false) => {
    const computed = getComputedStyle(element, pseudo);
    const values = {};
    for (const key of computed) {
      const value = computed.getPropertyValue(key);
      // Keep the fact of an external image, not megabytes of fixture bytes.
      if (/(?:url\s*\(|image-set\s*\(|(?:data|blob|https?|javascript):)/iu.test(value)) {
        values[key] = "url([omitted])";
      } else if (accepted.test(key) || key === "content" || (custom && key.startsWith("--"))) {
        values[key] = value;
      }
    }
    if (typed) for (const property of layout) {
      const value = element.computedStyleMap().get(property);
      if (value) values[property] = String(value);
    }
    return values;
  };
  const matchedBoundaries = new Set();
  const walk = (element, shallow = false, root = true) => {
    const boundaries = stopAt.filter((selector) => element.matches(selector));
    if (root && boundaries.length) throw Error("Shell boundary must be inside the selected root");
    for (const selector of boundaries) matchedBoundaries.add(selector);
    const boundary = boundaries.length > 0;
    const box = element.getBoundingClientRect();
    const pseudo = {};
    for (const name of ["::before", "::after"]) {
      const content = getComputedStyle(element, name).content;
      if (content && !["none", "normal"].includes(content)) pseudo[name] = styleFor(element, name);
    }
    return {
      tag: element.localName, namespace: element.namespaceURI,
      attrs: Object.fromEntries([...element.attributes].map((a) => [a.name, a.value])),
      styles: styleFor(element, null, true, root), pseudo,
      box: { x: box.x, y: box.y, width: box.width, height: box.height },
      ...(boundary ? { boundary: true } : {}),
      children: shallow || boundary ? [] : [...element.childNodes].flatMap((child) =>
        child.nodeType === 1 ? [walk(child, false, false)] : child.nodeType === 3 ? [{ text: child.textContent }] : []),
    };
  };
  const screen = allRows || frame || verifyFrame ? document.querySelector('[data-frame="1"]') : null;
  if (verifyFrame && !screen) throw Error("Missing locked outer frame");
  if (screen) {
    const { width, height } = screen.getBoundingClientRect();
    if (Math.abs(width - expectedSize.width) > 0.01 || Math.abs(height - expectedSize.height) > 0.01) {
      throw Error("Locked outer frame size does not match requested viewport: " + width + " × " + height);
    }
  }
  if (allRows) {
    if (!screen) throw Error("Missing locked outer frame");
    const roots = [...screen.querySelectorAll(rowSelector)].filter((e) => !e.parentElement.closest(rowSelector));
    if (!roots.length) throw Error("No top-level row occurrences found");
    const bands = [...screen.querySelectorAll("[data-rowband]")].filter((e) => !e.parentElement.closest("[data-rowband]"));
    const orphanBands = bands.filter((e) => !roots.some((r) => r.contains(e)));
    if (orphanBands.length) throw Error("Row bands outside the occurrence inventory: " + orphanBands.length);
    return { occurrenceCount: roots.length, bandCount: bands.length, rows: roots.map((root, index) => ({
      index, kind: root.hasAttribute("data-occ") ? "occurrence" : "omission-summary",
      occurrence: root.getAttribute("data-occ") ?? root.getAttribute("data-orow"),
      logical: root.getAttribute("data-logical") ?? root.getAttribute("data-orow"),
      bands: bands.filter((band) => root.contains(band)).length,
      root: walk(root),
    })) };
  }
  const roots = document.querySelectorAll(selector);
  if (roots.length !== 1) throw Error("Selector must match exactly one element; got " + roots.length);
  const root = walk(roots[0], frame || shell);
  for (const selector of stopAt) if (!matchedBoundaries.has(selector)) {
    throw Error("Shell boundary not reached: " + selector);
  }
  return { root, ...(frame ? { body: walk(document.body, true) } : {}) };
}

const captureResources = {
  loadFidelityInputs, verifyReferences, stageDesign,
  loadRenderer: () => import("../visual-fidelity-capture.mjs"),
  async launchBrowser(args) {
    const { chromium } = await import("playwright");
    return chromium.launch({ headless: true, args });
  },
};

export async function withCapture(use, resources = captureResources) {
  let inputs, renderer, server, browser;
  const staged = new Map();
  try {
    return await use(async (options) => {
      inputs ??= await resources.loadFidelityInputs();
      const resolved = resolveInput(inputs, options);
      if (!renderer) {
        // The checkout is read-only for this session. Verify the entire lock
        // before retaining any staged design, and start fresh for each job.
        const verification = await resources.verifyReferences(inputs.references);
        if (!verification.pass) throw Error("Locked reference verification failed:\n" + verification.problems.join("\n"));
        renderer = await resources.loadRenderer();
      }
      if (!staged.has(resolved.design.id)) {
        staged.set(resolved.design.id, await resources.stageDesign(resolved.design, { stagingRoot: renderer.STAGING_ROOT }));
      }
      if (!browser) {
        server = await renderer.startStaticServer(REPOSITORY_ROOT);
        browser = await resources.launchBrowser(renderer.LAUNCH_ARGS);
      }
      return await captureViewports(options, inputs, resolved, { renderer, browser, server, staged });
    });
  } finally {
    try { await browser?.close(); } finally { await server?.close(); }
  }
}

export function capture(options) {
  return withCapture(run => run(options));
}

async function captureViewports(options, inputs, resolved, { renderer, browser, server, staged }) {
  const { openDesign, pauseClock, settle } = renderer;
  // Settle the named screen rather than rasterizing a potentially very tall
  // scrolling descendant just to capture its shallow shell.
  const stateFrame = inputs.states.states.find((state) => state.id === resolved.state)?.frame ?? null;
  const settleSelector = options.allRows || options.frame || options.setup ? '[data-frame="1"]' :
    options.shell ? stateFrame : options.selector;
  const snapshots = [];
  for (const viewport of resolved.viewports) {
    const side = resolved.side;
    // r29 has no named state book entry; its original prototype has the same
    // explicit size switch as r36, not an outer browser resize.
    const legacyS03 = resolved.design.id === "s03-r29" && resolved.state === "default";
    const opened = await openDesign(browser, server, inputs.references, staged, legacyS03 ? {
      ...side, window: { width: 1600, height: 1000 },
      viewportSetup: { "1024x768": [{ action: "click", target: { role: "button", name: "1024 × 768", nth: 0 } }] },
    } : side, viewport, options.allRows || options.frame || options.setup ? '[data-frame="1"]' :
      // A popup the state's own steps open (a tooltip, a panel) only exists after them.
      side.setup?.length && stateFrame ? stateFrame : options.selector);
    try {
      // A setup click leaves the pointer on its target; park it so no :hover is recorded,
      // unless the setup (state book or recipe) hovers on purpose (z32 reselect).
      if (!(side.setup ?? []).some((step) => ["hover", "pointer-preview"].includes(step.action))) await opened.page.mouse.move(0, 0);
      await pauseClock(opened.page);
      const settled = await settle(opened.page, settleSelector);
      if (!settled.stable) throw Error("Locked design did not settle at " + viewport);
      const snapshot = await opened.page.evaluate(captureDocument, {
        selector: options.selector, allRows: options.allRows, frame: options.frame, shell: options.shell, layout: layoutProperties, rowSelector, propertyPattern: styling.source, expectedSize: VIEWPORTS[viewport], stopAt: options.stopAt ?? [], verifyFrame: options.setup !== undefined,
      });
      snapshots.push({ viewport, ...snapshot });
    } finally { await opened.context.close(); }
  }
  return snapshots;
}
