"""#593: rows added, removed or moved are planned, but not carried out yet.

The next branch of the series carries them out and removes this file.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from test_timeline_rows import A, B, C, D
from test_update_rows_in_place import _calls, _finished, _holds
from vera_timeline_agent.build_jobs import NeedsAction


@pytest.mark.parametrize("new", [[A, D, B, C], [A, C], [B, C, A]])
def test_a_changed_row_order_is_shown_and_never_written(
    new: list[tuple[str, str, int]], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _finished(tmp_path, monkeypatch, [A, B, C], new)
    report = case.run("safe")
    assert report["status"] == "unchanged"
    assert "not carried out in place yet" in case.said[0]
    _holds(case.timeline, case.old_view)
    assert not _calls(case) and len(case.project.timelines) == 1


def test_length_changes_are_still_applied_together(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    new = [("a", "a", 14), B, ("c", "c", 6)]
    case = _finished(tmp_path, monkeypatch, [A, B, C], new)
    with pytest.raises(NeedsAction, match="Also name: Row 3"):
        case.run(["a"])
    assert len(case.project.timelines) == 1
    case.output = tmp_path / "all"
    assert case.run("safe")["baselineComplete"]
    _holds(case.timeline, case.view)
