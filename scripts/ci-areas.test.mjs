import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { affectsFidelity, affectsLift, areasForPath, areasForPaths, classifyAreas, classifyFidelity, classifyLift } from "./ci-areas.mjs";
import { FIDELITY_REFERENCES_PATH, RUNTIME_MARKDOWN_PATHS } from "./ci-docs-only.mjs";

const ALL = { python: true, service_host: true, design: true };
const only = (...areas) => ({ python: areas.includes("python"), service_host: areas.includes("service_host"), design: areas.includes("design") });

function git(directory, ...args) {
  const result = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], {
    cwd: directory,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function write(root, file, text) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
}

function commit(root) {
  git(root, "add", "--all");
  git(root, "commit", "-q", "-m", "change");
  return git(root, "rev-parse", "HEAD").trim();
}

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), "vera-ci-areas-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-q");
  write(root, "README.md", "base\n");
  write(root, "docs/locked.md", "a locked design source\n");
  write(root, FIDELITY_REFERENCES_PATH, JSON.stringify({ designs: [{ source: { path: "docs/locked.md" } }] }));
  return { root, baseSha: commit(root) };
}

test("a typical design ticket skips only the Python tests", () => {
  assert.deepEqual(
    areasForPaths([
      "packages/project-service-host/browser/next/z56-sorting.js",
      "packages/project-service-host/browser/next/z56-sort-bar.generated.js",
      "packages/project-service-host/test/next-sorting.test.ts",
      "scripts/df-lift/regions/z56.lift.json",
      "design/fidelity/regions.json",
    ]),
    only("service_host", "design"),
  );
});

test("design tooling alone runs only the design jobs", () => {
  for (const file of ["scripts/df-lift/regenerate.mjs", "scripts/visual-fidelity-capture.mjs", "scripts/seed-design-script.mjs", "scripts/design-seed.test.mjs", "scripts/long-script.mjs"]) {
    assert.deepEqual(areasForPaths([file]), only("design"), file);
  }
});

test("Python code, Python tests and the word-timing workspace run the Python tests", () => {
  for (const file of ["tests/test_inbound_review.py", "fixtures/fixture-kit.json", "integrations/resolve/x.py", "packages/word-timing/src/vera_word_timing/cli.py", "packages/public-page-capture/src/ordinary-pdf-build.ts", "packages/public-page-capture/test/support/ordinary-pdf-build-host.ts", "packages/spotlight-matte/src/spotlight-matte.ts", "scripts/check_timeline_speed.py", "tools/mac-bridge/x.py"]) {
    assert.deepEqual(areasForPaths([file]), only("python"), file);
  }
});

test("code the service host and design seed spawn or read runs everything", () => {
  for (const file of ["python/vera_timeline_agent/quote_template_cli.py", "tests/data/authoring_v2/x.json", "contracts/script-document-v2.schema.json", "packages/contracts/src/index.ts"]) {
    assert.deepEqual(areasForPaths([file]), ALL, file);
  }
});

test("service-host workspace dependencies run service-host and design jobs", () => {
  for (const name of ["project-authorization", "project-builds", "project-collaboration", "project-documents", "project-service-host"]) {
    assert.deepEqual(areasForPaths([`packages/${name}/src/index.ts`]), only("service_host", "design"), name);
  }
});

test("service-host tests run only the service-host jobs, except the design jobs' app host", () => {
  assert.deepEqual(areasForPaths(["packages/project-service-host/test/comments-panel.test.ts"]), only("service_host"));
  for (const file of ["packages/project-service-host/test/fidelity-app-host.ts", "packages/project-service-host/test/loopback-port.ts",
    "packages/project-service-host/test/clip-breaker-fidelity-fixture.ts", "packages/project-service-host/test/youtube-presentation-seed-fixture.ts"]) {
    assert.deepEqual(areasForPaths([file]), only("service_host", "design"), file);
  }
});

test("the QA backup and restore scripts run the service-host tests, and other shell scripts everything", () => {
  for (const file of ["scripts/stt-qa-backup.sh", "scripts/stt-qa-restore.sh"]) {
    assert.deepEqual(areasForPaths([file]), only("service_host"), file);
  }
  assert.deepEqual(areasForPaths(["scripts/review.sh"]), ALL);
});

test("shared config, lockfiles, CI and test infrastructure run everything", () => {
  for (const file of [
    ".github/workflows/validate.yml",
    ".github/actions/setup/action.yml",
    "package.json",
    "package-lock.json",
    "uv.lock",
    "pyproject.toml",
    "tsconfig.base.json",
    "eslint.config.mjs",
    "conftest.py",
    "ci_shards.py",
    ".nvmrc",
    "scripts/ci-areas.mjs",
    "packages/project-service-host/package.json",
    "packages/project-service-host/vitest.config.ts",
    "packages/spotlight-matte/package.json",
  ]) {
    assert.deepEqual(areasForPaths([file]), ALL, file);
  }
});

test("unknown paths run everything", () => {
  for (const file of ["packages/new-workspace/src/a.ts", "scripts/fixtures/a.json", "something-new.txt", "docs/verification/video-formats/qualified-formats.json"]) {
    assert.deepEqual(areasForPaths([file]), ALL, file);
  }
});

test("TypeScript-only workspaces, repository scripts and prose run no gated jobs", () => {
  for (const file of ["packages/spotlight-evidence/src/a.ts", "packages/spotlight-matte/test/a.test.ts", "packages/public-page-capture/test/a.test.ts", "scripts/roadmap.mjs", "docs/notes.md", "AGENTS.md"]) {
    assert.deepEqual(areasForPaths([file]), only(), file);
  }
});

test("runtime Markdown runs everything and locked design Markdown runs the design jobs", () => {
  assert.deepEqual(areasForPaths([RUNTIME_MARKDOWN_PATHS[0]]), ALL);
  assert.deepEqual(areasForPath("docs/design.md", { locked: new Set(["docs/design.md"]) }), ["service_host", "design"]);
});

test("every tracked file maps to an area set without throwing", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const files = spawnSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).stdout.split("\0").filter(Boolean);
  assert.ok(files.length > 100);
  for (const file of files) assert.ok(Array.isArray(areasForPath(file)));
});

test("pushes and manual runs select every area", () => {
  assert.deepEqual(classifyAreas({ eventName: "push" }), ALL);
  assert.deepEqual(classifyAreas({ eventName: "workflow_dispatch" }), ALL);
});

test("pull requests are classified from the merge-base diff", (t) => {
  const { root, baseSha } = fixture(t);
  write(root, "packages/project-service-host/browser/next/a.js", "export {};\n");
  const headSha = commit(root);
  assert.deepEqual(classifyAreas({ eventName: "pull_request", baseSha, headSha, cwd: root }), only("service_host", "design"));
});

test("a locked design source edited in the PR runs the design jobs", (t) => {
  const { root, baseSha } = fixture(t);
  write(root, "docs/locked.md", "edited\n");
  const headSha = commit(root);
  assert.deepEqual(classifyAreas({ eventName: "pull_request", baseSha, headSha, cwd: root }), only("service_host", "design"));
});

test("pull requests need commit SHAs", () => {
  assert.throws(() => classifyAreas({ eventName: "pull_request", baseSha: "main", headSha: "HEAD" }), /commit SHAs/);
});

test("the CLI writes one flag per area to the Actions output", (t) => {
  const { root, baseSha } = fixture(t);
  write(root, "tests/test_a.py", "\n");
  const headSha = commit(root);
  const output = path.join(root, "out.txt");
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "ci-areas.mjs");
  const result = spawnSync(process.execPath, [script], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, GITHUB_EVENT_NAME: "pull_request", VERA_BASE_SHA: baseSha, VERA_HEAD_SHA: headSha, GITHUB_OUTPUT: output },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(output, "utf8"), "python=true\nservice_host=false\ndesign=false\nlift=false\nfidelity=false\n");
});

test("the lift drift check runs only for paths that can change a recipe's output", () => {
  for (const file of ["design/fidelity/regions.json", "scripts/df-lift/regenerate.mjs", "scripts/df-lift/regions/z56.lift.json",
    "scripts/visual-fidelity-capture.mjs", "packages/project-service-host/browser/next/z56-sort-bar.generated.js",
    "package-lock.json", ".github/workflows/validate.yml", "something-new.txt"]) {
    assert.equal(affectsLift(file), true, file);
  }
  for (const file of ["packages/project-service-host/browser/next/z56-sorting.js", "packages/project-builds/src/index.ts",
    "scripts/df-lift/99-z42-quotes.seed-check.mjs", "scripts/df-lift/z41-accepted.test.mjs", "scripts/seed-design-research.mjs",
    "python/vera_timeline_agent/x.py", "tests/test_x.py", "AGENTS.md"]) {
    assert.equal(affectsLift(file), false, file);
  }
});

test("lift is classified from the pull request diff and always runs on a push", (t) => {
  const { root, baseSha } = fixture(t);
  write(root, "packages/project-service-host/browser/next/a.js", "export {};\n");
  const headSha = commit(root);
  assert.equal(classifyLift({ eventName: "pull_request", baseSha, headSha, cwd: root }), false);
  assert.equal(classifyLift({ eventName: "push" }), true);
});

// Paths the design jobs run for that cannot reach the compared pictures.
const NOT_DRAWN = [
  "python/vera_timeline_agent/inbound_write.py", "python/vera_timeline_agent/presenter_conform.py",
  "python/vera_timeline_agent/timeline_mixed.py", "python/vera_timeline_agent/changed_rows_cli.py",
  "python/vera_timeline_agent/review_target_rules.py", "python/vera_timeline_agent/build_studio_readback.py",
  "python/vera_timeline_agent/prep_media.py", "python/vera_timeline_agent/narration/measure.py",
  "packages/contracts/src/outbound-review-cards.ts", "packages/contracts/src/shoot-registration.ts",
  "packages/project-service-host/src/serve-shared.ts",
  "packages/contracts/test/compiler-v2.test.ts", "packages/project-builds/test/migration.test.ts",
  "tests/data/changed_rows/sample.json", "docs/presenter-takes.md",
];
const NEVER_DESIGN = ["tests/test_x.py", "packages/project-service-host/test/comments-panel.test.ts", "AGENTS.md", "docs/notes.md"];
const DRAWN = [
  "packages/project-service-host/browser/next/z56-sorting.js", "packages/project-service-host/browser/next/z56-sort-bar.generated.js",
  "design/fidelity/regions.json", "scripts/df-lift/measure-seed.mjs", "scripts/visual-fidelity-capture.mjs", "scripts/seed-design-script.mjs",
  "packages/project-service-host/test/fidelity-app-host.ts", "packages/contracts/test/issue-367-fixture.ts",
  "packages/project-service-host/test/page-capture-worker-fixture.ts", "packages/project-service-host/test/page-capture-seed-fixture.ts",
  "tests/data/issue_39_public_page_capture/provenance-revision-observation.json",
  "packages/project-service-host/src/serve.ts", "packages/project-documents/src/service.ts", "packages/contracts/src/authoring-v2.ts",
  "packages/project-documents/migrations/001_stt_projects_documents.sql", "contracts/script-document-v2.schema.json",
  "python/vera_timeline_agent/research_authoring_media.py", "python/vera_timeline_agent/prep_media_research.py",
  "python/vera_timeline_agent/presenter_pairing.py", "python/vera_timeline_agent/review_proxy.py",
  // Reached since the app host can check Resolve (#2431).
  "python/vera_timeline_agent/resolve_inventory_cli.py", "python/vera_timeline_agent/build_composition.py", "python/vera_timeline_agent/narration/fish.py",
  "tests/data/authoring_v2/x.json", "packages/contracts/package.json", "package-lock.json",
  ".github/workflows/validate.yml", "scripts/ci-areas.mjs", "something-new.txt", "python/vera_timeline_agent/something_new.py",
];

test("design fidelity is skipped only when every path is known not to reach the pictures", (t) => {
  const { root, baseSha } = fixture(t);
  const classify = (...files) => {
    git(root, "checkout", "-q", "--detach", baseSha);
    for (const file of files) write(root, file, "changed\n");
    const headSha = commit(root);
    return classifyFidelity({ eventName: "pull_request", baseSha, headSha, cwd: root });
  };
  for (const file of [...NOT_DRAWN, ...NEVER_DESIGN]) {
    assert.equal(classify(file), false, file);
    for (const drawn of [DRAWN[0], "design/fidelity/regions.json"]) assert.equal(classify(file, drawn), true, `${file} with ${drawn}`);
  }
  assert.equal(classify(...NOT_DRAWN, ...NEVER_DESIGN), false);
  for (const file of DRAWN) assert.equal(classify(file), true, file);
  assert.equal(classify("docs/locked.md"), true, "a locked design source");
  assert.equal(classify(NOT_DRAWN[0], "packages/public-page-capture/src/index.ts"), true, "the app host imports page capture");
  for (const eventName of ["push", "workflow_dispatch"]) assert.equal(classifyFidelity({ eventName }), true);
});

test("the design seed still runs for changes that skip design fidelity", () => {
  for (const file of NOT_DRAWN) assert.ok(areasForPath(file).includes("design"), file);
});

// The proof behind FIDELITY_UNAFFECTED: follow every import from the app host,
// the page, the collaboration bundle and the capture scripts, then from the
// Python modules the host starts and any TypeScript those name.
test("nothing the design fidelity app loads is on the skip list", async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const { build } = createRequire(path.join(root, "packages/project-service-host/package.json"))("esbuild");
  const tracked = git(root, "ls-files", "-z").split("\0").filter((file) => file && existsSync(path.join(root, file)));
  const text = (file) => readFileSync(path.join(root, file), "utf8");
  const imports = async (entryPoints) => Object.keys((await build({
    entryPoints, absWorkingDir: root, bundle: true, write: false, metafile: true, platform: "node", format: "esm", outdir: "unwritten", logLevel: "silent",
    // Served by the host, not files in the repository.
    external: ["*/regions-index.js", "*/ev24-lower-third-schema.js"],
    plugins: [{ name: "third-party", setup: (builder) => {
      builder.onResolve({ filter: /^[^.]/ }, ({ kind, path: name }) => (kind === "entry-point" || name.startsWith("@vera/") ? undefined : { external: true }));
    } }],
  })).metafile.inputs);

  const host = "packages/project-service-host";
  const reached = new Set(await imports([
    `${host}/test/fidelity-app-host.ts`, `${host}/src/collaboration-browser.ts`, `${host}/src/collaboration-browser-crypto.ts`,
    "scripts/visual-fidelity.mjs",
    ...tracked.filter((file) => (file.startsWith(`${host}/browser/`) && file.endsWith(".js")) || /^scripts\/df-lift\/[^/]+\.measure-state\.mjs$/.test(file)),
  ]));

  const python = new Map(tracked.filter((file) => /^python\/.+\.py$/.test(file)).map((file) => [file, path.basename(file.replace(/\/__init__\.py$/, ".py"), ".py")]));
  const words = (value = "") => value.match(/\w+/g) ?? [];
  // Every module name in an import, a `vera_timeline_agent.x` mention or an `x.py` file name.
  const started = (source) => [...source.matchAll(/vera_timeline_agent[./]([\w./]+)/g)].flatMap((match) => words(match[1]));
  const imported = (source) => [
    ...[...source.matchAll(/^[ \t]*(?:from[ \t]+(\S+)[ \t]+)?import[ \t]+(\([^)]*\)|.*)/gm)].flatMap((match) => [...words(match[1]), ...words(match[2])]),
    ...started(source), ...[...source.matchAll(/(\w+)\.py\b/g)].map((match) => match[1]),
  ];
  const follow = (names) => {
    for (const [file, name] of python) {
      if (reached.has(file) || !names.includes(name)) continue;
      reached.add(file);
      follow(imported(text(file)));
    }
  };
  for (const file of [...reached]) follow(started(text(file)));
  const pythonText = [...reached].filter((file) => file.endsWith(".py")).map(text).join("\n");
  const named = tracked.filter((file) => /^packages\/contracts\/src\/[^/]+\.ts$/.test(file) && pythonText.includes(path.basename(file)));
  for (const file of await imports(named)) reached.add(file);

  // The trace itself works: it finds the page, the host, the worker and its imports.
  for (const file of [`${host}/browser/next/app.js`, `${host}/src/serve.ts`, "packages/contracts/src/authoring-v2.ts", "scripts/seed-design-script.mjs",
    "python/vera_timeline_agent/research_authoring_media.py", "python/vera_timeline_agent/research_cut_binding.py"]) assert.ok(reached.has(file), file);
  assert.deepEqual([...reached].filter((file) => !affectsFidelity(file)), [], "remove these from FIDELITY_UNAFFECTED in scripts/ci-areas.mjs");
  // Test data a reached file reads by path, ignoring comments.
  const data = [...reached].flatMap((file) => text(file).split("\n").filter((line) => !/^\s*(\*|\/\/|#)/.test(line)))
    .flatMap((line) => line.match(/tests\/data\/[\w./-]+/g) ?? []);
  assert.ok(data.length > 0);
  assert.deepEqual(data.filter((file) => !affectsFidelity(file)), []);
});
