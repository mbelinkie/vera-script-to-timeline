// Identity only: existing markers, appearance, permissions and handlers stay unchanged.
// A condition identifies a built action whose current context cannot activate it.
export const unavailableIdPattern = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/u;
function descriptor(kind, id) {
  if (typeof id !== "string" || !unavailableIdPattern.test(id)) throw new Error("Invalid unavailable control id: " + id);
  return Object.freeze({ kind, id });
}
export const debt = id => descriptor("debt", id);
export const condition = id => descriptor("condition", id);

export function identifyUnavailable(element, identity) {
  if (!identity || !["debt", "condition"].includes(identity.kind) || typeof identity.id !== "string" || !unavailableIdPattern.test(identity.id)) {
    throw new Error("Missing or invalid unavailable control descriptor");
  }
  element.setAttribute(identity.kind === "debt" ? "data-unavailable-control" : "data-unavailable-condition", identity.id);
}

export function markUnavailable(element, marker, identity, value = "") {
  identifyUnavailable(element, identity);
  element.setAttribute(marker, value);
}

// Match finite semantic attributes, not rendered labels, generated positions or row ids.
export function controlDescriptor(element, descriptors) {
  const keys = Object.keys(descriptors).filter(key => element.hasAttribute?.(key) ?? (element.getAttribute?.(key) != null));
  if (keys.length !== 1) throw new Error("Expected exactly one unavailable control descriptor: " + keys.join(", "));
  return descriptors[keys[0]];
}
