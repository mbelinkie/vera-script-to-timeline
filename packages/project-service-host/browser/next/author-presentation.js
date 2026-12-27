// r36's amber, purple and blue author accents. Stable across views, roles,
// pagination and display-name changes; a finite palette can have collisions.
const palette = ["#c49b50", "#a98bd0", "#6f9bd1"];
export function authorColor(actorId) {
  if (typeof actorId !== "string" || !actorId) return "#8b929e";
  let hash = 2166136261;
  for (let i = 0; i < actorId.length; i++) hash = Math.imul(hash ^ actorId.charCodeAt(i), 16777619);
  return palette[(hash >>> 0) % palette.length];
}

export function displayAuthor(name, actorId) {
  const text = typeof name === "string" ? name.trim() : "";
  return text && text.length <= 100 && text !== actorId &&
    !/[@\p{Cc}\p{Cf}]|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/iu.test(text) ? text : "Unknown author";
}

export function localShortTime(value, timeZone) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Unknown time";
  return new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...(timeZone ? { timeZone } : {}),
  }).format(date);
}
