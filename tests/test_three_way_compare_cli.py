"""Offline-only boundary checks against a *real attested* synthetic v2 package."""

from __future__ import annotations

import copy
import hashlib
import json
import subprocess
import sys
from pathlib import Path
from typing import Any, Literal, TypedDict

import pytest
from issue177_package_fixture import make_package_case
from test_inbound_cut_preservation import native_items, unchanged
from test_inbound_decisions import example
from test_inbound_write import (
    _join_or_delete,
    bind,
    compile_reconciliation_inputs,
    expand,
    uid,
)
from vera_timeline_agent import three_way_compare_cli as cli
from vera_timeline_agent.build_compiler_bridge import BridgeOutput
from vera_timeline_agent.music_input import DEFAULT_ROW_AUDIO_TREATMENT
from vera_timeline_agent.readback_timeline_cli import _load_readback_package
from vera_timeline_agent.review_memory import memory_path
from vera_timeline_agent.review_target_rules import inbound_review
from vera_timeline_agent.row_timeline_map import make_row_timeline_map
from vera_timeline_agent.timeline_baseline import Baseline
from vera_timeline_agent.v2_package import _compiler_hash
from vera_timeline_agent.workflow_v2 import load_verified_package_v2
from vera_timeline_agent.workflow_v2_cli import attest_package_v2


@pytest.fixture(scope="module")
def verified(tmp_path_factory: pytest.TempPathFactory) -> dict[str, Any]:
    root = tmp_path_factory.mktemp("three-way-verified")
    package_case = make_package_case(root / "inputs")
    package_case.build()
    output = root / "checked-output"
    output.mkdir()
    attestation = attest_package_v2(
        package_case.project_root, output / "v2-attestation.json"
    )
    package = load_verified_package_v2(
        attestation, hashlib.sha256(attestation.read_bytes()).hexdigest()
    )
    tracks = {track["id"]: track for track in package.view["tracks"]}
    observed = [
        {
            "eventId": event["id"],
            "resolveItemId": "synthetic-native-" + event["id"],
            "trackId": event["trackId"],
            "trackKind": tracks[event["trackId"]]["kind"],
            "trackIndex": tracks[event["trackId"]]["index"],
            "startFrame": event["recordRange"]["startFrame"],
            "durationFrames": event["recordRange"]["durationFrames"],
            "name": None,
            "mediaId": None,
            "sourceStartFrame": None,
            "sourceEndFrame": None,
        }
        for event in package.view["events"]
    ]
    saved = make_row_timeline_map(
        package.manifest,
        package.view,
        observed,
        project_name=package.attestation["projectName"],
        resolve_project_id="synthetic-original-project",
        timeline_name=package.attestation["timelineName"],
        timeline_id="synthetic-original-timeline",
        version=2,
    )
    observation = {
        "buildId": saved["buildId"],
        "documentId": saved["documentId"],
        "documentRevision": saved["documentRevision"],
        "timelineId": saved["timelineId"],
        "timelineName": saved["timelineName"],
        "differenceCount": 0,
        "cannotRead": ["grades", "effects", "media availability and source bytes"],
        "notCompared": [
            "timeline markers",
            "track settings",
            "clip inspector settings",
        ],
        "rows": [
            {
                "rowId": row["rowId"],
                "items": [
                    {
                        "eventId": item["eventId"],
                        "resolveItemId": item["resolveItemId"],
                        "status": ["unchanged"],
                    }
                    for item in row["items"]
                ],
            }
            for row in saved["rows"]
        ],
        "transitions": [],
    }
    build = package.root / "Builds" / saved["buildId"]
    return {
        "output": output,
        "saved": saved,
        "observation": observation,
        "script": build / "script-document.json",
        "dependencies": build / "compiler-dependencies.json",
        "manifest": package.manifest,
        "report": json.loads((build / "build-report.json").read_bytes()),
    }


@pytest.fixture
def case(
    verified: dict[str, Any], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> dict[str, Any]:
    monkeypatch.setenv("HOME", str(tmp_path))
    output = tmp_path / "checked-output"
    output.mkdir()
    (output / "v2-attestation.json").write_bytes(
        (verified["output"] / "v2-attestation.json").read_bytes()
    )
    (output / "row-timeline-map.json").write_text(json.dumps(verified["saved"]))
    observation = tmp_path / "observation.json"
    observation.write_text(json.dumps(verified["observation"]))
    return {**verified, "output": output, "observation_path": observation}


def _bridge(case: dict[str, Any], *, tamper: str | None = None) -> cli.Bridge:
    manifest = copy.deepcopy(case["manifest"])
    report = copy.deepcopy(case["report"])
    if tamper == "blocked":
        report["status"] = "blocked"
    elif tamper == "manifest-id":
        manifest["id"] = "wrong-current-manifest"
    elif tamper == "document-id":
        report["document"]["documentId"] = "another-document"

    def invoke(kind: str, script: Path, dependencies: Path) -> BridgeOutput:
        assert kind == "compile"  # no media-needs/Resolve/build/save/delivery
        manifest_json = json.dumps(manifest)
        if tamper == "serialized":
            manifest_json = json.dumps({"other": True})
        return BridgeOutput(
            kind,
            hashlib.sha256(script.read_bytes()).hexdigest(),
            hashlib.sha256(dependencies.read_bytes()).hexdigest(),
            {
                "result": {
                    "ok": True,
                    "manifest": manifest,
                    "report": report,
                    "manifestJson": manifest_json,
                    "reportJson": json.dumps(report),
                }
            },
        )

    return invoke


def _run(case: dict[str, Any], *, bridge: cli.Bridge | None = None) -> dict[str, Any]:
    return cli.compare_offline(
        case["output"],
        case["observation_path"],
        case["script"],
        case["dependencies"],
        bridge=bridge or _bridge(case),
        inbound=True,
        outbound=True,
        offline_sources=["missing-source"],
    )


def test_attested_synthetic_build_compares_without_resolve(
    case: dict[str, Any],
) -> None:
    first = _run(case)
    assert first["inboundReview"] == {
        "cards": [],
        "offline": [],
        "cannotTell": [],
        "canReconcile": False,
    }
    outbound = first["outboundReviewInput"]
    assert outbound["resolveChangedRows"] == []
    assert outbound["offlineSourceIds"] == ["missing-source"]
    assert outbound["baselineManifest"] == outbound["currentManifest"]
    assert first == _run(case)
    assert first["baseline"]["timelineId"] == "synthetic-original-timeline"
    assert first["rows"]
    assert {row["state"] for row in first["rows"]} == {"unchanged"}
    assert first["observationCoverage"]["cannotRead"][:2] == ["grades", "effects"]


def test_build_into_an_existing_project_can_be_compared(case: dict[str, Any]) -> None:
    # --existing-project keeps the attested timeline name in the user's project.
    path = case["output"] / "row-timeline-map.json"
    saved = json.loads(path.read_bytes())
    saved["projectName"] = "My documentary"
    path.write_text(json.dumps(saved))

    result = _run(case)

    assert {row["state"] for row in result["rows"]} == {"unchanged"}


def test_missing_package_media_can_be_compared(
    case: dict[str, Any], tmp_path: Path
) -> None:
    package = _load_readback_package(case["output"])
    source = package.root / package.view["sources"][0]["path"]
    otio = next(package.root.glob("Builds/*/timeline.otio"))
    extra = source.parent / "extra.mov"
    away = source.rename(tmp_path / "media")
    try:
        assert {row["state"] for row in _run(case)["rows"]} == {"unchanged"}
        with pytest.raises(ValueError, match="inventory changed"):
            _load_readback_package(case["output"])  # every other caller

        source.write_bytes(away.read_bytes() + b"changed")
        with pytest.raises(ValueError, match="inventory changed"):
            _run(case)
        source.unlink()
        extra.write_bytes(b"extra")
        with pytest.raises(ValueError, match="inventory changed"):
            _run(case)
        extra.unlink()
        otio.rename(tmp_path / "otio")
        with pytest.raises(ValueError, match="inventory changed"):
            _run(case)
    finally:
        # The verified package is shared by this module.
        extra.unlink(missing_ok=True)
        away.replace(source)
        if (tmp_path / "otio").exists():
            (tmp_path / "otio").rename(otio)


@pytest.mark.slow
def test_real_pinned_node_compile_is_offline_and_matches_attested_input(
    case: dict[str, Any],
    tmp_path: Path,
) -> None:
    # The packaged mock-media fixture is intentionally not freshly compilable;
    # use an independently checked ready prepared compiler fixture for current.
    fixtures = Path(__file__).parent / "data/authoring_v2/issue_173/compiler"
    source = json.loads((fixtures / "selected-clip-ntsc.input.golden.json").read_text())
    # Golden fixtures intentionally use illustrative hashes; close the authoring
    # identity for this test so the offline CLI can pin genuine source bytes.
    document = source["document"]
    document["liveContentHash"] = _compiler_hash(
        {key: value for key, value in document.items() if key != "liveContentHash"}
    )
    source["dependencies"]["document"]["contentHash"] = document["liveContentHash"]
    script = tmp_path / "current-script.json"
    dependencies = tmp_path / "current-dependencies.json"
    script.write_text(json.dumps(source["document"]))
    dependencies.write_text(json.dumps(source["dependencies"]))
    # Check the true Node compiler return contract without a Resolve connection.
    result = cli.compare_offline(
        case["output"],
        case["observation_path"],
        script,
        dependencies,
    )
    assert result["rows"]
    assert all(
        row["state"]
        in {"unchanged", "script_changed", "resolve_changed", "both_conflict"}
        for row in result["rows"]
    )


@pytest.mark.parametrize(
    "field", ["buildId", "timelineId", "documentId", "documentRevision", "timelineName"]
)
def test_wrong_observation_binding_refuses(case: dict[str, Any], field: str) -> None:
    report = json.loads(case["observation_path"].read_bytes())
    report[field] = -1 if field == "documentRevision" else "a-different-identity"
    case["observation_path"].write_text(json.dumps(report))
    with pytest.raises(ValueError, match="observation"):
        _run(case)


@pytest.mark.parametrize(
    "mutation", ["missing-item", "duplicate-item", "unready", "invalid-status"]
)
def test_incomplete_or_ambiguous_observation_refuses(
    case: dict[str, Any], mutation: str
) -> None:
    report = json.loads(case["observation_path"].read_bytes())
    first = report["rows"][0]["items"]
    if mutation == "missing-item":
        first.pop()
    elif mutation == "duplicate-item":
        first.append(copy.deepcopy(first[0]))
    elif mutation == "unready":
        report["status"] = "blocked"
    else:
        first[0]["status"] = ["made up"]
    case["observation_path"].write_text(json.dumps(report))
    with pytest.raises(ValueError, match=r"observation|omitted|duplicate|status"):
        _run(case)


@pytest.mark.parametrize(
    "tamper", ["blocked", "manifest-id", "document-id", "serialized"]
)
def test_refuses_unready_or_unpinned_compiler_output(
    case: dict[str, Any], tamper: str
) -> None:
    with pytest.raises((ValueError, KeyError, TypeError)):
        _run(case, bridge=_bridge(case, tamper=tamper))


def test_drifted_script_content_and_wrong_document_refuse(
    case: dict[str, Any], tmp_path: Path
) -> None:
    document = json.loads(case["script"].read_bytes())
    path = tmp_path / "changed-script.json"
    document["title"] = "Changed without recomputing its hash"
    path.write_text(json.dumps(document))
    case["script"] = path
    with pytest.raises(ValueError, match="content hash"):
        _run(case)
    document["id"] = "wrong-doc"
    path.write_text(json.dumps(document))
    with pytest.raises(ValueError, match="different baseline document"):
        _run(case)


def test_missing_or_noncanonical_baseline_refuses(case: dict[str, Any]) -> None:
    saved_file = case["output"] / "row-timeline-map.json"
    original = saved_file.read_bytes()
    saved = json.loads(original)
    saved["rows"][0]["items"][0]["resolveItemId"] = "tampered"
    saved_file.write_text(json.dumps(saved))
    with pytest.raises(ValueError, match=r"noncanonical|differs"):
        _run(case)
    saved_file.write_bytes(original)
    saved_file.unlink()
    with pytest.raises(ValueError, match="verified v2 row-timeline-map"):
        _run(case)


def test_symlink_observation_and_duplicate_json_keys_refuse(
    case: dict[str, Any], tmp_path: Path
) -> None:
    link = tmp_path / "report-link.json"
    link.symlink_to(case["observation_path"])
    case["observation_path"] = link
    with pytest.raises(ValueError, match="symbolic link"):
        _run(case)
    link.unlink()
    link.write_text('{"rows":[],"rows":[]}')
    with pytest.raises(ValueError, match="duplicate JSON keys"):
        _run(case)


def test_example_command_is_byte_identical_and_has_explicit_caveat() -> None:
    command = [
        sys.executable,
        "-m",
        "vera_timeline_agent.three_way_compare_cli",
        "--example",
    ]
    one = subprocess.run(command, capture_output=True, check=True)
    two = subprocess.run(command, capture_output=True, check=True)
    assert one.stdout == two.stdout
    result = json.loads(one.stdout)
    assert [row["state"] for row in result["rows"]] == [
        "unchanged",
        "script_changed",
        "resolve_changed",
        "both_conflict",
    ]
    assert "allow-list is empty" in result["exampleOnly"]
    assert (
        one.stdout
        == (
            Path(__file__).parent / "data/three_way_compare/example.expected.json"
        ).read_bytes()
    )


def test_invalid_cli_args_or_missing_inputs_exit_two(
    case: dict[str, Any], capsys: pytest.CaptureFixture[str]
) -> None:
    assert (
        cli.main(
            [
                "--baseline-output",
                str(case["output"]),
                "--observation",
                str(case["observation_path"]),
                "--script",
                str(case["script"]),
                "--dependencies",
                str(case["dependencies"] / "missing.json"),
            ]
        )
        == 2
    )
    captured = capsys.readouterr()
    assert not captured.out
    assert "Cannot compare" in captured.err
    with pytest.raises(SystemExit) as error:
        cli.main(["--example", "--script", str(case["script"])])
    assert error.value.code == 2


def test_reconcile_to_new_script(case: dict[str, Any], tmp_path: Path) -> None:
    observation = copy.deepcopy(case["observation"])
    row = observation["rows"][0]
    item = row["items"][0]
    item.update(
        status=["trimmed"], changes={"durationFrames": {"before": 100, "after": 90}}
    )
    observation["differenceCount"] = 1
    case["observation_path"].write_text(json.dumps(observation))
    target = tmp_path / "next.json"
    kwargs = dict(
        baseline_output=case["output"],
        observation=case["observation_path"],
        script=case["script"],
        dependencies=case["dependencies"],
        bridge=_bridge(case),
        inbound=True,
        answers={row["rowId"]: "Keep current script"},
        reconciled_script=target,
    )
    result = cli.compare_offline(**kwargs)
    assert result["inboundReview"]["canReconcile"]
    assert target.read_bytes() == case["script"].read_bytes()
    with pytest.raises(FileExistsError):
        cli.compare_offline(**kwargs)

    # The next outbound review puts the row back, until Resolve changes it again.
    given = _run(case)["outboundReviewInput"]
    (queued,) = given["resolveCorrections"]
    assert queued["rows"] == [row["rowId"]] and given["resolveChangedRows"] == []
    item["changes"]["durationFrames"]["after"] = 80
    case["observation_path"].write_text(json.dumps(observation))
    given = _run(case)["outboundReviewInput"]
    assert given["resolveCorrections"] == []
    assert given["staleCorrections"] == given["resolveChangedRows"] == [row["rowId"]]


def test_save_boundary_refuses_duplicate_owned_payload(
    case: dict[str, Any], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Isolate the save guard from reconciliation and compiler mutations."""
    document = json.loads(case["script"].read_bytes())
    row = next(
        b for b in document["activeDraft"]["blocks"] if b["type"] == "visual_only"
    )
    row["payload"]["payloadId"] = row["id"]
    replacement = json.dumps(document).encode()
    monkeypatch.setattr(cli, "reconcile_script", lambda *_: replacement)
    observation = copy.deepcopy(case["observation"])
    observed_row = observation["rows"][0]
    observed_row["items"][0].update(
        status=["trimmed"], changes={"durationFrames": {"before": 100, "after": 90}}
    )
    observation["differenceCount"] = 1
    case["observation_path"].write_text(json.dumps(observation))
    memory = memory_path(document, case["saved"])
    memory.parent.mkdir(parents=True)
    previous = b'{"deferred": [], "corrections": [], "presenter": {}}\n'
    memory.write_bytes(previous)
    target = tmp_path / "invalid-reconciliation.json"
    with pytest.raises(ValueError, match="ENTITY_ID_DUPLICATE"):
        cli.compare_offline(
            case["output"],
            case["observation_path"],
            case["script"],
            case["dependencies"],
            bridge=_bridge(case),
            inbound=True,
            answers={observed_row["rowId"]: "Keep current script"},
            reconciled_script=target,
        )
    assert not target.exists()
    assert memory.read_bytes() == previous


@pytest.mark.slow
@pytest.mark.parametrize("mode", ["joined", "deleted", "visual-moved"])
def test_joined_row_save_transaction(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mode: str
) -> None:
    """Real compiler/map/review/save; inject only the synthetic loaded baseline."""
    monkeypatch.setenv("HOME", str(tmp_path))
    fixture, history = example("C02")
    sources = expand(fixture, history)
    baseline = fixture["baselineDocument"]
    current = fixture["currentDocument"]
    _join_or_delete(fixture, join=mode == "joined")
    if mode == "visual-moved":
        # A legitimate move of picture ownership leaves the deleted row's
        # token IDs free, but its original sequence is no longer free.
        survivor = next(
            b for b in current["activeDraft"]["blocks"] if b["id"] == uid("r7")
        )
        removed = next(
            b for b in baseline["activeDraft"]["blocks"] if b["id"] == uid("r8")
        )
        survivor["primaryVisualSequence"] = copy.deepcopy(
            removed["primaryVisualSequence"]
        )

    def freeze(document: dict[str, Any], name: str) -> tuple[Path, Path]:
        document["liveContentHash"] = _compiler_hash(
            {k: v for k, v in document.items() if k != "liveContentHash"}
        )
        script = tmp_path / f"{name}.json"
        script.write_text(json.dumps(document))
        dependencies = tmp_path / f"{name}-deps.json"
        dependencies.write_text(
            json.dumps(bind(script.read_bytes(), sources)["dependencies"])
        )
        return script, dependencies

    base_path, base_deps = freeze(baseline, "base")
    manifest = compile_reconciliation_inputs(base_path, base_deps)["manifest"]
    items = native_items(manifest)
    view = {
        "tracks": manifest["tracks"],
        "events": [
            {
                "id": e["eventId"],
                "trackId": e["trackId"],
                "v2Event": e,
                "recordRange": {
                    "startFrame": e["recordRange"]["startFrame"],
                    "durationFrames": e["recordRange"]["endFrame"]
                    - e["recordRange"]["startFrame"],
                },
            }
            for e in manifest["events"]
            if e["kind"] != "script_marker"
        ],
    }
    saved = make_row_timeline_map(
        manifest,
        view,
        items,
        project_name="Harbour",
        resolve_project_id="synthetic-project",
        timeline_name="Build",
        timeline_id="synthetic-timeline",
        version=2,
    )
    observation = {
        k: saved[k]
        for k in (
            "buildId",
            "documentId",
            "documentRevision",
            "timelineId",
            "timelineName",
        )
    }
    observation["rows"] = [
        {
            "rowId": row["rowId"],
            "items": [{**item, "enabled": True} for item in unchanged(row["items"])],
        }
        for row in saved["rows"]
    ]
    target_row = next(row for row in saved["rows"] if row["rowId"] == uid("r8"))
    clip = next(item for item in target_row["items"] if item["trackKind"] == "video")
    delta = next(
        item
        for row in observation["rows"]
        for item in row["items"]
        if item["resolveItemId"] == clip["resolveItemId"]
    )
    delta.update(
        status=["trimmed"],
        changes={
            "durationFrames": {
                "before": clip["durationFrames"],
                "after": clip["durationFrames"] - 1,
            },
            "sourceEndFrame": {
                "before": clip["sourceEndFrame"],
                "after": clip["sourceEndFrame"] - 1,
            },
        },
    )
    observation["differenceCount"] = 1
    observation_path = tmp_path / "observation.json"
    observation_path.write_text(json.dumps(observation))
    output = tmp_path / "baseline-output"
    output.mkdir()
    monkeypatch.setattr(cli, "read_record", lambda _: {"synthetic": True})
    monkeypatch.setattr(
        cli,
        "load_baseline",
        lambda *a, **kw: Baseline(output, manifest, view, saved, baseline, False),
    )
    script, dependencies = freeze(current, "current")
    target = tmp_path / "saved.json"
    memory = memory_path(current, saved)
    memory.parent.mkdir(parents=True)
    previous = b'{"deferred": [], "corrections": [], "presenter": {}}\n'
    memory.write_bytes(previous)

    def compile_native(
        kind: Literal["compile"], script_path: Path, deps_path: Path
    ) -> BridgeOutput:
        assert kind == "compile"
        return BridgeOutput(
            kind,
            hashlib.sha256(script_path.read_bytes()).hexdigest(),
            hashlib.sha256(deps_path.read_bytes()).hexdigest(),
            {"result": compile_reconciliation_inputs(script_path, deps_path)},
        )

    class CompareInputs(TypedDict):
        baseline_output: Path
        observation: Path
        script: Path
        dependencies: Path
        inbound: bool
        bridge: cli.Bridge

    kwargs: CompareInputs = {
        "baseline_output": output,
        "observation": observation_path,
        "script": script,
        "dependencies": dependencies,
        "inbound": True,
        "bridge": compile_native,
    }
    result = cli.compare_offline(**kwargs)
    card = next(
        c for c in result["inboundReview"]["cards"] if c["rows"][0] == uid("r8")
    )
    answers = {
        c["rows"][0]: "Keep current script"
        for c in result["inboundReview"]["cards"]
        if not c["blocked"]
    }
    if mode == "joined":
        assert card["choices"] == ["Keep current script", "Defer"]
        assert card["cannotAccept"]
        with pytest.raises(ValueError, match="Invalid choice"):
            cli.compare_offline(
                **kwargs,
                answers={**answers, uid("r8"): "Accept Resolve"},
                reconciled_script=target,
            )
        assert not target.exists()
        assert memory.read_bytes() == previous
        cli.compare_offline(
            **kwargs, answers={**answers, uid("r8"): "Defer"}, reconciled_script=target
        )
        assert target.read_bytes() == script.read_bytes()
        assert uid("r8") in json.loads(memory.read_bytes())["deferred"]
    elif mode == "visual-moved":
        assert "Accept Resolve" in card["choices"], card
        with pytest.raises(ValueError, match="ENTITY_ID_DUPLICATE"):
            cli.compare_offline(
                **kwargs,
                answers={**answers, uid("r8"): "Accept Resolve"},
                reconciled_script=target,
            )
        assert not target.exists()
        assert memory.read_bytes() == previous
    else:
        assert "Accept Resolve" in card["choices"], card
        cli.compare_offline(
            **kwargs,
            answers={**answers, uid("r8"): "Accept Resolve"},
            reconciled_script=target,
        )
        restored = json.loads(target.read_bytes())
        rows = restored["activeDraft"]["blocks"]
        row = next(b for b in rows if b["id"] == uid("r8"))
        old = next(b for b in baseline["activeDraft"]["blocks"] if b["id"] == uid("r8"))
        assert row["tokens"] == old["tokens"]
        assert [b["id"] for b in rows].index(uid("r8")) == [
            b["id"] for b in rows
        ].index(uid("r7")) + 1


def test_an_older_read_loads_with_trimmed_clips_marked_unreadable(
    case: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Reads saved before #2067 don't say whether a clip is turned on."""
    observation = copy.deepcopy(case["observation"])
    item = observation["rows"][0]["items"][0]
    item.update(
        status=["trimmed"], changes={"durationFrames": {"before": 100, "after": 90}}
    )
    reviewed = []

    def review(given: Any, *rest: Any) -> Any:
        reviewed.append(given["observation"]["rows"][0]["items"][0]["enabled"])
        return inbound_review(given, *rest)

    monkeypatch.setattr(cli, "inbound_review", review)
    for read in ({}, {"enabled": True}):
        item.update(read)
        case["observation_path"].write_text(json.dumps(observation))
        cli.compare_offline(
            baseline_output=case["output"],
            observation=case["observation_path"],
            script=case["script"],
            dependencies=case["dependencies"],
            bridge=_bridge(case),
            inbound=True,
        )
    assert reviewed == [None, True]


def test_reconcile_stops_when_resolve_changed_again(
    case: dict[str, Any], tmp_path: Path
) -> None:
    observation = copy.deepcopy(case["observation"])
    row = observation["rows"][0]
    row["items"][0].update(
        status=["trimmed"], changes={"durationFrames": {"before": 100, "after": 90}}
    )
    case["observation_path"].write_text(json.dumps(observation))
    latest = tmp_path / "latest.json"
    target = tmp_path / "next.json"
    kwargs = dict(
        baseline_output=case["output"],
        observation=case["observation_path"],
        script=case["script"],
        dependencies=case["dependencies"],
        bridge=_bridge(case),
        inbound=True,
        answers={row["rowId"]: "Keep current script"},
    )
    # Without a later read of its own, the review says it did not check.
    assert cli.compare_offline(**kwargs)["resolveRecheck"] == {"status": "not checked"}
    same = cli.compare_offline(**kwargs, latest_observation=case["observation_path"])
    assert same["resolveRecheck"] == {"status": "not checked"}

    latest.write_text(json.dumps(observation))
    same = cli.compare_offline(**kwargs, latest_observation=latest)
    assert same["resolveRecheck"] == {"status": "unchanged"}
    assert same["inboundReview"]["canReconcile"]

    row["items"][0]["changes"]["durationFrames"]["after"] = 80
    latest.write_text(json.dumps(observation))
    changed = cli.compare_offline(**kwargs, latest_observation=latest)
    assert changed["resolveRecheck"]["rows"] == [row["rowId"]]
    assert not changed["inboundReview"]["canReconcile"]
    with pytest.raises(ValueError, match="Resolve changed again"):
        cli.compare_offline(
            **kwargs, latest_observation=latest, reconciled_script=target
        )
    assert not target.exists()


def test_unplaced_clip_blocks_writes_but_keeps_the_inbound_cards(
    case: dict[str, Any], tmp_path: Path
) -> None:
    observation = copy.deepcopy(case["observation"])
    row = observation["rows"][0]
    row["items"][0].update(
        status=["trimmed"], changes={"durationFrames": {"before": 100, "after": 90}}
    )
    clip = dict(row["items"][0], resolveItemId="unreadable")
    del clip["eventId"]
    clip.update(status=["added"], startFrame=None, durationFrames=None, changes={})
    observation["rows"].append({"rowId": None, "items": [clip]})
    for item in (i for r in observation["rows"] for i in r["items"]):
        item["enabled"] = True  # A current read, which can be accepted (#2100).
    observation["differenceCount"] = 2
    case["observation_path"].write_text(json.dumps(observation))
    target = tmp_path / "next.json"
    kwargs = dict(
        baseline_output=case["output"],
        observation=case["observation_path"],
        script=case["script"],
        dependencies=case["dependencies"],
        bridge=_bridge(case),
        inbound=True,
        outbound=True,
        answers={row["rowId"]: "Accept Resolve"},
    )
    result = cli.compare_offline(**kwargs)
    assert result["inboundReview"]["cannotTell"] == ["unreadable"]
    assert [c["rows"] for c in result["inboundReview"]["cards"]] == [[row["rowId"]]]
    assert "outboundReviewInput" not in result
    assert "timing" in result["outboundReviewBlocked"]
    with pytest.raises(ValueError, match="timing Resolve could not read"):
        cli.compare_offline(**kwargs, reconciled_script=target)
    assert not target.exists()


def test_only_a_saved_reconciliation_replaces_previous_defers(
    case: dict[str, Any], tmp_path: Path
) -> None:
    observation = copy.deepcopy(case["observation"])
    row = observation["rows"][0]
    item = row["items"][0]
    item.update(
        status=["trimmed"], changes={"durationFrames": {"before": 100, "after": 90}}
    )
    observation["differenceCount"] = 1
    case["observation_path"].write_text(json.dumps(observation))
    target = tmp_path / "first.json"
    kwargs = dict(
        baseline_output=case["output"],
        observation=case["observation_path"],
        script=case["script"],
        dependencies=case["dependencies"],
        bridge=_bridge(case),
        inbound=True,
    )
    preview = cli.compare_offline(**kwargs, answers={row["rowId"]: "Defer"})
    assert not preview["inboundReview"]["cards"][0]["carriedOver"]
    assert not _run(case)["inboundReview"]["cards"][0]["carriedOver"]
    cli.compare_offline(
        **kwargs, answers={row["rowId"]: "Defer"}, reconciled_script=target
    )
    assert target.read_bytes() == case["script"].read_bytes()

    case["observation_path"].write_text(json.dumps(case["observation"]))
    assert not _run(case)["inboundReview"]["cards"]
    item["changes"]["durationFrames"]["after"] = 80
    case["observation_path"].write_text(json.dumps(observation))
    card = _run(case)["inboundReview"]["cards"][0]
    assert card["badge"] == "Deferred last review"
    assert card["decision"] == "Undecided"

    keep = {row["rowId"]: "Keep current script"}
    with pytest.raises(FileExistsError):
        cli.compare_offline(**kwargs, answers=keep, reconciled_script=target)
    assert _run(case)["inboundReview"]["cards"][0]["carriedOver"]
    cli.compare_offline(
        **kwargs, answers=keep, reconciled_script=tmp_path / "next.json"
    )
    assert not _run(case)["inboundReview"]["cards"][0]["carriedOver"]


@pytest.mark.parametrize("frozen", [None, {"speechOverNarration": "warn"}])
def test_compare_compiles_with_the_finished_builds_sound_defaults(
    case: dict[str, Any],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    frozen: dict[str, Any] | None,
) -> None:
    """Otherwise an unedited cue's default fade would read as a script change."""
    document = json.loads(case["script"].read_bytes())
    document["rowAudioSpans"] = [{"id": "cue"}]
    script = tmp_path / "script-with-sound.json"
    script.write_text(json.dumps(document))
    prepared = json.loads(case["dependencies"].read_bytes())
    prepared["timeline"]["frameRate"] = {"numerator": 24, "denominator": 1}
    # Prep Media freezes today's defaults, whatever the finished build used.
    prepared["rowAudioTreatment"] = DEFAULT_ROW_AUDIO_TREATMENT
    dependencies = tmp_path / "prepared.json"
    dependencies.write_text(json.dumps(prepared))
    original = dependencies.read_bytes()
    monkeypatch.setattr(cli, "finished_row_audio_treatment", lambda _root: frozen)

    class Compiled(Exception):
        pass

    def bridge(_kind: str, _script: Path, used: Path) -> BridgeOutput:
        raise Compiled(json.loads(used.read_bytes()).get("rowAudioTreatment"))

    with pytest.raises(Compiled) as seen:
        cli.compare_offline(
            case["output"],
            case["observation_path"],
            script,
            dependencies,
            bridge=bridge,
        )
    assert seen.value.args == (frozen,)
    assert dependencies.read_bytes() == original
