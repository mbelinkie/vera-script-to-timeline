// #1580: Audited test inventory. This module only plans commands; it launches nothing.
// A test file missing from the inventory still runs, with a warning, unless its name says
// it needs a browser. Listing it, after checking what it launches, clears the warning.
// Listing a browser test is not enough: until it is also excluded below, it is skipped with a warning.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { testWorkspaces } from "./ci-workspace-tests.mjs";
import { pureTestNames } from "./df-lift/test-discovery.mjs";

const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const ROOT_DIRS = ["scripts", "tools"];
const LIFT_DIR = "scripts/df-lift/";
const LIFT = LIFT_DIR + "lift.test.mjs";
const ignoredDirs = new Set(["node_modules", ".git", "coverage", "dist", "out", ".venv"]);
const host = "@vera/project-service-host";
const capture = "@vera/public-page-capture";

// Files where every test needs a real browser (including indirect support helpers).
const browserFiles = {
  [host]: [
    "script-preview-player.browser", "script-preview-panel.browser", "script-preview-graphics.browser",
    "account.browser", "capture-pdf-selection.browser", "saved-page-viewer.browser", "clip-breaker.browser", "collaboration-authoring.browser",
    "local-files.browser",
    "collaboration-card-reorder.browser", "countdown-settings.browser", "collaboration-sorting.browser", "comments-authoring.browser",
    "history-authoring.browser", "history-m3.browser", "history-restore.browser", "image-background-settings.browser", "live-authoring.browser", "next-approximate-times.browser", "next-first-row.browser", "next-checkpoint.browser", "next-footage-indent.browser", "next-live-edits.browser", "next-live-footage.browser", "next-live-panels.browser", "next-live-saved.browser", "next-live-shared.browser", "next-open-research.browser", "next-roles.browser", "next-save-receipt.browser", "project-settings-shared.browser", "project-settings.browser",
    "research-still-panel.browser", "review-examples.browser", "review-inspection.browser", "review-pilot.browser", "review-rows.browser", "review-transitions.browser", "youtube-presentation-camera.browser", "youtube-timeline.browser", "youtube-viewport.browser",
    "research-range.browser",
    "cutover-entry.browser", "history-visual-compare.browser", "next-spellcheck.browser", "presenter-recording-list.browser", "script-lock.browser",
    "collaboration-panel", "comments-composer", "comments-panel", "contributions-annotations",
    "contributions-panel", "next-comment-delete", "next-comment-edit", "next-comment-live.browser", "next-comment-reattach.browser", "next-comment-types", "next-section-breaks.browser", "next-view-switch.browser", "next-z22-account", "next-z45-account", "next-z58-account",
  ],
  [capture]: ["acceptance", "passage.browser", "youtube-watch.browser", "youtube-watch.live", "youtube-watch-pdf.browser",
    "ordinary-page-pdf.browser", "pdf-crop-qualification.browser", "whole-images.browser"],
};
const filePath = (name) => "test/" + name + ".test.ts";
const exactPattern = (names) => "^(?:" + names.map(escapeRegex).join("|") + ")$";
function escapeRegex(name) {
  return name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

// Positive selection for mixed files prevents another browser case from running
// by accident. Vitest 4 joins the describe hierarchy with spaces.
const mixedFiles = {
  [host]: {
    "account-collaboration": {
      names: ["accepts one exact browser upgrade per current, same-session ticket"],
      omitted: ["loads the browser client under authoring CSP and enforces account revocation on a real binary connection", "#828 reconnects and saves buffered edits after the service cannot complete a handshake", "#1095 reloads a retained offline draft in the browser while showing the restored live head", "posts from an acknowledged browser capture through the composer and verified comment route"],
    },
    "authoring.browser": {
      prefix: "pure plain clipboard grouping preserves paragraph and row boundaries in ",
      expectedTests: 9,
      omitted: ["browser authoring over the local project service (entire suite)"],
    },
    "history-acceptance.browser": {
      names: ["#896 authenticated saved History seam: three real roles, exclusive paging and immutable approved checkpoint"],
      omitted: ["#896 Chromium rebuilt account History: three roles, paginated read, reload/restart and denied access",
        "#896 walkthrough: an Editor names a checkpoint, the Producer approves it, and both restore it on the rebuilt screen"],
    },
    "history-compare": {
      names: [
        "saved text comparison matches stable row IDs, uses actual semantic #717 order and compares two checkpoint revisions against one head without mutation",
        "saved text comparison bounds change count and long excerpts, including late edited words; distinguishes anchors and cards",
        "saved text comparison refuses missing or mismatched exact revision evidence instead of falling back to current content",
      ],
      omitted: ["saved text comparison renders named approval labels and exact prose, retains picker focus and discards a late selection in Chromium"],
    },
    "history-panel": {
      names: [
        "#1090 refreshes the newest page without consuming the older cursor, even during an older-page read",
        "history controls using stored, attributed HTTP fixtures pages stable identities, gates actions and retries an identical committed checkpoint/approval after a lost response",
        "history controls using stored, attributed HTTP fixtures ignores delayed prior project pages and mutations; shows bounded read errors and retries",
      ],
      omitted: ["history controls using stored, attributed HTTP fixtures mounts the standalone controls in Chromium and hands exact saved selections to the child callbacks"],
    },
  },
  [capture]: {
    "worker-browser": {
      names: [
        "redacts paths and URLs from launch diagnostics",
        ...["refuses the qualification profile on the production lease path", "denies a redirect to a private peer before Chromium launches",
          "#1028 offers a supplied picture for an admitted HTTP 401 refusal", "#1028 offers a supplied picture for an admitted HTTP 403 refusal",
          "#1028 distinguishes connection_timeout from origin refusal", "#1028 distinguishes connection_failed from origin refusal"].map(name => "LocalPublicPageCaptureWorker browser boundary " + name),
      ],
      omitted: ["LocalPublicPageCaptureWorker browser boundary renders a guarded isolated synthetic page as a 3840x2160 PNG"],
    },
    "tall-viewport.browser": {
      names: ["refuses oversize, wrong-shape, and over-budget PNGs before evidence publication", "refuses at the attempt deadline while DNS is still pending"],
      omitted: ["retains the below-fold target at output coordinates within a bounded immutable raster"],
    },
  },
};

// lift.test.mjs dynamically imports these mixed files. Skip only their
// real Chromium cases; the fake-DOM and value tests stay in the lift invocation.
const liftBrowserCases = {
  "z10-account.test.mjs": ["live account menu: keyboard, resize, outside dismissal and fake signout"],
  "z10-header-failed-color.test.mjs": ["Z10 failed dot is red in the enrolled synthetic capture at both sizes, with inert retry"],
  "z10-report.test.mjs": [
    "live header accepts keyboard input throughout a held script redraw",
    "the header's bug button opens the panel, sends to the endpoint and shows each state",
    "Report a problem survives a script remount and a viewport switch",
  ],
  "z10-row1-tips.test.mjs": ["header long title truncates before the switch and role at both sizes", "row 1 shows the gear tooltip and 'Not available yet' only on hover or focus"],
  "z50-history-pointer.test.mjs": ["first native pointer click after acknowledged typing reaches History and row2"],
};

const rootBrowserFiles = {
  "scripts/design-seed-app.test.mjs": "seed-design-script launches Chromium via child process",
  "scripts/visual-fidelity.test.mjs": "visual-fidelity* excluded by issue",
  "scripts/visual-fidelity-next.test.mjs": "visual-fidelity* excluded by issue; direct Chromium",
  "scripts/visual-fidelity-selfrender.test.mjs": "visual-fidelity* excluded by issue even though fake selfrender cases are pure",
  [LIFT_DIR + "next-seed.test.mjs"]: "seeded Chromium acceptance",
  [LIFT_DIR + "z11-hidden-count-startup.browser.test.mjs"]: "standalone generated Chromium startup regression",
  [LIFT_DIR + "overlay-boundaries.browser.test.mjs"]: "withSeed and a direct Chromium launch; seeded overlay sweep",
  [LIFT_DIR + "region-style-loading.browser.test.mjs"]: "withSeed and a direct Chromium launch; seeded CSS network and readiness checks",
  [LIFT_DIR + "z10-gate.test.mjs"]: "spawns visual-fidelity gate",
  [LIFT_DIR + "z11-gate.test.mjs"]: "spawns visual-fidelity gate",
  [LIFT_DIR + "z20-gate.test.mjs"]: "spawns visual-fidelity gate",
  [LIFT_DIR + "z21-gate.test.mjs"]: "spawns visual-fidelity gate",
  [LIFT_DIR + "z31-footage-inventory-gate.test.mjs"]: "withSeed calls seed-design-script.main, which launches Chromium",
};

// Advisory source audit, not a call-graph analysis. Bindings are resolved locally
// without loading tests, imports, declaration files, or the project's tsconfig.
const browserTypes = new Set(["chromium", "firefox", "webkit"]);
const browserModules = new Set(["playwright", "playwright-core", "@playwright/test"]);
function browserModule(node) {
  return node && ts.isStringLiteralLike(node) && browserModules.has(node.text);
}
function dynamicBrowserImport(node) {
  while (node && (ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node))) node = node.expression;
  return node && ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword &&
    browserModule(node.arguments[0]);
}

function containingTest(node) {
  const ancestors = [];
  let name = null, hook = false, uncertain = false;
  for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (!ts.isCallExpression(parent)) continue;
    let callee = parent.expression;
    let complex = false;
    // Parameterized registration or an unknown modifier can change the runtime
    // name; don't use a partial describe hierarchy to suppress its warning.
    while (ts.isPropertyAccessExpression(callee) || ts.isCallExpression(callee)) {
      if (ts.isPropertyAccessExpression(callee) && ["only", "skip", "concurrent"].includes(callee.name.text)) {
        callee = callee.expression;
      } else {
        complex = true;
        callee = callee.expression;
      }
    }
    const literal = parent.arguments[0];
    const callback = parent.arguments.includes(child) && (ts.isArrowFunction(child) || ts.isFunctionExpression(child));
    if (ts.isIdentifier(parent.expression) && ["beforeAll", "beforeEach", "afterAll", "afterEach"].includes(parent.expression.text) &&
        callback && child === literal) {
      hook = true;
      continue;
    }
    if (!ts.isIdentifier(callee) || !["test", "it", "describe", "suite"].includes(callee.text)) {
      // An alias or named registration wrapper may contribute an unknown
      // suite prefix. Never suppress a warning on a partial runtime name.
      if (callback && literal && ts.isStringLiteralLike(literal)) uncertain = true;
      continue;
    }
    if (complex || !callback || !literal || !ts.isStringLiteralLike(literal)) {
      uncertain = true;
    } else if (["describe", "suite"].includes(callee.text)) {
      ancestors.unshift(literal.text);
    } else if (name === null) {
      name = literal.text;
    } else {
      // Nested node:test subtests have different selection semantics.
      uncertain = true;
    }
  }
  if (uncertain || name === null) return { name: null, fullName: null, flat: false,
    hookSuite: !uncertain && hook && ancestors.length ? ancestors.join(" ") : null };
  return { name, fullName: [...ancestors, name].join(" "), flat: ancestors.length === 0 };
}

function directBrowserLaunches(file, source) {
  // Cheap prefilter: all recognized forms contain these two tokens. Parse only
  // candidates; strings and comments are not executable AST call expressions.
  if (!source.includes("playwright") || !source.includes("launch")) return [];
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const program = ts.createProgram([file], { noLib: true, noResolve: true, allowJs: true }, {
    getSourceFile: name => name === file ? parsed : undefined,
    getDefaultLibFileName: () => "", writeFile() {}, getCurrentDirectory: () => "",
    getDirectories: () => [], fileExists: name => name === file,
    readFile: name => name === file ? source : undefined,
    getCanonicalFileName: name => name, useCaseSensitiveFileNames: () => true, getNewLine: () => "\n",
  });
  const checker = program.getTypeChecker();
  const types = new Set(), namespaces = new Set();
  function add(set, name) {
    const symbol = checker.getSymbolAtLocation(name);
    if (symbol) set.add(symbol);
  }
  function collect(node) {
    if (ts.isImportDeclaration(node) && browserModule(node.moduleSpecifier) && !node.importClause?.isTypeOnly) {
      const bindings = node.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const item of bindings.elements) {
          if (!item.isTypeOnly && browserTypes.has((item.propertyName ?? item.name).text)) add(types, item.name);
        }
      } else if (bindings && ts.isNamespaceImport(bindings)) add(namespaces, bindings.name);
      if (node.importClause?.name) add(namespaces, node.importClause.name);
    }
    if (ts.isVariableDeclaration(node) && dynamicBrowserImport(node.initializer)) {
      if (ts.isIdentifier(node.name)) add(namespaces, node.name);
      else if (ts.isObjectBindingPattern(node.name)) {
        for (const item of node.name.elements) {
          if (!item.dotDotDotToken && ts.isIdentifier(item.name) &&
              browserTypes.has((item.propertyName ?? item.name).text)) add(types, item.name);
        }
      }
    }
    ts.forEachChild(node, collect);
  }
  collect(parsed);
  const results = [];
  function walk(node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        ["launch", "launchPersistentContext", "launchServer"].includes(node.expression.name.text)) {
      const receiver = node.expression.expression;
      const direct = ts.isIdentifier(receiver) && types.has(checker.getSymbolAtLocation(receiver));
      const namespace = ts.isPropertyAccessExpression(receiver) && browserTypes.has(receiver.name.text) &&
        ((ts.isIdentifier(receiver.expression) && namespaces.has(checker.getSymbolAtLocation(receiver.expression))) ||
          dynamicBrowserImport(ts.isParenthesizedExpression(receiver.expression) ? receiver.expression.expression : receiver.expression));
      if (direct || namespace) {
        const line = parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line + 1;
        results.push({ line, ...containingTest(node) });
      }
    }
    ts.forEachChild(node, walk);
  }
  walk(parsed);
  return results;
}

function walkTests(root, relative) {
  const files = [];
  for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
    const path = relative + "/" + entry.name;
    if (entry.isDirectory() && !ignoredDirs.has(entry.name)) files.push(...walkTests(root, path));
    else if (entry.isFile() && TEST_FILE.test(entry.name)) files.push(path);
  }
  return files.sort();
}

export function discoverTests(root, dirs) {
  return dirs.flatMap(dir => walkTests(root, dir));
}

// The inventory lags behind the files on disk; that must not stop a merge or the nightly run.
function compareInventory(actual, listed, context, warnings) {
  const onDisk = new Set(actual), known = new Set(listed);
  const added = actual.filter(file => !known.has(file));
  const gone = [...known].filter(file => !onDisk.has(file));
  if (added.length) warnings.push(context + " not in the inventory: " + added.join(", "));
  if (gone.length) warnings.push(context + " in the inventory but deleted: " + gone.join(", "));
  return added;
}

function assertSame(actual, expected, context) {
  const a = new Set(actual), e = new Set(expected);
  const unaudited = actual.filter(x => !e.has(x));
  const stale = expected.filter(x => !a.has(x));
  if (a.size !== actual.length || e.size !== expected.length || unaudited.length || stale.length) {
    throw new Error(context + ": unaudited=" + unaudited.join(", ") + "; stale=" + stale.join(", ") + "; duplicate=" + (a.size !== actual.length || e.size !== expected.length));
  }
}

export function buildTimezonePlan(root) {
  const inventory = JSON.parse(readFileSync(join(root, "scripts/test-timezones-inventory.json"), "utf8"));
  const packages = Object.entries(inventory.workspaces).map(([dir, files]) => ({
    dir, files, manifest: JSON.parse(readFileSync(join(root, "packages", dir, "package.json"), "utf8")),
  }));
  assertSame(testWorkspaces(root), packages.map(({ manifest }) => manifest.name), "workspace test scripts");
  const suites = [], skipped = [], warnings = [];
  const mixedSelections = new Map();
  const needsBrowser = file => /\.browser\.test\.[cm]?[jt]sx?$/u.test(file);
  const unsortedReason = "its name says it needs a browser, but it is not sorted as a browser test";
  // In the inventory or not, a test named for a browser never runs here until someone sorts it.
  const unsortedBrowser = (candidates, sorted, listed, context) => {
    const files = candidates.filter(file => needsBrowser(file) && !sorted.includes(file));
    const inInventory = files.filter(file => listed.includes(file));
    if (inInventory.length) warnings.push(context + " in the inventory but not excluded as browser tests, so skipped: " + inInventory.join(", "));
    return files;
  };
  const rootTests = discoverTests(root, ROOT_DIRS);
  compareInventory(rootTests, inventory.root, "root test files", warnings);
  for (const { dir, files: listed, manifest } of packages) {
    const prefix = "packages/" + dir + "/";
    const files = discoverTests(root, ["packages/" + dir]).map(file => file.slice(prefix.length));
    compareInventory(files, listed, manifest.name + " test files", warnings);
    if (!["vitest run", "vitest run --maxWorkers=1"].includes(manifest.scripts.test)) {
      throw new Error("Unaudited workspace test command: " + manifest.name + " " + manifest.scripts.test);
    }
    const whole = (browserFiles[manifest.name] ?? []).map(filePath);
    const mixed = Object.entries(mixedFiles[manifest.name] ?? {}).map(([file, selection]) => [filePath(file), selection]);
    const sorted = [...whole, ...mixed.map(([file]) => file)];
    const unsorted = unsortedBrowser(files, sorted, listed, manifest.name + " test files");
    const exclude = [...sorted, ...unsorted];
    if (exclude.some(file => !files.includes(file)) || new Set(exclude).size !== exclude.length) {
      throw new Error("Stale or duplicate browser exclusion for " + manifest.name);
    }
    for (const file of whole) skipped.push({ file: prefix + file, reason: "Chromium or indirect browser capture; live check also contacts external service" });
    for (const file of unsorted) skipped.push({ file: prefix + file, reason: unsortedReason });
    const base = ["run", "test", "-w", manifest.name, "--"];
    suites.push({ id: manifest.name, kind: "vitest", command: "npm", args: [...base, ...exclude.flatMap(file => ["--exclude", file])],
      files: files.filter(file => !exclude.includes(file)).map(file => prefix + file) });
    for (const [file, selection] of mixed) {
      mixedSelections.set(prefix + file, selection);
      suites.push({
        id: manifest.name + "/" + file, kind: "vitest", command: "npm",
        args: [...base, file, "--testNamePattern", selection.prefix !== undefined ? "^" + escapeRegex(selection.prefix) : exactPattern(selection.names)],
        files: [prefix + file], expectedTests: selection.expectedTests ?? selection.names.length,
      });
      for (const name of selection.omitted) skipped.push({ file: prefix + file, test: name, reason: "real Chromium case in mixed suite" });
    }
  }
  const rootSkip = Object.keys(rootBrowserFiles);
  for (const file of rootSkip) {
    if (!rootTests.includes(file)) throw new Error("Stale root browser exclusion: " + file);
    skipped.push({ file, reason: rootBrowserFiles[file] });
  }
  for (const file of unsortedBrowser(rootTests, rootSkip, inventory.root, "root test files")) {
    rootSkip.push(file);
    skipped.push({ file, reason: unsortedReason });
  }
  // The lift entry imports its pureTestNames exactly once, including premac.
  const liftImports = pureTestNames(rootTests.filter(file => file.startsWith(LIFT_DIR)).map(file => file.slice(LIFT_DIR.length))).map(name => LIFT_DIR + name);
  if (liftImports.some(file => rootSkip.includes(file))) throw new Error("Excluded browser file imported by lift");
  for (const [file, names] of Object.entries(liftBrowserCases)) {
    if (!liftImports.includes(LIFT_DIR + file)) throw new Error("Stale mixed lift exclusion: " + file);
    for (const name of names) skipped.push({ file: LIFT_DIR + file, test: name, reason: "real Chromium case imported by lift" });
  }
  const rootFiles = rootTests.filter(file => file !== LIFT && !liftImports.includes(file) && !rootSkip.includes(file));
  suites.push({ id: "root", kind: "node", command: process.execPath, args: ["--test", "--test-concurrency=1", ...rootFiles], files: rootFiles });
  suites.push({ id: "root/lift", kind: "node", command: process.execPath,
    args: ["--test", "--test-skip-pattern=" + exactPattern(Object.values(liftBrowserCases).flat()), LIFT], files: [LIFT, ...liftImports], expectedExcluded: Object.values(liftBrowserCases).flat() });
  if (suites.some(suite => suite.files.length === 0)) throw new Error("Empty timezone suite");
  // Audit the actual execution plan, not inventory membership or filename.
  for (const suite of suites) {
    for (const file of suite.files) {
      for (const hit of directBrowserLaunches(file, readFileSync(join(root, file), "utf8"))) {
        if (suite.id === "root/lift" && hit.flat &&
            liftBrowserCases[file.slice(LIFT_DIR.length)]?.includes(hit.name) &&
            new RegExp(suite.args[1].slice("--test-skip-pattern=".length), "u").test(hit.name)) continue;
        if (suite.kind === "vitest" && suite.expectedTests && hit.fullName !== null &&
            !new RegExp(suite.args.at(-1), "u").test(hit.fullName)) continue;
        // A suite hook can run whenever any descendant matches. Only omit a
        // known hook scope if the actual positive selection cannot overlap it.
        // Root hooks and uncertain registration wrappers still warn.
        const selection = mixedSelections.get(file);
        if (selection && hit.hookSuite) {
          const scope = hit.hookSuite + " ";
          if (selection.prefix !== undefined
            ? !scope.startsWith(selection.prefix) && !selection.prefix.startsWith(scope)
            : !selection.names.some(name => name.startsWith(scope))) continue;
        }
        warnings.push("Possible browser launch in browser-free timezone plan: " + file + ":" + hit.line +
          " :: " + (hit.fullName ?? "unknown test") + "; audit the launch and explicitly exclude the browser case, preserving pure tests");
      }
    }
  }
  return { suites, skipped, warnings };
}
