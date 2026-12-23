# Verification policy

The working rules live in [AGENTS.md](../AGENTS.md) (simplified on 2026-11-04,
[D-0018](../DECISIONS.md)). In short:

- **Locally:** focused tests, then `npm run validate:fast`. Never the full
  suite on the Mac.
- **CI:** every PR runs the ordinary `Validate` workflow in GitHub Actions,
  split across parallel free runners. `main` gets the same run every three hours
  when it has moved, and at once while it is red (`main-validate.yml`). The [advisory
  timezone checkpoint](TIMEZONE_CHECKPOINT.md) runs separately. PRs that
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
  approval records or evidence manifests, except [affected UI composition
  and inspection evidence](../design/fidelity/README.md#whole-window-composition-and-review-1856)
  required despite code-review waivers.

For confirmed bugs, see the [issue filing and readiness policy](ISSUE_FILING.md).
