# Released, and YouTube comments: mockup r3

For [#2000](https://github.com/mbelinkie/vera-script-to-timeline/issues/2000). **Not approved yet.** Nothing in VERA was changed.

r3 adds Delete to the projects list, after the Producer asked where it was (December 25, 2026). Every rule in [r2](../r2/rules.md) still stands, except where this page replaces it.

**Decided** = the Producer decided it. **Suggested** = Claude's, for approval.

## What each ⋯ menu offers

| Your role on that project | Not released | Released |
| --- | --- | --- |
| Owner ([picture](pictures/menu-1280.png), [released](pictures/released-1280.png)) | Mark as released, Archive project…, Delete project… | Open on YouTube, Change video…, Undo release, Archive project…, Delete project… |
| Producer, not the owner ([picture](pictures/producer-1280.png)) | Mark as released, Archive project…, and a line naming the owner, who alone can delete it | The same as the owner, with that line in place of Delete |
| Editor, Researcher or Viewer ([picture](pictures/notmine-1280.png)) | No ⋯ button | Open on YouTube, and a line saying why there is nothing else |

With no video, Open on YouTube is absent and Change video… reads Add YouTube video….

## Delete

| Rule | Whose |
| --- | --- |
| Only the project's owner can delete it. | Decided, in Project settings r7 (#1106) |
| It asks first, lists what is deleted and what stays, and works only once the project's name is typed exactly. ([empty](pictures/delete-1280.png), [typed](pictures/deletetyped-1280.png)) | Decided, r7 wording |
| It is permanent, so the message afterwards has no Undo. ([picture](pictures/deleted-1280.png)) | Permanent: decided in r7. The message: suggested |
| Delete project… is last in the ⋯ menu, in red. | In this menu: the Producer's request. Place and color: suggested |
| For a released project, two lines are added: its YouTube comments stop, and the video stays on YouTube. ([picture](pictures/deletereleased-1280.png)) | Suggested |
| The owner can also delete an archived project, from its own ⋯ menu. ([picture](pictures/archivedmenu-1280.png)) | Suggested |
| Delete moves out of Project settings along with Archive, so there is one place for both. | Suggested; changes r7 |

## The bar above the mockup

"Signed in as" is now "You are": Owner, Producer who isn't the owner, Editor or Viewer. Roles differ from project to project, so the text beside it counts that person's roles on the list.

## Still to decide

The four questions in r2 are unchanged.

## Checked

In Chromium, with real mouse and keyboard input: 154 checks, all passing, with no errors and no network requests. They include all 42 states at 1280 × 800 and 1024 × 768. Not checked with a screen reader, or in Safari or Firefox.

SHA-256 of `vera-released-r3.html`: `2cbecbe86a0867cc3bc52f97dbe5bc995fbc94a5e45b605aaf7537bebc303657`
