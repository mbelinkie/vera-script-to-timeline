// #1278: the three comment types as TL1278 Comment types r2 draws them
// (docs/prototypes/issue-1278). Ordinary comments keep r36's look.
// Colour is never the only cue: a citation has a double underline and a
// production note a dashed one, and both carry a name pill in the rail.
export const COMMENT_TYPES = Object.freeze({
  ordinary: Object.freeze({name: "Comment", line: "#d9bf7f", lineOn: "#b88f3e", wash: "#faefcc", washOn: "#f2dc9c",
    placeholder: "Comment on these words…"}),
  citation: Object.freeze({name: "Citation", line: "#56609a", lineOn: "#353d6e", wash: "#e6e7f0", washOn: "#d3d6e5",
    placeholder: "Cite the source for these words…"}),
  productionNote: Object.freeze({name: "Production note", line: "#1f5a33", lineOn: "#1f5a33", wash: "#eaf5ed", washOn: "#dcefe0",
    placeholder: "Note for production…"}),
});
export const TYPE_ORDER = Object.freeze(Object.keys(COMMENT_TYPES));

/** A thread saved before types existed is an ordinary comment. */
export const typeOf = thread => Object.hasOwn(COMMENT_TYPES, thread?.type ?? "") ? thread.type : "ordinary";
export const typeName = type => COMMENT_TYPES[type].name;

/**
 * r2's `segStyle`: every type on the same words keeps its own underline, stacked,
 * and its wash, striped. `marks` holds one {type, on} per thread; `on` is the open one.
 */
export function segmentStyle(marks) {
  const has = type => marks.some(mark => mark.type === type);
  const on = type => marks.some(mark => mark.type === type && mark.on);
  const line = type => COMMENT_TYPES[type][on(type) ? "lineOn" : "line"];
  const style = {cursor: "pointer", boxShadow: "none"}, layers = [];
  const layer = (image, size, position, repeat) => layers.push({image, size, position, repeat});
  let base = 0;
  if (has("ordinary")) {
    style.boxShadow = `inset 0 -${on("ordinary") ? 2 : 1}px 0 ${line("ordinary")}`;
    base = 3;
  }
  if (has("citation")) {
    const image = `linear-gradient(${line("citation")},${line("citation")})`;
    layer(image, "100% 1px", `0 calc(100% - ${base}px)`, "no-repeat");
    layer(image, "100% 1px", `0 calc(100% - ${base + 3}px)`, "no-repeat");
    base += 6;
  }
  if (has("productionNote")) {
    layer(`repeating-linear-gradient(90deg,${line("productionNote")} 0 4px,transparent 4px 7px)`,
      `100% ${on("productionNote") ? 2 : 1.5}px`, `0 calc(100% - ${base}px)`, "no-repeat");
    base += 4;
  }
  const washes = TYPE_ORDER.filter(has).map(type => COMMENT_TYPES[type][on(type) ? "washOn" : "wash"]);
  if (washes.length === 1) style.backgroundColor = washes[0];
  else {
    layer(`repeating-linear-gradient(135deg,${washes.map((wash, i) => `${wash} ${i * 5}px ${(i + 1) * 5}px`).join(",")})`,
      "auto", "0 0", "repeat");
    // The stripes cover the words; without this the lifted yellow would show at their edges.
    style.backgroundColor = "transparent";
  }
  if (layers.length) Object.assign(style, {backgroundImage: layers.map(l => l.image).join(","),
    backgroundSize: layers.map(l => l.size).join(","), backgroundPosition: layers.map(l => l.position).join(","),
    backgroundRepeat: layers.map(l => l.repeat).join(",")});
  if (has("citation") || has("productionNote")) style.paddingBottom = Math.max(3, base - 4) + "px";
  return style;
}

/**
 * r2 paints a stretch of words as one piece; here every word has its own element.
 * Continue the dashes and stripes `offset` px into the stretch, `width` px long.
 */
export function continuedPattern(marks, offset, width) {
  const style = segmentStyle(marks);
  if (!style.backgroundImage) return null;
  const x = `${-offset}px `;
  return {
    backgroundPosition: style.backgroundPosition.replace(/(^|,)0 /gu, (_, comma) => comma + x),
    backgroundSize: style.backgroundSize.replace(/100% /gu, `${width}px `).replace("auto", `${width}px 100%`),
  };
}

/** Posted times as r2 writes them: "Just now", "Mon 14:12", then a date once a weekday would be ambiguous. */
export function commentTime(value, now = Date.now(), timeZone = undefined) {
  const at = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(at)) return undefined;
  if (now - at < 60_000) return "Just now";
  const part = options => new Intl.DateTimeFormat("en-GB", {timeZone, ...options}).format(at);
  const time = part({hour: "2-digit", minute: "2-digit", hourCycle: "h23"});
  if (now - at < 6 * 86_400_000) return part({weekday: "short"}) + " " + time;
  const year = date => new Intl.DateTimeFormat("en-GB", {timeZone, year: "numeric"}).format(date);
  return part({day: "numeric", month: "short", ...(year(at) !== year(now) && {year: "numeric"})}) + " " + time;
}

/** The name pill on rail items and in the open thread. Ordinary comments have none. */
export function typePill(document, type) {
  const pill = document.createElement("span");
  pill.setAttribute("data-cmt-pill", type);
  pill.textContent = typeName(type);
  return pill;
}
