"""#507: accepted bytes and frozen compiler inputs; no native effects."""

from __future__ import annotations

import copy
import hashlib
import json
from pathlib import Path
from typing import Any

import pytest
from test_issue382_build_agent import (
    JOB,
    PROJECT,
    SNAPSHOT,
    TARGET,
    FakeInputAuthority,
    FakePort,
    FakeTransport,
    complete_dependencies,
    digest,
    manifest,
    service,
)
from vera_timeline_agent import build_submission_inputs
from vera_timeline_agent.build_agent_service import (
    AgentTransportRefusal,
    _same_frozen_authority,
    _validated_selected_pins,
)
from vera_timeline_agent.build_submission_inputs import (
    AcceptedSourceFile,
    FrozenInputRefusal,
    checked_compiler_dependencies,
    frozen_source_file,
)

GOLDEN = (
    Path(__file__).parent
    / "data/authoring_v2/issue_173/compiler/selected-clip-ntsc.input.golden.json"
)


def _pin(
    source_id: str = TARGET, raw: bytes = b"public synthetic clip"
) -> dict[str, str]:
    return {
        "sourceId": source_id,
        "revision": "accepted-v1",
        "sha256": "sha256:" + hashlib.sha256(raw).hexdigest(),
    }


def _accepted(
    tmp_path: Path, transport: FakeTransport, raw: bytes = b"public synthetic clip"
) -> tuple[FakeInputAuthority, Path]:
    directory = tmp_path / "accepted"
    directory.mkdir(mode=0o700)
    path = directory / "clip.mov"
    path.write_bytes(raw)
    pin = _pin(raw=raw)
    transport.data["selectedSources"] = [pin]
    authority = FakeInputAuthority(transport)
    authority.accepted[TARGET] = AcceptedSourceFile(
        PROJECT,
        TARGET,
        pin["revision"],
        pin["sha256"],
        path,
    )
    fixture = json.loads(GOLDEN.read_text())["dependencies"]
    deps = complete_dependencies(transport.data)
    occurrence = copy.deepcopy(fixture["occurrenceResolutions"][0])
    occurrence["mediaReferenceId"] = TARGET
    occurrence["sourceSnapshot"]["contentHash"] = pin["sha256"]
    deps["occurrenceResolutions"] = [occurrence]
    authority.dependencies = deps
    return authority, directory


def test_pin_parser_preserves_exact_version_hash() -> None:
    pin = _pin()
    assert _validated_selected_pins([pin]) == {TARGET: (pin["revision"], pin["sha256"])}
    assert _validated_selected_pins([]) == {}


@pytest.mark.parametrize(
    "fault",
    [
        "missing",
        "extra",
        "duplicate",
        "length",
        "revision_path",
        "revision_space",
        "revision_control",
        "digest",
        "source_id",
        "order",
        "not_list",
        "not_object",
    ],
)
def test_malformed_duplicate_or_noncanonical_source_claim_refused(fault: str) -> None:
    pin = _pin()
    other = _pin(JOB)
    claims: Any = [pin]
    if fault == "missing":
        pin.pop("revision")
    elif fault == "extra":
        pin["localPath"] = "/tmp/escape"
    elif fault == "duplicate":
        claims = [pin, dict(pin)]
    elif fault == "length":
        claims = [pin] * 257
    elif fault == "revision_path":
        pin["revision"] = "../escape"
    elif fault == "revision_space":
        pin["revision"] = " v1 "
    elif fault == "revision_control":
        pin["revision"] = "a\x00b"
    elif fault == "digest":
        pin["sha256"] = "wrong"
    elif fault == "source_id":
        pin["sourceId"] = "../bad"
    elif fault == "order":
        claims = [pin, other]  # bbbb then aaaa, not canonical
    elif fault == "not_list":
        claims = {"selectedSources": []}
    else:
        claims = ["not-a-pin"]
    with pytest.raises(AgentTransportRefusal):
        _validated_selected_pins(claims)


@pytest.mark.parametrize(
    "field",
    [
        "targetId",
        "mode",
        "buildClass",
        "snapshotDigest",
        "settingsRevision",
        "documentRevision",
        "selectedSources",
    ],
)
def test_frozen_authority_detects_substitutions(field: str) -> None:
    before = manifest()
    before["selectedSources"] = [_pin()]
    after = copy.deepcopy(before)
    assert _same_frozen_authority(before, after)
    after[field] = [_pin(JOB)] if field == "selectedSources" else "altered"
    assert not _same_frozen_authority(before, after)


def test_real_issue173_selected_clip_ntsc_schema_and_pins() -> None:
    from vera_timeline_agent.v2_package import _compiler_hash

    golden = json.loads(GOLDEN.read_text())
    assert golden["document"]["schemaVersion"] == "script-document/v2"
    original = copy.deepcopy(golden["dependencies"])
    source_id = original["occurrenceResolutions"][0]["mediaReferenceId"]
    source_hash = original["occurrenceResolutions"][0]["sourceSnapshot"]["contentHash"]
    value = manifest()
    doc = golden["document"]
    doc["liveContentHash"] = _compiler_hash(
        {k: v for k, v in doc.items() if k != "liveContentHash"}
    )
    value["documentJson"] = json.dumps(doc)
    value["documentDigest"] = digest(value["documentJson"])
    value["documentRevision"] = original["document"]["revision"]
    value["projectId"] = golden["document"]["projectId"]
    value["settingsJson"] = json.dumps({"projectId": value["projectId"]})
    value["settingsDigest"] = digest(value["settingsJson"])
    value["jobId"] = original["build"]["buildId"]
    value["selectedSources"] = [
        {"sourceId": source_id, "revision": "v1", "sha256": source_hash}
    ]
    original["document"]["contentHash"] = doc["liveContentHash"]
    original["document"]["settingsHash"] = value["settingsDigest"]
    original["authoringDefaults"]["settingsHash"] = value["settingsDigest"]
    original["preparedMedia"] = []  # only verified P5 may publish preparation
    assert json.loads(
        checked_compiler_dependencies(
            original, value, _validated_selected_pins(value["selectedSources"])
        )
    )["timeline"]["frameRate"] == {"numerator": 24000, "denominator": 1001}

    altered = copy.deepcopy(doc)
    altered["liveContentHash"] = digest("wrong")
    value["documentJson"] = json.dumps(altered)
    value["documentDigest"] = digest(value["documentJson"])
    original["document"]["contentHash"] = altered["liveContentHash"]
    with pytest.raises(FrozenInputRefusal):
        checked_compiler_dependencies(
            original, value, _validated_selected_pins(value["selectedSources"])
        )


@pytest.mark.parametrize(
    ("project_value", "compiler_value", "expected"),
    [(True, None, True), (False, True, None), (None, True, None)],
)
def test_bar_removal_uses_frozen_project_setting(
    project_value: bool | None,
    compiler_value: bool | None,
    expected: bool | None,
) -> None:
    value = manifest()
    settings = json.loads(value["settingsJson"])
    if project_value is not None:
        settings["hideEncodedBars"] = project_value
    value["settingsJson"] = json.dumps(settings)
    value["settingsDigest"] = digest(value["settingsJson"])
    deps = complete_dependencies(value)
    if compiler_value is not None:
        deps["authoringDefaults"]["hideEncodedBars"] = compiler_value

    frozen = json.loads(checked_compiler_dependencies(deps, value, {}))

    assert frozen["authoringDefaults"].get("hideEncodedBars") is expected
    assert deps["authoringDefaults"].get("hideEncodedBars") is compiler_value


@pytest.mark.parametrize("project_value", [-21.5, 0, None])
def test_low_audio_uses_frozen_project_setting(project_value: float | None) -> None:
    value = manifest()
    settings = json.loads(value["settingsJson"])
    settings["schemaVersion"] = "authoring-project-settings/v2"
    if project_value is not None:
        settings["rowAudioLowAttenuationDb"] = project_value
    value["settingsJson"] = json.dumps(settings)
    value["settingsDigest"] = digest(value["settingsJson"])
    deps = complete_dependencies(value)
    deps["rowAudioLowAttenuationDb"] = -8

    frozen = json.loads(checked_compiler_dependencies(deps, value, {}))

    assert frozen.get("rowAudioLowAttenuationDb") == project_value
    assert deps["rowAudioLowAttenuationDb"] == -8


def test_allowing_jump_cuts_changes_nothing_a_build_uses() -> None:
    # #1983: the setting decides only what VERA flags and suggests.
    frozen = []
    for allowed in (None, False, True):
        value = manifest()
        settings = json.loads(value["settingsJson"])
        settings["schemaVersion"] = "authoring-project-settings/v2"
        if allowed is not None:
            settings["allowJumpCuts"] = allowed
        value["settingsJson"] = json.dumps(settings)
        value["settingsDigest"] = digest(value["settingsJson"])
        built = checked_compiler_dependencies(complete_dependencies(value), value, {})
        assert b"allowJumpCuts" not in built
        frozen.append(built.replace(value["settingsDigest"].encode(), b"settings"))
    assert frozen[0] == frozen[1] == frozen[2]


_DEFAULT_FORMAT = {
    "frameRate": "23.976",
    "resolution": "1920x1080",
    "audioSampleRateHz": 48000,
}


def _with_format(value: dict[str, Any], fmt: Any) -> None:
    settings = json.loads(value["settingsJson"])
    settings["videoFormat"] = fmt
    value["settingsJson"] = json.dumps(settings)
    value["settingsDigest"] = digest(value["settingsJson"])


@pytest.mark.parametrize("explicit", [False, True])
def test_matching_frozen_format_preserves_timing_and_hashes(explicit: bool) -> None:
    value = manifest()
    if explicit:
        _with_format(value, _DEFAULT_FORMAT)
    deps = complete_dependencies(value)
    deps["timeline"].update(startFrame=86400, durationFrames=137)
    before = copy.deepcopy(deps)
    manifest_before = copy.deepcopy(value)

    defaults = json.loads(
        (Path(__file__).parent / "data/project-settings-defaults.json").read_text()
    )
    expected = copy.deepcopy(before)
    expected["authoringDefaults"].update(
        imageBackground=defaults["imageBackground"],
        presenterFraming=defaults["framingProfile"],
    )
    # The only permitted projection changes are the frozen background and
    # framing defaults. Timing, identity, hashes and original inputs stay exact.
    assert json.loads(checked_compiler_dependencies(deps, value, {})) == expected
    assert deps == before
    assert value == manifest_before


@pytest.mark.parametrize(
    ("field", "wrong"),
    [
        ("frameRate", {"numerator": 25, "denominator": 1}),
        ("frameRate", {"numerator": 48000, "denominator": 2002}),
        ("width", 3840),
        ("height", 2160),
        ("audioSampleRate", 44100),
    ],
)
def test_frozen_format_mismatch(field: str, wrong: Any) -> None:
    value = manifest()
    deps = complete_dependencies(value)
    deps["timeline"][field] = wrong
    with pytest.raises(
        FrozenInputRefusal, match="compiler metadata differs from frozen video format"
    ):
        checked_compiler_dependencies(deps, value, {})


@pytest.mark.parametrize(
    "fmt",
    [
        None,
        {},
        "23.976",
        {**_DEFAULT_FORMAT, "frameRate": "24"},
        {**_DEFAULT_FORMAT, "audioSampleRateHz": 48000.0},
        {**_DEFAULT_FORMAT, "extra": True},
    ],
)
def test_explicit_invalid_format_never_defaults(fmt: Any) -> None:
    value = manifest()
    _with_format(value, fmt)
    with pytest.raises(FrozenInputRefusal, match="invalid frozen video format"):
        checked_compiler_dependencies(complete_dependencies(value), value, {})


def test_matching_unqualified_format_refused() -> None:
    value = manifest()
    _with_format(value, {**_DEFAULT_FORMAT, "frameRate": "25"})
    deps = complete_dependencies(value)
    deps["timeline"]["frameRate"] = {"numerator": 25, "denominator": 1}
    with pytest.raises(
        FrozenInputRefusal, match="video format is not qualified for native builds"
    ):
        checked_compiler_dependencies(deps, value, {})


@pytest.mark.parametrize("removed", [False, True])
def test_withdrawn_format_refused_on_next_stage(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, removed: bool
) -> None:
    records = json.loads(build_submission_inputs._QUALIFICATION_RECORD.read_text())
    path = tmp_path / "qualification.json"
    path.write_text(json.dumps(records))
    monkeypatch.setattr(build_submission_inputs, "_QUALIFICATION_RECORD", path)
    transport, port = FakeTransport(), FakePort()
    agent = service(tmp_path, transport, port)
    assert agent.run_one(JOB) == "queued"
    assert port.calls == 1

    records[0]["status"] = "failed"
    path.write_text(json.dumps([] if removed else records))
    value = transport.data
    with pytest.raises(
        FrozenInputRefusal, match="video format is not qualified for native builds"
    ):
        checked_compiler_dependencies(complete_dependencies(value), value, {})
    with pytest.raises(
        AgentTransportRefusal, match="trusted frozen build inputs unavailable"
    ):
        agent.run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT)
    assert port.calls == 1


@pytest.mark.parametrize(
    "fault",
    [
        "missing",
        "json",
        "not_list",
        "duplicate",
        "status",
        "format",
        "evidence_missing",
        "evidence_absolute",
        "evidence_parent",
        "version",
        "date",
        "malformed_failed_row",
    ],
)
def test_invalid_qualification_record_fails_closed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fault: str
) -> None:
    records = json.loads(build_submission_inputs._QUALIFICATION_RECORD.read_text())
    row = records[0]
    path = tmp_path / "qualification.json"
    if fault == "json":
        path.write_text("[")
    elif fault != "missing":
        if fault == "not_list":
            records = row
        elif fault == "duplicate":
            records.append({**row, "status": "failed"})
        elif fault == "status":
            row["status"] = "unknown"
        elif fault == "format":
            row["format"]["frameRate"] = "24"
        elif fault == "evidence_missing":
            # Synthetic invalid evidence, not a runtime documentation dependency.
            row["evidence"] = "tests/not-existing-qualification-evidence.md"
            assert not (Path(__file__).resolve().parents[1] / row["evidence"]).exists()
        elif fault == "evidence_absolute":
            row["evidence"] = str(tmp_path / "qualification.json")
        elif fault == "evidence_parent":
            row["evidence"] = "tests/../README.md"
            # The file exists: the parent component itself must cause refusal.
            assert (Path(__file__).resolve().parents[1] / row["evidence"]).is_file()
        elif fault == "version":
            row["resolveVersion"] = " "
        elif fault == "date":
            row["recordedAt"] = "2026-02-30"
        elif fault == "malformed_failed_row":
            records.append(
                {
                    **row,
                    "format": {**_DEFAULT_FORMAT, "frameRate": "25"},
                    "status": "failed",
                    "evidence": "",
                }
            )
        path.write_text(json.dumps(records))
    monkeypatch.setattr(build_submission_inputs, "_QUALIFICATION_RECORD", path)
    value = manifest()
    with pytest.raises(
        FrozenInputRefusal, match="video format qualification record unavailable"
    ):
        checked_compiler_dependencies(complete_dependencies(value), value, {})


@pytest.mark.parametrize(
    "fault", ["missing", "schema", "document", "settings", "source", "prepared"]
)
def test_missing_or_contradictory_compiler_data_fails(fault: str) -> None:
    value = manifest()
    deps = complete_dependencies(value)
    if fault == "missing":
        del deps["timeline"]
    elif fault == "schema":
        deps["schemaVersion"] = "compiler-dependencies/v1"
    elif fault == "document":
        deps["document"]["contentHash"] = digest("wrong")
    elif fault == "settings":
        deps["authoringDefaults"]["settingsHash"] = digest("wrong")
    elif fault == "source":
        deps["occurrenceResolutions"] = json.loads(GOLDEN.read_text())["dependencies"][
            "occurrenceResolutions"
        ]
    else:
        deps["preparedMedia"] = json.loads(GOLDEN.read_text())["dependencies"][
            "preparedMedia"
        ]
    with pytest.raises(FrozenInputRefusal):
        checked_compiler_dependencies(deps, value, {})
    with pytest.raises(FrozenInputRefusal):
        checked_compiler_dependencies(None, value, {})


def test_accepted_source_is_copied_and_pinned_in_local_snapshot(tmp_path: Path) -> None:
    transport, port = FakeTransport(), FakePort()
    authority, directory = _accepted(tmp_path, transport)
    agent = service(
        tmp_path,
        transport,
        port,
        input_authority=authority,
        accepted_source_roots=(directory,),
    )
    assert agent.run_one(JOB) == "queued"
    assert port.calls == 1
    source = agent.root / "inputs" / JOB / f"source-{TARGET}.bin"
    assert source.read_bytes() == b"public synthetic clip"
    snapshot = next((agent.root / "snapshots").glob("*.json"))
    frozen = json.loads(snapshot.read_text())
    assert f"source:{TARGET}" in frozen["inputs"]
    assert "submission" in frozen["inputs"]
    submission = json.loads((source.parent / "submission.json").read_text())
    assert submission["selectedSources"] == transport.data["selectedSources"]
    assert submission["targetId"] == TARGET
    assert submission["snapshotDigest"] == SNAPSHOT
    assert (
        json.loads((source.parent / "dependencies.json").read_text())["schemaVersion"]
        == "compiler-dependencies/v2"
    )


@pytest.mark.parametrize("suffix", [".png", ".jpg", ".JPEG"])
def test_accepted_image_keeps_suffix_in_frozen_snapshot(
    tmp_path: Path, suffix: str
) -> None:
    transport, port = FakeTransport(), FakePort()
    authority, directory = _accepted(tmp_path, transport)
    record = authority.accepted[TARGET]
    image = record.path.with_suffix(suffix)
    record.path.rename(image)
    authority.accepted[TARGET] = AcceptedSourceFile(
        record.project_id, record.source_id, record.revision, record.sha256, image
    )
    agent = service(
        tmp_path,
        transport,
        port,
        input_authority=authority,
        accepted_source_roots=(directory,),
    )
    assert agent.run_one(JOB) == "queued"
    assert (
        agent.root / "inputs" / JOB / f"source-{TARGET}{suffix.lower()}"
    ).read_bytes() == image.read_bytes()


def test_existing_frozen_bin_path_is_preserved_for_png(tmp_path: Path) -> None:
    transport = FakeTransport()
    authority, directory = _accepted(tmp_path, transport)
    record = authority.accepted[TARGET]
    image = record.path.with_suffix(".png")
    record.path.rename(image)
    authority.accepted[TARGET] = AcceptedSourceFile(
        record.project_id, record.source_id, record.revision, record.sha256, image
    )
    destination = tmp_path / "existing.bin"
    destination.write_bytes(image.read_bytes())
    destination.chmod(0o600)
    assert (
        frozen_source_file(
            authority,
            PROJECT,
            TARGET,
            record.revision,
            record.sha256,
            (directory,),
            destination,
            preserve_image_suffix=True,
        )
        == destination
    )
    assert not destination.with_suffix(".png").exists()


def test_revoked_or_altered_source_fails_before_next_effect(tmp_path: Path) -> None:
    transport, port = FakeTransport(), FakePort()
    authority, directory = _accepted(tmp_path, transport)
    agent = service(
        tmp_path,
        transport,
        port,
        input_authority=authority,
        accepted_source_roots=(directory,),
    )
    assert agent.run_one(JOB) == "queued"
    assert port.calls == 1
    (directory / "clip.mov").write_bytes(b"altered synthetic clip")
    with pytest.raises(AgentTransportRefusal):
        agent.run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT)
    assert port.calls == 1
    (directory / "clip.mov").write_bytes(b"public synthetic clip")
    authority.accepted.clear()
    with pytest.raises(AgentTransportRefusal):
        agent.run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT)
    assert port.calls == 1


def test_changed_compiler_metadata_stops_next_stage(tmp_path: Path) -> None:
    transport, port = FakeTransport(), FakePort()
    authority = FakeInputAuthority(transport, complete_dependencies(transport.data))
    agent = service(tmp_path, transport, port, input_authority=authority)
    assert agent.run_one(JOB) == "queued"
    assert port.calls == 1
    assert authority.dependencies is not None
    authority.dependencies["timeline"]["durationFrames"] += 1
    with pytest.raises(AgentTransportRefusal):
        agent.run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT)
    assert port.calls == 1


@pytest.mark.parametrize("field", ["targetId", "mode", "buildClass", "selectedSources"])
def test_manifest_drift_after_claim_prevents_first_effect(
    tmp_path: Path, field: str
) -> None:
    class DriftTransport(FakeTransport):
        def frozen(self, job_id: str, epoch: int) -> dict[str, Any]:
            result = super().frozen(job_id, epoch)
            if self.reads == 2:
                result[field] = (
                    []
                    if field == "selectedSources"
                    else (
                        "release"
                        if field == "buildClass"
                        else "studio"
                        if field == "mode"
                        else JOB
                    )
                )
                if field == "selectedSources":
                    result[field] = [_pin()]
            return result

    transport, port = DriftTransport(), FakePort()
    with pytest.raises(AgentTransportRefusal, match="frozen authority changed"):
        service(tmp_path, transport, port).run_one(JOB)
    assert port.calls == 0


@pytest.mark.parametrize(
    "fault",
    [
        "unaccepted",
        "revision",
        "outside",
        "symlink",
        "root_permissions",
        "copy_changed",
        "path_traversal",
    ],
)
def test_bad_accepted_source_boundaries_refuse_without_stage(
    tmp_path: Path, fault: str
) -> None:
    transport, port = FakeTransport(), FakePort()
    authority, directory = _accepted(tmp_path, transport)
    if fault == "unaccepted":
        authority.accepted.clear()
    elif fault == "revision":
        current = authority.accepted[TARGET]
        authority.accepted[TARGET] = AcceptedSourceFile(
            PROJECT, TARGET, "other", current.sha256, current.path
        )
    elif fault == "outside":
        current = authority.accepted[TARGET]
        outside = tmp_path / "outside.mov"
        outside.write_bytes(current.path.read_bytes())
        authority.accepted[TARGET] = AcceptedSourceFile(
            PROJECT, TARGET, current.revision, current.sha256, outside
        )
    elif fault == "symlink":
        path = directory / "link.mov"
        path.symlink_to(directory / "clip.mov")
        current = authority.accepted[TARGET]
        authority.accepted[TARGET] = AcceptedSourceFile(
            PROJECT, TARGET, current.revision, current.sha256, path
        )
    elif fault == "root_permissions":
        directory.chmod(0o755)
    elif fault == "copy_changed":
        folder = tmp_path / "private" / "inputs" / JOB
        folder.mkdir(parents=True, mode=0o700)
        (folder / f"source-{TARGET}.bin").write_bytes(b"old wrong bytes")
    elif fault == "path_traversal":
        current = authority.accepted[TARGET]
        outside = directory.parent / "outside.mov"
        outside.write_bytes(current.path.read_bytes())
        authority.accepted[TARGET] = AcceptedSourceFile(
            PROJECT,
            TARGET,
            current.revision,
            current.sha256,
            directory / ".." / outside.name,
        )
    with pytest.raises(AgentTransportRefusal):
        service(
            tmp_path,
            transport,
            port,
            input_authority=authority,
            accepted_source_roots=(directory,),
        ).run_one(JOB)
    assert port.calls == 0


def test_direct_byte_resolver_rejects_wrong_digest(tmp_path: Path) -> None:
    transport = FakeTransport()
    authority, root = _accepted(tmp_path, transport)
    with pytest.raises(FrozenInputRefusal):
        frozen_source_file(
            authority,
            PROJECT,
            TARGET,
            "accepted-v1",
            digest("wrong"),
            (root,),
            tmp_path / "published.bin",
        )
    assert not (tmp_path / "published.bin").exists()
