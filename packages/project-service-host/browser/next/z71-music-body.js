import { instantiate, variants } from "./z71-music-body.generated.js";

const unset = "Not set";
const frames = value => value === null ? unset : "Frame " + value;
const seconds = value => (value / 1000) + " s";
const fade = (value, legacy = null) => value !== null ? (value === 0 ? "Off" : seconds(value))
  : legacy !== null ? (legacy === 0 ? "Off" : legacy + " frames") : "Default";

// Paths are the explicit slots of the locked S17 body lift, not indexes into
// the live DOM. Chrome comes from the reference; timing comes only from the cue.
function bindings(model) {
  const values = {};
  const put = (path, attrs) => {
    for (const [key, value] of Object.entries(attrs)) values[path + ":" + key] = String(value);
  };
  const text = (path, value) => put(path, { text: value });
  const field = (path, value) => put(path, { "data-f": value });
  text("0.0.0.0.0", model.range ?? "Saved range unavailable");
  field("0.0.0", "tsentence");
  field("0.0.1", "modelink");
  text("0.0.1.0.0", "Fixed length…");
  field("0.1", "lanes");
  text("0.1.0.0.0", "SCRIPT");
  text("0.1.0.1.0.0", "Saved range");
  for (const [i, key, label, value] of [[0, "tIn", "In", model.start], [1, "tOut", "Out", model.end]]) {
    const p = "0.1.1." + i;
    const endpoint = i === 0 ? "timelineIn" : "timelineOut";
    const pinned = model.pins[endpoint];
    const derived = model.derived === endpoint;
    put(p, { "data-f": "pt-" + key, "data-pinned": pinned, "aria-label": "Script " + label + ": " + (value ?? unset) });
    text(p + ".0.0.0.0", label);
    put(p + ".0.2", { title: pinned ? "Pinned" : derived ? "Calculated" : unset });
    text(p + ".0.2.0.0", pinned ? "◆" : "—");
    text(p + ".1.0.0", value ?? unset);
    text(p + ".2.0.0.0", pinned ? "Saved endpoint" : derived ? "Calculated · timing unavailable" : value === null ? unset : "Saved row boundary");
    field(p + ".2.1", "pick-" + key);
    text(p + ".2.1.0.0", "Pick word");
  }
  text("0.1.1.2.1.0.0", "Duration not measured");
  field("0.1.2", "bridge");
  field("0.1.3.0", "wf");
  for (const [i, key, value] of [[1, "In", model.sourceInFrame], [2, "Out", model.sourceOutFrame]]) {
    put("0.1.3.0." + i, { "data-handle": "1", "data-f": "h" + key, "aria-label": "Source " + key + ": " + frames(value) });
  }
  // The lifted ruler has no verified file duration or waveform. Keep its
  // structure, not the sample's time labels, and explicitly name the absence.
  for (let i = 0; i < 3; i++) text("0.1.3.1.0." + i + ".0.0", "—");
  field("0.1.3.1.1", "zoomnote");
  text("0.1.3.1.1.0.0", "Waveform unavailable");
  put("0.1.3.1.2", { "aria-label": "Zoom" });
  for (const [i, f, label, aria] of [[0, "zout", "−", "Zoom out"], [1, "zin", "+", "Zoom in"],
    [2, "zrange", "Fit", "Fit the source range"], [3, "zfit", "Whole", "Show the whole file"]]) {
    const p = "0.1.3.1.2." + i;
    put(p, { "data-f": f, "aria-label": aria });
    text(p + ".0.0", label);
  }
  for (const [i, key, label, value] of [[0, "sIn", "In", model.sourceInFrame], [1, "sOut", "Out", model.sourceOutFrame]]) {
    const p = "0.1.4." + i;
    const derived = model.derived === (i === 0 ? "sourceInFrame" : "sourceOutFrame");
    put(p, { "data-f": "pt-" + key, "data-pinned": value !== null,
      "aria-label": "Source " + label + ": " + (derived ? "Calculated · timing unavailable" : frames(value)) });
    text(p + ".0.0.0.0", label + (i === 0 ? " · I" : " · O"));
    put(p + ".0.2", { "data-f": "sw-" + key, "aria-label": "Pin Source " + label });
    text(p + ".0.2.0", "Pin");
    text(p + ".1.0.0", frames(value));
    text(p + ".2.0.0.0", derived ? "Calculated · timing unavailable" : value === null ? "No saved frame" : "Saved frame");
    field(p + ".2.1", "goto-" + key);
    text(p + ".2.1.0.0", "Go to");
  }
  text("0.1.4.2.1.0.0", model.fixedSourceFrames === null ? "" : model.fixedSourceFrames + " frames");
  text("0.1.5.0.0.0", "SOURCE");
  text("0.1.5.1.0.0", model.selectionDurationMs === null ? "Selection length unavailable" : "Saved selection: " + seconds(model.selectionDurationMs));
  put("0.1.5.2", { "aria-label": "Source view" });
  for (const [i, f, label, title] of [[0, "view-wave", "Waveform", "Waveform unavailable"], [1, "view-trans", "Transcript", "No transcript for this source"]]) {
    const p = "0.1.5.2." + i;
    put(p, { "data-f": f, title });
    text(p + ".0.0", label);
  }
  field("0.2.0", "tmix");
  put("0.2.0.0.0", { "aria-label": "Fades" });
  const note = "z71-fade-note";
  for (const [i, key, label, value] of [[0, "fadeIn", "Fade in", fade(model.fadeInMs)],
    [1, "fade", "Fade out", fade(model.fadeOutMs, model.legacyFadeOutFrames)]]) {
    const p = "0.2.0.0.0." + i;
    const id = "z71-" + key;
    put(p + ".0", { for: id });
    text(p + ".0.0.0", label);
    put(p + ".1.0", { "data-f": "fd-" + key + "-dec", "aria-label": label + " one frame shorter" });
    text(p + ".1.0.0", "−");
    put(p + ".1.1", { id, "data-f": "fd-" + key, "aria-describedby": note, value });
    put(p + ".1.2", { "data-f": "fd-" + key + "-inc", "aria-label": label + " one frame longer" });
    text(p + ".1.2.0", "+");
  }
  text("0.2.0.0.1.0.0", "Audio level");
  put("0.2.0.0.1.1", { "aria-label": "Audio level" });
  for (const [i, key, label] of [[0, "full", "Full"], [1, "low", "Low"]]) {
    const p = "0.2.0.0.1.1." + i;
    field(p, "lvl-" + key);
    text(p + ".0.0", label);
  }
  put("0.2.0.1", { id: note });
  text("0.2.0.1.0.0", "Read-only · Default uses the saved cue's legacy fade" +
    (model.gainDb === null ? "" : " · Gain " + model.gainDb + " dB"));
  field("0.2.1", "tremove");
  text("0.2.1.0.0", "Remove audio cue");
  return values;
}

// The lift tool supports subtree instantiation but not canvas. Build only
// ancestors of that single unsupported node shallowly, then use the normal
// generator for every supported subtree. An empty canvas is not a waveform.
function instantiateBody(document, viewport, values) {
  const canvasPath = "0.1.3.0.0";
  const build = node => {
    if (node.slot) return document.createTextNode(values[node.slot]);
    if (Object.hasOwn(node, "whitespace")) return document.createTextNode(node.whitespace);
    if (node.path === canvasPath && node.tag === "canvas" && !node.supported) {
      const canvas = document.createElementNS(node.namespace, node.tag);
      canvas.setAttribute("aria-hidden", "true");
      canvas.setAttribute("data-df-node", node.path);
      return canvas;
    }
    if (!canvasPath.startsWith(node.path + ".")) return instantiate(document, viewport, values, { path: node.path });
    const el = instantiate(document, viewport, values, { path: node.path, shallow: true });
    el.append(...node.children.map(build));
    return el;
  };
  const variant = variants[viewport];
  if (!variant) throw Error("Unknown music body viewport");
  for (const { key } of variant.slots) {
    if (!Object.hasOwn(values, key)) throw Error("Missing music body binding: " + key);
  }
  return build(variant.tree);
}

export function createMusicBody(document, viewport, model) {
  const root = instantiateBody(document, viewport, bindings(model));
  root.setAttribute("data-z71-music-body", model.id);
  for (const control of root.querySelectorAll("button, input")) {
    control.setAttribute("disabled", "");
    control.disabled = true;
    control.setAttribute("aria-disabled", "true");
    control.setAttribute("tabindex", "-1");
    if (control.tagName.toLowerCase() === "input") control.value = control.getAttribute("value");
  }
  for (const [f, checked] of [["sw-sIn", model.sourceInFrame !== null], ["sw-sOut", model.sourceOutFrame !== null],
    ["lvl-full", model.level === "full"], ["lvl-low", model.level === "low"]]) {
    root.querySelector('[data-f="' + f + '"]').setAttribute("aria-checked", String(checked));
  }
  return root;
}
