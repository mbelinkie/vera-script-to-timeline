# Z32 whole-card lift inventory (#1212, phase 1)

Baseline: `f9cc19f7e095f87eae60fca51e7b5bd422c8195c` (fresh origin/main, #1249 merged).
The accepted r29 card authority is carried by r36 (references.json); named
states are rendered from `s03-r36` by the unchanged gate renderer, fixed clock,
viewport controls and settle routine. All 18 state/viewport observations
settled successfully. The raw DOM inventory and log are retained in the
ticket folder (`z32-reference-inventory.json`, `inventory.log`).
This is structural inventory, not a screenshot comparison or live seed receipt.

## Boundary and named states

Own the **entire** `[data-slot]` root (header, badge/ordinal, action control,
thumbnail and text, hold control where present); not its parent
`[data-anchor]` or ancestor `[data-rowid]`, not the sibling
`[data-rowstrip]`, range bracket, return, gap, other card or overlay.
The row is inside `[data-occ][data-logical]`. The default selected root is
`[data-slot="PILOT-newer-0-s01-s01v1"]`, under
`[data-anchor="PILOT-newer-0-s01-s01v1"]` and
`[data-rowid="PILOT-newer-0-s01"]`. It is a repeated-source example:
s01v3 has the same title but distinct occurrence.

| Locked representative | 1280×800 card width × height (CSS px) | 1024×768 |
| --- | ---: | ---: |
| s01v1 (still) | 296.8125 × 105.3125 | 225.609375 × 91.859375 |
| s10v1 (unpicked still in reference) | 296.8125 × 105.3125 | 225.609375 × 91.859375 |
| c2v1 (standalone still; Hold field) | 296.8125 × 143.3125 | 225.609375 × 129.984375 |

The header is 20 px at both widths; the s01v1 body is 61.3125 / 47.859375 px
high. Long titles wrap (s02v3, s06v2, s11v2, s15v3 and s17v3 measure
108.65625 px at narrow size); do not freeze a sample card height or title.
Standalone c2v1 has empty `data-anchor`, no ordinal, and a 24 px Hold row;
do not assume a word range. Default reference contains 53 full slot roots,
31 of which have Still Image semantics at each viewport.

| Named state (s03.*) | Actual whole Z32 card observations at both sizes |
| --- | --- |
| default | 31 still cards (all 53 slots inventoried); no other four Z32 types in settled fixture |
| image-needed | 31, no change in card text, children, width/height or action buttons vs default; no claim of missing-image chrome |
| thumbs-off | same observed card text, structure and boxes as default; no distinct card shape observed |
| text-small | same observed card text, structure and boxes as default; no distinct card shape observed |
| role-producer | same observed card text, structure and boxes as default |
| role-viewer | 31 stills; action button absent on all 31; body and root geometry unchanged |
| made-viewer | same observed removal of action button on all 31 |
| card-menu | no change to Z32 card structure; the named menu is not owned by Z32 |
| audio-visual-only | no change in observed Z32 card text, child count, buttons or geometry |

The table compares actual DOM text, child counts, boxes and button attributes,
not a full computed-style or pixel equivalence assertion. Use default/editor
and viewer template family; actual access role, not a query, controls role
chrome. A missing named state shape remains an explicit measurement limitation,
not a fabricated default match.

## Seed/contract inventory (static source audit)

`design/fidelity/seed/harbor-lights.json` script rows contain 31 still
specifications, 15 OC, 6 clip and 1 graphic. `seed-design-research.mjs`
seeds 26 distinct still names, capitalizing first character, and the
placement layer checks exact title key. Matching still specs include
s01v1/v3 (same source, independent saved occurrences), s02v1/v3,
s04v2/v3, s05v1/v3, s19v1, s06v1/v2, s11v2 and s16v1.
The sole unmatched still fixture title is s10v1 **Blank slate sign**.
`seed-design-script.mjs:323–402` maps that unpicked design still to
`add_visual_on_selection` / `change_visual_type` with `need_to_find`;
it is not a selected Still Image in saved data. Wordless stills go via
blank narration, waiting insert on preceding row, then move to the blank
row. Some other placements occur later through contributions. These
are source-derived expectations, not observed saved IDs or counts;
phase 3 must assert actual afterSeed receipt and report any mismatch.
The fixture has no explicit capture, intentional placeholder or undefined
visual placement; do not manufacture them in Harbor Lights. Undefined
can arise from canonical row defaults; only a saved receipt can establish
whether it survives later seed operations. Standalone c2 hold shape is
reference evidence, not proof of a standalone saved still.

Contracts: `generated/contracts-v2.ts` NarratedVisualPayloadV2 (pictureKind
image/capture/intentional_placeholder/unresolved_visual; source union),
ContentSlot (id, kind content, relation, boundaryBefore, payload),
UnattachedVisualV2 (slotId, payload), VisualOnlyBlockV2 and
StandaloneVisualPayloadV2. `kind: undefined` is a distinct content-slot
payload with payloadId/description. `wantedPictureKind` on unresolved
source distinguishes media type chosen but unpicked. MediaReferenceSource
is an ID, CaptureRevisionSource is captureId/revisionId, not a URL/title.
ResearchStillSnapshotV2 has title, credit, licence, usageNote and original
immutable asset pin; display/thumbnail assets are acquired later and
never persisted there. Bind saved displayName or snapshot title, never
the prototype title, and don't treat asset IDs as media URLs.
IntentionalPlaceholderSource.text and UnresolvedVisualSource.description
are literal strings. ReturnSlot and graphic/quote overlay owners are
separate. Row/card ordering is saved identity, not design IDs. Unknown
or unrepresented shapes must be disclosed rather than recategorized.

## Reproduction and limitations

`regions/z32.lift.json` is the owned reproducible recipe, with unique
whole-root selectors. The synthetic type-selection interactions are
ephemeral in the locked prototype only; they are not state-book states,
saved data, or live fidelity measurements. No sample media, HTML or text
may be used as app data. Renderer phase must bind every generated text/
attribute slot (literal project data or static chrome), handle media
diagnostics separately using authorized same-origin saved asset paths,
and leave all controls inert. The capture has no native Resolve operation.

### Generated template inventory

Each entry has both 1280×800 and 1024×768 variants, with these identical
element-node / slot / media-slot counts at each size:

| Template | Nodes | Slots | Media |
| --- | ---: | ---: | ---: |
| z32-still-default | 15 | 12 | 1 |
| z32-still-viewer | 14 | 8 | 1 |
| z32-still-unpicked | 15 | 12 | 1 |
| z32-still-standalone | 16 | 17 | 1 |
| z32-capture | 15 | 12 | 1 |
| z32-placeholder | 15 | 12 | 1 |
| z32-need-to-find | 15 | 12 | 1 |
| z32-undefined | 25 | 25 | 0 |

The still family shares its base CSS with default/viewer deltas. Other
shapes have individual generated CSS and JS. Common diagnostics include
unresolved custom properties and unsupported control type attributes;
the standalone Hold input also has unsupported min/step attributes.
These are lift diagnostics, not support for interactive controls.
Capture, Placeholder, Need to Find and Undefined were reached via
keyboard activation of the existing card's action button, Change type,
and the exact named menu item, then neutral focus/hover. The selector
guards the resulting card's aria-label. All four final capture commands
completed successfully. The initial mouse activation of the Placeholder
menu timed out; the final recipe uses the successful keyboard route.
The capture shape does not prove a selected capture revision; still-unpicked
is not evidence of a saved image payload for Blank slate sign. Viewer
variants of the four synthetic types were not separately captured.
No separate r29 rendering was made: r36 carries the locked r29 card authority.
