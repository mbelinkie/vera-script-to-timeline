// A stored origin is not an authorization receipt or a safe navigation URL.
/** The import mark of each Audio item the Library lists, or null for this project's own. */
export const audioMarks = new WeakMap();

export function appendImportMark(document, parent, mark) {
  if (!mark?.text || !parent) return;
  const node = document.createElementNS("http://www.w3.org/1999/xhtml", "span");
  node.setAttribute("data-amark", "1");
  node.append(document.createTextNode(mark.text));
  parent.append(node);
}
