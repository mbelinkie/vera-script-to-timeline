"""Pure Table pin, TSV and semantic validation without Resolve."""

from __future__ import annotations

import copy
import csv
import hashlib
import io
from pathlib import Path
from typing import Any

import pytest
from vera_timeline_agent import quote_box_inputs, table_native
from vera_timeline_agent.table_native import (
    TABLE_TEMPLATE_REVISION,
    TableNativeError,
    encode_table_tsv,
    installed_table_revision,
    validate_table_snapshot,
    verify_installed_table,
)


@pytest.mark.parametrize(
    "rows",
    [
        [["Header", "", "End"], ['Café "A"', "", ""], ["x\ty", "x\ny", "x\r\ny"]],
        [[""], [""]],
        [["Header"], [""]],
        [["Header"], ['a"b']],
    ],
)
def test_tsv_preserves_exact_cells(rows: list[list[str]]) -> None:
    encoded = encode_table_tsv(rows)
    assert (
        list(csv.reader(io.StringIO(encoded, newline=""), delimiter="\t", strict=True))
        == rows
    )


def test_tsv_exact_dialect() -> None:
    assert encode_table_tsv([["A", "B", "C"], ['Café "A"', "", ""]]) == (
        'A\tB\tC\n"Café ""A"""\t\t'
    )
    assert encode_table_tsv([["Header"], [""]]) == 'Header\n""'


def test_installed_pin_distinguishes_missing_wrong_and_verified(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    setting = tmp_path / table_native.TABLE_SETTING
    assert installed_table_revision(setting) is None
    with pytest.raises(TableNativeError, match="Install"):
        verify_installed_table(setting)
    setting.write_bytes(b"generated fixture, not the accepted template")
    observed = "sha256:" + hashlib.sha256(setting.read_bytes()).hexdigest()
    assert installed_table_revision(setting) == observed
    with pytest.raises(TableNativeError, match="Restore"):
        verify_installed_table(setting)
    monkeypatch.setattr(table_native, "TABLE_TEMPLATE_REVISION", observed)
    assert verify_installed_table(setting) == setting
    link = tmp_path / "link.setting"
    link.symlink_to(setting)
    assert installed_table_revision(link) is None
    assert installed_table_revision(tmp_path) is None
    setting.unlink()
    assert installed_table_revision(link) is None


def test_freeze_overrides_untrusted_pin_and_reuses_lane(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    document = {
        "activeDraft": {
            "blocks": [
                {
                    "type": "narration",
                    "state": "active",
                    "overlayEvents": [{"table": {}}],
                }
            ]
        }
    }
    deps: dict[str, Any] = {
        "tracks": [{"id": "root", "kind": "video", "index": 1, "name": "Picture"}],
        "roles": {
            "primaryRootTrackId": "root",
            "childTrackIds": [],
            "overlayTrackIds": [],
        },
        "tableTemplateRevision": TABLE_TEMPLATE_REVISION,
    }
    monkeypatch.setattr(quote_box_inputs, "installed_table_revision", lambda: None)
    assert quote_box_inputs.freeze_table_inputs(document, deps)
    assert deps["tableTemplateRevision"] is None
    assert deps["tracks"][-1] == {
        "id": "graphics",
        "kind": "video",
        "index": 4,
        "name": "Graphics",
    }
    assert deps["roles"]["overlayTrackIds"] == ["graphics"]
    wrong = "sha256:" + "1" * 64
    monkeypatch.setattr(quote_box_inputs, "installed_table_revision", lambda: wrong)
    assert quote_box_inputs.freeze_table_inputs(document, deps)
    assert deps["tableTemplateRevision"] == wrong
    monkeypatch.setattr(
        quote_box_inputs, "installed_table_revision", lambda: TABLE_TEMPLATE_REVISION
    )
    assert quote_box_inputs.freeze_table_inputs(document, deps)
    assert deps["tableTemplateRevision"] == TABLE_TEMPLATE_REVISION
    assert len(deps["tracks"]) == 2
    assert deps["roles"]["overlayTrackIds"] == ["graphics"]
    unchanged = copy.deepcopy(deps)
    document["activeDraft"]["blocks"][0]["state"] = "excluded"
    assert not quote_box_inputs.freeze_table_inputs(document, deps)
    assert deps == unchanged


def test_snapshot_limits() -> None:
    values: dict[str, Any] = {
        "title": "Scores",
        "tableData": [["A", "B"], ["x", ""]],
        "layout": "auto",
        "highlightRows": [1],
        "tableTextSize": 60,
        "shrinkToFit": False,
        "columnWidths": [1, 2],
    }
    snapshot = {"templateRevision": TABLE_TEMPLATE_REVISION, "values": values}
    validate_table_snapshot(snapshot)
    for patch, error in [
        ({"tableData": [["A", "B"], ["x"]]}, "rectangular"),
        ({"highlightRows": [2]}, "highlighted"),
        ({"highlightRows": [1, 1]}, "highlighted"),
        ({"columnWidths": [1]}, "width"),
        ({"columnWidths": [1, 0]}, "width"),
        ({"tableTextSize": float("inf")}, "display"),
        ({"shrinkToFit": 1}, "display"),
        ({"tableData": [["A", "B"]] * 28}, "layout"),
        ({"tableData": [["A", "B"]] * 15, "layout": "single"}, "layout"),
    ]:
        with pytest.raises(TableNativeError, match=error):
            validate_table_snapshot({**snapshot, "values": {**values, **patch}})
    validate_table_snapshot(
        {**snapshot, "values": {**values, "tableData": [["A", "B"]] * 27}}
    )
