/** Compare saved JSON content without treating object-key order as an edit. */
export function sameAuthoringJsonV2(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object" || Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && sameAuthoringJsonV2(left[key], right[key]));
}
