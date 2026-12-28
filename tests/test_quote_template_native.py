from __future__ import annotations

from contextlib import nullcontext
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from test_issue629_quote_box_native import _Item, _quote
from test_quote_template_registry import fixture, proof
from vera_timeline_agent import build_timeline_once, quote_template_cli, workflow_v2
from vera_timeline_agent import quote_box_native as native
from vera_timeline_agent.quote_template_registry import (
    QuoteRegistryError,
    profile_digest,
    validate_profile,
)


@pytest.mark.parametrize(
    ("version", "build", "allowed"),
    [
        ("21.1.0", 14, True),
        ("21.1.1", 10, True),
        ("21.2.0", 6, True),
        ("21.2.1", 7, False),
    ],
)
def test_install_checks_connected_studio_build(
    monkeypatch: pytest.MonkeyPatch, version: str, build: int, allowed: bool
) -> None:
    class Resolve:
        def GetProductName(self) -> str:
            return "DaVinci Resolve Studio"

        def GetVersion(self) -> list[int | str]:
            return [*map(int, version.split(".")), build, ""]

        def GetCurrentPage(self) -> str:
            assert allowed, (
                "Quote install read the current page before verifying Studio support"
            )
            return "media"

    monkeypatch.setattr(build_timeline_once, "_external_resolve", lambda _: Resolve())
    monkeypatch.setattr(build_timeline_once, "exclusive_resolve_build", nullcontext)
    with pytest.raises(QuoteRegistryError) as refused:
        quote_template_cli._probe(b"", {}, None)
    if allowed:
        assert (
            str(refused.value) == "Open the Resolve Edit, Cut or Fusion page to install"
        )
        return
    assert str(refused.value) == (
        "unsupported connected Resolve edition or build. "
        f"Found Resolve Studio {version} build {build}. "
        "VERA accepts Resolve Studio 21.1.0 build 14, 21.1.1 build 10, 21.2.0 build 6."
    )


def _custom(tmp_path: Path) -> tuple[Any, Any, dict[str, Any], Path]:
    _, identity, profile, setting = fixture(tmp_path)
    profile["graph"] = {
        "root": "NeutralMacro",
        "controls": "Measure",
        "controlsType": "Custom",
        "output": "Final",
        "outputType": "Transform",
    }
    profile["fit"] = {
        "size": "FontPixels",
        "width": "WidthPixels",
        "opacity": "AlphaPercent",
        "height": "MeasuredPixels",
        "sizeCandidates": [64, 42],
        "widthValue": 1440,
        "opacityValue": 90,
        "holdFrame": 12,
    }
    from vera_timeline_agent.quote_template_registry import QuoteTemplateRegistry

    identity = replace(identity, profile_digest=profile_digest(profile))
    registry = QuoteTemplateRegistry(
        tmp_path / "custom-receipts", lambda value: value == identity, lambda _: setting
    )
    return registry, identity, profile, setting


def _item(profile: dict[str, Any]) -> Any:
    item: Any = _Item()
    root = item.root
    graph = profile["graph"]
    fit = profile["fit"]
    root.values = dict.fromkeys(validate_profile(profile), "")
    root.GetAttrs = lambda key: {
        "TOOLS_Name": graph["root"],
        "TOOLS_RegID": "MacroOperator",
    }[key]
    root.controls.GetAttrs = lambda key: {
        "TOOLS_Name": graph["controls"],
        "TOOLS_RegID": graph["controlsType"],
    }[key]
    root.output.GetAttrs = lambda key: {
        "TOOLS_Name": graph["output"],
        "TOOLS_RegID": graph["outputType"],
    }[key]

    def measured(name: str, frame: int) -> float:
        assert name == fit["height"]
        root.controls.hold_frames.append(frame)
        return {64: 1300.0, 42: 900.0}[root.values[fit["size"]]]

    root.controls.GetInput = measured
    item.composition.FindTool = lambda name: {
        graph["root"]: root,
        graph["controls"]: root.controls,
    }.get(name)
    return item


def test_separate_native_profile_and_reopen(tmp_path: Path) -> None:
    _, _, profile, setting = _custom(tmp_path)
    item = _item(profile)
    binding = native.configure_quote_box(
        item, setting, _quote(), profile=profile, timeline_height=1080
    )
    assert binding.values == {
        "Quote": "A shortened quote",
        "Name": "Ada Lovelace",
        "Title": "Mathematician",
        "Citation": "The café 🌍",
        "ItalicStart": 5,
        "ItalicEnd": 10,
        "FontPixels": 42,
        "WidthPixels": 1440,
        "AlphaPercent": 90,
    }
    assert item.root.controls.hold_frames == [12, 12]
    assert binding.panel_height == 900
    native.verify_quote_box(
        item,
        binding.values,
        profile=profile,
        timeline_height=1080,
        expected_panel_height=binding.panel_height,
    )
    item.root.values["Title"] = "Wrong"
    with pytest.raises(native.QuoteBoxNativeError, match="controls differ"):
        native.verify_quote_box(item, binding.values, profile=profile)
    item.root.values["Title"] = "Mathematician"
    item.root.controls.GetInput = lambda *_: 901
    with pytest.raises(native.QuoteBoxNativeError, match="measured height differs"):
        native.verify_quote_box(
            item, binding.values, profile=profile, expected_panel_height=900
        )
    item.root.output.GetAttrs = lambda key: {
        "TOOLS_Name": "Wrong",
        "TOOLS_RegID": "Transform",
    }[key]
    with pytest.raises(native.QuoteBoxNativeError, match="connected"):
        native.verify_quote_box(item, binding.values, profile=profile)


def test_native_refuses_hash_before_import_and_missing_control(tmp_path: Path) -> None:
    _, _, profile, setting = _custom(tmp_path)
    item = _item(profile)
    del item.root.values["Title"]
    with pytest.raises(native.QuoteBoxNativeError, match="Title"):
        native.configure_quote_box(
            item, setting, _quote(), profile=profile, timeline_height=1080
        )
    item.ImportFusionComp = lambda _: pytest.fail("must refuse before importing")
    setting.write_bytes(b"drift")
    with pytest.raises(native.QuoteBoxNativeError, match="hash differs"):
        native.configure_quote_box(
            item, setting, _quote(), profile=profile, timeline_height=1080
        )


def test_custom_combined_and_fit_refusal(tmp_path: Path) -> None:
    _, _, profile, setting = _custom(tmp_path)
    del profile["fields"]["speakerName"]
    del profile["fields"]["speakerTitle"]
    profile["fields"]["speaker"] = "Byline"
    item = _item(profile)
    binding = native.configure_quote_box(
        item, setting, _quote(), profile=profile, timeline_height=1080
    )
    assert binding.values["Byline"] == "Ada Lovelace, Mathematician"
    with pytest.raises(native.QuoteBoxNativeError, match="no fitting"):
        native.configure_quote_box(
            _item(profile), setting, _quote(), profile=profile, timeline_height=800
        )


def test_native_admission_matches_exact_frozen_receipt(tmp_path: Path) -> None:
    registry, identity, profile, setting = _custom(tmp_path)
    record = registry.install(identity, profile, proof)
    quote = {
        **_quote(),
        "templateProjectRevisionId": identity.project_revision_id,
        "templateRevision": identity.setting_sha256,
    }
    package = workflow_v2.VerifiedPackageV2(
        tmp_path,
        {},
        {"events": [{"kind": "quote_box", "v2Event": {"quoteBox": quote}}]},
        {},
        quote_project_id=identity.project_id,
        quote_bindings=[record.frozen_binding()],
    )
    admitted = workflow_v2._admit_quote_templates(package, registry)
    assert (
        admitted[(identity.project_revision_id, identity.setting_sha256)].setting
        == setting
    )
    with pytest.raises(workflow_v2.WorkflowV2Error, match="registry is unavailable"):
        workflow_v2._admit_quote_templates(package, None)
    with pytest.raises(workflow_v2.WorkflowV2Error, match="frozen template binding"):
        workflow_v2._admit_quote_templates(
            replace(package, quote_bindings=[]), registry
        )
    with pytest.raises(workflow_v2.WorkflowV2Error, match="identity mismatch"):
        workflow_v2._admit_quote_templates(
            replace(package, quote_project_id="other"), registry
        )
    setting.write_bytes(b"drift")
    with pytest.raises(workflow_v2.WorkflowV2Error, match="SHA mismatch"):
        workflow_v2._admit_quote_templates(package, registry)


def test_quotes_can_append_without_forcing_whole_timeline_otio() -> None:
    quote = {"kind": "quote_box", "pictureTreatment": None}
    assert not workflow_v2._requires_native_otio({"events": [quote]})
    motion = {"kind": "primary_visual", "pictureTreatment": {"imageMotion": {}}}
    assert workflow_v2._requires_native_otio({"events": [quote, motion]})


def test_install_render_preflight_refuses_pending_jobs() -> None:
    from types import SimpleNamespace

    from vera_timeline_agent.resolve_native_owner import require_idle_render_queue

    project = SimpleNamespace(
        IsRenderingInProgress=lambda: False,
        GetRenderJobList=lambda: [{"JobId": "job"}],
        GetRenderJobStatus=lambda _job: {"JobStatus": "Ready"},
    )
    with pytest.raises(ValueError, match="a render job is pending"):
        require_idle_render_queue(project)
    project.GetRenderJobStatus = lambda _job: {"JobStatus": "Complete"}
    require_idle_render_queue(project)
