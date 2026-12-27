// Opens the review examples in a browser. Test-only: the app does not serve this page.
//   npm run review:pilot --workspace @vera/project-service-host
// Then open the printed address for a list. ?example=C05 and so on; ?direction=outbound for the
// other review; ?state= for an example's other states, as r14 names them.
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { serveNextAsset } from "../../src/next-assets.js";
import { c05 } from "./c05.js";
import { c07 } from "./c07.js";
import { c09 } from "./c09.js";
import { examples } from "./examples.js";
import { id } from "./harbor.js";
import { r14Source, states, wording } from "./r14.js";
import { combinedTransitions, T_KEYS, transitionDirections, transitionReview, transitionStates } from "./transitions.js";

type Change = Record<string, unknown>;
const first: Record<string, () => Change> = { C05: c05, C07: c07, C09: c09 };
/** Which reviews show it: both, only inbound (I…, C17b) or only outbound (O…). */
export const directionsOf = (key: string) => key.startsWith("I") || key === "C17b" || key === "CR-I" ? ["inbound"]
  : key.startsWith("O") || key === "CR-O" ? ["outbound"] : ["inbound", "outbound"];
export const KEYS = [...Object.keys(first), ...Object.keys(examples), "O02", "O09", "CR-I", "CR-O"].sort((a, b) => {
  const rank = (key: string) => "C I O CR-I CR-O".split(" ").indexOf(key.startsWith("CR") ? key : key[0]!);
  return rank(a) - rank(b) || a.localeCompare(b);
});

function one(key: string, direction: string, state?: string): Change {
  if (first[key]) return { ...first[key](), id: key };
  const make = examples[key];
  if (!make) throw new Error("No example " + key);
  const words = wording(key, direction, state), { update, ...made } = make(words.state);
  return { ...words, ...made, id: key, relation: undefined, railBadges: words.badges, badges: made.badges ?? [],
    ...(made.crossing ? { badges: made.crossing.map((slotId, index) => ({ slotId, tone: "note", text: index ? "↑ Continued from before heading" : "Continues after heading ↓" })) } : {}),
    ...(update ? { update: { action: update.action, change: { newer: update.newer, railBadges: [], warnings: [], actions: [] } } } : {}),
    ...structured(made, words.lines) };
}
// The line about a moved, removed or joined row is also the heading over those rows.
const structured = (made: object, lines: string[]) => "base" in made || !lines.some(line => /one (move|merge)$/u.test(line)) || lines.some(line => line.startsWith("One bed"))
  ? {} : { relation: lines[0], lines: lines.slice(1) };

const COUNTS: Record<string, [string, string]> = { verified: ["✓", "good"], attempted: ["△", "defer"], not: ["○", "quiet"], blocked: ["⊘", "blocked"] };
const STEPS = ["Prepare", "Duplicate v3", "Apply updates", "Verify v4", "Render", "Verify render"];
// Where r14 stops the progress bar in each render state (O10).
const PROGRESS: Record<string, string[]> = {
  Waiting: ["", "", "", "", "", ""], Resume: ["done", "done", "paused", "", "", ""], "Render retry": ["done", "done", "done", "done", "failed", ""],
  Cancel: ["done", "done", "done", "done", "cancelled", ""], Complete: ["done", "done", "done", "done", "done", "done"] };
function message(key: string, lines: string[], state: string) {
  const items: object[] = lines.filter(line => !(key === "O10" && line.endsWith("…"))).map(line => {
    const count = /^\d+ (verified|attempted|not|blocked)\b/u.exec(line);
    if (line.startsWith("@")) return { type: "action", text: line.slice(1) };
    return count ? { type: "count", text: `${COUNTS[count[1]!]![0]}  ${line}`, tone: COUNTS[count[1]!]![1] } : { type: "text", text: line };
  });
  if (key !== "O10") return items;
  const part = (name: string, from: number, to: number, finished: string) => {
    const steps = PROGRESS[state]!.slice(from, to), has = (value: string) => steps.includes(value);
    return { name, state: has("failed") ? "Failed" : has("cancelled") ? "Cancelled" : has("paused") ? "Paused" : steps.every(step => step === "done") ? finished : has("done") ? "In progress" : "Not started",
      steps: steps.map((value, index) => ({ name: STEPS[from + index], state: value })) };
  };
  return [{ type: "progress", stages: [part("Timeline v4", 0, 4, "Verified"), part("Render", 4, 6, "Complete")] }, ...items];
}

/** Everything the review screen needs for one address. */
export function review(key: string, direction: string, state?: string): { direction: string; changes: Change[]; panel?: object[]; note?: string; extra?: string } {
  if (T_KEYS.includes(key)) return transitionReview(key, transitionDirections(key).includes(direction) ? direction : "outbound", state);
  if (!directionsOf(key).includes(direction)) direction = directionsOf(key)[0]!;
  if (key === "CR-I") return { direction, changes: [...["C01", "C03a", "C08", "C17a", "I01", "I08"].map(item => one(item, direction)), ...combinedTransitions(direction)] };
  const combined = () => [one("C09", direction), one("C05", direction), one("C01", direction), one("C16", direction, "Audio offline")];
  if (key === "CR-O") return { direction, changes: [...combined(), ...combinedTransitions(direction)] };
  if (key === "O02") {
    const changes = ["C03b", "C01"].map((item): Change => { const made = one(item, direction); return { ...made, version: 4, resolveLabel: "Current Resolve · v4", plan: String(made.plan).replace("v4", "v5"),
      ...(item === "C03b" ? { railBadges: ["Skipped last update"], badges: [{ slotId: id(132), text: "Skipped last update", tone: "carried" }] } : {}) }; });
    return { direction, changes, panel: message(key, wording(key, direction).panel!, ""), note: "Includes the previously skipped Graphic range." };
  }
  if (key === "O09") {
    const at = state ?? states(key)[0]!, done = at === "Complete" || at === "Resolve-only preservation";
    const results = ["Verified in v4", done ? "Verified in v4" : "Attempted — not verified", done ? "Verified in v4" : "Not attempted", "Blocked · not submitted"];
    return { direction, panel: message(key, wording(key, direction, at).panel!, at),
      changes: combined().map((change, index) => ({ ...change, result: results[index], ...(done ? { applied: index < 3, resolveLabel: "Current Resolve · v4" } : {}) })) };
  }
  if (["I07", "O01a", "O01b", "O08", "O10"].includes(key)) {
    const words = wording(key, direction, state), made = examples[key]!(words.state);
    return { direction, panel: message(key, words.panel!, words.state), changes: made.newer ? [{ id: key, name: words.name, plain: true, rows: "all", ...made }] : [] };
  }
  // r14 plays these two results out after its button is pressed. This button writes nothing, so each has an address.
  const built = key === "O03" && ["Built", "Rendered"].includes(state ?? "") ? { result: "Verified in v4", leftOut: state!.toLowerCase(), resolveLabel: "Current Resolve · v4", applied: true, update: null, warnings: [], actions: [] } : null;
  if (built) return { direction, changes: [{ ...one(key, direction), ...built }] };
  const change = one(key, direction, state);
  return { direction, changes: [change], ...(typeof change.note === "string" ? { note: change.note } : {}), ...(key === "O03" ? { extra: "Update timeline and render" } : {}) };
}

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
const shown = await (await fetch("/review.json" + location.search)).json(), pictures = await (await fetch("/pictures.json")).json();
// r14 draws each sample clip with one of its own pictures. A replaced clip keeps its slot, so the clip's own name decides first.
const paint = stage => { for (const card of stage.querySelectorAll("[data-z31-placement]")) {
  const label = card.getAttribute("aria-label"), named = Object.keys(pictures.names).find(name => label.includes(name));
  const picture = named ? pictures.names[named] : pictures.slots[card.getAttribute("data-z31-placement")];
  if (picture) paintFootageFrame(card, { transcript: label }, picture); } };
window.mountReview = mountReview; // For tests that bring their own scripts.
try { window.review = await mountReview({ document, host: document.getElementById("next-frame"), ...shown, afterRows: paint });
  const only = shown.changes[0];
  if (only?.older && only.newer) window.review.marks = { found: reviewChange(only.older, only.newer, only).marks, mountMarks, reviewChange }; }
catch (error) { document.body.dataset.failed = String(error?.stack ?? error); throw error; }`;

function pictures() {
  const picture = (name: string) => {
    const found = new RegExp(`^\\s+${name}: "(data:image/png;base64,[^"]+)"`, "mu").exec(r14Source);
    if (!found) throw new Error("r14 has no picture named " + name);
    return found[1]!;
  };
  const all = (names: Record<string, string>) => Object.entries(names).map(([key, name]): [string, string] => [key, picture(name)]);
  const slots = { 4: "horizon", 31: "harbor", 51: "sensor", 52: "ferry", 62: "sensor", 72: "blink", 81: "harbor", 82: "sensor", 83: "gulls", 91: "fog" };
  return { slots: Object.fromEntries(all(slots).map(([slot, url]) => [id(Number(slot)), url] as const)),
    names: Object.fromEntries<string | undefined>(all({ "sensor-housing-cu": "sensor", "channel-light-dusk": "blink", "harbour-mouth-wide": "harbor", "gull-liftoff": "gulls", "maintenance-report": "horizon", "debris-at-opening": "fog" })) };
}

export async function startReviewPilot(port = 0): Promise<{ origin: string; server: Server }> {
  const files = new Map<string, [string, string]>([
    ["/next/pilot", ["text/html", page]], ["/pilot.css", ["text/css", css]], ["/pilot.js", ["text/javascript", script]],
    // Imported by the lower-third region, which this page never mounts.
    ["/ev24-lower-third-schema.js", ["text/javascript", "export default {};"]],
    ...Object.entries(first).map(([name, example]): [string, [string, string]] =>
      [`/${name}.json`, ["application/json", JSON.stringify(example())]]),
    ["/pictures.json", ["application/json", JSON.stringify(pictures())]],
  ]);
  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1"), query = url.searchParams;
      if (url.pathname === "/" && !url.search) { response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(contents()); return; }
      if (url.pathname === "/") { response.writeHead(302, { location: "/next/pilot" + url.search }).end(); return; }
      if (url.pathname === "/review.json") {
        const shown = review(query.get("example") ?? "C09", query.get("direction") === "outbound" ? "outbound" : "inbound", query.get("state") ?? undefined);
        response.writeHead(200, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify(shown));
        return;
      }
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
    })().catch((error: unknown) => response.writeHead(404).end(String(error)));
  });
  await new Promise<void>(resolve => server.listen(port, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The pilot did not start");
  return { origin: `http://127.0.0.1:${address.port}`, server };
}

function contents() {
  const link = (key: string, direction: string, state: string) => `<a href="/?${new URLSearchParams({ example: key, direction, ...(state ? { state } : {}) }).toString()}">${direction === "inbound" ? "Resolve to script" : "Script to Resolve"}${state ? ` · ${state}` : ""}</a>`;
  return `<!doctype html><meta charset="utf-8"><title>Review examples</title><style>body{font:14px/1.7 system-ui;margin:24px}a{margin-right:14px}</style><h1>Review examples</h1>`
    + [...KEYS, ...T_KEYS].map(key => { const own = T_KEYS.includes(key), all = own ? transitionStates(key) : key === "O03" ? [...states(key), "Built", "Rendered"] : states(key); return `<p><strong>${key}</strong> ${(own ? transitionDirections(key) : directionsOf(key)).flatMap(direction => (all.length > 1 ? all : [""]).map(state => link(key, direction, state))).join(" ")}</p>`; }).join("");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { origin } = await startReviewPilot(8138);
  console.log(`Every example: ${origin}/`);
}
