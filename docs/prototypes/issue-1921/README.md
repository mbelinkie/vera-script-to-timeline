# Script preview: the Preview button in the footer (#1921)

Matthew approved the preview design on December 21, 2026, including a **Preview** button to the right of the
runtime estimate, 89 × 38 at both sizes ([#1918](https://github.com/mbelinkie/vera-script-to-timeline/issues/1918),
[#1921](https://github.com/mbelinkie/vera-script-to-timeline/issues/1921)). The clickable mock isn't in the repository.

- **Design file:** [s03-r36-preview-button.zip](s03-r36-preview-button.zip), entry `s03-r36-1921-preview-button`. It is
  S03 r36 with one element added: the button, in the footer's empty fifth zone. Its border, corners and font are the
  runtime button's. Matthew hasn't looked at this file.
- **What moves:** the picture count and runtime button sit 89 px further left. Nothing else moves.
- **Region:** `s03.dfz-footer.default`, still locked at both sizes and still under r36's authority. Its two existing
  masks for sample text moved left with the text. Their sizes, ignored properties and limits are unchanged.
- **Why the entry is a core S03 revision:** r36 still owns the rest of the footer, and only a core revision may carry it.
- **The panel itself** has no design file, so no fidelity region measures it. `script-preview-panel.browser.test.ts` checks the approved
  measurements at both sizes.

| | 1280 × 800 | 1024 × 768 |
| --- | --- | --- |
| Closed | ![Closed](closed-1280.png) | ![Closed](closed-1024.png) |
| Docked | ![Docked](docked-1280.png) | ![Docked](docked-1024.png) |
| Enlarged | ![Enlarged](large-1280.png) | ![Enlarged](large-1024.png) |
| Sidebar closed | ![Floating](floating-1280.png) | ![Floating](floating-1024.png) |

The script and photo in these pictures are generated.
