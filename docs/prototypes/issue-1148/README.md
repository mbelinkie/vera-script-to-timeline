# Graphic and overlay card against S03 r36 (#1148)

The gate's own pictures and report for the saved lower third in Harbor Lights, as the editor (`default`) and as a real
Viewer account (`role-viewer`). Measured at `1e1deaea` on a Linux container with the bundled Inter:
`npm run fidelity:gate -- --region s03.dfz-z33-graphic.default,s03.dfz-z33-graphic.role-viewer`.
The design matched itself at 0 pixels in all four.

| State | Size | Pixels outside the masks | Largest difference, of 255 | Structure | Approved exceptions applied |
| --- | --- | --- | --- | --- | --- |
| default | 1280x800 | 6 | 2 | 0 | z33-graphic-card-subpixel-1280, z33-row-band-hover-tint-1280, z33-saved-graphic-name-default-1280 |
| role-viewer | 1280x800 | 84 | 3 | 0 | z33-saved-graphic-name-viewer-1280 |
| default | 1024x768 | 0 | 0 | 0 | z33-row-band-hover-tint-1024, z33-overlay-lane-mark-1024, z33-saved-graphic-name-default-1024 |
| role-viewer | 1024x768 | 139 | 140 | 0 | z33-saved-graphic-name-viewer-1024 |

Both regions stay `pending`. What is left, none of it approved for these pictures:

- **Default, 1280×800:** 6 pixels on the bottom dashed border.
- **Viewer, both sizes:** the row tint behind the rounded corners, approved for the default card only. At 1280×800, also
  5 pixels on the bottom border.
- **Viewer, 1024×768:** the lane mark and its dot on the left edge, approved for the default card only.
- **GitHub's machines only:** the header number is 0.02 px wider, as on the still card (#1463).

The words "Otis" and "Lower third · Otis" are the approved saved-name difference (#138).

| State | Design | App | Difference outside the masks |
| --- | --- | --- | --- |
| default, 1280x800 | ![design](default-1280x800-design.png) | ![app](default-1280x800-app.png) | ![difference](default-1280x800-diff.png) |
| role-viewer, 1280x800 | ![design](role-viewer-1280x800-design.png) | ![app](role-viewer-1280x800-app.png) | ![difference](role-viewer-1280x800-diff.png) |
| default, 1024x768 | ![design](default-1024x768-design.png) | ![app](default-1024x768-app.png) | ![difference](default-1024x768-diff.png) |
| role-viewer, 1024x768 | ![design](role-viewer-1024x768-design.png) | ![app](role-viewer-1024x768-app.png) | ![difference](role-viewer-1024x768-diff.png) |
