# Row menu: one-line action centred (#1934)

The first improvement to become the locked look, and the example for
[the steps](../../../design/fidelity/README.md#making-an-approved-improvement-the-locked-look).

| Before | After |
| --- | --- |
| ![Before](before.png) | ![After](after.png) |

- **What changed:** "Add audio bed starting in this row" is the menu's only action
  without a helper line. It sat 3 px high in its box, most visible on hover or
  focus. It is now centred. Nothing else in the menu moves.
- **Rule:** alignment, on #1933's "Go ahead without asking" list. It adds no
  exception. `docs/design-rules.md` (#1952) did not exist yet, so link the exact
  rule here once it does.
- **Decision:** the standing go-ahead in
  [#1933](https://github.com/mbelinkie/vera-script-to-timeline/issues/1933).
  Matthew has not looked at this change separately.
- **Design:** [s03-r36-row-menu.zip](s03-r36-row-menu.zip), entry
  `s03-r36-1934-row-menu`. It is S03 r36 with one line changed: the menu button
  gains `align-content:center`, and an empty helper line is left out.
- **Region:** `s03.dfz-z57-row-menu.open`, still locked at both sizes, with no
  exceptions.
