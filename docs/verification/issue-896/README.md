# History walkthrough with three signed-in roles (#896)

Screenshots of the rebuilt History screen, each at 1280x800 and 1024x768, taken by the walkthrough itself at `8ca45739`.
People, script and comments are synthetic. They show that the screen works; they are not a visual approval.

| File | Who | What it shows |
| --- | --- | --- |
| `1-editor-named` | Editor | Just named "Cut for Dana". Compare and Restore, no Approve |
| `2-viewer-read-only` | Viewer | Compare only: no name field, Approve or Restore |
| `3-producer-before-approval` | Producer | Approve on the unapproved checkpoint |
| `4-producer-approved` | Producer | Approved, and Approve is gone |
| `5-editor-restore-question` | Editor | Restore asks first |
| `6-editor-restored` | Editor | A newer revision, "Restored from revision 2"; every earlier one is still listed |
| `history-account` | Producer | Two pages of revisions after a restart |

```sh
cd packages/project-service-host
VERA_DESIGN_EVIDENCE_DIR=/tmp/history npx vitest run test/history-acceptance.browser.test.ts
```
