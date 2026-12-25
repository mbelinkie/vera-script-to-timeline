# Verification policy

Working rules: [AGENTS.md](../AGENTS.md), [D-0018](../DECISIONS.md).

- **Locally:** focused tests, then `npm run validate:fast`. Never the full
  suite on the Mac.
- **CI:** every PR runs `Validate` in GitHub Actions. `main` runs it three-hourly
  if moved, sooner while red or overdue (`main-validate.yml`). The
  [timezone checkpoint](TIMEZONE_CHECKPOINT.md) is advisory. PRs with only
  allowlisted Markdown take `Docs only`. PRs touching only listed tests,
  backend modules and prose (`scripts/ci-areas.mjs`) skip design fidelity, not
  design seed; `main`'s next run compares them. The required check is `TypeScript and Python`.
- **Review:** one `npm run review` for code over ~50 lines or touching risky
  areas; fix real findings; no review loops.
  CI carries a PASS when the PR's own change stays identical and every
  catch-up merge of `main` matches Git's clean automatic merge. Conflicts
  require fresh review. Manual: `npm run review:carry -- <pr>`.
- **Merge:** auto-merge when the required check passes. If `main` goes red,
  fix forward first.
- **Evidence:** the PR (diff, short description, CI result), plus one comment
  for real-application checks. Nothing else: no receipts, hash bundles,
  approval records or evidence manifests, except [affected UI composition
  and inspection evidence](../design/fidelity/README.md#whole-window-composition-and-review-1856)
  required despite code-review waivers.

Confirmed bugs: [issue filing policy](ISSUE_FILING.md).
