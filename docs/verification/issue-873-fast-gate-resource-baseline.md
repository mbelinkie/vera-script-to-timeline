# Shared Linux fast-gate resource baseline (#873)

Scope: [#850](https://github.com/mbelinkie/vera-script-to-timeline/issues/850)
and its sequential #873 → #874 → #875 → #876 split. No scheduler, test
selection, worker, timeout, or assertion changes here. Preserve the exclusive
project-service-host suite (e532554e) and the Linux budget guard (1e1d32f6).

## Pin and environment

Fetched origin/main: `850a16238855eb05097eac2a7264a8fcbd1e6cdc`
(2026-11-30). Node 24.19.0, npm pin 11.17.0, Vitest 4.1.11.
Read the scheduler, both timer libraries and their tests, root and workspace
package scripts, and the collaboration Vitest config (30 s test/hook timeout).
Current Linux agent observation, **not** an isolated measurement of a suite:
`/proc/self/cgroup = 0::/`, effective cpuset 0–5, CPU affinity 0–5,
`cpu.max = max 100000`, `memory.max = max`, Node availableParallelism 6,
OS total memory 8,324,251,648 bytes (7.75 GiB). Node constrainedMemory returned
an effectively unlimited sentinel. The visible cgroup has no finite quota or
memory cap; the VM and affinity still limit capacity. These readings do not
prove an upstream host has no quota. The managed comparison below
corroborates the affinity and cgroup values.
The existing formula min(3, floor(CPU/4), floor(GiB/4)), clamped to ≥1,
therefore yields one workspace; macOS behavior remains untouched.

## Retained measured wall times

The following are terminal, successful, locked, unprivileged Linux managed
gates, not measurements at the new pin. Both logs record Node 24.19.0,
npm 11.17.0, six CPUs and workspace limit 1. Exact receipt/log stems
(relative to the Timeline .pipeline directory):

- A: `825/final-gate-3ecbe985-ba48-4139-beda-16359eaed9c8`,
  SHA `d010dbfd273bd424531ab98266f011745966c606`, exit 0, logComplete true.
- B: `845/final-gate-e18b6937-87a6-4e40-829b-0ae72581f61f`,
  SHA `c9d09d1c367e50b097689209840394137dcc86df`, exit 0, logComplete true.
- Corroboration: `_infra/validation-slot/receipts/e0833b4e82e04fc69f05c99cbf4fd4a8`,
  SHA `085eb74c0f8491f99eeca6be9f950b5f97091ba8`, exit 0, logComplete true;
  older locked checkout, not directly comparable to A/B.

Command in each: `npm run validate:fast`, with the original
`npm run test:fast --workspace packages/<name>` children. A/B setup used
locked npm dependencies and frozen uv in disposable Linux-local checkouts.
Times below are the scheduler's elapsed seconds (not Vitest CPU time);
all listed suites passed. Configured workers are from the new pin's scripts:
"default" is not a measured worker count and must not be treated as 1.
No explicit worker override was found in the sole workspace Vitest config.

| Workspace | Configured maxWorkers | A s | B s | Peak memory / CPU use | Recommendation |
|---|---:|---:|---:|---|---|
| project-service-host | 1 | 119.901 | 346.733 | unavailable | exclusive |
| contracts | 4 | 30.644 | 55.721 | unavailable | default |
| project-authorization | default | 45.423 | 79.679 | unavailable | default |
| project-builds | 1 | 100.675 | 143.098 | unavailable | default |
| project-collaboration | 1 | 25.868 | 47.765 | unavailable | default |
| project-documents | 1 | 339.031 | 771.909 | unavailable | default; long |
| public-page-capture | default | 20.867 | 87.448 | unavailable | default; timeout history |
| spotlight-evidence | default | 1.025 | 3.319 | unavailable | short candidate |
| spotlight-matte | default | 0.948 | 2.754 | unavailable | short candidate |
| tooling-smoke | default | 0.844 | 2.336 | unavailable | short candidate |

| Phase (ordered) | A s | B s | Peak memory / CPU use |
|---|---:|---:|---|
| contracts / check:contracts-generated | 3.090 | 38.114 | unavailable |
| ts-lint / lint:typescript | 86.908 | 381.976 | unavailable |
| ts-types / typecheck:typescript | 65.750 | 298.638 | unavailable |
| ts-tests / test:typescript:fast | 693.847 | 1564.842 | unavailable |
| py-lint / lint:python | 0.552 | 6.038 | unavailable |
| py-types / typecheck:python | 17.121 | 81.232 | unavailable |
| py-tests / test:python:fast | 88.540 | 316.598 | unavailable |
| total | 955.814 | 2687.587 | unavailable |

Python fast tests use eight xdist workers with worksteal. The TS tests
phase also includes serial root script tests outside the workspace loop;
do not attribute that time to workspace tests. Wrapper setup/preflight/
focused/comparisons are separate from validator phase times.

## Failure evidence

Terminal failed managed gates (receipt SHA, exact log stem, exit 1):

- `845/final-gate-deecc824-932e-4d2c-99d6-e0f3bb1b56b0`, same SHA as B:
  project-service-host 45,000 ms test timeout, workspace 357.470 s.
  B passed on that SHA; cause not isolated.
- `847/final-gate-61c21d22-782c-4dcd-98bf-71c50ef509b1`,
  `108c396a8fbbd16862702ec720f2786b383a4421`: project-collaboration
  30,000 ms timeout, workspace 242.277 s.
- `802/final-gate-b60a1a1f-1ee5-4f3c-a19f-5a17d3b9b16d`,
  `995581b45c64148aad42e84353f11820f2ba115b`: public-page-capture
  three 5,000 ms timeouts, workspace 81.947 s.
- `802/final-gate-a1f0c6ad-7a9a-4a40-9592-cf0c6da086dc`, same SHA
  as previous: contracts 5,000 ms timeout, workspace 70.254 s.

These are failure signatures, not proof that CPU/memory caused them.
No attributable peak RSS, CPU seconds, actual worker count, pressure or
OOM delta is available in these receipts. Global cgroup memory.peak is a
shared lifetime high-water mark, not a workspace peak.

## Bounded fresh profiling and comparison

Phase 1 used Conductor's detached verification intent rather than taking
the lock from the build chat. It ran three short, unmodified workspace
commands, separately, with fresh Python processes on candidate and
merge-base main in the managed Linux checkout. The merge base matched
the pin above. No second aggregate gate and no concurrent lock owner. Python Linux getrusage reports CPU
seconds for waited-for descendants and maxrss in KiB (largest waited-for
process, **not sum or concurrent process-tree peak**). Short-lived or
orphaned descendants, shared pages, concurrent RSS and unobserved worker
counts limit attribution; no resource safety claim from these samples
alone. The same argv is run on both sides:

```sh
uv run --frozen python -c 'import os,resource as r,subprocess as s,sys,time as t; print("affinity",len(os.sched_getaffinity(0)),*[open("/sys/fs/cgroup/"+f).read().strip() for f in ("cpu.max","memory.max","cpuset.cpus.effective")],flush=True); a=t.monotonic(); p=s.run(sys.argv[1:]); u=r.getrusage(r.RUSAGE_CHILDREN); print("wall_s",t.monotonic()-a,"cpu_s",u.ru_utime+u.ru_stime,"maxrss_KiB",u.ru_maxrss,"exit",p.returncode); sys.exit(p.returncode)' npm run test:fast --workspace packages/spotlight-evidence
```

The intent splits the Python source into two arguments via exec to stay
within the command argument limit; repeat for spotlight-matte and tooling-smoke.

### Measured detached results (2026-11-30)

Candidate `c410c073ea3df6d65c6f17b88040b8aa1bf6c819`; baseline
`850a16238855eb05097eac2a7264a8fcbd1e6cdc`. All six commands exited 0.
Both sides reported affinity 6, `cpu.max = max 100000`, `memory.max = max`,
and effective cpuset 0–5. Managed user `ubuntu`, Node 24.19.0, npm 11.17.0;
locked dependencies in separate disposable Linux-local checkouts. The
candidate ran first, followed by baseline setup and baseline runs. Each
entry below is one sample; no load normalization or randomized order.

| Workspace | Side | Wall s | Child CPU s | Largest waited child RSS (KiB) | Exit |
|---|---|---:|---:|---:|---:|
| spotlight-evidence | candidate | 16.619 | 18.576 | 156252 | 0 |
| spotlight-evidence | main | 3.723 | 4.689 | 152596 | 0 |
| spotlight-matte | candidate | 10.721 | 10.165 | 136396 | 0 |
| spotlight-matte | main | 2.678 | 3.381 | 133884 | 0 |
| tooling-smoke | candidate | 5.909 | 6.056 | 121348 | 0 |
| tooling-smoke | main | 2.422 | 2.892 | 120712 | 0 |

Exact evidence retained in `.pipeline/873/`:

- `phase-verify-ded34ba7-9d87-4e98-b9c8-09b7f238c899.receipt.json`
  and matching `.log`: terminal exit 0, lock acquired, clean retained and
  disposable checkouts. Setup 54 s, preflight 45 s, focused 9 s,
  comparisons 136 s (including baseline preparation).
- `focused-checks-ded34ba7-9d87-4e98-b9c8-09b7f238c899.receipt.json`
  and `focused-checks-ded34ba7-9d87-4e98-b9c8-09b7f238c899-e217a4f551bd4ce5aa00d38bf20aeeee.log`:
  exact argv, candidate and baseline exits and timings, profiling output,
  and scheduler/timer tests (13 passed, zero failed). The receipt's
  command elapsed time includes wrapper overhead; the table uses the
  Python measurements inside each command.
- `phase-preflight-ded34ba7-9d87-4e98-b9c8-09b7f238c899.receipt.json`:
  exit 0, no affected-workspace checks selected for the docs-only diff.

The measured candidate and baseline differ only by documentation. Despite
that, candidate wall time is about 2.4–4.5 times baseline. Do not infer a
code regression or resource ceiling from these uncontrolled load/order
variations. Individual-process RSS is consistently small, but aggregate
process-tree peak and actual worker counts remain unavailable. All other
workspaces and phases retain historical timings only; their CPU and RSS
are explicitly unavailable. No overlap has been tested or justified.

The final phase delegates the unchanged `npm run validate:fast` and exact-SHA
preflight/scheduler checks to Conductor; its terminal receipt and log are
needed for the current candidate's complete wall-time record. No full gate
pass is claimed here, and no extra aggregate run is requested just for timing.
A later controlled scheduling comparison must use the same tracked
workloads, lock, dependencies, runner, resource envelope and
recorded SHA(s), noting cold/warm order and load.

## Conservative budget for #874 / #875

- Until resource data supports a lower reservation, retain 4 CPU / 4 GiB
  per workspace, including any unknown/new workspace; with six CPUs and
  7.75 GiB this admits one. Keep project-service-host exclusive regardless
  of budget. Do not lower weights merely because maxWorkers=1.
- The three candidates completed in under 3.4 s in A/B, but the fresh
  candidate samples took 5.9–16.6 s. They are the only candidates to
  investigate for a light class; lower weight is not yet justified. A proposed experimental light
  reservation of 2 CPU / 2 GiB (leaving 4/4 for a default suite) is a
  ceiling to test, not a measured requirement. Verify simultaneous
  process-tree RSS/CPU and contention before allowing this class to overlap;
  use headroom for the runner and other processes. If evidence is unavailable
  or timing regresses, leave serial. Do not overlap two default suites here.
- A/B show large wall-time variance; no reliable phase-overlap recommendation
  until #875 has controlled memory/CPU and failure evidence. Keep existing
  seven phases serial in this change. Never change test selection or timeouts.

Quick local check: `node --test scripts/fast-workspace-tests.test.mjs scripts/validate-fast.test.mjs`
13 passed, zero failed. This is not the managed preflight or full fast gate.

### Final-gate recovery (2026-12-01 UTC)

The first delegated final run (`3deafd8f-1a6c-4956-8174-af442834ef32`,
`018ebcc7f9aa0329111915165bd954b7df190428`) acquired the shared lock and
completed locked setup (46 s), but preflight exited 1 after 45 s with
`Require exact clean disposable and retained SHA/branch`. The terminal
receipt recorded both trees clean, assignment and intent unchanged, and
no aggregate gate or focused command ran. No separate preflight/focused
receipt was published for that execution. The integrity helper uses a
45-second timeout on each Git command and maps subprocess errors to false;
the timing suggests a transient Git/filesystem timeout, not a proven cause.
The original disposable tree is no longer available. On recovery the same
retained SHA/branch and empty porcelain status were confirmed using the
helper's exact Git arguments (0.026, 1.057, 0.024 s respectively), and the
recorded wrapper/child PIDs were no longer running. Retry once through the
unchanged delegated path; no integrity check, timeout, scheduler or test
changes. If the failure recurs, preserve the blocker for infrastructure
repair rather than treating the gate as passed.

### Second delegated run: collaboration timeout (2026-12-01 UTC)

Execution `a84f0824-880c-441a-bad1-eadc7bfdb0e5`, candidate
`1e1a35a68e24fa7db5bfe52d98d357e847df873e`, pinned merge base
`850a16238855eb05097eac2a7264a8fcbd1e6cdc`. Its terminal final receipt
records clean trees, unchanged assignment/intent and complete log; setup
87 s, preflight 41 s (exit 0, no affected-workspace checks), focused 4 s
(exit 0, all 13 scheduler/timer tests passed), gate 1315 s (exit 1).
The recorded wrapper and child PIDs are no longer live. Exact evidence:
`final-gate-a84f0824-880c-441a-bad1-eadc7bfdb0e5.{log,receipt.json}`,
`phase-preflight-a84f0824-880c-441a-bad1-eadc7bfdb0e5.receipt.json`,
`focused-checks-a84f0824-880c-441a-bad1-eadc7bfdb0e5.receipt.json`.

| Completed or failed phase/workspace | Seconds | Result |
|---|---:|---|
| contracts generation | 7.438 | pass |
| TS lint | 408.433 | pass |
| TS types | 129.143 | pass |
| project-service-host | 379.267 | pass |
| contracts workspace | 66.836 | pass |
| project-authorization | 70.080 | pass |
| project-builds | 149.441 | pass |
| project-collaboration | 97.135 | fail |
| TS tests phase | 763.874 | fail |
| validator total | 1308.935 | fail |

Remaining workspaces and Python phases did not run; CPU and RSS are
unavailable for this attempt. Workspace limit remained 1. Collaboration
reported 48 passed, 1 failed: `test/collaboration.test.ts:30`,
`merges two people typing in the same paragraph at once and saves the result`,
33,463 ms observed versus unchanged 30,000 ms limit. This is the first
case in that file and includes cold in-memory PGlite initialization and
six migrations through `harness()`; subsequent cases reuse its database.
The log does not identify which await consumed the time. Cold setup or
host contention is plausible, but neither is proven. The entire tracked
diff against the pinned merge base is this report, so the test, helper,
fixture, package lock, scheduler and config are identical; there is no
runtime change to repair in #873. Do not infer that the isolated test or
full gate passes from source identity.

For the last bounded repair, delegate an exact-case comparison on both
candidate and pinned merge-base main under the normal managed shared lock:

```sh
npm run test:fast --workspace @vera/project-collaboration -- test/collaboration.test.ts -t 'merges two people typing in the same paragraph at once and saves the result'
```

The command preserves the configured single worker, 30 s limit, assertions
and real database harness. Record both exits and timings before the
unchanged aggregate retry; a focused pass does not waive the aggregate.
Comparison is pending in Conductor, not claimed as an observed result.
If the comparison or full gate fails, keep delivery blocked; investigate
shared validator capacity or the collaboration test separately rather than
changing validation under this profiling issue.
