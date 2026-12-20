# Verification policy

The working rules live in [AGENTS.md](../AGENTS.md) (simplified on 2026-11-04,
[D-0018](../DECISIONS.md)). In short:

- **Locally:** focused tests, then `npm run validate:fast`. Never the full
  suite on the Mac.
- **CI:** every PR and every push to `main` runs the ordinary `Validate`
  workflow in GitHub Actions, split across parallel free runners. The separate
  advisory timezone checkpoint below is not part of routine validation. PRs that
  change only allowlisted Markdown take the fast `Docs only` route. The
  required check is `TypeScript and Python`.
- **Review:** one `npm run review` for code over ~50 lines or touching risky
  areas; fix real findings; no review loops.
  CI carries a PASS when the PR's own change stays identical and every
  catch-up merge of `main` matches Git's clean automatic merge. Conflicts
  require fresh review. Run manually with `npm run review:carry -- <pr>`.
- **Merge:** auto-merge when the required check passes. If `main` goes red,
  fix forward first.
- **Evidence:** the PR (diff, short description, CI result), plus one comment
  for real-application checks. Nothing else: no receipts, hash bundles,
  approval records or evidence manifests.

For confirmed bugs, see the [issue filing and readiness policy](ISSUE_FILING.md).

## Advisory timezone checkpoints

The stable [Timezone checkpoint](../.github/workflows/timezones.yml) workflow
(`timezones.yml`, job `timezones`) runs the unchanged `npm run test:timezones`
matrix in UTC, America/New_York and Pacific/Chatham. Its audited inventory,
assertions, report validation and failure exit status are unchanged. It runs
only on manual dispatch or daily at **08:17 UTC** (`17 8 * * *`); GitHub may
delay scheduled runs. Do not dispatch ordinary `Validate` just to obtain
timezone evidence. Required `TypeScript and Python`, review and ordinary
main CI remain unchanged.

After the last PR of a dependency chain merges, identify its final merged
main SHA (not the PR head). Run one checkpoint on that SHA when exact-head
acceptance is required or the change is timezone-sensitive; reuse a passing
checkpoint only if it tested that same SHA. Otherwise coalesce nearby
completed chains into the next nightly main checkpoint, rather than running
the matrix after each intermediate merge. Unrelated PRs need not wait for
an advisory checkpoint. Automatic chain-end dispatch is separate orchestration
work; the maintainer can dispatch manually.

For a manual checkpoint, run from the repository with GitHub CLI access:

```sh
git fetch origin main
REF=main
SHA=$(git rev-parse origin/main)
gh workflow run timezones.yml --ref "$REF" -f expected_sha="$SHA"
gh run list --workflow timezones.yml --commit "$SHA" --event workflow_dispatch
# Set RUN_ID to the matching dispatch's run ID, then:
gh run watch "$RUN_ID" --exit-status
gh run view "$RUN_ID" --json headSha,event,conclusion,url
```

Use the exact intended full 40-character SHA, not a newer head if the chain
has already been overtaken. For another revision, set `REF` to an existing
branch or tag pointing to that SHA and `SHA` to the intended commit. The
workflow must exist on the default branch and the selected ref must contain
the compatible workflow. `--ref` takes a branch or tag, not an arbitrary SHA;
`expected_sha` is a guard, not a checkout selector. If the ref moves before
event capture, the mismatch fails; after capture, the checkout remains pinned
to the event SHA. If no compatible ref points to the intended SHA, obtain
separately authorized exact-SHA runner evidence instead of substituting a
different revision.

For a scheduled checkpoint, no input is supplied: the event must be on
`refs/heads/main` and the checkout must equal the event SHA. In both modes,
check the run's `headSha`, the `Timezone checkpoint:` revision line and the
matrix job conclusion/log. Scheduled success covers only the SHA actually
tested, not all preceding chain heads; a queued, cancelled, mismatched or
failed run is not a pass.

On an advisory failure, open or update a concrete regression issue with the
tested SHA, run/job link, failing zone, suite and test (or infrastructure
failure), reproduction, owner and next action. Prioritize fix-forward and
retain the failed result; confirm the repair with evidence for the repaired
SHA. Required CI failures and known security or data-integrity defects still
stop shipping. This workflow has read-only permissions; issue triage is a
maintainer responsibility, not an automatic issue-writing step.

### Historical acceptance: #1757 (not a #1792 checkpoint)

The [#1757 inventory repair](https://github.com/mbelinkie/vera-script-to-timeline/issues/1757)
was accepted in [PR #1766's independent review](https://github.com/mbelinkie/vera-script-to-timeline/pull/1766#issuecomment-7862393856).
The [hosted timezone job](https://github.com/mbelinkie/vera-script-to-timeline/actions/runs/50445776458/job/155652380261)
on exact candidate `d80d275af83fda73e76ab0628df3d8f5e8005dc3` completed
successfully: all three zones, 18/18 suites and 5,725 passed, 0 failed,
219 skipped per zone, including 16 Z54 cases per zone. The review also
recorded 13 passing focused tests and a failing inventory-removal mutant.
The overall manual Validate run failed an unrelated design seed; the timezone
job itself passed, and the [required PR Validate run](https://github.com/mbelinkie/vera-script-to-timeline/actions/runs/50313411181)
was green. The [main Validate run](https://github.com/mbelinkie/vera-script-to-timeline/actions/runs/50454815328)
at the #1766 merge commit `89b939b1b7de22968b903beea34a08ebf4d9876d`
also succeeded. These are historical acceptance results, not evidence of a
full matrix on #1792 or any other SHA.
