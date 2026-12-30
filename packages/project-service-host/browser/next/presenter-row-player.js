import { planPresenterRow } from "./presenter-row-plan.js";
import { createPreviewPlayer } from "./script-preview-player.js";
import { nameOfTake, takesElement } from "./presenter-takes-grid.js";

const frameName = framing => framing === "tight" ? "Tight" : framing === "wide" ? "Wide" : "";
const formatTime = seconds => Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
const scopeName = ({ from, to }) => from === to ? "sentence " + from : "sentences " + from + "–" + to;
const readingName = moment => moment.kind === "take" ? nameOfTake(moment.takeNumber) : "Temp narration";

export function createPresenterRowPlayer({ host, path, headers, row, number, result, answers, onPosition, onClose, save }) {
  const document = host.ownerDocument, view = document.defaultView;
  const add = (tag, classes, text, parent) => {
    const element = takesElement(document, tag, classes, text);
    parent?.append(element);
    return element;
  };
  const root = add("section", "takes-player", "", host);
  root.tabIndex = -1;
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-label", "Row " + number + " player");
  const header = add("header", "", "", root);
  const title = add("strong", "", "", header);
  const time = add("span", "takes-player-time", "", header);
  const button = (parent, text, label, click, classes = "") => {
    const node = add("button", classes, text, parent);
    node.type = "button";
    node.setAttribute("aria-label", label);
    node.title = label;
    node.addEventListener("click", click);
    return node;
  };
  button(header, "✕", "Close player", () => dismiss());
  const picture = add("div", "takes-player-picture", "", root);
  const stage = add("div", "takes-player-stage", "", picture);
  const caption = add("div", "takes-player-caption", "", picture);
  const wave = add("canvas", "takes-player-wave", "", picture);
  wave.width = 400;
  wave.height = 160;
  wave.setAttribute("role", "img");
  wave.setAttribute("aria-label", "Audio only waveform");
  wave.hidden = true;
  const now = add("div", "takes-player-now", "", root);
  now.setAttribute("aria-live", "polite");
  const strip = add("div", "takes-player-strip", "", root);
  strip.setAttribute("aria-label", "Playback edit");
  const edges = add("div", "takes-player-edges", "", root);
  const warningLine = add("div", "takes-player-transport", "", root);
  const warning = add("div", "takes-player-warning", "", warningLine);
  warning.setAttribute("role", "status");
  const previewTight = button(warningLine, "▶ Preview Tight", "Preview Tight", () => {
    root.focus({ preventScroll: true });
    void start({ ...config, tight: true });
  });
  previewTight.hidden = true;
  const status = add("div", "takes-player-status", "", root);
  status.setAttribute("role", "status");
  const transport = add("div", "takes-player-transport", "", root);
  const replay = button(transport, "↻ Replay", "Replay", () => void player?.play({ from: 0 }));
  const back = button(transport, "⏮", "Previous sentence", () => step(-1));
  const toggle = button(transport, "▶", "Play", () => togglePlay());
  const next = button(transport, "⏭", "Next sentence", () => step(1));
  const upcoming = add("span", "takes-player-next", "", transport);
  const cancel = button(transport, "Cancel", "Cancel", () => {
    if (config.tight) void start({ ...config, tight: false });
    else dismiss();
  }, "takes-player-cancel");
  const use = button(transport, "Use", "Use", () => {
    if (!command) return;
    const action = command, label = config.label ?? "Use " + scopeName(config.range) + (config.tight ? " with Tight" : ""), source = config.source;
    dismiss(false);
    void save(action, label, source);
  }, "primary");

  let closed = false, config, command, loading, player, audio, active, playing, stripCells = [], built;
  const waveforms = new Map();
  const committedFraming = new Map(row.sentences.map(sentence => [sentence.sentence, sentence.pictures[0]?.framing]));
  const request = (url, init = {}) => view.fetch(url, { ...init, credentials: "same-origin", redirect: "error", cache: "no-store",
    headers: { ...headers, ...init.headers } });
  async function read(url, signal) {
    const response = await request(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]) });
    if (!response.ok) throw new Error("Preview unavailable");
    return response.json();
  }
  function stop() {
    loading?.abort();
    player?.destroy();
    if (!player && audio && audio.state !== "closed") void audio.close().catch(() => {});
    player = audio = built = null;
    active = playing = null;
    waveforms.clear();
  }
  function dismiss(restore = true) {
    if (closed) return;
    closed = true;
    stop();
    root.remove();
    onClose(restore ? config?.source : null);
  }
  function setText(node, value) {
    if (node.textContent !== value) node.textContent = value;
  }
  function draw(state) {
    const busy = state.status === "playing" || state.status === "loading";
    setText(toggle, busy ? "❚❚" : "▶");
    toggle.setAttribute("aria-label", busy ? "Pause" : "Play");
    toggle.title = busy ? "Pause" : "Play";
    const message = state.status === "blocked" ? "The browser stopped the sound. Press Play again." : state.soundProblem ?? "";
    setText(status, message);
    status.hidden = !message;
  }
  function togglePlay() {
    if (!player) return;
    if (["playing", "loading"].includes(player.state().status)) player.pause();
    else void player.play();
  }
  function step(direction) {
    if (!active) return;
    const sentences = [...Map.groupBy(built.moments, moment => moment.rowId + "/" + moment.sentence).values()];
    const wanted = sentences[Math.max(0, sentences.findIndex(group => group.includes(active)) + direction)];
    const to = wanted?.[0];
    if (to) void player.seek(to.startFrame);
  }
  function updateEdges() {
    const range = config.range;
    edges.hidden = !range;
    if (!range) return;
    for (const [edge, field, other, outward, group] of edgeControls) {
      const { take } = config;
      for (const [symbol, action, delta, control] of group) {
        const next = range[field] + delta;
        const atLimit = delta === outward ? !take.reads.includes(next) : range[field] === range[other];
        if (atLimit && document.activeElement === control) root.focus({ preventScroll: true });
        control.disabled = atLimit;
        control.title = control.disabled && delta === outward ? nameOfTake(take.number) + " doesn’t read sentence " + next : action + " " + edge;
        control.textContent = symbol;
      }
      setText(edges.querySelector("[data-edge=" + field + "]"), edge + " · " + range[field]);
    }
  }
  const edgeControls = [
    ["Start", "from", "to", -1],
    ["End", "to", "from", 1],
  ].map(([edge, field, other, outward]) => {
    const group = add("div", "", "", edges);
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", edge);
    const label = add("span", "", "", group);
    label.dataset.edge = field;
    const controls = [["−", "Shrink", -outward], ["+", "Extend", outward]].map(([symbol, action, delta]) => {
      const node = button(group, symbol, action + " " + edge, () => {
        void start({ ...config, tight: false, range: { ...config.range, [field]: config.range[field] + delta } }, field);
      });
      return [symbol, action, delta, node];
    });
    return [edge, field, other, outward, controls];
  });
  function showWave(moment, signal) {
    wave.hidden = !moment.waveform;
    if (wave.hidden) return;
    const { url, start, length } = moment.waveform, context = wave.getContext("2d");
    if (!context) return;
    const draw = peaks => {
      context.clearRect(0, 0, wave.width, wave.height);
      context.strokeStyle = "#e7c77e";
      context.beginPath();
      const mid = wave.height / 2;
      for (let x = 0; x < wave.width; x += 4) {
        const index = Math.floor(x * peaks.length / wave.width);
        const magnitude = Math.max(1, (peaks[index]?.[0] ?? 0) / 32768 * mid);
        context.moveTo(x, mid - magnitude);
        context.lineTo(x, mid + magnitude);
      }
      context.stroke();
    };
    draw([]);
    if (!waveforms.has(url)) waveforms.set(url, read(url, signal));
    void waveforms.get(url).then(({ peaks, windowMs }) => {
      if (active !== moment || signal.aborted) return;
      draw(peaks.slice(Math.floor(start * 1000 / windowMs), Math.ceil((start + length) * 1000 / windowMs)));
    }).catch(() => {});
  }
  function frameChanged(frame, signal) {
    const { plan, moments } = built;
    const moment = moments.find(item => frame < item.endFrame) ?? moments.at(-1);
    if (moment && active !== moment) {
      active = moment;
      stage.style.setProperty("--takes-zoom", String(moment.zoom));
      const take = readingName(moment);
      const framing = frameName(moment.framing);
      const saved = moment.rowId === row.rowId ? frameName(committedFraming.get(moment.sentence)) : "";
      const proposed = config.cut ? Boolean(command) : config.range && moment.sentence >= config.range.from && moment.sentence <= config.range.to;
      setText(caption, moment.waveform ? "Audio only" : proposed && framing && saved && framing !== saved
        ? "Plays " + framing + " · script has " + saved + " for " + moment.sentence
        : moment.kind === "take" ? [take, framing].filter(Boolean).join(" · ") : framing);
      caption.hidden = !caption.textContent;
      setText(now, "Sentence " + moment.sentence + " of " + (moment.rowId === row.rowId ? row.sentences.length : config.cut.after.sentence) + " · " +
        (moment.kind === "take" ? "from " + take : moment.message) + (framing ? " · " + framing : ""));
      const cell = stripCells.find(item => item.start <= frame && frame < item.end) ?? stripCells.at(-1);
      if (playing !== cell) { playing?.node.removeAttribute("data-playing"); playing = cell; playing?.node.setAttribute("data-playing", ""); }
      const following = moments.slice(moments.indexOf(moment) + 1).find(item => item.sentence !== moment.sentence || item.rowId !== moment.rowId);
      setText(upcoming, following ? "Next: sentence " + following.sentence + " · " + readingName(following) : "");
      upcoming.title = upcoming.textContent;
      showWave(moment, signal);
    }
    if (moment && moment.rowId === row.rowId) onPosition(moment, Math.min(1, (frame - moment.sentenceStart) / moment.sentenceLength), config.range);
    setText(time, formatTime(frame / plan.frameRate.numerator) + " / " + formatTime(plan.durationFrames / plan.frameRate.numerator));
  }
  function drawStrip(moments, range) {
    strip.replaceChildren();
    stripCells = [...Map.groupBy(moments, moment => moment.rowId + "/" + moment.sentence).values()].map(parts => {
      const moment = parts[0];
      const proposed = range && moment.sentence >= range.from && moment.sentence <= range.to;
      const label = [...new Set(parts.map(part => part.kind === "take" ? String(part.takeNumber ?? "Earlier") : "–"))].join(" / ");
      const changed = config.cut && (config.repair === "reading" || parts.some(part =>
        part.rowId === row.rowId && part.framing !== committedFraming.get(part.sentence)));
      const node = add("span", proposed || changed ? "proposed" : "", label, strip);
      node.title = "Sentence " + moment.sentence + " · " + [...new Set(parts.map(readingName))].join(" / ");
      const start = moment.startFrame, end = parts.at(-1).endFrame;
      node.style.flexGrow = String(end - start);
      return { node, start, end };
    });
  }
  async function start(change, movedEdge) {
    stop();
    config = change;
    command = null;
    const { range, take, kind, cut, repair, tight } = change;
    const cutPreview = cut && repair !== "current";
    const run = loading = new AbortController(), { signal } = run;
    const scope = cut ? { rowId: row.rowId, cut: cut.at.tokenId, repair } : { rowId: row.rowId, play: kind === "current" ? "current" : "proposed",
      ...(range && { takeId: take.takeId, ...range }) };
    updateEdges();
    cancel.hidden = use.hidden = !range && !cutPreview;
    replay.hidden = !range && !cut;
    warningLine.hidden = previewTight.hidden = true;
    use.textContent = cutPreview ? "Apply" : tight ? "Use with Tight" : "Use";
    use.setAttribute("aria-label", use.textContent);
    use.disabled = toggle.disabled = back.disabled = next.disabled = replay.disabled = true;
    setText(title, cut ? change.title : range ? "Trying: " + nameOfTake(take.number) + " · " + scopeName(range) :
      kind === "suggested" ? "Row " + number + " · Suggested readings" : "Play row " + number);
    status.hidden = false;
    setText(status, "Getting the row ready…");
    setText(warning, "");
    setText(now, "");
    setText(upcoming, "");
    upcoming.title = "";
    setText(time, "");
    caption.hidden = wave.hidden = true;
    strip.replaceChildren();
    onPosition(null, 0, range, take);
    // Unlock Web Audio during the button press, before the server answers.
    try {
      audio = new view.AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
      if (audio.state !== "running") void audio.resume().catch(() => {});
    } catch { /* The player shows its blocked-sound control. */ }
    try {
      const [answer, cached] = await Promise.all([answers(scope, signal),
        read(path.replace(/\/presenter-recordings$/u, "/preview-plan/cached/from/") + row.rowId, signal).catch(() => null)]);
      if (signal.aborted) return;
      const playback = tight ? answer?.tight?.playback : answer?.playback;
      if (!playback) throw new Error("This reading can’t be played at these cuts.");
      const basis = result.script;
      const speech = cached?.revision === basis.revision && cached?.digest === basis.digest ? cached : null;
      const project = path.replace(/\/presenter-recordings$/u, "");
      let timeline = speech?.timeline;
      if (!timeline) {
        const settings = await read(project + "/settings", signal).catch(() => null);
        const [width, height] = (settings?.effective?.videoFormat?.resolution ?? "1920x1080").split("x").map(Number);
        timeline = { width, height };
      }
      const ready = await planPresenterRow({ playback, cached: speech, timeline,
        documentId: basis.documentId, recordings: answer.recordings, read, path, row, range, signal });
      if (signal.aborted) return;
      if (!ready.plan.durationFrames) throw new Error("There is nothing to play in this row.");
      built = ready;
      command = tight ? answer.tight.command : cut ? answer.command : answer.options?.use?.command;
      use.disabled = !command;
      toggle.disabled = replay.disabled = back.disabled = next.disabled = false;
      drawStrip(built.moments, range);
      warningLine.hidden = !cut && !range;
      if (cut) {
        const stillJumps = playback.jumpAtCut;
        const savedLabel = cut.cover?.overTheCut && cut.cover.toFill ? "Footage to add"
          : cut.jumpCut === "kept" ? "Jump cut kept" : "";
        setText(warning, repair === "current" && savedLabel ? savedLabel : stillJumps ? "⚠ Jump cut" : "✓ Ordinary join");
      }
      if (range) {
        const joins = playback.jumpCuts.filter(cut => cut.into >= range.from && cut.after <= range.to);
        const uncertain = [...new Set(playback.uncertain.filter(sentence => sentence >= range.from && sentence <= range.to))];
        previewTight.hidden = tight || !joins.length || !answer.tight?.playback;
        setText(warning, [joins.length ? "⚠ Jump cut " + joins.map(cut =>
          (cut.insideSentence ? "in " : "after ") + "sentence " + cut.after).join(", ") : "✓ No jump cuts",
          uncertain.length && "⚠ Timing uncertain · " + uncertain.map(sentence => "Sentence " + sentence).join(", ")].filter(Boolean).join(" · "));
      }
      player = createPreviewPlayer({ host: stage, createContext: () => audio ??= new view.AudioContext({ sampleRate: 48000 }),
        media: {
          async picture({ picture, attempt, signal: preparing }) {
            const file = ready.files.get(picture.id)?.picture;
            // A parked clip can need another byte range after its video permit expires.
            if (file && attempt) await read(file.url.replace(/\/video$/u, ""), preparing);
            return file;
          },
          sound: ({ picture }) => ready.files.get(picture?.id)?.audio,
        }, fetchSound: request, onChange: draw, onFrame: frame => frameChanged(frame, signal) });
      player.load(ready.plan);
      const join = movedEdge === "from" ? ready.moments.find(moment => moment.sentence >= range.from)?.startFrame
        : movedEdge === "to" ? ready.moments.findLast(moment => moment.sentence <= range.to)?.endFrame : 0;
      void player.play({ from: Math.max(0, (join ?? 0) - ready.plan.frameRate.numerator) });
    } catch (error) {
      if (!signal.aborted) { setText(status, error.message); status.hidden = false; }
    }
  }
  root.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); dismiss(); }
    if (event.target !== root) return;
    if (event.key === " ") { event.preventDefault(); togglePlay(); }
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      step(event.key === "ArrowLeft" ? -1 : 1);
    }
  });
  return { start, close: dismiss, focus: () => root.focus({ preventScroll: true }) };
}
