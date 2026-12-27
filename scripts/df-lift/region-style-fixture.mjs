// A fake CSSOM and controllable same-origin fetch; no browser or project data.
export function styleDocument() {
  const requests = [], pending = new Map(), staticSheet = {};
  const document = {
    baseURI: "https://example.test/next/?project=synthetic",
    adoptedStyleSheets: [staticSheet],
    requests, staticSheet, pending,
    defaultView: {
      CSSStyleSheet: class {
        replaceSync(css) {
          if (document.failParse) throw Error("parse failed");
          this.css = css;
        }
      },
      fetch(url, options) {
        const file = url.pathname.split("/").at(-1);
        requests.push({ file, url: url.href, options });
        return new Promise(resolve => pending.set(file, resolve));
      },
    },
    finish(file, { ok = true, css = "." + file.replaceAll(".", "-") + " {}", mime = "text/css; charset=utf-8" } = {}) {
      const resolve = pending.get(file);
      if (!resolve) throw Error("No pending request: " + file);
      pending.delete(file);
      resolve({ ok, headers: new Headers({ "content-type": mime }), text: async () => css });
    },
    get css() { return this.adoptedStyleSheets[1]?.css; },
  };
  return document;
}
export const tick = () => new Promise(resolve => setImmediate(resolve));
export async function installStyles(document, loadStyles, files) {
  const ready = loadStyles(document, files);
  for (const file of files) document.finish(file);
  await ready;
}
