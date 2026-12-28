"""Pure Table pin, TSV and semantic validation without Resolve."""

from __future__ import annotations

import copy
import csv
import hashlib
import io
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from vera_timeline_agent import quote_box_inputs, table_native, workflow_v2
from vera_timeline_agent.build_jobs import NeedsAction
from vera_timeline_agent.build_timeline_once import _require_workflow_status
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


@pytest.fixture
def table_event(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    # An exact *synthetic* setting pin exercises the refusal boundary without
    # assuming that the fixture contains the accepted Fusion graph.
    setting = tmp_path / table_native.TABLE_SETTING
    setting.write_bytes(b"synthetic exact-pin fixture; not a native graph")
    pin = "sha256:" + hashlib.sha256(setting.read_bytes()).hexdigest()
    monkeypatch.setattr(table_native, "TABLE_TEMPLATE_REVISION", pin)
    monkeypatch.setattr(table_native, "table_setting_path", lambda: setting)
    return {
        "kind": "table",
        "v2Event": {
            "table": {
                "templateRevision": pin,
                "values": {
                    "title": 'Café "Scores"',
                    "tableData": [["A", "B", "C"], ["日本", "", ""]],
                    "layout": "single",
                    "highlightRows": [1],
                    "tableTextSize": 56.5,
                    "shrinkToFit": True,
                    "columnWidths": [2, 1.5, 3],
                },
            }
        },
    }


@pytest.mark.parametrize("action", ["preflight", "build"])
@pytest.mark.parametrize("route", ["append", "otio"])
@pytest.mark.parametrize("pin_state", ["missing", "wrong", "exact"])
def test_table_workflow_refuses_before_adapter_creation(
    table_event: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    action: str,
    route: str,
    pin_state: str,
) -> None:
    setting = table_native.table_setting_path()
    if pin_state == "missing":
        setting.unlink()
        message = "Install the pinned EV24 Table.setting and build again."
    elif pin_state == "wrong":
        setting.write_bytes(b"changed setting")
        message = "Restore the pinned EV24 Table.setting and build again."
    else:
        message = table_native.TABLE_NATIVE_REFUSAL

    events = [table_event]
    if route == "otio":
        events.insert(0, {"kind": "music"})
    view = {"events": events}
    assert workflow_v2._requires_native_otio(view) is (route == "otio")
    package = SimpleNamespace(manifest={}, view=view, attestation={})
    monkeypatch.setattr(workflow_v2, "load_verified_package_v2", lambda *_: package)

    def forbidden_adapter(_: Any) -> Any:
        pytest.fail("Unqualified Table reached Resolve adapter creation")

    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        tmp_path / "unused.json",
        "0" * 64,
        action=action,
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=forbidden_adapter,
    )
    assert result["status"] == "stopped_safely"
    assert result["verified"] is False
    assert result["partialTargetRetained"] is False
    assert result["refusal"] == message
    with pytest.raises(NeedsAction) as error:
        _require_workflow_status(result, "verified")
    assert str(error.value) == message


def test_table_adapter_cannot_place_or_verify_unqualified_carrier(
    table_event: dict[str, Any], tmp_path: Path
) -> None:
    # No SDK or target methods exist on this adapter. If either route bypasses
    # its Table guard, the test fails before any native method can succeed.
    adapter = object.__new__(workflow_v2.PublicResolveAdapter)
    view = {"events": [table_event]}
    with pytest.raises(
        workflow_v2.WorkflowV2Error, match="native placement is not qualified"
    ):
        adapter.place_event(table_event)
    with pytest.raises(
        workflow_v2.WorkflowV2Error, match="native placement is not qualified"
    ):
        adapter.import_verified_otio(tmp_path / "unused.otio", view, "unused")
    adapter._reopened_row_items = [{"stale": True}]
    assert adapter.verify(view) == ("table-native-unqualified",)
    assert adapter._reopened_row_items == []
    assert not workflow_v2._native_treatment_supported(table_event, {"kind": "still"})


def test_table_native_refuses_wrong_saved_pin_before_mapping(
    table_event: dict[str, Any],
) -> None:
    table_event["v2Event"]["table"]["templateRevision"] = "sha256:" + "0" * 64
    with pytest.raises(workflow_v2.WorkflowV2Error, match="template revision differs"):
        workflow_v2._require_native_tables([table_event])
