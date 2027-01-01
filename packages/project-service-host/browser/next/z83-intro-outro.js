// #2558: the Intro and Outro cards, the Intro's picture panel, and the music brackets beside them.
// The page's one writer owns every save and Undo; this draws the saved script and sends edits.
import { tokenAtPoint } from "./narration-region.js";
import { claimOverlay, releaseOverlay } from "./z64-overlays.js";
import { createFloatingShell } from "./z70-floating-shell.js";
import { mountMusicBrackets } from "./z23-music-brackets.js";
import { defaultOutroStart, introMusic, introOutroItem, introOutroRow, lengthText, outroMusic, pictureStyle, plainWord } from "./z83-intro-outro-model.js";

const SLIDERS = [["size", "Size", 50, 300, "%"], ["rotation", "Rotation", -45, 45, "°"], ["photoBoost", "Photo Boost", 0, 100, "%"]];
const KEYS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const NO_PICTURE = "No picture in the bubble yet";
const cardSelector = kind => `[data-z83-card="${kind}"]`;

/** Drawn again on every script redraw; `kept` carries an open panel across one. */
export function mountIntroOutro(ctx, data, editable, kept) {
  const { document } = ctx, view = document.defaultView, root = ctx.requireSlot("z20Root");
  const el = (tag, name, attrs = {}, ...children) => {
    const node = document.createElement(tag);
    if (name) node.className = name;
    for (const [key, value] of Object.entries(attrs)) if (value !== undefined) node.setAttribute(key, value);
    node.append(...children.filter(child => child !== null));
    return node;
  };
  const button = (name, label, act, attrs = {}) => {
    const node = el("button", name, { type: "button", ...attrs }, label);
    node.addEventListener("click", event => { event.stopPropagation(); void act(event); });
    return node;
  };
  const saved = ctx.savedProject, script = saved.head.document;
  const pace = () => saved.runtimePace?.wpm;
  const live = () => ctx.edits?.state()?.document ?? script;
  const send = (rowId, edit, label, focus) => ctx.edits.visual(rowId, { kind: "edit_intro_outro", edit }, label, focus);
  const row = id => [...root.children].find(node => node.getAttribute("data-z20-block") === id);
  const cell = (id, side) => row(id)?.querySelector(`:scope > [data-z20-mount="${side}"]`) ?? null;
  const cleanups = [];
  const show = (image, url) => { void url.then(value => { if (value) image.src = value; }); return image; };

  // One picture in the bubble, at whatever size it is drawn.
  function bubble(intro, version, name) {
    const frame = el("span", name), photo = el("img", "z83-photo", { alt: "", draggable: "false" });
    const place = placement => Object.assign(photo.style, pictureStyle(placement, version?.intro.bubble ?? { left: 50, top: 50, width: 50 }));
    if (intro.picture) { show(photo, data.picture(intro.picture.artifactId)); frame.append(photo); }
    place(intro.placement);
    frame.append(show(el("img", "z83-bubble", { alt: "First animation with the thought bubble", draggable: "false" }), data.showPicture(intro.version.id, "bubble")));
    return { frame, place };
  }
  const heading = (tag, item, remove) => el("div", "z83-head", {}, el("span", "z83-tag", {}, tag), el("span", "z83-name", {}, item.version.name),
    el("span", "z83-gap"), editable ? button("z83-remove", "Remove", remove) : null);
  const addFocus = rowId => ({ selector: `#z20-script [data-addvisual="${CSS.escape(rowId)}"]` });
  const remove = item => send(item.rowId, { action: "remove", item: item.kind }, "Remove " + (item.kind === "intro" ? "Intro" : "Outro"), addFocus(item.rowId));

  function own(item, card) {
    const right = cell(item.rowId, "right");
    if (!right) return;
    // The row's untouched On Camera card and + Visual give way to this one. They come back when it is removed.
    right.setAttribute("data-z83-owner", item.kind);
    right.append(card);
    cleanups.push(() => { card.remove(); right.removeAttribute("data-z83-owner"); });
  }
  function hit(rowId) {
    const pill = el("div", "z83-hit", { "aria-hidden": "true" }, "♪ Music hits this cut");
    const left = cell(rowId, "left");
    left?.append(pill);
    left?.setAttribute("data-z83-hit", "");
    cleanups.push(() => { pill.remove(); left?.removeAttribute("data-z83-hit"); });
  }
  // Two spoken words, as brackets the page's own music renderer draws.
  function brackets(id, title, start, end) {
    if (!start || !end) return null;
    const rows = script.activeDraft.blocks.filter(block => block.type !== "section").map(block => block.id);
    const covered = rows.slice(rows.indexOf(start.rowId), rows.indexOf(end.rowId) + 1).filter(rowId => cell(rowId, "left"));
    // Words typed since this was drawn can hide a saved one. The card still says when the music starts.
    try {
      return mountMusicBrackets(root, saved, ctx.viewport(), false, [{ id, title, rows: covered,
        startToken: start.tokenId, endToken: end.tokenId, words: 0 }]);
    } catch { return null; }
  }

  let outroBrackets = null, drag = null, disposed = false, carried = false;
  // An open panel outlives the redraw that each of its own saves causes, so it asks for the page as it is now.
  const state = kept ?? { panel: null };
  Object.assign(state, { root, live, send, frame: ctx.frame });

  // ---- Intro -------------------------------------------------------------------
  function drawIntro(intro) {
    const version = data.version(intro.version.id);
    const { frame } = bubble(intro, version, "z83-shot");
    const card = el("div", "z83-card", { "data-z83-card": "intro", ...(editable ? { role: "button", tabindex: "0", "aria-haspopup": "dialog",
      "aria-label": "Intro. Open its picture controls" } : {}) },
      heading("INTRO", intro, () => remove(intro)),
      el("div", "z83-shots", {}, frame, el("span", "z83-swish", {}, "Swish"),
        show(el("img", "z83-shot", { alt: "Second opening animation" }), data.showPicture(intro.version.id, "second"))),
      el("strong", "z83-picture" + (intro.picture ? "" : " z83-missing"), {}, intro.picture?.provenance.originalFilename ?? NO_PICTURE),
      el("span", "z83-note", {}, "♪ Music included. It starts 1 second before this row."));
    if (editable) {
      card.addEventListener("click", () => openPanel(true));
      card.addEventListener("keydown", event => {
        if (event.target !== card || !["Enter", " "].includes(event.key)) return;
        event.preventDefault();
        openPanel(true);
      });
    }
    if (state.panel) card.setAttribute("data-z83-open", "");
    own(intro, card);
    if (!version) return;
    const music = introMusic(script, intro, version, pace());
    const drawn = brackets("intro", "Intro", music.start, music.end);
    if (drawn) cleanups.push(drawn.dispose);
    hit(intro.rowId);
  }

  function openPanel(focus) {
    if (state.panel || !editable) return;
    const intro = introOutroItem(live(), "intro");
    if (!intro) return;
    const version = data.version(intro.version.id);
    const shell = createFloatingShell(document, ctx.viewport(), "Intro · picture");
    shell.setAttribute("data-z83-panel", "");
    const close = shell.querySelector('[data-f="fclose"]');
    for (const name of ["disabled", "aria-disabled", "tabindex"]) close.removeAttribute(name);
    const release = ctx.edits.holdBlurRefresh();
    let item = intro, placement = { ...intro.placement }, timer = null, stopDrag = null;
    const status = el("span", "z83-status", { role: "status" });
    const body = el("div", "z83-body");
    (shell.children[1] ?? shell).append(body);
    const shut = (focusCard = true) => {
      if (state.panel?.shell !== shell) return;
      stopDrag?.();
      save();
      state.panel = null;
      document.querySelector(cardSelector("intro"))?.removeAttribute("data-z83-open");
      releaseOverlay(document, shut);
      shell.remove();
      if (focusCard) state.root.querySelector(cardSelector("intro"))?.focus({ preventScroll: true });
      void release();
    };
    // One Undo step for one gesture: a slider's release, a drag's end, or a pause in the arrow keys.
    function save() {
      view.clearTimeout(timer);
      timer = null;
      // Only what this gesture changed: someone else may have moved another slider meanwhile.
      const sent = Object.fromEntries(Object.entries(placement).filter(([key, value]) => value !== item.placement[key]));
      if (!Object.keys(sent).length) return;
      item = { ...item, placement: { ...placement } };
      void state.send(item.rowId, { action: "place_picture", placement: sent }, "Intro picture").then(result => {
        if (!result.ok && !result.committed) refuse(result);
      });
    }
    const refuse = result => {
      status.textContent = result?.message || "The picture could not be saved. Try again.";
      const current = introOutroItem(state.live(), "intro");
      if (current) update(current);
    };
    let stage = null, values = [];
    const paint = () => {
      stage?.place(placement);
      for (const [key, input, text, unit] of values) { input.value = placement[key]; text.textContent = placement[key] + unit; }
    };
    const clamp = value => Math.round(Math.max(-45, Math.min(45, value)) * 100) / 100;
    function draw() {
      const file = el("input", "", { type: "file", accept: "image/png,image/jpeg", hidden: "" });
      file.addEventListener("change", async () => {
        const [chosen] = file.files;
        if (!chosen) return;
        status.textContent = "";
        choose.disabled = true;
        const picture = await data.upload(chosen).catch(() => null);
        choose.disabled = false;
        if (!picture) { status.textContent = "Choose a PNG or JPEG picture up to 8 MB."; return; }
        const result = await state.send(item.rowId, { action: "set_picture", picture }, "Intro picture");
        if (!result.ok && !result.committed) refuse(result);
      });
      const choose = button("z83-choose", item.picture ? "Replace" : "Choose picture", () => file.click());
      const top = el("div", "z83-line", {}, el("span", "z83-file" + (item.picture ? "" : " z83-missing"), {},
        item.picture?.provenance.originalFilename ?? NO_PICTURE), choose, file);
      values = [];
      stage = null;
      if (item.picture) {
        stage = bubble(item, version, "z83-stage");
        const mover = el("button", "z83-mover", { type: "button", "aria-label": "Drag to place the picture, or use the arrow keys" }, stage.frame);
        mover.addEventListener("pointerdown", startDrag);
        mover.addEventListener("keydown", event => {
          const step = KEYS[event.key];
          if (!step) return;
          event.preventDefault();
          placement = { ...placement, x: clamp(placement.x + step[0]), y: clamp(placement.y + step[1]) };
          paint();
          view.clearTimeout(timer);
          timer = view.setTimeout(save, 700);
        });
        const sliders = SLIDERS.map(([key, label, min, max, unit]) => {
          const input = el("input", "", { type: "range", min, max, step: 1 }), text = el("span", "z83-value");
          input.addEventListener("input", () => { placement = { ...placement, [key]: Number(input.value) }; paint(); });
          input.addEventListener("change", save);
          values.push([key, input, text, unit]);
          return el("label", "z83-slider", {}, label, input, text);
        });
        body.replaceChildren(top, el("div", "z83-controls", {}, mover, el("div", "z83-sliders", {}, ...sliders,
          el("span", "z83-hint", {}, "Drag the picture to move it."))), status);
      } else body.replaceChildren(top, status);
      paint();
    }
    function startDrag(event) {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.focus({ preventScroll: true });
      const box = event.currentTarget.getBoundingClientRect(), from = placement, x = event.clientX, y = event.clientY;
      const move = moved => {
        placement = { ...from, x: clamp(from.x + (moved.clientX - x) / box.width * 100), y: clamp(from.y + (moved.clientY - y) / box.height * 100) };
        paint();
      };
      const up = () => { stopDrag(); save(); };
      stopDrag = () => {
        for (const [name, act] of [["pointermove", move], ["pointerup", up], ["pointercancel", up]]) view.removeEventListener(name, act);
        stopDrag = null;
      };
      for (const [name, act] of [["pointermove", move], ["pointerup", up], ["pointercancel", up]]) view.addEventListener(name, act);
    }
    /** What is saved now: this edit, someone else's, or an Undo. A gesture under way is never moved. */
    function update(next) {
      if (stopDrag || timer !== null) return;
      const redraw = next.picture?.artifactId !== item.picture?.artifactId;
      item = next;
      placement = { ...next.placement };
      if (redraw) draw(); else paint();
    }
    draw();
    shell.addEventListener("keydown", event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      shut();
    });
    close.addEventListener("click", () => shut());
    state.panel = { shell, update, shut };
    root.querySelector(cardSelector("intro"))?.setAttribute("data-z83-open", "");
    claimOverlay(document, shut);
    ctx.frame.append(shell);
    if (focus) close.focus({ preventScroll: true });
  }

  // ---- Outro -------------------------------------------------------------------
  function paintWords(name, words) {
    const { highlights } = view.CSS;
    highlights.delete(name);
    const ranges = [];
    for (const rowId of new Set(words.map(word => word.rowId))) {
      const mine = new Set(words.filter(word => word.rowId === rowId).map(word => word.tokenId));
      const prose = root.querySelector(`[data-prose="${CSS.escape(rowId)}"]`), block = script.activeDraft.blocks.find(item => item.id === rowId);
      const tokens = block.tokens.filter(token => mine.has(token.id));
      if (!prose || !tokens.length || prose.textContent !== block.text) continue;
      const walker = document.createTreeWalker(prose, view.NodeFilter.SHOW_TEXT);
      const range = document.createRange(), from = tokens[0].startOffset, to = tokens.at(-1).endOffset;
      let at = 0;
      for (let node = walker.nextNode(); node; at += node.length, node = walker.nextNode()) {
        if (from >= at && from < at + node.length) range.setStart(node, from - at);
        if (to > at && to <= at + node.length) { range.setEnd(node, to - at); break; }
      }
      ranges.push(range);
    }
    if (ranges.length) highlights.set(name, new view.Highlight(...ranges));
  }

  function drawOutro(outro) {
    const version = data.version(outro.version.id);
    const says = el("div", "z83-says", {}, el("span", "", {}, "Plays once, then holds the last frame to the end of this row."));
    const card = el("div", "z83-card z83-outro", { "data-z83-card": "outro" },
      heading("OUTRO", outro, () => remove(outro)),
      el("div", "z83-ending", {}, show(el("img", "z83-shot", { alt: "Closing animation" }), data.showPicture(outro.version.id, "closing")), says));
    own(outro, card);
    if (!version) return;
    hit(outro.rowId);
    const chip = el("div", "z83-chip", { hidden: "", "aria-hidden": "true" });
    root.append(chip);
    cleanups.push(() => { chip.remove(); for (const name of ["z83-music", "z83-drag", "z83-silent"]) view.CSS.highlights?.delete(name); });

    const move = (tokenId, focus) => send(outro.rowId, { action: "move_start", startTokenId: tokenId }, "Outro music start", focus);
    const startFocus = { selector: "#z23-bed-outro-s" };
    const draw = at => {
      const music = outroMusic(script, outro, version, pace(), at);
      outroBrackets?.dispose();
      outroBrackets = null;
      if (!music) return null;
      outroBrackets = brackets("outro", "Outro", music.word, music.end ?? music.words.at(-1));
      const word = plainWord(music.word.text), lead = lengthText(music.lead);
      const strong = el("strong", "", {}, "“" + word + "”");
      const lines = music.short ? [el("div", "z83-early", { role: "status" },
        el("span", "", {}, `“${word}” is ${lead} before this row, but the music only has ${lengthText(version.outro.hitSeconds)} before its hit. The amber words would have no music.`),
        editable ? button("z83-fix", `Start on “${music.fix.text}…”`, () => move(music.fix.tokenId, startFocus)) : null)]
        : [el("span", "", {}, "♪ Fades up on ", strong, `, ${lead} before this row.`)];
      if (music.moved) lines.push(el("span", "", { role: "status" }, `“${plainWord(music.moved)}” was deleted, so the music moved to the next word.`));
      says.replaceChildren(says.firstElementChild, ...lines);
      if (view.CSS.highlights) {
        paintWords("z83-music", at ? [] : music.covered);
        paintWords("z83-drag", at ? music.covered : []);
        paintWords("z83-silent", music.silent);
      }
      const cap = document.getElementById("z23-bed-outro-s");
      if (cap && editable) wire(cap, music, word);
      chip.hidden = !at;
      if (at && cap) {
        chip.textContent = `♪ Fades up on “${word}” · ${lead} before the hit`;
        const box = root.getBoundingClientRect(), mark = cap.getBoundingClientRect(), left = cell(outro.rowId, "left").getBoundingClientRect();
        const scale = box.width / root.offsetWidth || 1;
        chip.style.left = Math.max(8, Math.min((left.width) / scale - chip.offsetWidth - 8, (mark.left - box.left) / scale - 10)) + "px";
        chip.style.top = (mark.top - box.top) / scale - chip.offsetHeight - 6 + "px";
      }
      return music;
    };

    // The saved bracket's own cap becomes the control. It is not text: its keys never reach the row's typing.
    function wire(cap, music, word) {
      cap.setAttribute("data-z83-start", drag ? "drag" : music.short ? "early" : "");
      cap.setAttribute("contenteditable", "false");
      cap.setAttribute("role", "button");
      cap.setAttribute("tabindex", "0");
      cap.setAttribute("aria-label", `Outro music fades up on ${word}. Drag, or use the left and right arrow keys.`);
      if (music.short && !drag) cap.setAttribute("data-z23-glyph", cap.getAttribute("data-z23-glyph") + " !");
      cap.addEventListener("keydown", event => {
        event.stopPropagation();
        if (event.key === "Tab" || event.metaKey || event.ctrlKey) return;
        event.preventDefault();
        const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
        const next = step && !event.altKey && !event.shiftKey && music.words[music.index + step];
        if (next) void move(next.tokenId, startFocus);
      });
      cap.addEventListener("pointerdown", event => {
        if (event.button !== 0 || drag) return;
        event.preventDefault();
        event.stopPropagation();
        begin(event, music.word.tokenId);
      });
    }

    function begin(event, from) {
      const scroller = document.getElementById("next-page-scroller");
      const release = ctx.edits.holdBlurRefresh();
      const allowed = new Set(outroMusic(script, outro, version, pace()).words.map(word => word.tokenId));
      let to = from, point = null, frame = null;
      const find = ({ x, y }) => {
        const prose = document.elementFromPoint(x, y)?.closest?.("[data-prose]");
        const token = prose && root.contains(prose) ? tokenAtPoint(prose, x, y) : null;
        return token && allowed.has(token) ? token : null;
      };
      const step = () => {
        frame = null;
        const box = scroller?.getBoundingClientRect();
        if (box && point.y < box.top + 36) scroller.scrollTop -= 14;
        else if (box && point.y > box.bottom - 36) scroller.scrollTop += 14;
        const next = find(point);
        if (next && next !== to) { to = next; draw(to); }
        // Held near an edge, it keeps scrolling without the pointer moving.
        if (box && (point.y < box.top + 36 || point.y > box.bottom - 36)) frame = view.requestAnimationFrame(step);
      };
      const move = moved => { moved.preventDefault(); point = { x: moved.clientX, y: moved.clientY }; frame ??= view.requestAnimationFrame(step); };
      const end = commit => {
        if (!drag) return;
        if (frame !== null) view.cancelAnimationFrame(frame);
        for (const [name, act] of Object.entries(during)) document.removeEventListener(name, act, true);
        drag = null;
        const changed = commit && to !== from;
        if (!disposed) draw(changed ? to : null);
        chip.hidden = true;
        if (!disposed) document.getElementById("z23-bed-outro-s")?.focus({ preventScroll: true });
        if (changed) void save(to);
        void release(startFocus);
      };
      const save = async tokenId => {
        const result = await sendMove(tokenId);
        if (!result.ok && !result.committed && !disposed) draw(null);
      };
      const during = { pointermove: move, pointerup: () => end(true), pointercancel: () => end(false),
        keydown: key => { if (key.key === "Escape") { key.preventDefault(); key.stopPropagation(); end(false); } } };
      drag = { cancel: () => end(false) };
      for (const [name, act] of Object.entries(during)) document.addEventListener(name, act, true);
      draw(from);
    }
    const sendMove = tokenId => move(tokenId, startFocus);
    draw(null);
  }

  // ---- The menu's side ---------------------------------------------------------
  const menu = {
    /** What + Visual can offer in this row, or null. True means it is already in the script. */
    offer(target) {
      const version = data.current(), document = live();
      const intro = introOutroItem(document, "intro"), outro = introOutroItem(document, "outro");
      if (!version || !introOutroRow(target) || intro?.rowId === target.id || outro?.rowId === target.id) return null;
      const wordless = !target.tokens.some(token => token.spoken !== false);
      return { name: version.name, intro: intro ? true : wordless ? false : null,
        outro: outro ? true : defaultOutroStart(document, version, target.id, pace()) ? false : null };
    },
    async add(kind, rowId) {
      const { id, name } = data.current(), version = { id, name };
      const edit = kind === "intro" ? { action: "add_intro", rowId, version }
        : { action: "add_outro", rowId, version, startTokenId: defaultOutroStart(live(), data.current(), rowId, pace()) };
      return await send(rowId, edit, "Add " + (kind === "intro" ? "Intro" : "Outro"),
        { selector: "#z20-script " + (kind === "intro" ? cardSelector(kind) : "#z23-bed-outro-s") });
    },
  };
  // Where the Intro's Swish sits: over the edge between the two cards, not in the middle of the page.
  const placeSwish = () => {
    for (const gap of root.querySelectorAll("[data-z83-swish]")) {
      const band = gap.closest("[data-z20-block]"), card = band?.querySelector('[data-z20-mount="right"] > [data-next-card-slot], [data-z83-card]');
      const right = band?.querySelector('[data-z20-mount="right"]');
      if (!right) continue;
      const scale = band.getBoundingClientRect().width / band.offsetWidth || 1;
      gap.style.left = ((card ?? right).getBoundingClientRect().left - band.getBoundingClientRect().left) / scale + "px";
    }
  };
  // Both sets of brackets split the text around their words. The last one in comes out first,
  // or the words between them would be put back twice.
  const clear = () => {
    outroBrackets?.dispose();
    outroBrackets = null;
    while (cleanups.length) cleanups.pop()();
  };
  const draw = () => {
    if (disposed) return;
    clear();
    const intro = introOutroItem(script, "intro"), outro = introOutroItem(script, "outro");
    if (intro) drawIntro(intro);
    if (outro) drawOutro(outro);
    placeSwish();
  };
  draw();
  if (editable) ctx.slots.set("introOutro", menu);
  if (state.panel) {
    claimOverlay(document, state.panel.shut);
    const intro = introOutroItem(script, "intro");
    if (intro && editable) state.panel.update(intro); else state.panel.shut(false);
  }
  const ready = data.load().then(draw);
  ctx.onResize(() => {
    draw();
    const shell = state.panel?.shell;
    if (shell) for (const node of [shell, ...shell.querySelectorAll("[data-df-variant]")]) node.setAttribute("data-df-variant", ctx.viewport());
  });
  view.addEventListener("resize", placeSwish);
  ctx.defer(() => {
    drag?.cancel();
    disposed = true;
    view.removeEventListener("resize", placeSwish);
    ctx.slots.delete("introOutro");
    if (!carried) state.panel?.shut(false);
    clear();
  });
  return { ready, carry() { carried = true; return state; } };
}
