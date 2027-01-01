// S17 r11's live Trim and timing panel. The lifted 2a body keeps its look; this
// writes one saved sound's verified values into it and draws the other states
// with r11's own values. Nothing here saves: gestures call `actions`.
import { parseDuration, rulerTicks, trimModel, visibleFrames, windowAt, zoomed } from "./z71-trim-model.js";

const GOLD = "#c49b50", VIOLET = "#b3a4ea";
const PEAKS_PER_SECOND = 480;
const style = (el, values) => { if (el) Object.assign(el.style, values); return el; };
const make = (document, tag, attrs, values, text) => {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs ?? {})) el.setAttribute(name, String(value));
  if (text !== undefined) el.append(document.createTextNode(text));
  return style(el, values ?? {});
};
// The design wraps the words it fills in inside a span of their own.
const said = (document, tag, attrs, values, words) => {
  const el = make(document, tag, attrs, values);
  el.append(make(document, "span", {}, {}, words));
  return el;
};
// The lift keeps the design's own inner text element; write there, not over it.
const leaf = el => el?.children.length === 1 && el.children[0].tagName ? leaf(el.children[0]) : el;
const text = (el, value) => { const node = leaf(el); if (node && node.textContent !== value) node.textContent = value; };

function pinSwitch(document, key, on, side) {
  const node = make(document, "button", { type: "button", role: "switch", "data-f": "sw-" + key, "aria-checked": on,
    "aria-label": "Pin " + (key[0] === "t" ? "Script " : "Source ") + side },
  { display: "flex", alignItems: "center", gap: "4px", padding: "0", border: "0", background: "none", cursor: "pointer",
    font: "600 10.5px/1 Inter, sans-serif", color: on ? "#f4e1b9" : "#9aa1ab" }, "Pin");
  const track = make(document, "span", {}, { position: "relative", display: "inline-block", width: "24px", height: "13px",
    borderRadius: "999px", background: on ? GOLD : "#2f3540" });
  track.append(make(document, "span", {}, { position: "absolute", top: "2px", [on ? "right" : "left"]: "2px",
    background: on ? "#17120a" : "#9aa1ab", width: "9px", height: "9px", borderRadius: "50%" }));
  node.append(track);
  return node;
}
const pinnedBadge = document => said(document, "span", { title: "Pinned" }, { padding: "1px 6px", borderRadius: "999px",
  background: GOLD, color: "#17120a", font: "700 10px/1.2 Inter, sans-serif" }, "◆");

/** Port of r11's drawWave: one column per device pixel, the played part in violet. */
export function drawWaveform(canvas, peaks, model, visible, fades) {
  const view = canvas.ownerDocument.defaultView, ratio = view.devicePixelRatio || 1;
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) return;
  canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
  const ink = canvas.getContext("2d"), W = canvas.width, H = canvas.height, middle = H / 2;
  const x = frame => (frame - visible.start) / visible.span * W;
  const from = Math.max(0, x(model.source.in)), to = Math.min(W, x(model.source.out));
  if (to > from) { ink.fillStyle = "rgba(179,164,234,0.14)"; ink.fillRect(from, 0, to - from, H); }
  if (width / visible.span >= 6) {
    ink.fillStyle = "#1f242c";
    for (let frame = Math.ceil(visible.start); frame <= visible.start + visible.span; frame++) ink.fillRect(Math.round(x(frame)), 0, 1, H);
  }
  const perFrame = PEAKS_PER_SECOND * model.rate.denominator / model.rate.numerator;
  for (let column = 0; peaks && column < W; column++) {
    const frame = visible.start + column / W * visible.span;
    const first = Math.floor(frame * perFrame);
    const last = Math.max(first + 1, Math.ceil((visible.start + (column + 1) / W * visible.span) * perFrame));
    let low = 127, high = -127;
    for (let i = first; i < last && i * 2 + 1 < peaks.length; i++) {
      low = Math.min(low, peaks[i * 2]); high = Math.max(high, peaks[i * 2 + 1]);
    }
    if (high < low) continue;
    ink.fillStyle = frame >= model.play.in && frame < model.play.out ? "#c9bdf2"
      : frame >= model.source.in && frame < model.source.out ? "#7a6ca8" : "#4a515c";
    const top = middle - high / 127 * middle * 0.92, bottom = middle - low / 127 * middle * 0.92;
    ink.fillRect(column, top, 1, Math.max(1, bottom - top));
  }
  for (const [start, end, up] of [[model.play.in, model.play.in + fades.fadeInMs, true], [model.play.out - fades.fadeOutMs, model.play.out, false]]) {
    const a = x(start), b = x(end);
    if (start === end || b <= 0 || a >= W) continue;
    const high = H * 0.06, low = H * 0.94;
    ink.strokeStyle = ink.fillStyle = "#f2efe8"; ink.lineWidth = 1.5 * ratio;
    ink.beginPath(); ink.moveTo(a, up ? low : high); ink.lineTo(b, up ? high : low); ink.stroke();
    ink.fillRect((up ? b : a) - 2 * ratio, high - 2 * ratio, 4 * ratio, 4 * ratio);
  }
}

/**
 * Paint `cue` into the mounted panel and wire its controls.
 * `ui` outlives a redraw: { view, playhead, touch, moved }. `actions` answers:
 * source(side, frame), pin(key), mode(), keep(choice), pick(key), fade(key, frames),
 * play(scope), loop(), stop(), undo(), note(text).
 */
export function createTrimPanel({ document, root, body, basis, cue, geometry, ui, actions, enable, idle }) {
  const model = trimModel(basis, cue, geometry), { tc, sourceFrames, fps } = model;
  const find = name => root.querySelector('[data-f="' + name + '"]');
  const at = path => body.querySelector('[data-df-node="' + path + '"]');
  const ready = fn => event => { if (idle()) fn(event); };
  const on = (el, name, fn) => { if (el) { enable(el); el.addEventListener(name, ready(fn)); } return el; };
  let peaks = null;
  ui.playhead = Math.max(0, Math.min(sourceFrames, ui.playhead ?? model.play.in));

  body.setAttribute("data-z71-live", "");
  text(find("tsrcid"), model.heading);
  text(find("tsentence"), model.sentence);
  const link = find("modelink");
  text(link, model.fixed ? "Back to range" : "Fixed length…");
  on(link, "click", () => actions.mode());
  const heading = link?.parentElement;
  if (model.fixed) find("tsentence")?.before?.(make(document, "span", { "data-f": "fixedtag" }, { flex: "none", marginTop: "1px",
    padding: "2px 6px", border: "1px solid " + GOLD, borderRadius: "4px", background: "#262117", color: "#f4e1b9",
    font: "700 10px/1.2 Inter, sans-serif", letterSpacing: ".04em" }, "FIXED LENGTH"));
  const alert = (name, head, detail) => {
    const box = make(document, "div", { "data-f": name, role: "status" }, { display: "grid", gap: "4px", borderRadius: "6px",
      padding: "10px 11px", border: "1.5px solid #c98a82", background: "#2a1c1b" });
    box.append(said(document, "span", {}, { font: "700 13px/1.35 Inter, sans-serif", color: "#f6d9d4" }, head),
      said(document, "span", {}, { font: "400 11.5px/1.45 Inter, sans-serif", color: "#e3c7c2", textWrap: "pretty" }, detail));
    heading?.before?.(box);
  };
  if (model.fadesTooLong) alert("tfadelong", "⚠ The fades are longer than this cue allows",
    "Each fade can be at most half the cue: " + model.dur(model.maxFade) + " here. Shorten them before you build.");
  if (model.warning) alert("tshort", model.warning.head, model.warning.text);

  // r11: once both source points have been set in a range, offer to keep both.
  const touch = ui.touch, offered = !model.fixed && touch && touch.in < touch.out &&
    touch[model.anchor] === model.source[model.anchor];
  if (!offered && touch && touch[model.anchor] !== model.source[model.anchor]) ui.touch = null;
  if (offered) {
    const offer = make(document, "div", { "data-f": "offer", role: "status" }, { display: "grid", gap: "7px", padding: "8px 10px",
      border: "1px solid #6f6497", borderRadius: "6px", background: "#191826" });
    offer.append(make(document, "span", {}, { font: "500 12px/1.45 Inter, sans-serif", color: "#e7e4dd", textWrap: "pretty" },
      "You set both source points, " + tc(touch.in) + "–" + tc(touch.out) + " (" + model.dur(touch.out - touch.in) +
      "). A range pins only one. Make it a fixed length (Script Out becomes VERA), or keep the range and choose which point stays."));
    const row = make(document, "div", {}, { display: "flex", gap: "6px", flexWrap: "wrap" });
    for (const [name, choice, label] of [["offer-fixed", "fixed", "Make fixed length"], ["offer-keep-in", "in", "Keep Source In " + tc(touch.in)],
      ["offer-keep-out", "out", "Keep Source Out " + tc(touch.out)]]) {
      const main = choice === "fixed";
      const button = make(document, "button", { type: "button", "data-f": name }, { height: "26px", padding: "0 11px", borderRadius: "6px",
        cursor: "pointer", border: main ? "0" : "1px solid #2f3540", background: main ? GOLD : "#1c2028",
        color: main ? "#17120a" : "#e7e4dd", font: (main ? 700 : 600) + " 11.5px/1 Inter, sans-serif" }, label);
      on(button, "click", () => actions.keep(choice));
      row.append(button);
    }
    offer.append(row);
    heading?.after?.(offer);
  }

  // Script and Source points. r11 marks a point the mode pins with ◆ and gives a chooser the Pin switch.
  text(at("0.1.0.1.0"), model.fixed ? "Pin one · VERA calculates the other" : "Both pinned by the range");
  text(at("0.1.5.1.0"), model.fixed ? "Both pinned by the fixed length" : "Pin one · VERA calculates the other");
  for (const [group, points, chooses] of [["0.1.1", model.script, model.fixed], ["0.1.4", model.sources, !model.fixed]]) {
    points.forEach((point, i) => {
      const path = group + "." + i, box = at(path);
      box.setAttribute("data-pinned", String(point.pinned));
      box.setAttribute("aria-label", point.aria);
      style(box, point.pinned ? { border: "1px solid #3a4048", background: "#1a1e25" } : { border: "1.5px dashed #6f6497", background: "#17151f" });
      text(at(path + ".0.0.0"), point.label);
      text(at(path + ".1.0"), point.value);
      for (const node of [at(path + ".1"), at(path + ".1.0")]) style(node, { color: point.pinned ? "#f2efe8" : "#d9cbea" });
      text(at(path + ".2.0.0"), point.sub);
      const mark = chooses ? pinSwitch(document, point.key, point.pinned, point.label.split(" ")[0]) : pinnedBadge(document);
      at(path + ".0.2")?.replaceWith(mark);
      if (chooses) on(mark, "click", () => actions.pin(point.key));
      const button = at(path + ".2.1");
      if (group === "0.1.4") on(button, "click", () => goTo(point.frame));
      else if (point.pinned) on(button, "click", () => actions.pick(point.key));
      else button?.remove();
    });
  }
  // Solid between two pins; fading toward the point VERA works out.
  const bar = (solid, fromIn) => ({ background: solid ? VIOLET
    : "linear-gradient(to " + (fromIn ? "right" : "left") + ", " + VIOLET + " 0%, rgb(179 164 234 / 55%) 35%, rgb(179 164 234 / 0%) 100%)" });
  style(at("0.1.1.2.0"), bar(!model.fixed, model.pinned.tIn));
  text(at("0.1.1.2.1.0"), model.scriptLength);
  style(at("0.1.4.2.0"), bar(model.fixed, model.pinned.sIn));
  text(at("0.1.4.2.1.0"), model.sourceLength);

  // Waveform is the view on show. Transcript stays a plain disabled button, as r11 has it.
  enable(find("view-wave"))?.removeAttribute("title");
  find("view-trans")?.removeAttribute("aria-disabled");

  // Waveform, handles, bridge, ruler and zoom.
  // The lift can't carry a canvas or an auto margin; both have r11's own values.
  style(at("0.1.5.2"), { marginLeft: "auto" });
  const wave = find("wf"), canvas = style(body.querySelector("canvas"), { position: "absolute", left: "0", top: "0", width: "100%", height: "100%", display: "block" }), head = at("0.1.3.0.3"), ruler = at("0.1.3.1.0");
  const percent = frame => { const { start, span } = visibleFrames(ui.view, sourceFrames); return (frame - start) / span * 100; };
  const edges = [["In", "hIn", model.source.in, model.pinned.sIn], ["Out", "hOut", model.source.out, model.pinned.sOut]];
  if (model.edgeNote) canvas?.after?.(said(document, "span", { "data-f": "edgenote" }, { position: "absolute", [model.edgeNote.side]: "4px",
    bottom: "3px", padding: "1px 5px", borderRadius: "3px", background: "#2a1c1b", border: "1px solid #c98a82", color: "#f6d9d4",
    font: "600 10px/1.3 Inter, sans-serif", zIndex: "1" }, model.edgeNote.text));
  const placeHandle = (handle, side, frame, pinned) => {
    const left = percent(frame), line = pinned ? "3px solid " + GOLD : "2px dashed " + VIOLET, start = side === "In";
    style(handle, { display: left < -0.5 || left > 100.5 ? "none" : "block", left: "calc(" + left.toFixed(3) + "% - " + (start ? 1 : 9) + "px)",
      filter: "drop-shadow(0 0 1px rgb(0 0 0 / 80%))", borderTop: line, borderBottom: line, borderLeft: start ? line : "0", borderRight: start ? "0" : line });
  };
  function drawHead() {
    const left = percent(ui.playhead);
    style(head, { left: "calc(" + left.toFixed(3) + "% - 1px)", display: left < 0 || left > 100 ? "none" : "block" });
    const label = find("phlabel");
    if (label) { text(label, ui.silent ?? tc(ui.playhead)); label.setAttribute("aria-label", "Source playhead " + tc(ui.playhead)); }
  }
  function drawView() {
    const visible = visibleFrames(ui.view, sourceFrames), whole = visible.span >= sourceFrames;
    for (const [side, name, frame, pinned] of edges) placeHandle(find(name), side, frame, pinned);
    for (const old of [...wave?.querySelectorAll("[data-z71-off]") ?? []]) old.remove();
    for (const [side, , frame, pinned] of edges) {
      const before = frame < visible.start;
      if (!before && frame <= visible.start + visible.span) continue;
      const label = side + " " + tc(frame);
      const off = make(document, "button", { type: "button", "data-handle": "1", "data-z71-off": side, "data-f": "off-" + side.toLowerCase(),
        "aria-label": "Source " + label + " is off screen to the " + (before ? "left" : "right") + ". Show it." },
      { position: "absolute", zIndex: "4", height: "18px", padding: "0 5px", borderRadius: "3px", font: "700 10px/1 ui-monospace, Menlo, monospace",
        cursor: "pointer", whiteSpace: "nowrap", top: side === "In" ? "3px" : "27px", [before ? "left" : "right"]: "3px",
        background: pinned ? GOLD : "#17151f", color: pinned ? "#17120a" : "#d9cbea", border: pinned ? "0" : "1.5px dashed " + VIOLET },
      before ? "◂ " + label : label + " ▸");
      on(off, "click", () => { ui.view = windowAt(frame - visible.span / 2, visible.span, sourceFrames, fps); drawView(); });
      wave.append(off);
    }
    const [left, right] = edges.map(([, , frame]) => Math.max(0, Math.min(100, percent(frame))).toFixed(2));
    at("0.1.2.0")?.setAttribute("points", "17,0 83,0 " + right + ",26 " + left + ",26");
    for (const [path, x, pinned] of [["0.1.2.1", left, model.pinned.tIn], ["0.1.2.2", right, model.pinned.tOut]]) {
      const line = at(path);
      line?.setAttribute("x2", x);
      style(line, { vectorEffect: "non-scaling-stroke", stroke: pinned ? GOLD : VIOLET, strokeDasharray: pinned ? "none" : "4 3" });
    }
    if (ruler) {
      for (const old of [...ruler.children]) old.remove();
      for (const { left: x, text: label } of rulerTicks(visible, wave?.clientWidth || 514, fps)) {
        ruler.append(said(document, "span", { "data-z71-tick": "" }, { position: "absolute", top: "0", left: x.toFixed(2) + "%", paddingLeft: "3px",
          borderLeft: "1px solid #3a4048", font: "500 10px/14px ui-monospace, Menlo, monospace", color: "#8b929e", whiteSpace: "nowrap" }, label));
      }
    }
    text(find("zoomnote"), whole ? "Whole file" : model.dur(visible.span) + " shown" + (visible.span <= 2 * fps ? " · frame level" : ""));
    if (canvas?.getContext) drawWaveform(canvas, peaks, model, visible, model.fades);
    drawHead();
  }
  function goTo(frame) {
    actions.stop();
    ui.playhead = Math.max(0, Math.min(sourceFrames, Math.round(frame)));
    const visible = visibleFrames(ui.view, sourceFrames);
    if (ui.view && (ui.playhead < visible.start || ui.playhead > visible.start + visible.span)) {
      ui.view = windowAt(ui.playhead - visible.span / 2, visible.span, sourceFrames, fps);
      drawView();
    } else drawHead();
  }
  const zoom = view => { ui.view = view; drawView(); };
  on(find("zout"), "click", () => zoom(zoomed(ui.view, sourceFrames, fps, ui.playhead, -1)));
  on(find("zin"), "click", () => zoom(zoomed(ui.view, sourceFrames, fps, ui.playhead, 1)));
  on(find("zrange"), "click", () => {
    const length = model.source.out - model.source.in, room = Math.max(6, Math.round(length * 0.08));
    zoom(windowAt(model.source.in - room, length + 2 * room, sourceFrames, fps));
  });
  on(find("zfit"), "click", () => zoom(null));

  const frameAt = clientX => {
    const box = wave.getBoundingClientRect(), { start, span } = visibleFrames(ui.view, sourceFrames);
    return start + (clientX - box.left) / box.width * span;
  };
  // A fixed length keeps its points in order; a range lets either point go anywhere in the file.
  const limit = (side, frame) => side === "In"
    ? Math.max(0, Math.min(model.fixed ? model.source.out - 1 : sourceFrames - 1, Math.round(frame)))
    : Math.max(model.fixed ? model.source.in + 1 : 1, Math.min(sourceFrames, Math.round(frame)));
  const setSource = (side, frame) => {
    const next = limit(side, frame), pinned = model.pinned["s" + side];
    if (!pinned || next !== model.source[side.toLowerCase()]) actions.source(side, next);
  };
  for (const [side, name, frame, pinned] of edges) {
    const handle = find(name);
    if (!handle) continue;
    enable(handle);
    handle.setAttribute("aria-label", "Source " + side + (pinned ? ", pinned, " : ", calculated by VERA, ") + tc(frame) +
      ". Drag, or ← → one frame, Shift one second" + (pinned ? "." : "; moving it pins it."));
    handle.addEventListener("keydown", ready(event => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault(); event.stopPropagation();
      setSource(side, frame + (event.key === "ArrowRight" ? 1 : -1) * (event.shiftKey ? fps : 1));
    }));
    let drag = null;
    const cancel = () => { if (drag === null) return; drag = null; placeHandle(handle, side, frame, pinned); };
    handle.addEventListener("pointerdown", ready(event => {
      if (event.button !== 0 || drag !== null) return;
      event.preventDefault(); event.stopPropagation(); actions.stop();
      handle.focus({ preventScroll: true }); handle.setPointerCapture(event.pointerId); drag = event.pointerId;
    }));
    handle.addEventListener("pointermove", ready(event => {
      if (drag === event.pointerId) placeHandle(handle, side, limit(side, frameAt(event.clientX)), true);
    }));
    // One drag is one saved edit, and one Undo.
    handle.addEventListener("pointerup", ready(event => {
      if (drag !== event.pointerId) return;
      const next = limit(side, frameAt(event.clientX));
      cancel();
      if (next !== frame) setSource(side, next);
    }));
    handle.addEventListener("lostpointercapture", cancel);
    handle.addEventListener("pointercancel", cancel);
  }
  wave?.addEventListener("pointerdown", ready(event => {
    if (event.button !== 0 || event.target.closest?.("[data-handle]")) return;
    event.preventDefault();
    goTo(frameAt(event.clientX));
    wave.setPointerCapture(event.pointerId);
    const move = next => goTo(frameAt(next.clientX));
    wave.addEventListener("pointermove", move);
    wave.addEventListener("lostpointercapture", () => wave.removeEventListener("pointermove", move), { once: true });
  }));

  // Fades. Frames, seconds or both; one committed change is one Undo.
  for (const [key, name] of [["fadeInMs", "fadeIn"], ["fadeOutMs", "fade"]]) {
    const input = find("fd-" + name), saved = model.fades[key], shown = saved ? model.dur(saved) : "Off";
    if (!input) continue;
    enable(input);
    input.value = shown;
    const save = frames => { const next = Math.max(0, Math.min(model.maxFade, frames)); if (next !== saved) actions.fade(key, next); };
    input.addEventListener("focus", () => input.select?.());
    input.addEventListener("change", ready(() => {
      const frames = parseDuration(input.value, fps);
      input.value = shown;
      if (frames === null) actions.note("Type frames (12), seconds (1.5 s) or 1 s 6 f. 0 turns the fade off.");
      else save(frames);
    }));
    input.addEventListener("keydown", ready(event => {
      if (event.key === "Escape" && input.value !== shown) { event.preventDefault(); event.stopPropagation(); input.value = shown; }
      else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        save(saved + (event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? fps : 1));
      }
    }));
    on(find("fd-" + name + "-dec"), "click", () => save(saved - 1));
    on(find("fd-" + name + "-inc"), "click", () => save(saved + 1));
  }

  // Transport.
  for (const [name, fn] of [["step-back", () => goTo(ui.playhead - 1)], ["step-fwd", () => goTo(ui.playhead + 1)],
    ["play", () => actions.play("source")], ["prange", () => actions.play("range")], ["loop", () => actions.loop()],
    ["set-in", () => setSource("In", ui.playhead)], ["set-out", () => setSource("Out", ui.playhead)]]) {
    const button = on(find(name), "click", fn);
    button?.setAttribute("title", button.getAttribute("aria-label"));
  }
  root.addEventListener("keydown", ready(event => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.target.closest?.("input, [data-handle]")) return;
    const name = { " ": "play", p: "prange", l: "loop", i: "set-in", o: "set-out" }[event.key.toLowerCase()];
    if (name === "play" && event.target.closest?.('[role="switch"]')) return;
    if (name) { event.preventDefault(); event.stopPropagation(); find(name)?.click(); }
    else if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && !event.target.closest?.('[role="radiogroup"]')) {
      event.preventDefault(); event.stopPropagation();
      goTo(ui.playhead + (event.key === "ArrowRight" ? 1 : -1) * (event.shiftKey ? fps : 1));
    }
  }));

  if (ui.moved && document.defaultView) {
    const row = at("0.1.5");
    const toast = make(document, "span", { "data-f": "ptoast", role: "status" }, { marginLeft: "auto", display: "flex", alignItems: "center",
      gap: "6px", font: "600 11px/1 Inter, sans-serif", color: "#f4e1b9" }, ui.moved);
    const undo = make(document, "button", { type: "button", "data-f": "ptundo" }, { padding: "0", border: "0", background: "none", color: "#e2c88e",
      font: "600 11px/1 Inter, sans-serif", textDecoration: "underline", textUnderlineOffset: "2px", cursor: "pointer" }, "Undo");
    on(undo, "click", () => actions.undo());
    toast.append(undo);
    row?.append(toast);
    ui.moved = null;
    document.defaultView.setTimeout(() => toast.remove(), 6000);
  }
  drawView();
  return { model, drawHead, drawView, setPeaks(next) { peaks = next; drawView(); } };
}
