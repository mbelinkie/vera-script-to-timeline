// This clock is for an estimated, silent editor preview only. Build timing
// must come from narration alignment, never from the browser's estimate.
export function sampleArticle(input, t) {
  const frames = [...input.frames].sort((a, b) => a.hold.startSeconds - b.hold.startSeconds);
  let crop = frames[0]?.crop ?? { x: 0, y: 0, width: input.page.width };
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1], b = frames[i];
    if (t >= b.hold.startSeconds) { crop = b.crop; continue; }
    if (t >= a.hold.endSeconds && a.outgoing !== "cut") {
      let p = (t - a.hold.endSeconds) / (b.hold.startSeconds - a.hold.endSeconds);
      if (a.outgoing === "ease") p = p * p * (3 - 2 * p);
      crop = Object.fromEntries(["x", "y", "width"].map(k => [k, a.crop[k] + (b.crop[k] - a.crop[k]) * p]));
    }
    break;
  }
  const groups = input.groups.map(group => {
    const rise = group.fadeInSeconds ?? .3, fall = group.fadeOutSeconds ?? .3;
    const rising = at => Math.max(0, Math.min(1, (at - group.onSeconds) / rise));
    const off = group.offSeconds;
    const opacity = off === undefined || t < off ? rising(t) : rising(off) * Math.max(0, 1 - (t - off) / fall);
    return { boxes: group.boxes, opacity };
  });
  const max = Math.max(0, ...groups.map(group => group.opacity));
  return { crop, groups, dimOpacity: max * (input.appearance?.dimPercent ?? 55) / 100, max };
}

// An estimated clock, never an authority for recorded Build timing.
export function createArticlePreviewClock(use) {
  if (!Number.isFinite(use?.startSeconds) || !Number.isFinite(use?.endSeconds) ||
      use.endSeconds <= use.startSeconds) return null;
  let time = use.startSeconds, end = use.endSeconds, previous, playing = false;
  const clamp = value => Math.max(use.startSeconds, Math.min(use.endSeconds, value));
  return {
    get time() { return time; },
    get playing() { return playing; },
    pause() { playing = false; previous = undefined; },
    seek(value) {
      if (!Number.isFinite(value)) return;
      this.pause(); time = clamp(value);
    },
    play(start, stop) {
      if (!Number.isFinite(start) || !Number.isFinite(stop) || clamp(stop) <= clamp(start)) return;
      time = clamp(start); end = clamp(stop); previous = undefined; playing = true;
    },
    advance(at) {
      if (!playing || !Number.isFinite(at)) return;
      if (previous !== undefined) time = Math.min(end, time + Math.max(0, at - previous) / 1000);
      previous = at;
      if (time >= end) this.pause();
    },
  };
}

// Shared by card playback and the editor's transport preview.
export function paintArticleFrame(ctx, image, input, t, width, height) {
  const shot = sampleArticle(input, t), { crop } = shot;
  const s = width / crop.width;
  const background = opacity => {
    ctx.fillStyle = "white"; ctx.fillRect(0, 0, width, height);
    ctx.drawImage(image, -crop.x * s, -crop.y * s, input.page.width * s, input.page.height * s);
    ctx.fillStyle = "rgba(0,0,0," + opacity + ")";
    ctx.fillRect(0, 0, width, height);
  };
  background(shot.dimOpacity);
  if (shot.dimOpacity > 0) {
    for (const group of shot.groups.sort((a,b) => a.opacity-b.opacity)) {
      if (group.opacity <= 0) continue;
      ctx.save(); ctx.beginPath();
      for (const b of group.boxes) ctx.rect((b.x-crop.x)*s, (b.y-crop.y)*s, b.width*s, b.height*s);
      ctx.clip(); background(shot.dimOpacity * (1 - group.opacity / shot.max)); ctx.restore();
    }
  }
}

export function mountArticlePlayer(frame, projection, onClose) {
  const doc = frame.ownerDocument, win = doc.defaultView;
  const input = projection.resolution?.input, capture = projection.capture;
  if (!input || !capture || projection.captureStatus !== "ready") throw Error("Saved article unavailable.");
  const shell = doc.createElement("dialog"), canvas = doc.createElement("canvas");
  const close = doc.createElement("button"), play = doc.createElement("button"), label = doc.createElement("p");
  shell.className = "article-shot-player";
  shell.setAttribute("aria-label", "Article shot preview");
  canvas.width = 960; canvas.height = 540;
  canvas.setAttribute("aria-label", "Article camera and highlight preview");
  close.textContent = "Close"; play.textContent = "Pause"; play.disabled = true;
  label.textContent = "Loading saved article…";
  shell.append(label, canvas, play, close);
  if (projection.unsaved) {
    const note = doc.createElement("p");
    note.textContent = "This is the suggested zoom. To use it in the Build, open Cues and framing and choose Done.";
    shell.append(note);
  }
  frame.append(shell);
  const ctx = canvas.getContext("2d");
  const image = new win.Image();
  let url, raf, disposed = false, playing = false, elapsed = 0, previous;
  const duration = input.use.endSeconds - input.use.startSeconds;
  function render(t) {
    paintArticleFrame(ctx, image, input, input.use.startSeconds + t, canvas.width, canvas.height);
    label.textContent = "Estimated timing · " + t.toFixed(1) + " / " + duration.toFixed(1) + " s · silent preview";
  }
  function tick(at) {
    if (disposed || !playing) return;
    if (previous !== undefined) elapsed = Math.min(duration, elapsed + (at - previous)/1000);
    previous = at;
    render(elapsed);
    if (elapsed < duration) raf = win.requestAnimationFrame(tick);
    else { playing = false; play.textContent = "Replay"; }
  }
  function start() {
    if (elapsed >= duration) elapsed = 0;
    playing = true; previous = undefined; play.textContent = "Pause"; raf = win.requestAnimationFrame(tick);
  }
  close.onclick = onClose;
  shell.addEventListener("cancel", event => { event.preventDefault(); onClose(); });
  play.onclick = () => {
    if (playing) { playing = false; win.cancelAnimationFrame(raf); play.textContent = "Play"; }
    else start();
  };
  shell.showModal();
  try {
    const bytes = Uint8Array.from(win.atob(capture.base64), char => char.charCodeAt(0));
    url = win.URL.createObjectURL(new win.Blob([bytes], { type: capture.mimeType }));
    image.src = url;
    void image.decode().then(() => {
      if (disposed) return;
      if (image.naturalWidth !== capture.width || image.naturalHeight !== capture.height) throw Error("Capture dimensions changed");
      play.disabled = false; render(0); start();
    }).catch(() => { if (!disposed) label.textContent = "Saved article could not be decoded."; });
  } catch { label.textContent = "Saved article could not be decoded."; }
  return () => {
    disposed = true; win.cancelAnimationFrame(raf); shell.remove(); if (url) win.URL.revokeObjectURL(url);
  };
}
