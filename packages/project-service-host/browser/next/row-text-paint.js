import { textEdit } from "./z50-script-writer.js";

/** Make a row read `text`, editing its text nodes in place as typing does. */
export function paintText(prose, text) {
  const document = prose.ownerDocument;
  const edit = textEdit(prose.textContent, text);
  if (!edit) return;
  const nodes = [];
  const walker = document.createTreeWalker(prose, 4 /* SHOW_TEXT */);
  for (let node = walker.nextNode(), start = 0; node; node = walker.nextNode()) {
    nodes.push([node, start]);
    start += node.data.length;
  }
  const host = nodes.find(([node, start]) => edit.startOffset <= start + node.data.length);
  for (const [node, start] of nodes) {
    const from = Math.max(edit.startOffset, start), to = Math.min(edit.endOffset, start + node.data.length);
    if (from < to) node.deleteData(from - start, to - from);
  }
  if (edit.insertedText) {
    if (host) host[0].insertData(edit.startOffset - host[1], edit.insertedText);
    else prose.prepend(document.createTextNode(edit.insertedText));
  }
  // As in z50-typing: a break at the very end has no line box of its own.
  if (text.endsWith("\n") && prose.lastChild?.nodeName !== "BR") prose.append(document.createElement("br"));
}
