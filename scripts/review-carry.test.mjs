// Review carry-over (scripts/review-carry.mjs) against real throwaway git repos.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { decide, gitRunner, normalizeOwnDiff } from "./review-carry.mjs";

function repo(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "review-carry-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.invalid");
  git("config", "user.name", "t");
  git("config", "commit.gpgsign", "false");
  const write = (file, lines) => writeFileSync(path.join(dir, file), lines.join("\n") + "\n");
  const commit = (msg) => {
    git("add", "-A");
    git("commit", "-q", "-m", msg);
    return git("rev-parse", "HEAD");
  };
  const publishMain = () => git("update-ref", "refs/remotes/origin/main", git("rev-parse", "main"));
  write("a.txt", ["one", "two", "three", "four", "five"]);
  commit("base");
  publishMain();
  git("checkout", "-q", "-b", "pr");
  write("a.txt", ["one", "two", "PR LINE", "three", "four", "five"]);
  const reviewed = commit("pr change");
  // main moves on: a line next to the PR's line, and another file.
  git("checkout", "-q", "main");
  write("a.txt", ["zero", "one", "two", "three", "MAIN LINE", "four", "five"]);
  write("b.txt", ["other"]);
  commit("main change");
  publishMain();
  git("checkout", "-q", "pr");
  return { dir, git, write, commit, reviewed };
}

const reviewed = (map) => async (sha) => (map[sha] ? { state: map[sha], statuses: map[sha] === "success" ? [{ context: "independent-review" }] : [] } : null);
const passOnly = (sha) => reviewed({ [sha]: "success" });

test("a clean catch-up merge carries the PASS", async (t) => {
  const r = repo(t);
  r.git("merge", "-q", "--no-edit", "origin/main");
  const head = r.git("rev-parse", "HEAD");
  const result = await decide(head, gitRunner(r.dir), passOnly(r.reviewed));
  assert.equal(result.carry, true, result.reason);
  assert.equal(result.reviewed, r.reviewed);
  assert.deepEqual(result.merges, [head]);
});

test("two catch-up merges in a row still carry", async (t) => {
  const r = repo(t);
  r.git("merge", "-q", "--no-edit", "origin/main");
  r.git("checkout", "-q", "main");
  r.write("c.txt", ["more"]);
  r.commit("main again");
  r.git("update-ref", "refs/remotes/origin/main", r.git("rev-parse", "main"));
  r.git("checkout", "-q", "pr");
  r.git("merge", "-q", "--no-edit", "origin/main");
  const result = await decide(r.git("rev-parse", "HEAD"), gitRunner(r.dir), passOnly(r.reviewed));
  assert.equal(result.carry, true, result.reason);
  assert.equal(result.merges.length, 2);
});

test("a merge whose resolution changes the PR's lines is not carried", async (t) => {
  const r = repo(t);
  r.git("merge", "-q", "--no-commit", "origin/main");
  r.write("a.txt", ["zero", "one", "two", "PR LINE, edited in the merge", "three", "MAIN LINE", "four", "five"]);
  const head = r.commit("merge main");
  const result = await decide(head, gitRunner(r.dir), passOnly(r.reviewed));
  assert.equal(result.carry, false);
  assert.match(result.reason, /own change differs/);
});

test("a merge that slips in an extra file is not carried", async (t) => {
  const r = repo(t);
  r.git("merge", "-q", "--no-commit", "origin/main");
  r.write("sneaky.txt", ["x"]);
  const head = r.commit("merge main");
  const result = await decide(head, gitRunner(r.dir), passOnly(r.reviewed));
  assert.equal(result.carry, false);
});

test("an ordinary commit after the review is not carried", async (t) => {
  const r = repo(t);
  r.write("a.txt", ["one", "two", "PR LINE", "three", "four", "five", "six"]);
  const head = r.commit("more work");
  const result = await decide(head, gitRunner(r.dir), passOnly(r.reviewed));
  assert.equal(result.carry, false);
  assert.match(result.reason, /not a merge of main/);
});

test("a merge of some other branch is not carried", async (t) => {
  const r = repo(t);
  r.git("checkout", "-q", "-b", "side", "main~1");
  r.write("d.txt", ["side"]);
  r.commit("side work");
  r.git("checkout", "-q", "pr");
  r.git("merge", "-q", "--no-edit", "side");
  const result = await decide(r.git("rev-parse", "HEAD"), gitRunner(r.dir), passOnly(r.reviewed));
  assert.equal(result.carry, false);
  assert.match(result.reason, /not a merge of main/);
});

test("nothing is carried without an earlier PASS, after a failed review, or over head's own status", async (t) => {
  const r = repo(t);
  r.git("merge", "-q", "--no-edit", "origin/main");
  const head = r.git("rev-parse", "HEAD");
  const none = await decide(head, gitRunner(r.dir), async () => null);
  assert.equal(none.carry, false);
  assert.match(none.reason, /not a merge of main/);
  const failed = await decide(head, gitRunner(r.dir), reviewed({ [r.reviewed]: "failure" }));
  assert.equal(failed.carry, false);
  assert.match(failed.reason, /last review.*failure/);
  // A reviewer's FAIL on the merge head is never overwritten.
  const headFailed = await decide(head, gitRunner(r.dir), reviewed({ [r.reviewed]: "success", [head]: "failure" }));
  assert.equal(headFailed.carry, false);
  assert.match(headFailed.reason, /already has an independent-review status \(failure\)/);
});

test("a merge that moves the PR's line into another function is not carried", async (t) => {
  const r = repo(t);
  const code = (getBody, delBody) => ["function handleGet() {", ...getBody, "}", "", "function handleDelete() {", ...delBody, "}"];
  r.git("checkout", "-q", "main");
  r.write("h.js", code(["  read();"], ["  remove();"]));
  r.commit("handlers");
  r.git("update-ref", "refs/remotes/origin/main", r.git("rev-parse", "main"));
  r.git("checkout", "-q", "pr");
  r.git("merge", "-q", "--no-edit", "origin/main");
  r.write("h.js", code(["  read();"], ["  requireAuth();", "  remove();"]));
  const auth = r.commit("auth on delete");
  r.git("checkout", "-q", "main");
  r.write("z.txt", ["later"]);
  r.commit("main later");
  r.git("update-ref", "refs/remotes/origin/main", r.git("rev-parse", "main"));
  r.git("checkout", "-q", "pr");
  r.git("merge", "-q", "--no-commit", "origin/main");
  r.write("h.js", code(["  requireAuth();", "  read();"], ["  remove();"]));
  const head = r.commit("merge main");
  const result = await decide(head, gitRunner(r.dir), passOnly(auth));
  assert.equal(result.carry, false);
  assert.match(result.reason, /own change differs/);
});

test("normalizing drops line numbers and blob ids, and keeps function context", () => {
  const patch = ["diff --git a/x b/x", "index 111..222 100644", "--- a/x", "+++ b/x", "@@ -3,0 +4 @@ fn", "+added", "-gone"].join("\n");
  assert.equal(normalizeOwnDiff(patch), ["diff --git a/x b/x", "--- a/x", "+++ b/x", "@@ fn", "+added", "-gone"].join("\n"));
});

test("a merge that moves the PR's line into another class method is not carried", async (t) => {
  const r = repo(t);
  const code = (getBody, delBody) => [
    "class Controller {", "  handleGet() {", ...getBody, "  }", "",
    "  handleDelete() {", ...delBody, "  }", "}",
  ];
  r.git("checkout", "-q", "main");
  r.write("h.js", code(["  read();"], ["  remove();"]));
  r.commit("handlers");
  r.git("update-ref", "refs/remotes/origin/main", r.git("rev-parse", "main"));
  r.git("checkout", "-q", "pr");
  r.git("merge", "-q", "--no-edit", "origin/main");
  r.write("h.js", code(["  read();"], ["  requireAuth();", "  remove();"]));
  const auth = r.commit("auth on delete");
  r.git("checkout", "-q", "main");
  r.write("z.txt", ["later"]);
  r.commit("main later");
  r.git("update-ref", "refs/remotes/origin/main", r.git("rev-parse", "main"));
  r.git("checkout", "-q", "pr");
  r.git("merge", "-q", "--no-commit", "origin/main");
  r.write("h.js", code(["  requireAuth();", "  read();"], ["  remove();"]));
  const head = r.commit("merge main");
  const result = await decide(head, gitRunner(r.dir), passOnly(auth));
  assert.equal(result.carry, false);
  assert.match(result.reason, /clean automatic merge/);
});

test("a manually resolved conflict still needs review when the normalized diff matches", async (t) => {
  const r = repo(t);
  r.git("checkout", "-q", "main");
  r.write("a.txt", ["zero", "one", "two", "OTHER LINE", "three", "MAIN LINE", "four", "five"]);
  r.commit("insert at the same spot");
  r.git("update-ref", "refs/remotes/origin/main", r.git("rev-parse", "main"));
  r.git("checkout", "-q", "pr");
  assert.throws(() => r.git("merge", "-q", "--no-commit", "origin/main"));
  r.write("a.txt", ["zero", "one", "two", "PR LINE", "OTHER LINE", "three", "MAIN LINE", "four", "five"]);
  const result = await decide(r.commit("manual resolution"), gitRunner(r.dir), passOnly(r.reviewed));
  assert.equal(result.carry, false);
  assert.match(result.reason, /clean automatic merge/);
});
