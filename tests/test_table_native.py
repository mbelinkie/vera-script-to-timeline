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
    invalid_cases: list[tuple[dict[str, Any], str]] = [
        ({"tableData": [["A", "B"], ["x"]]}, "rectangular"),
        ({"highlightRows": [2]}, "highlighted"),
        ({"highlightRows": [1, 1]}, "highlighted"),
        ({"columnWidths": [1]}, "width"),
        ({"columnWidths": [1, 0]}, "width"),
        ({"tableTextSize": float("inf")}, "display"),
        ({"shrinkToFit": 1}, "display"),
        ({"tableData": [["A", "B"]] * 28}, "layout"),
        ({"tableData": [["A", "B"]] * 15, "layout": "single"}, "layout"),
    ]
    for patch, error in invalid_cases:
        with pytest.raises(TableNativeError, match=error):
            validate_table_snapshot({**snapshot, "values": {**values, **patch}})
    validate_table_snapshot(
        {**snapshot, "values": {**values, "tableData": [["A", "B"]] * 27}}
    )


@pytest.fixture
def table_event(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    # A synthetic pin exercises hash admission; the fake graph separately
    # models the accepted #1040 control IDs and types.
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
@pytest.mark.parametrize("pin_state", ["missing", "wrong"])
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


class _GraphTool:
    def __init__(self, name: str, kind: str, values: dict[str, Any] | None = None):
        self.name, self.kind = name, kind
        self.values = {} if values is None else values
        self.writes: list[str] = []
        self.refuse: str | None = None

    def GetAttrs(self, key: str) -> str:
        return {"TOOLS_Name": self.name, "TOOLS_RegID": self.kind}[key]

    def GetInput(self, name: str) -> Any:
        return self.values[name]

    def SetInput(self, name: str, value: Any) -> bool:
        self.writes.append(name)
        if name == self.refuse:
            return False
        assert name in self.values
        self.values[name] = value
        return True


class _MediaOut(_GraphTool):
    def __init__(self, render: _GraphTool):
        super().__init__("MediaOut1", "MediaOut")
        self.render = render
        self.source: _GraphTool | None = None

    def ConnectInput(self, name: str, root: _GraphTool) -> bool:
        assert name == "Input" and root.name == "EV24Table"
        self.source = self.render
        return True

    def FindMainInput(self, index: int) -> Any:
        assert index == 1
        return self

    def GetConnectedOutput(self) -> Any:
        return SimpleNamespace(GetTool=lambda: self.source)


class _Graph:
    def __init__(self) -> None:
        # Literal defaults from #1040 before-reopen and accepted builder; do
        # not derive the test's graph IDs from the implementation constants.
        self.root = _GraphTool(
            "EV24Table",
            "MacroOperator",
            {
                "TableTitle": "Default",
                "TableData": "A\tB\n1\t2",
                "LayoutMode": 0.0,
                "HighlightRows": "",
                "TableTextSize": 60.0,
                "ShrinkToFit": 0.0,
                "BoxWidth": 1600.0,
                "PanelOpacity": 82.0,
                "ColumnWidths": "",
            },
        )
        self.controls = _GraphTool("Controls", "Background", {"Diagnostic": ""})
        self.render = _GraphTool("DiagnosticOver", "Merge")
        self.outputs: list[_MediaOut] = []
        self.locked = False

    def GetToolList(self, selected: bool) -> dict[int, Any]:
        assert selected is False
        return dict(enumerate([self.root, *self.outputs]))

    def FindTool(self, name: str) -> Any:
        return self.controls if name == "Controls" else None

    def Lock(self) -> bool:
        self.locked = True
        return True

    def Unlock(self) -> bool:
        self.locked = False
        return True

    def AddTool(self, name: str, _x: int, _y: int) -> _MediaOut:
        assert name == "MediaOut" and self.locked
        out = _MediaOut(self.render)
        self.outputs.append(out)
        return out


class _TitleItem:
    def __init__(self) -> None:
        self.graph = _Graph()
        self.name = "Transparent carrier"
        self.imports: list[str] = []

    def GetFusionCompCount(self) -> int:
        return 1

    def GetFusionCompByIndex(self, index: int) -> _Graph:
        assert index == 1
        return self.graph

    def ImportFusionComp(self, setting: str) -> bool:
        self.imports.append(setting)
        return True

    def SetName(self, name: str) -> bool:
        self.name = name
        return True

    def GetName(self) -> str:
        return self.name


EXPECTED_CONTROLS = {
    "TableTitle": 'Café "Scores"',
    "TableData": "A\tB\tC\n日本\t\t",
    "LayoutMode": 1,
    "TableTextSize": 56.5,
    "ShrinkToFit": 1,
    "ColumnWidths": "2,1.5,3",
    "HighlightRows": "1",
}


def test_table_configures_only_seven_controls_and_reads_reopened_graph(
    table_event: dict[str, Any],
) -> None:
    adapter = object.__new__(workflow_v2.PublicResolveAdapter)
    adapter.table_setting_path = table_native.table_setting_path()
    item = _TitleItem()
    adapter._read_or_configure_table(table_event, item, configure=True)
    assert item.imports == [str(adapter.table_setting_path)]
    assert item.name == "EV24 Table"
    assert {
        name: item.graph.root.values[name] for name in EXPECTED_CONTROLS
    } == EXPECTED_CONTROLS
    assert set(item.graph.root.writes) == set(EXPECTED_CONTROLS)
    assert item.graph.root.values["BoxWidth"] == 1600
    assert item.graph.root.values["PanelOpacity"] == 82
    assert item.graph.outputs[0].source is item.graph.render
    assert not item.graph.locked
    # Reopen creates distinct handles; no cached write evidence is consulted.
    reopened = copy.deepcopy(item)
    reopened.graph.root.writes.clear()
    adapter._read_or_configure_table(table_event, reopened, configure=False)
    assert reopened.graph.root.writes == []
    assert reopened.imports == item.imports


@pytest.mark.parametrize("field", list(EXPECTED_CONTROLS))
def test_table_readback_refuses_each_changed_field(
    table_event: dict[str, Any],
    field: str,
) -> None:
    snapshot = table_event["v2Event"]["table"]
    item = _TitleItem()
    table_native.configure_table(item, table_native.table_setting_path(), snapshot)
    reopened = copy.deepcopy(item)
    reopened.graph.root.values[field] = (
        "different" if isinstance(EXPECTED_CONTROLS[field], str) else -1
    )
    with pytest.raises(TableNativeError, match=field):
        table_native.verify_table(reopened, snapshot)


@pytest.mark.parametrize("field", list(EXPECTED_CONTROLS))
def test_table_rejected_write_stops_configuration(
    table_event: dict[str, Any], field: str
) -> None:
    item = _TitleItem()
    item.graph.root.refuse = field
    with pytest.raises(TableNativeError, match=field):
        table_native.configure_table(
            item, table_native.table_setting_path(), table_event["v2Event"]["table"]
        )
    assert not item.graph.locked


@pytest.mark.parametrize(
    "fault",
    [
        "root",
        "missing-output",
        "wrong-output",
        "duplicate-output",
        "diagnostic",
        "name",
    ],
)
def test_table_readback_refuses_wrong_graph(
    table_event: dict[str, Any], fault: str
) -> None:
    item = _TitleItem()
    snapshot = table_event["v2Event"]["table"]
    table_native.configure_table(item, table_native.table_setting_path(), snapshot)
    if fault == "root":
        item.graph.root.name = "Wrong"
    elif fault == "missing-output":
        item.graph.outputs.clear()
    elif fault == "wrong-output":
        item.graph.outputs[0].source = item.graph.root
    elif fault == "duplicate-output":
        item.graph.outputs.append(item.graph.outputs[0])
    elif fault == "diagnostic":
        item.graph.controls.values["Diagnostic"] = "Data error"
    else:
        item.name = "Wrong"
    with pytest.raises(TableNativeError):
        table_native.verify_table(item, snapshot)


def test_table_rehashes_before_import(table_event: dict[str, Any]) -> None:
    snapshot = table_event["v2Event"]["table"]
    table_native.require_native_table(snapshot)
    setting = table_native.table_setting_path()
    setting.write_bytes(b"changed after preflight")
    item = _TitleItem()
    with pytest.raises(TableNativeError, match="Restore"):
        table_native.configure_table(item, setting, snapshot)
    assert not item.imports


@pytest.mark.parametrize(
    "layout,index", [("auto", 0), ("single", 1), ("two_groups", 2)]
)
def test_native_control_layout_automatic_width_and_highlights(
    table_event: dict[str, Any], layout: str, index: int
) -> None:
    snapshot = table_event["v2Event"]["table"]
    values = snapshot["values"]
    values["layout"] = layout
    values["highlightRows"] = []
    values["shrinkToFit"] = False
    del values["columnWidths"]
    controls = table_native.table_controls(snapshot)
    assert controls["LayoutMode"] == index
    assert controls["ColumnWidths"] == controls["HighlightRows"] == ""
    assert controls["ShrinkToFit"] == 0
    workflow_v2._require_native_tables([table_event])


@pytest.mark.parametrize(
    "patch,message",
    [
        (
            {"tableData": [["A", "B"], ["a\tb", "x"]], "columnWidths": [1, 1]},
            "single-line",
        ),
        ({"tableData": [["A", "B", "C"], ["", " ", ""]]}, "blank final"),
        ({"tableTextSize": 101}, "between 24 and 100"),
    ],
)
def test_native_template_rejects_unrepresentable_values(
    table_event: dict[str, Any], patch: dict[str, Any], message: str
) -> None:
    table_event["v2Event"]["table"]["values"].update(patch)
    with pytest.raises(workflow_v2.WorkflowV2Error, match=message):
        workflow_v2._require_native_tables([table_event])


def test_table_native_refuses_wrong_saved_pin_before_mapping(
    table_event: dict[str, Any],
) -> None:
    table_event["v2Event"]["table"]["templateRevision"] = "sha256:" + "0" * 64
    with pytest.raises(workflow_v2.WorkflowV2Error, match="template revision differs"):
        workflow_v2._require_native_tables([table_event])


def test_table_append_configures_one_exact_v4_carrier(
    table_event: dict[str, Any],
) -> None:
    event = {
        **table_event,
        "id": "title",
        "sourceId": "carrier",
        "trackId": "graphics",
        "trackKind": "video",
        "recordRange": {"startFrame": 6, "durationFrames": 72},
        "sourceRange": {"startFrame": 0, "durationFrames": 72},
        "pictureTreatment": None,
    }
    item: Any = _TitleItem()
    properties: dict[str, Any] = {}

    def set_properties(values: dict[str, Any]) -> bool:
        properties.update(values)
        return True

    item.SetProperties = set_properties
    item.GetProperties = lambda: dict(properties)
    stamps: list[Any] = []
    marks: list[Any] = []

    def add_marker(*args: Any) -> bool:
        stamps.append(args)
        return True

    def set_mark_in_out(*args: Any) -> bool:
        marks.append(args)
        return True

    item.AddMarker = add_marker
    media = SimpleNamespace(
        GetClipProperty=lambda _: "24",
        SetMarkInOut=set_mark_in_out,
        ClearMarkInOut=lambda *_: True,
    )
    appended: list[Any] = []

    def append_to_timeline(infos: list[dict[str, Any]]) -> list[_TitleItem]:
        appended.extend(infos)
        return [item]

    adapter: Any = object.__new__(workflow_v2.PublicResolveAdapter)
    adapter.table_setting_path = table_native.table_setting_path()
    adapter.resolve = SimpleNamespace(SCALE_FIT=1, COMPOSITE_NORMAL=0)
    adapter.assert_current_target = lambda: None
    adapter.media_by_source = {"carrier": media}
    adapter.pool = SimpleNamespace(AppendToTimeline=append_to_timeline)
    adapter._v2_sources = {"carrier": {"kind": "still"}}
    adapter._v2_tracks = ({"id": "graphics", "kind": "video", "index": 4},)
    adapter._v2_timeline = {
        "width": 1920,
        "height": 1080,
        "frameRate": {"numerator": 24, "denominator": 1},
    }
    adapter.expected_events = {}
    adapter.expected_stamps = {}
    adapter.expected_properties = {}
    adapter.expected_source_ranges = {}
    adapter.place_event(event)
    assert len(appended) == len(stamps) == len(item.imports) == 1
    assert appended[0]["trackIndex"] == 4
    assert appended[0]["recordFrame"] == 6
    assert appended[0]["mediaPoolItem"] is media
    assert marks == [(0, 72, "video")]
    assert adapter.expected_source_ranges["title"] == (0, 71)
    assert item.name == "EV24 Table"
    assert {
        key: item.graph.root.values[key] for key in EXPECTED_CONTROLS
    } == EXPECTED_CONTROLS


@pytest.mark.parametrize("matches", [0, 1, 2])
def test_table_otio_requires_unique_exact_source_and_range(
    table_event: dict[str, Any], tmp_path: Path, matches: int
) -> None:
    event = {
        **table_event,
        "id": "title",
        "sourceId": "carrier",
        "trackId": "graphics",
        "trackKind": "video",
        "recordRange": {"startFrame": 6, "durationFrames": 72},
        "sourceRange": {"startFrame": 0, "durationFrames": 72},
        "pictureTreatment": None,
    }
    item: Any = _TitleItem()
    item.GetStart = lambda _: 6
    item.GetDuration = lambda _: 72
    item.GetMediaPoolItem = lambda: SimpleNamespace(GetMediaId=lambda: "verified-media")
    item.AddMarker = lambda *_: True
    wrong: Any = _TitleItem()
    wrong.GetStart = lambda _: 6
    wrong.GetDuration = lambda _: 72
    wrong.GetMediaPoolItem = lambda: SimpleNamespace(GetMediaId=lambda: "wrong-media")
    items = [item] * matches if matches else [wrong]
    timeline = SimpleNamespace(
        GetName=lambda: "Test",
        GetUniqueId=lambda: "new-id",
        GetItemListInTrack=lambda kind, index: (
            items if (kind, index) == ("video", 4) else []
        ),
        GetMarkers=lambda: {},
    )
    imports: list[Any] = []

    def import_timeline(*args: Any) -> SimpleNamespace:
        imports.append(args)
        return timeline

    adapter: Any = object.__new__(workflow_v2.PublicResolveAdapter)
    adapter.table_setting_path = table_native.table_setting_path()
    adapter.expected_timeline_id = None
    adapter.assert_current_target = lambda: None
    adapter.expected_events = {}
    adapter.expected_stamps = {}
    adapter.expected_properties = {}
    adapter.expected_source_ranges = {}
    adapter._v2_transition_plans = ()
    adapter.project = SimpleNamespace(
        GetTimelineCount=lambda: len(imports),
        SetCurrentTimeline=lambda candidate: candidate is timeline,
    )
    adapter.pool = SimpleNamespace(ImportTimelineFromFile=import_timeline)
    # Stub the separately validated media binding and structural import checks;
    # this exercises the real title dispatch and its additional source check.
    adapter._bind_imported_media = lambda _: None
    adapter._check_imported_items = lambda _: None
    adapter.media_id_by_source = {"carrier": "verified-media"}
    view = {
        "events": [event],
        "tracks": [{"id": "graphics", "kind": "video", "index": 4}],
        "markers": [],
    }
    if matches != 1:
        with pytest.raises(workflow_v2.WorkflowV2Error, match="unique source-bound V4"):
            adapter.import_verified_otio(tmp_path / "timeline.otio", view, "Test")
        assert not item.imports and not wrong.imports
    else:
        adapter.import_verified_otio(tmp_path / "timeline.otio", view, "Test")
        assert len(imports) == len(item.imports) == 1
        assert item.name == "EV24 Table"
        assert {
            key: item.graph.root.values[key] for key in EXPECTED_CONTROLS
        } == EXPECTED_CONTROLS
