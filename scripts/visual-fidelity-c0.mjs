// The C0 check-in sheet (DF-02, #1110; plan section 6). One page for the
// Producer: every approved screen and state with the design that governs it,
// the current app's drift against each region, and the r30-versus-r36 result.
// It is built from the gate's report(s), so every picture on it is a render
// that reproduced with 0 px.

import { copyFile, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { REPOSITORY_ROOT, VIEWPORTS, loadJson } from "./visual-fidelity.mjs";

function escape(value) {
  return String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

/** Plain wording for one region's drift in the current app. */
export function driftText(result) {
  const app = result?.app;
  if (!result) return "not measured at this size";
  if (!app?.measured) return app?.captureFailed ? "the app could not be put in this state" : "not in the app yet";
  if (app.pass) return "matches";
  const { pixels } = app;
  const parts = [];
  if (pixels?.geometryMatch === false) {
    parts.push(`wrong size: ${pixels.candidate.width}×${pixels.candidate.height} instead of ${pixels.source.width}×${pixels.source.height}`);
  } else if (pixels?.changedPixels > 0 || pixels?.changedPercent > 0) {
    const rounded = pixels.changedPercent.toFixed(1);
    parts.push(rounded === "0.0"
      ? `<0.1% of pixels differ${pixels.changedPixels ? ` (${pixels.changedPixels} px)` : ""}`
      : `${rounded}% of pixels differ`);
  }
  const count = app.structure?.differenceCount ?? 0;
  if (count) parts.push(`${count} structure difference${count === 1 ? "" : "s"}`);
  const failedRoutes = (app.routes ?? []).filter((route) => !route.pass).length;
  if (failedRoutes) parts.push(`${failedRoutes}/${app.routes.length} interaction routes differ`);
  if (app.stable === false) parts.push("render never settled");
  return parts.join("; ") || "does not match (no detailed difference recorded)";
}

/**
 * Group the state renders by state, with one entry per viewport. With the
 * state book, every book state is listed even when no report rendered it, and
 * each state/viewport the book asks for but no report holds is a gap (for
 * example, a shard whose report is missing).
 */
export function collectStates(reports, book) {
  const states = new Map();
  for (const { report, directory } of reports) {
    for (const state of report.states ?? []) {
      const entry = states.get(state.state) ?? { ...state, renders: {} };
      entry.renders[state.viewport] = { ...state, directory };
      states.set(state.state, entry);
    }
  }
  const gaps = [];
  for (const state of book?.states ?? []) {
    if (!states.has(state.id)) {
      states.set(state.id, { state: state.id, design: state.design, governing: state.governing, screen: state.screen, name: state.name, regions: [], renders: {} });
    }
    for (const viewport of state.viewports) {
      if (!states.get(state.id).renders[viewport]) gaps.push({ state: state.id, viewport, screen: state.screen, name: state.name });
    }
  }
  return Object.assign([...states.values()], { gaps });
}

export async function writeC0Sheet({ reportDirectories, comparisonDirectory, outputPath, root = REPOSITORY_ROOT }) {
  const references = await loadJson(path.join(root, "design/fidelity/references.json"));
  const book = await loadJson(path.join(root, "design/fidelity/states.json"));
  const designs = new Map(references.designs.map((design) => [design.id, design]));
  const reports = [];
  for (const directory of reportDirectories) reports.push({ directory, report: await loadJson(path.join(directory, "report.json")) });
  let comparison = null;
  if (comparisonDirectory) {
    try {
      comparison = JSON.parse(await readFile(path.join(comparisonDirectory, "report.json"), "utf8"));
    } catch {
      comparison = null;
    }
  }
  await rm(outputPath, { recursive: true, force: true });
  await mkdir(outputPath, { recursive: true });

  const states = collectStates(reports, book);
  const { gaps } = states;
  const viewports = Object.keys(VIEWPORTS);
  // Copy every state picture next to the sheet so the folder opens on its own.
  for (const state of states) {
    for (const [viewport, render] of Object.entries(state.renders)) {
      if (!render.selfCheck.pass) continue;
      const target = path.join(outputPath, "screens", viewport, `${state.state}.png`);
      await mkdir(path.dirname(target), { recursive: true });
      await copyFile(path.join(render.directory, render.image), target);
      render.copied = path.posix.join("screens", viewport, `${state.state}.png`);
    }
  }
  const results = reports.flatMap(({ report, directory }) => (report.results ?? []).map((result) => ({ ...result, directory })));
  const regionIds = [...new Set(results.map((result) => result.region))];
  const regionRows = regionIds.map((id) => {
    const byViewport = Object.fromEntries(viewports.map((viewport) => [viewport, results.find((result) => result.region === id && result.viewport === viewport)]));
    const any = Object.values(byViewport).find(Boolean);
    return { id, authority: any.authority, kind: any.kind, state: any.state, byViewport };
  });
  // Copy the app pictures for the regions the app was measured in.
  for (const row of regionRows) {
    for (const [viewport, result] of Object.entries(row.byViewport)) {
      if (!result?.app?.measured) continue;
      for (const name of ["design.png", "app.png", "app-diff.png"]) {
        const target = path.join(outputPath, "drift", viewport, row.id, name);
        await mkdir(path.dirname(target), { recursive: true });
        await copyFile(path.join(result.directory, viewport, row.id, name), target);
      }
      result.driftImages = path.posix.join("drift", viewport, row.id);
    }
  }

  const failures = reports.flatMap(({ report }) => report.failures ?? []);
  const renders = states.flatMap((state) => Object.values(state.renders));
  const reproduced = renders.filter((render) => render.selfCheck.pass).length;
  const badRenders = renders.filter((render) => !render.selfCheck.pass);
  const screens = [...new Set(states.map((state) => state.screen))];
  const designTitle = (id) => designs.get(id)?.title ?? id;
  const designLink = (id) => designs.get(id)?.accepted?.link;
  const governingCell = (id) => designLink(id) ? `<a href="${escape(designLink(id))}">${escape(designTitle(id))}</a>` : escape(designTitle(id));

  const screenSections = screens.map((screen) => {
    const items = states.filter((state) => state.screen === screen).map((state) => {
      const pictures = viewports.map((viewport) => {
        const render = state.renders[viewport];
        if (!render && gaps.some((gap) => gap.state === state.state && gap.viewport === viewport)) {
          return `<figure class="none bad"><figcaption>${VIEWPORTS[viewport].label}</figcaption><p>Missing: no report holds this render</p></figure>`;
        }
        if (!render) return `<figure class="none"><figcaption>${VIEWPORTS[viewport].label}</figcaption><p>Not drawn at this size</p></figure>`;
        if (!render.selfCheck.pass) return `<figure class="none bad"><figcaption>${VIEWPORTS[viewport].label}</figcaption><p>${escape(render.selfCheck.summary)}</p></figure>`;
        return `<figure><figcaption>${VIEWPORTS[viewport].label} · rendered twice, 0 px</figcaption><a href="${render.copied}"><img loading="lazy" src="${render.copied}" alt="${escape(state.name)} at ${VIEWPORTS[viewport].label}"></a></figure>`;
      }).join("");
      return `<article id="${escape(state.state)}"><h3>${escape(state.name)}</h3><p class="meta">Governed by ${governingCell(state.governing)} · state <code>${escape(state.state)}</code>${state.regions.length ? ` · regions: ${state.regions.map((id) => `<code>${escape(id)}</code>`).join(" ")}` : ""}</p><div class="pair">${pictures}</div></article>`;
    }).join("\n");
    return `<section><h2>${escape(screen)}</h2>${items}</section>`;
  }).join("\n");

  const notInApp = (row) => Object.values(row.byViewport).every((result) => !result || result.app?.reason === "not reachable in the app yet");
  const absent = regionRows.filter(notInApp);
  const scoreboard = regionRows.filter((row) => !notInApp(row)).map((row) => {
    const cells = viewports.map((viewport) => {
      const result = row.byViewport[viewport];
      const text = driftText(result);
      const link = result?.driftImages ? ` <a href="${result.driftImages}/app.png">app</a> · <a href="${result.driftImages}/app-diff.png">difference</a>` : "";
      return `<td class="${result?.app?.measured ? (result.app.pass ? "ok" : "bad") : "muted"}">${escape(text)}${link}</td>`;
    }).join("");
    return `<tr><td><code>${escape(row.id)}</code></td><td>${escape(designTitle(row.authority))}</td>${cells}</tr>`;
  }).join("\n");
  const measured = regionRows.filter((row) => Object.values(row.byViewport).some((result) => result?.app?.measured));
  const matching = measured.filter((row) => Object.values(row.byViewport).every((result) => !result?.app?.measured || result.app.pass));

  let comparisonSection = "<p>The comparison was not run.</p>";
  if (comparison) {
    const differing = comparison.rows.filter((row) => row.verdict !== "identical");
    comparisonSection = `<p>${Object.entries(comparison.totals).map(([name, value]) => `${escape(name)}: <b>${value}</b>`).join(" · ")}.</p>
<p>Every region that r29 or r30 owns, and every section heading, row, visual card and Library item in the default state, was rendered in r30 and in r36 with the same controls and compared element by element. Each difference below is a question for you; none is assumed. The full table with pictures is <a href="r30-r36/comparison.html">r30-r36/comparison.html</a>.</p>
<table><tr><th>Size</th><th>State</th><th>Part</th><th>Owner</th><th>Result</th><th>What differs</th></tr>${differing.slice(0, 200).map((row) =>
  `<tr><td>${row.viewport}</td><td><code>${escape(row.state)}</code></td><td>${escape(row.label)}</td><td>${escape(row.authority)}</td><td>${escape(row.verdict)}</td><td>${escape(row.summary ?? "")}</td></tr>`).join("")}</table>`;
  }

  const notRendered = references.designs.filter((design) => design.role !== "inherited" && !states.some((state) => state.design === design.id ||
    state.governing === design.id)).map((design) => `<li><b>${escape(design.title)}</b>: ${escape(
    design.source.kind === "archive" ? "kept only in the design archive, so it is not rendered here; it gets its own state book in the Research repository (RS-DF-02)" :
      design.source.kind === "covered-by" ? `drawn inside ${design.source.designs.join(" and ")}; see the S03 states` :
        design.source.kind === "unlocated" ? "the design file has not been found" :
          design.source.kind === "metadata-only" ? "approval registered; not renderable in this gate" : "no state book entry")}</li>`).join("");

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>C0 · The reference book</title><style>
body{margin:0;background:#f4f5f7;color:#1b1f24;font:15px/1.5 Inter,system-ui,sans-serif}
main{max-width:1400px;margin:0 auto;padding:32px 28px 80px}
h1{font-size:28px;margin:0 0 4px}h2{font-size:21px;margin:44px 0 10px;padding-top:12px;border-top:2px solid #d5d9e0}h3{font-size:16px;margin:22px 0 2px}
.lead{font-size:16px;max-width:900px}.meta{margin:0 0 8px;color:#55606e;font-size:13px}
code{font:12px ui-monospace,Menlo,monospace;background:#e8ebef;padding:1px 4px;border-radius:3px}
.pair{display:grid;grid-template-columns:1280fr 1024fr;gap:14px;align-items:start}
figure{margin:0;background:#fff;border:1px solid #d5d9e0;border-radius:6px;padding:8px}figure img{display:block;width:100%;height:auto}
figcaption{font-size:12px;color:#55606e;margin-bottom:6px}figure.none p{color:#55606e}figure.bad p{color:#b3261e;font-weight:700}
table{border-collapse:collapse;width:100%;background:#fff;font-size:13px}td,th{border-bottom:1px solid #e1e4e9;padding:6px 8px;text-align:left;vertical-align:top}
td.ok{color:#1e7b3a}td.bad{color:#b3261e}td.muted{color:#7a8491}
.summary{display:flex;gap:14px;flex-wrap:wrap;margin:18px 0}.summary div{background:#fff;border:1px solid #d5d9e0;border-radius:6px;padding:10px 14px}
.summary b{display:block;font-size:22px}.problems{background:#fff4f2;border:1px solid #f0c4bd;border-radius:6px;padding:10px 14px;margin:0 0 16px}.problems ul{margin:6px 0}nav a{margin-right:12px}
</style></head><body><main>
<h1>C0 · The reference book</h1>
<p class="lead">Every approved design, put into each of its named states with its own controls, and the design that governs each one. Please check that these are the screens and states you mean. Nothing here is the new app yet: the last section is how far the current app is from each region today.</p>
<div class="summary"><div><b>${states.length}</b>states</div><div><b>${renders.length}</b>renders at the two sizes</div><div><b>${reproduced} of ${renders.length}</b>rendered twice with 0 px difference</div><div><b>${matching.length} of ${measured.length}</b>measured app regions match</div></div>
${badRenders.length ? `<div class="problems"><b>${badRenders.length} state ${badRenders.length === 1 ? "render does" : "renders do"} not reproduce yet</b>, so ${badRenders.length === 1 ? "it is" : "they are"} not a reference:<ul>${badRenders.map((render) =>
  `<li><a href="#${escape(render.state)}">${escape(render.name)}</a> (${escape(render.screen)}, ${VIEWPORTS[render.viewport].label}): ${escape(render.selfCheck.summary)}</li>`).join("")}</ul>${failures.length ? `<details><summary>Every gate failure, as the gate wrote it</summary><ul>${failures.map((failure) => `<li><code>${escape(failure)}</code></li>`).join("")}</ul></details>` : ""}</div>` : ""}
${gaps.length ? `<div class="problems"><b>${gaps.length} state ${gaps.length === 1 ? "render is" : "renders are"} missing from the reports</b>, so the sheet is incomplete:<ul>${gaps.map((gap) =>
  `<li><a href="#${escape(gap.state)}">${escape(gap.name)}</a> (${escape(gap.screen)}, ${VIEWPORTS[gap.viewport].label})</li>`).join("")}</ul></div>` : ""}
<nav>${screens.map((screen) => `<a href="#${escape(screen.replaceAll(" ", "-"))}">${escape(screen)}</a>`).join("")}<a href="#drift">Drift scoreboard</a><a href="#r30-r36">r30 versus r36</a></nav>
<h2>How to read this</h2>
<ul><li>Each state shows the design at 1280 × 800 and 1024 × 768. Click a picture to open it full size.</li>
<li>"Governed by" is the one approved design that decides how that part looks (plan section 2). For S03, r36 governs the header, roles, History, Build, settings, footer and "+ Visual"; r29 governs the script page, Stash, Sorting and comments; r30 governs the Library and quotes.</li>
<li>Review-only controls in the designs (the grey buttons above each design) are not part of the product. The fake window strip and rounded window corners are dropped in the app.</li>
<li>Controls for features that are not in Q200 will look exactly as designed, disabled, and say "Not available yet" only on hover or keyboard focus.</li></ul>
${screenSections.replace(/<section><h2>([^<]+)<\/h2>/g, (match, title) => `<section id="${escape(title.replaceAll(" ", "-"))}"><h2>${title}</h2>`)}
<h2 id="drift">Drift scoreboard: the current app against each region</h2>
<p>The current app opened on a new, empty project ("Harbor Lights Explainer"), compared with the design region at the same size. Zero tolerance: any changed pixel counts. The real script is seeded in DF-03, so most regions cannot be put in the same state in today's app yet.</p>
<table><tr><th>Region</th><th>Governed by</th>${viewports.map((viewport) => `<th>${VIEWPORTS[viewport].label}</th>`).join("")}</tr>${scoreboard}</table>
<p>${absent.length} more regions are not in the app yet, so there is nothing to compare: ${[...new Set(absent.map((row) => row.id.split(".").slice(0, 2).join(".")))].map((id) => `<code>${escape(id)}</code>`).join(" ")}.</p>
<h2 id="r30-r36">r30 versus r36</h2>
${comparisonSection}
${notRendered ? `<h2>Approved designs with no states on this sheet</h2><ul>${notRendered}</ul>` : ""}
</main></body></html>`;
  await writeFile(path.join(outputPath, "index.html"), html);
  if (comparisonDirectory && comparison) {
    await cp(comparisonDirectory, path.join(outputPath, "r30-r36"), { recursive: true });
  }
  const markdown = [
    "## C0 · The reference book",
    "",
    `${states.length} states · ${renders.length} renders at two sizes · ${reproduced} of ${renders.length} rendered twice with 0 px difference · ${matching.length} of ${measured.length} measured app regions match.`,
    "",
    "| Screen | State | Governed by | 1280 × 800 | 1024 × 768 |",
    "| --- | --- | --- | --- | --- |",
    ...(gaps.length ? [`**${gaps.length} state ${gaps.length === 1 ? "render is" : "renders are"} missing from the reports:** ${gaps.map((gap) => `${gap.state} (${gap.viewport})`).join(", ")}.`, ""] : []),
    ...states.map((state) => `| ${state.screen} | ${state.name} | ${designTitle(state.governing)} | ${viewports.map((viewport) => state.renders[viewport] ? (state.renders[viewport].selfCheck.pass ? "0 px" : `**${state.renders[viewport].selfCheck.summary}**`) : gaps.some((gap) => gap.state === state.state && gap.viewport === viewport) ? "**missing**" : "not drawn").join(" | ")} |`),
    "",
  ].join("\n");
  await writeFile(path.join(outputPath, "c0.md"), `${markdown}\n`);
  return { states: states.length, renders: renders.length, reproduced, gaps };
}
