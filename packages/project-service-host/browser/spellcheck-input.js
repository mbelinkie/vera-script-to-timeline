// Native text inputs have no DOM text ranges. An inert transparent mirror paints
// only the highlight; the input retains its own value, selection, and undo stack.
export function createInputMirror(input) {
  const document = input.ownerDocument, view = document.defaultView;
  const mirror = document.createElement("div");
  mirror.className = "vera-spelling-mirror";
  mirror.setAttribute("aria-hidden", "true");
  mirror.inert = true;
  const line = document.createElement("span");
  mirror.append(line);
  document.body.append(mirror);
  function sync(visibleRect) {
    const rect = input.getBoundingClientRect(), style = view.getComputedStyle(input);
    // Rectangles include the writing zoom; computed fonts and padding do not.
    const zoom = rect.width / input.offsetWidth || 1, px = n => n / zoom + "px";
    Object.assign(mirror.style, { zoom: String(zoom),
      left: px(rect.left), top: px(rect.top), width: px(rect.width), height: px(rect.height),
      font: style.font, letterSpacing: style.letterSpacing, wordSpacing: style.wordSpacing,
      textAlign: style.textAlign, direction: style.direction, padding: style.padding,
      borderWidth: style.borderWidth, lineHeight: style.lineHeight,
    });
    if (visibleRect) {
      const inset = [visibleRect.top - rect.top, rect.right - visibleRect.right,
        rect.bottom - visibleRect.bottom, visibleRect.left - rect.left].map(n => px(Math.max(0, n)));
      mirror.style.clipPath = `inset(${inset.join(" ")})`;
    }
    // Dialogs live in the top layer. Place the mirror inside the same dialog.
    const parent = input.closest("dialog[open]") ?? document.body;
    if (mirror.parentNode !== parent) parent.append(mirror);
    if (line.textContent !== input.value) line.textContent = input.value;
    line.style.transform = `translateX(${-input.scrollLeft}px)`;
    mirror.hidden = !rect.width || !rect.height || !input.isConnected;
    return line;
  }
  return { sync, dispose: () => mirror.remove() };
}
