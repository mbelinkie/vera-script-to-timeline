# Imported items in the Authoring Library: design and app

Real app and host with made-up items, signed in as Producer. `design-*` is the approved
TL1258 r3 (`docs/prototypes/issue-1258`); the others are the app. Taken by
`packages/project-service-host/test/next-live-footage.browser.test.ts` with
`VERA_IMPORT_EVIDENCE` set.

| TL1258 r3 state | Design | App |
| --- | --- | --- |
| Library, 1280×800 | `design-library-1280` | `library-1280` |
| Library, 1024×768 | `design-library-1024` | `library-1024` |
| Filters open, 1024×768 | `design-filters-open-1024` | `filters-open-1024` |
| Clip preview, both sizes | none: r3 doesn't draw one | `preview-1280`, `preview-1024` |

## Differences

1. **Import button.** Hidden until the import window exists (mbelinkie/vera-research-video-clips#292).
2. **Project name.** Plain text here; r3 makes it a link with a tooltip.
3. **Show.** No Stills or Audio choice yet. Sounds are listed in their own section.
4. **Panel.** Its width, grey background and quote pictures are the current app's (r36). At 1280 the
   narrower panel puts Sort on its own line.
5. **Date.** r3's samples are from this year; the app adds the year to older imports.

Not compared, because they need the import window: "Imported just now", the toast, and placing from results.
