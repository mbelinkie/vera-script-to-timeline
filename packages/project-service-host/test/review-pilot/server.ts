// Opens the review pilot in a browser. Test-only: the app does not serve this page.
//   npm run review:pilot --workspace @vera/project-service-host
// Then open a printed address. ?example=C05, C07 or C09; ?direction=outbound for the other review.
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { fileURLToPath } from "node:url";
import { serveNextAsset } from "../../src/next-assets.js";
import { c05 } from "./c05.js";
import { c07 } from "./c07.js";
import { c09 } from "./c09.js";
import { id } from "./harbor.js";

const examples = { C05: c05, C07: c07, C09: c09 };

const r14 = new URL("../../../../docs/prototypes/issue-137/Shared S03 Review Foundation - issue 137 r14.dc.html", import.meta.url);
const browser = new URL("../../browser/", import.meta.url);
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Review pilot</title>
<link rel="stylesheet" href="/next/foundation-frame.generated.css"><link rel="stylesheet" href="/next/font.css">
<link rel="stylesheet" href="/pilot.css"><script type="module" src="/pilot.js"></script></head><body>
<div id="next-frame"><div class="pilot-bar">vera.suite / script-to-timeline / harbor-lights-explainer</div>
<div class="pilot-title"><strong>Harbor Lights Explainer</strong><span>Project · Harbor Lights</span></div></div></body></html>`;
// The window strip and title are r14's sample frame, not part of the review.
const css = `body{margin:0}.pilot-bar{box-sizing:border-box;flex:none;height:30px;padding:0 12px 0 28px;font:500 11.5px/29px Inter,sans-serif;color:#7b828c;background:#171a20;border-bottom:1px solid #262b33}
.pilot-title{box-sizing:border-box;flex:none;display:grid;height:54px;padding:8px 14px;background:#161920;border-bottom:1px solid #262b33}
.pilot-title strong{font:600 17px/22px Inter,sans-serif;color:#f2efe8}.pilot-title span{font:500 11.5px/1.3 Inter,sans-serif;color:#7b828c}
@media (max-width:1024px){.pilot-title{height:52px;padding:7px 10px}}`;
const script = `import { mountMarks, reviewChange } from "/next/review-marks.js";
import { mountReview } from "/next/review-surface.js";
import { paintFootageFrame } from "/next/z31-footage.js";
const query = new URLSearchParams(location.search), direction = query.get("direction") === "outbound" ? "outbound" : "inbound";
const change = await (await fetch("/" + (query.get("example") ?? "C09") + ".json")).json(), pictures = await (await fetch("/pictures.json")).json();
const paint = stage => { for (const card of stage.querySelectorAll("[data-z31-placement]")) {
  const picture = pictures[card.getAttribute("data-z31-placement")]; if (picture) paintFootageFrame(card, { transcript: card.getAttribute("aria-label") }, picture); } };
try { Object.assign(change, reviewChange(change.older, change.newer));
  window.review = await mountReview({ document, host: document.getElementById("next-frame"), direction, change, afterRows: paint });
  window.review.marks = { found: change.marks, mountMarks, reviewChange }; }
catch (error) { document.body.dataset.failed = String(error?.stack ?? error); throw error; }`;

function pictures() {
  const source = readFileSync(r14, "utf8");
  const picture = (name: string) => {
    const found = new RegExp(`^\\s+${name}: "(data:image/png;base64,[^"]+)"`, "mu").exec(source);
    if (!found) throw new Error("r14 has no picture named " + name);
    return found[1];
  };
  return Object.fromEntries(Object.entries({ 4: "horizon", 51: "sensor", 52: "ferry", 62: "sensor", 72: "blink", 81: "harbor", 82: "sensor", 83: "gulls", 91: "fog" })
    .map(([slot, name]) => [id(Number(slot)), picture(name)]));
}

export async function startReviewPilot(port = 0): Promise<{ origin: string; server: Server }> {
  const files = new Map<string, [string, string]>([
    ["/next/pilot", ["text/html", page]], ["/pilot.css", ["text/css", css]], ["/pilot.js", ["text/javascript", script]],
    // Imported by the lower-third region, which this page never mounts.
    ["/ev24-lower-third-schema.js", ["text/javascript", "export default {};"]],
    ...Object.entries(examples).map(([name, example]): [string, [string, string]] =>
      [`/${name}.json`, ["application/json", JSON.stringify(example())]]),
     ["/pictures.json", ["application/json", JSON.stringify(pictures())]],
  ]);
  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/") { response.writeHead(302, { location: "/next/pilot" + url.search }).end(); return; }
      const file = files.get(url.pathname);
      if (file) { response.writeHead(200, { "content-type": file[0] + "; charset=utf-8" }).end(file[1]); return; }
      // Row modules also import a few files from the folder above, as the app serves them.
      const shared = /^\/((?:contracts\/browser\/)?[a-z][a-z0-9-]*\.js)$/u.exec(url.pathname);
      if (shared) {
        const source = readFileSync(new URL(shared[1]!.replace(/^contracts/u, "../../contracts"), browser));
        response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" }).end(source);
        return;
      }
      const asset = await serveNextAsset(new Request(url));
      if (!asset) { response.writeHead(404).end(); return; }
      response.writeHead(asset.status, Object.fromEntries(asset.headers)).end(Buffer.from(await asset.arrayBuffer()));
    })().catch(() => response.writeHead(404).end());
  });
  await new Promise<void>(resolve => server.listen(port, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The pilot did not start");
  return { origin: `http://127.0.0.1:${address.port}`, server };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { origin } = await startReviewPilot(8138);
  for (const example of Object.keys(examples)) {
    console.log(`${example}  Resolve to script: ${origin}/?example=${example}\n     Script to Resolve: ${origin}/?example=${example}&direction=outbound`);
  }
}
