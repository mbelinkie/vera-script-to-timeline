from __future__ import annotations

import hashlib
import json
import re
import uuid
from collections.abc import Callable, Mapping
from contextlib import nullcontext
from copy import deepcopy
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from fractions import Fraction
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from issue177_package_fixture import _refresh_document_closure, make_package_case
from PIL import Image
from test_prep_media_research import _generated_audio_cut, _snapshot
from test_quote_box_package import _compile_case
from test_studio_graphics_adapter import Item as LowerThirdItem
from test_v2_package import _music_package_case, _overlapping_music_case
from vera_timeline_agent import (
    build_timeline_cli,
    build_timeline_once,
    graphic_background_native,
    lower_third_native,
    native_image_motion,
    prep_media_inputs,
    quote_box_inputs,
    workflow_v2,
)
from vera_timeline_agent.build_jobs import NeedsAction
from vera_timeline_agent.local_media_import import FFmpegDecoder, import_local_media
from vera_timeline_agent.local_media_import_model import LocalImportApproval
from vera_timeline_agent.media_preparation import MediaTools, _prepare_media
from vera_timeline_agent.narration.models import canonical_json_bytes
from vera_timeline_agent.prep_media import prepare_project
from vera_timeline_agent.research_cut_binding import bind_research_cut
from vera_timeline_agent.studio_graphics import StudioBadgeImports
from vera_timeline_agent.studio_spike import (
    StudioSpikeError,
    _still_source_frame_duration,
)
from vera_timeline_agent.transition_delivery_v2 import (
    QUALIFIED_EDGE_WIPE,
    QUALIFIED_EFFECT,
    QUALIFIED_SWISH,
    TransitionRefusal,
    apply_guarded_transition,
    verify_edge_wipe_otio,
)
from vera_timeline_agent.v2_package import (
    _build_otio,
    _compiler_hash,
    build_v2_package,
    verify_v2_package,
)
from vera_timeline_agent.workflow_package import SOURCE_PINS, sha256
from vera_timeline_agent.workflow_v2_cli import attest_package_v2


def _issue88_live_boundary(
    *, changed: str = "", offset: int = 24
) -> tuple[dict[str, Any], Any, list[dict[str, Any]], dict[str, Any]]:
    """Small mutable live adapter; adding a transition never changes audio/markers."""
    plan: dict[str, Any] = {
        "id": "transition-88",
        "effectIdentity": QUALIFIED_EFFECT,
        "outgoingEventId": "out-88",
        "incomingEventId": "in-88",
        "boundaryFrame": 96,
        "startFrame": 84,
        "endFrame": 108,
        "requestedDurationFrames": 24,
        "disposition": "apply",
        "alignment": "center",
    }
    writes: list[dict[str, Any]] = []
    state: dict[str, Any] = {
        "transition": None,
        "audio": [(0, 192)],
        "markers": {5: "original"},
    }

    class Item:
        def __init__(self, side: str) -> None:
            self.side = side

        def GetEnd(self, _record: bool = False) -> int:
            return (
                95
                if changed == "gap" and self.side == "out"
                else 96
                if self.side == "out"
                else 192
            )

        def GetStart(self, _record: bool = False) -> int:
            return 0 if self.side == "out" else 97 if changed == "gap" else 96

        def GetRightOffset(self) -> int:
            return offset

        def GetLeftOffset(self) -> int:
            return offset

        def GetDuration(self, _record: bool = False) -> int:
            return 96

        def AddTransition(self, request: dict[str, Any]) -> bool:
            writes.append(request)
            if changed == "missing":
                return True
            state["transition"] = SimpleNamespace(
                GetType=lambda: "transition",
                GetName=lambda: "Cross Dissolve",
                GetFusionCompCount=lambda: 0,
                GetStart=lambda: 84,
                GetEnd=lambda: 108 if changed != "short-readback" else 85,
                GetDuration=lambda: 24 if changed != "short-readback" else 1,
                GetUniqueId=lambda: "native-transition-uid",
            )
            return True

    out, incoming = Item("out"), Item("in")

    def locate(_plan: dict[str, Any]) -> dict[str, Any]:
        return {
            "outgoing": out,
            "incoming": incoming,
            "outgoingId": "changed-uid" if changed == "uid" else "out-88",
            "incomingId": "in-88",
            "transition": state["transition"],
        }

    return plan, locate, writes, state


@pytest.mark.parametrize("changed,offset", [("gap", 24), ("uid", 24), ("", 2)])
def test_issue88_native_prewrite_guards_never_mutate_unsafe_boundary(
    changed: str, offset: int
) -> None:
    plan, locate, writes, state = _issue88_live_boundary(changed=changed, offset=offset)
    with pytest.raises(TransitionRefusal):
        apply_guarded_transition(plan, locate)
    assert writes == []
    assert state["audio"] == [(0, 192)] and state["markers"] == {5: "original"}


@pytest.mark.parametrize("changed", ["", "missing", "short-readback"])
def test_issue88_single_native_add_and_immediate_exact_readback(changed: str) -> None:
    plan, locate, writes, state = _issue88_live_boundary(changed=changed)
    if changed:
        with pytest.raises(TransitionRefusal, match=r"exact geometry|uncertain"):
            apply_guarded_transition(plan, locate)
    else:
        assert apply_guarded_transition(plan, locate) == "native-transition-uid"
    assert len(writes) == 1
    assert writes[0] == {
        "type": "Cross Dissolve",
        "category": "simple",
        "position": "end",
        "alignment": "center",
        "duration": 24,
    }
    assert state["audio"] == [(0, 192)] and state["markers"] == {5: "original"}


def test_issue88_reopened_readback_checks_uid_span_and_preserves_clip_inventory() -> (
    None
):
    plan, _locate, _writes, state = _issue88_live_boundary()
    plan["trackId"] = "video-root"
    plan["outgoingEventId"] = "out-88"
    plan["incomingEventId"] = "in-88"

    class Clip:
        def __init__(self, ident: str, start: int, media: str) -> None:
            self.ident, self.start, self.media = ident, start, media

        def GetType(self) -> str:
            return "video"

        def GetStart(self, _record: bool = False) -> int:
            return self.start

        def GetEnd(self, _record: bool = False) -> int:
            return self.start + 96

        def GetDuration(self, _record: bool = False) -> int:
            return 96

        def GetMarkerCustomData(self, _frame: int) -> str:
            return self.ident

        def GetMediaPoolItem(self) -> Any:
            return SimpleNamespace(GetMediaId=lambda: self.media)

    out, incoming = Clip("out-stamp", 0, "out-media"), Clip("in-stamp", 96, "in-media")
    transition = SimpleNamespace(
        GetType=lambda: "transition",
        GetName=lambda: "Cross Dissolve",
        GetFusionCompCount=lambda: 0,
        GetStart=lambda: 84,
        GetEnd=lambda: 108,
        GetDuration=lambda: 24,
        GetUniqueId=lambda: "stable-uid",
    )
    items = [out, incoming, transition]
    adapter = workflow_v2.PublicResolveAdapter.__new__(workflow_v2.PublicResolveAdapter)
    # This unit fake bypasses the SDK constructor; no live target exists.
    setattr(adapter, "assert_current_target", lambda: None)  # noqa: B010
    adapter._v2_tracks = ({"id": "video-root", "kind": "video", "index": 1},)
    adapter._v2_transition_plans = (plan,)
    adapter._v2_transition_uids = {plan["id"]: "stable-uid"}
    adapter.expected_events = {
        "out-88": {
            "id": "out-88",
            "trackId": "video-root",
            "sourceId": "source-out",
            "recordRange": {"startFrame": 0, "durationFrames": 96},
        },
        "in-88": {
            "id": "in-88",
            "trackId": "video-root",
            "sourceId": "source-in",
            "recordRange": {"startFrame": 96, "durationFrames": 96},
        },
    }
    adapter.expected_stamps = {"out-88": "out-stamp", "in-88": "in-stamp"}
    adapter.media_id_by_source = {"source-out": "out-media", "source-in": "in-media"}
    adapter.timeline = SimpleNamespace(GetItemListInTrack=lambda *_args: items)
    discrepancies: list[str] = []
    adapter._verify_v2_transitions(discrepancies)
    assert discrepancies == []
    # A plausible span alone is not enough: the SDK must also report the
    # requested actual duration, and the reopened transition UID must match.
    items[-1] = SimpleNamespace(
        GetType=lambda: "transition",
        GetName=lambda: "Cross Dissolve",
        GetFusionCompCount=lambda: 0,
        GetStart=lambda: 84,
        GetEnd=lambda: 108,
        GetDuration=lambda: 2,
        GetUniqueId=lambda: "stable-uid",
    )
    adapter._verify_v2_transitions(discrepancies)
    assert "transition-geometry" in discrepancies
    discrepancies.clear()
    items[-1] = transition
    adapter._v2_transition_uids[plan["id"]] = "different-uid"
    adapter._verify_v2_transitions(discrepancies)
    assert "transition-uid" in discrepancies
    discrepancies.clear()
    adapter._v2_transition_uids[plan["id"]] = "stable-uid"
    items[-1] = SimpleNamespace(
        **{
            "GetType": lambda: "transition",
            "GetName": lambda: "Cross Dissolve",
            "GetFusionCompCount": lambda: 0,
            "GetStart": lambda: 84,
            "GetEnd": lambda: 86,
            "GetDuration": lambda: 2,
            "GetUniqueId": lambda: "stable-uid",
        }
    )
    adapter._verify_v2_transitions(discrepancies)
    assert "transition-geometry" in discrepancies
    assert [item.GetMarkerCustomData(0) for item in (out, incoming)] == [
        "out-stamp",
        "in-stamp",
    ]
    assert state["audio"] == [(0, 192)] and state["markers"] == {5: "original"}


def _write(path: Path, value: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(value, sort_keys=True, separators=(",", ":")), encoding="utf-8"
    )


def _hash(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _make_package(
    tmp_path: Path,
    *,
    fractional: bool = False,
    frame_rate: tuple[int, int] | None = None,
    view_frame_rate: tuple[int, int] | None = None,
    return_frame: int | None = None,
    source_audio: bool = False,
    source_audio_gain: int | float = -18,
    source_audio_policy: str | None = None,
    source_audio_range_duration: int | None = None,
    source_audio_record_start: int = 0,
    source_audio_record_duration: int = 10,
    picture_treatment: dict[str, Any] | None = None,
    marker_track_kind: str = "video",
    marker_track_index: int = 2,
    visual_event_count: int = 1,
) -> tuple[Path, str, dict[str, Any]]:
    root = tmp_path / "package"
    build_id, manifest_id, report_id, document_id = (
        str(uuid.uuid4()) for _ in range(4)
    )
    event_id, marker_id, source_id = (str(uuid.uuid4()) for _ in range(3))
    build = root / "Builds" / build_id
    source_bytes = b"synthetic media bytes"
    source_path = root / "Media" / "Resolved" / f"{source_id}.mov"
    source_path.parent.mkdir(parents=True, exist_ok=True)
    source_path.write_bytes(source_bytes)
    source_hash = "sha256:" + hashlib.sha256(source_bytes).hexdigest()
    audio_source_id = str(uuid.uuid4())
    audio_path = root / "Media" / "Narration" / f"{audio_source_id}.wav"
    if source_audio:
        audio_path.parent.mkdir(parents=True, exist_ok=True)
        audio_path.write_bytes(b"synthetic audio sidecar")
        audio_hash = "sha256:" + hashlib.sha256(audio_path.read_bytes()).hexdigest()

    numerator, denominator = frame_rate or ((24000, 1001) if fractional else (25, 1))
    rate = {"numerator": numerator, "denominator": denominator}
    timeline = {
        "frameRate": rate,
        "width": 1920,
        "height": 1080,
        "audioSampleRate": 48000,
        "startFrame": 0,
        "durationFrames": 10 * visual_event_count,
    }
    tracks = [
        {"id": "video-root", "kind": "video", "index": 1, "name": "Root"},
        {
            "id": "markers",
            "kind": marker_track_kind,
            "index": marker_track_index,
            "name": "Markers",
        },
    ]
    if source_audio:
        tracks.append(
            {"id": "source-audio", "kind": "audio", "index": 1, "name": "Source Audio"}
        )
    composition = {
        "topology": "primary_root_child_overlay",
        "primaryRootTrackId": "video-root",
        "childTrackIds": [],
        "overlayTrackIds": [],
        "rootContinuous": True,
        "returns": (
            []
            if return_frame is None
            else [
                {
                    "returnSlotId": str(uuid.uuid4()),
                    "rootEventId": event_id,
                    "recordFrame": return_frame,
                    "emitsNewSourceEvent": False,
                }
            ]
        ),
    }
    visual = {
        "eventId": event_id,
        "kind": "primary_visual",
        "trackId": "video-root",
        "trackRole": "primary_root",
        "recordRange": {"startFrame": 0, "endFrame": 10},
        "sourceRange": {"startFrame": 0, "endFrame": 10},
        "sourceTimeMapping": None,
        "preparationBindingHash": None,
        "audio": None,
        "provenance": {"sourceId": source_id, "deliveredSourceHash": source_hash},
    }
    if picture_treatment is not None:
        visual["pictureTreatment"] = picture_treatment
    marker = {
        "eventId": marker_id,
        "kind": "script_marker",
        "trackId": "markers",
        "trackRole": "marker",
        "recordRange": {"startFrame": 5, "endFrame": 6},
        "sourceRange": None,
        "sourceTimeMapping": None,
        "preparationBindingHash": None,
        "audio": None,
        "marker": {
            "supportingItemId": str(uuid.uuid4()),
            "text": "PRIVATE marker text",
        },
        "provenance": {"sourceId": None, "documentId": document_id},
    }
    events: list[dict[str, Any]] = [visual, marker]
    view_source_kind = (
        "still"
        if picture_treatment and picture_treatment.get("kind") == "still_frame"
        else "video"
    )
    view_sources: list[dict[str, Any]] = [
        {
            "id": source_id,
            "kind": view_source_kind,
            "path": f"Media/Resolved/{source_id}.mov",
            "contentHash": source_hash,
        }
    ]
    view_events: list[dict[str, Any]] = [
        {
            "id": event_id,
            "kind": "primary_visual",
            "sourceId": source_id,
            "trackId": "video-root",
            "trackKind": "video",
            "recordRange": {"startFrame": 0, "durationFrames": 10},
            "sourceRange": {"startFrame": 0, "durationFrames": 10},
            "v2Event": visual,
            "gainDb": None,
            "pictureTreatment": visual.get("pictureTreatment"),
        }
    ]
    if source_audio:
        audio_event = {
            "eventId": audio_source_id,
            "kind": "source_audio",
            "trackId": "source-audio",
            "trackRole": "source_audio",
            "recordRange": {
                "startFrame": source_audio_record_start,
                "endFrame": source_audio_record_start + source_audio_record_duration,
            },
            "sourceRange": None,
            "sourceTimeMapping": None,
            "preparationBindingHash": "sha256:" + "1" * 64,
            "audio": {
                "audioPolicy": source_audio_policy
                or ("quiet" if source_audio_gain == -18 else "full"),
                "levelPolicyVersion": "source-audio-level/v1",
                "gainDb": source_audio_gain,
                "streamIndex": 0,
                "audioHash": audio_hash,
                "sampleRange": {"startFrame": 0, "endFrame": 4800},
            },
            "provenance": {"sourceId": source_id, "deliveredSourceHash": source_hash},
        }
        events.insert(1, audio_event)
        view_sources.append(
            {
                "id": audio_source_id,
                "kind": "audio",
                "path": f"Media/Narration/{audio_source_id}.wav",
                "contentHash": audio_hash,
            }
        )
        view_events.append(
            {
                "id": audio_source_id,
                "kind": "source_audio",
                "sourceId": audio_source_id,
                "trackId": "source-audio",
                "trackKind": "audio",
                "recordRange": {
                    "startFrame": source_audio_record_start,
                    "durationFrames": source_audio_record_duration,
                },
                "sourceRange": {
                    "startFrame": 0,
                    "durationFrames": source_audio_range_duration
                    or source_audio_record_duration,
                },
                "v2Event": audio_event,
                "gainDb": source_audio_gain,
                "pictureTreatment": None,
            }
        )
    for index in range(1, visual_event_count):
        next_visual = deepcopy(visual)
        next_visual["eventId"] = str(uuid.uuid4())
        next_visual["recordRange"] = {
            "startFrame": index * 10,
            "endFrame": (index + 1) * 10,
        }
        events.insert(-1, next_visual)
        next_view_event = deepcopy(view_events[0])
        next_view_event["id"] = next_visual["eventId"]
        next_view_event["recordRange"]["startFrame"] = index * 10
        next_view_event["v2Event"] = next_visual
        view_events.append(next_view_event)
    manifest = {
        "schemaVersion": "timeline-manifest/v2",
        "id": manifest_id,
        "buildId": build_id,
        "document": {"documentId": document_id},
        "timeline": timeline,
        "tracks": tracks,
        "sources": [{"id": source_id, "deliveredHash": source_hash}],
        "events": events,
        "composition": composition,
        "preparationBindings": [],
    }
    view_timeline = dict(timeline)
    if view_frame_rate is not None:
        view_timeline["frameRate"] = {
            "numerator": view_frame_rate[0],
            "denominator": view_frame_rate[1],
        }
    view: dict[str, Any] = {
        "schemaVersion": "resolve-native-view/v2",
        "timeline": view_timeline,
        "tracks": tracks,
        "sources": view_sources,
        "events": view_events,
        "markers": [
            {
                "id": marker_id,
                "frame": 5,
                "color": "YELLOW",
                "name": "Script note",
                "note": "PRIVATE marker text",
                "provenance": marker,
            }
        ],
        "composition": composition,
    }
    report = {
        "schemaVersion": "build-report/v2",
        "id": report_id,
        "buildId": build_id,
        "status": "ready",
        "document": {"documentId": document_id},
    }
    document = {"schemaVersion": "script-document/v2", "id": document_id}
    dependencies = {
        "schemaVersion": "compiler-dependencies/v2",
        "build": {
            "buildId": build_id,
            "manifestId": manifest_id,
            "reportId": report_id,
        },
    }
    _write(build / "timeline-manifest.json", manifest)
    _write(build / "build-report.json", report)
    _write(build / "script-document.json", document)
    _write(build / "compiler-dependencies.json", dependencies)
    _write(build / "delivery-view.json", view)
    (build / "timeline.otio").write_bytes(b"hash-bound OTIO placeholder; never parsed")
    receipt_path = build / "package-verification.json"
    package_files = sorted(path for path in root.rglob("*") if path.is_file())
    file_hashes = {
        path.relative_to(root).as_posix(): "sha256:" + _hash(path)
        for path in package_files
    }
    _write(
        receipt_path,
        {
            "schemaVersion": "v2-package-verification/v1",
            "status": "ready_to_import",
            "buildId": build_id,
            "manifestId": manifest_id,
            "reportId": report_id,
            "documentId": document_id,
            "eventCount": len(view_events),
            "manifestEventCount": len(events),
            "markerCount": len(view["markers"]),
            "mediaCount": len(view_sources),
            "fileHashes": file_hashes,
            "sourceHashes": {
                source["id"]: source["contentHash"] for source in view_sources
            },
            "preparations": {},
        },
    )
    files = {name: _hash(build / name) for name in workflow_v2.BUILD_FILE_NAMES}
    package_files = sorted(path for path in root.rglob("*") if path.is_file())
    inventory = [
        {
            "path": path.relative_to(root).as_posix(),
            "sha256": _hash(path),
            "sizeBytes": path.stat().st_size,
        }
        for path in package_files
    ]
    project_name = f"VERA Delivery {build_id} 012345abcdef"
    attestation_value = {
        "schemaVersion": "vera-injected-delivery-attestation/v2",
        "status": "ready_to_import",
        "sourcePins": SOURCE_PINS,
        "packageDir": str(root),
        "buildId": build_id,
        "projectName": project_name,
        "timelineName": project_name,
        "verifiedAt": datetime.now(UTC).isoformat(),
        "verifier": {
            "implementation": "CPython",
            "pythonVersion": "3.12.14",
            "sourceHashes": {"python/vera_timeline_agent/workflow_v2.py": "f" * 64},
        },
        "verification": {
            "eventCount": len(view_events),
            "markerCount": len(view["markers"]),
            "mediaCount": len(view_sources),
        },
        "packageFiles": inventory,
        "files": files,
    }
    attestation_path = tmp_path / "attestation.json"
    _write(attestation_path, attestation_value)
    return attestation_path, _hash(attestation_path), attestation_value


@dataclass(frozen=True)
class _Connected:
    edition: str = "studio"
    scripting_available: bool = True
    suffix: str = ""
    version: str = "21.1.1"
    build: str = "10"


class _FakeAdapter:
    def __init__(
        self,
        *,
        fail_on: str | None = None,
        mutate: Any = None,
        verification_discrepancies: tuple[str, ...] = (),
    ) -> None:
        self.calls: list[str] = []
        self.fail_on = fail_on
        self.mutate = mutate
        self.mutations = 0
        self.verification_discrepancies = verification_discrepancies

    def _call(self, name: str) -> None:
        self.calls.append(name)
        if self.mutate == name:
            self.mutations += 1
        if self.fail_on == name:
            raise RuntimeError(name)

    def connected_facts(self) -> Any:
        self._call("connected_facts")
        return _Connected()

    def probe(self, settings: Any) -> tuple[str, ...]:
        self.settings = dict(settings)
        self._call("probe")
        return ()

    def check_project_name_available(self, _name: str) -> None:
        self._call("collision")

    def assert_current_target(self) -> None:
        self._call("target")

    def create_project(self, _name: str) -> None:
        self._call("create_project")
        self.assert_current_target()

    def configure_project(self, _settings: Any) -> None:
        self._call("configure_project")

    def create_bin(self, _name: str) -> None:
        self._call("create_bin")

    def import_media(self, _sources: Any) -> None:
        self._call("import_media")

    def create_timeline(self, _name: str) -> None:
        self._call("create_timeline")

    def configure_tracks(self, _tracks: Any) -> None:
        self._call("configure_tracks")

    def place_event(self, _event: Any) -> None:
        self._call("place_event")

    def import_verified_otio(self, _path: Path, _view: Any, _name: str) -> None:
        self._call("import_verified_otio")

    def add_v2_marker(self, _marker: Any) -> None:
        self._call("add_marker")

    def save_close_reopen(self, _name: str) -> None:
        self._call("save_close_reopen")

    def verify(self, _view: Any) -> tuple[str, ...]:
        self._call("verify")
        self.verified_view = _view
        return self.verification_discrepancies

    def reopened_row_observation(self) -> dict[str, Any]:
        tracks = {track["id"]: track for track in self.verified_view["tracks"]}
        return {
            "resolveProjectId": "reopened-project-uid",
            "timelineId": "reopened-timeline-uid",
            "observed": [
                {
                    "eventId": event["id"],
                    "resolveItemId": f"reopened-item-{index}",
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
                for index, event in enumerate(self.verified_view["events"])
            ],
        }


@pytest.mark.parametrize(
    ("identity", "scenario", "rate", "size", "delivers"),
    [
        (("21.2.0", "6"), None, (25, 1), (1920, 1080), False),
        (("21.2.1", "7"), "occupied", (25, 1), (1920, 1080), False),
        (("21.2.1", "7"), None, (24000, 1001), (1920, 1080), True),
        (("21.2.1", "7"), None, (25, 1), (1920, 1080), True),
        (("21.2.1", "7"), None, (30000, 1001), (1920, 1080), True),
        (("21.2.1", "7"), None, (30, 1), (1920, 1080), True),
        (("21.2.1", "7"), None, (24000, 1001), (3840, 2160), True),
        (("21.2.1", "7"), "before", (24, 1), (1920, 1080), True),
        (("21.2.1", "7"), "overlapping", (24, 1), (1920, 1080), False),
        (("21.2.1", "7"), "intro-only", (24, 1), (1920, 1080), False),
        (("21.2.1", "7"), "outro-only", (24, 1), (1920, 1080), True),
        (("21.2.1", "7"), "swish-music", (24, 1), (1920, 1080), False),
        (("21.2.1", "7"), "combined-away", (24, 1), (1920, 1080), True),
        (("21.2.1", "7"), "combined-overlap", (24, 1), (1920, 1080), False),
        (("21.2.1", "7"), "combined-bookend-row", (24, 1), (1920, 1080), False),
    ],
)
def test_quote_background_build_uses_the_measured_profile_or_warns(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    identity: tuple[str, str],
    scenario: str | None,
    rate: tuple[int, int],
    size: tuple[int, int],
    delivers: bool,
) -> None:
    attestation, digest, _ = _make_package(tmp_path, frame_rate=rate)
    package = workflow_v2.load_verified_package_v2(attestation, digest)
    for timeline in (package.view["timeline"], package.manifest["timeline"]):
        timeline.update(width=size[0], height=size[1])
    if scenario in {"occupied", "before", "overlapping"}:
        if scenario == "occupied":
            # This Studio is independently admitted by its measured Swish route.
            object.__setattr__(package, "swish_cut", True)
        package.view["tracks"].append(
            {
                "id": "occupied",
                "kind": "video",
                "index": 2 if scenario == "overlapping" else 3,
                "name": "Overlay",
            }
        )
        event = deepcopy(package.view["events"][0])
        event.update(id="overlay", kind="overlay_visual", trackId="occupied")
        package.view["events"].append(event)
        source_event = deepcopy(package.manifest["events"][0])
        source_event.update(
            eventId="overlay",
            kind="overlay_visual",
            trackId="occupied",
            trackRole="overlay",
        )
        package.manifest["events"].append(source_event)
        event["v2Event"] = source_event
        if scenario == "before":
            # Ends on the same cut where the quote starts, outside its blur.
            overlay_start = event["recordRange"]["startFrame"]
            event["recordRange"]["durationFrames"] = 8
            source_event["recordRange"]["endFrame"] = overlay_start + 8
            event["sourceRange"]["durationFrames"] = 8
            source_event["sourceRange"]["endFrame"] = (
                source_event["sourceRange"]["startFrame"] + 8
            )
    package.view["tracks"].append(
        {"id": "quotes", "kind": "video", "index": 4, "name": "Quotes"}
    )
    graphic = deepcopy(package.view["events"][0])
    graphic.update(id="quote", kind="quote_box", trackId="quotes")
    package.view["events"].append(graphic)
    quote = deepcopy(package.manifest["events"][0])
    quote.update(
        eventId="quote",
        kind="quote_box",
        trackId="quotes",
        backgroundEffect={"enabled": True, "blur": 0.015, "darken": 0.4},
    )
    if scenario == "before":
        graphic["recordRange"]["startFrame"] += 8
        graphic["recordRange"]["durationFrames"] -= 8
        quote["recordRange"]["startFrame"] += 8
    graphic["v2Event"] = quote
    package.manifest["events"].append(quote)
    combined = scenario in {"combined-away", "combined-overlap", "combined-bookend-row"}
    if combined or scenario in {"intro-only", "outro-only", "swish-music"}:
        assert graphic_background_native.plan(package.view) is not None
        music_source = {
            "id": "music-source",
            "kind": "audio",
            "path": package.view["sources"][0]["path"],
        }
        package.view["sources"].append(music_source)
        music_track = {
            "id": "music-a5",
            "kind": "audio",
            "index": 5,
            "name": "A5 Music",
        }
        package.view["tracks"].append(music_track)
        music = {
            **deepcopy(package.view["events"][0]),
            "id": "music",
            "kind": "music",
            "trackId": music_track["id"],
            "trackKind": "audio",
            "sourceId": music_source["id"],
        }
        music_event = {
            **deepcopy(package.manifest["events"][0]),
            "eventId": "music",
            "kind": "music",
            "trackId": music_track["id"],
            "trackRole": "music",
        }
        music_event["provenance"]["sourceId"] = music_source["id"]
        music["v2Event"] = music_event
        package.view["events"].append(music)
        package.manifest["events"].append(music_event)
    if combined or scenario in {"intro-only", "outro-only"}:
        root_event = package.view["events"][0]["v2Event"]
        manifest_event = next(
            event
            for event in package.manifest["events"]
            if event["eventId"] == root_event["eventId"]
        )
        root_event["provenance"].update(
            blockId="video-row", sequenceId="video-sequence"
        )
        manifest_event["provenance"].update(root_event["provenance"])
        show_items = [
            {"kind": kind, "rowId": kind + "-row"}
            for kind in ("intro", "outro")
            if combined or scenario == f"{kind}-only"
        ]
        if scenario == "combined-bookend-row":
            show_items[1]["rowId"] = "video-row"
        object.__setattr__(package, "intro_outro", {"items": show_items})
    if combined or scenario == "swish-music":
        # At the quote's exclusive end the intervals are disjoint.
        swish_start = 10 if scenario in {"combined-away", "combined-bookend-row"} else 1
        package.manifest["transitions"] = [
            {
                "id": "swish",
                "effectIdentity": QUALIFIED_SWISH,
                "disposition": "apply",
                "trackId": "video-root",
                "boundaryFrame": swish_start + 3,
                "startFrame": swish_start,
                "endFrame": swish_start + 6,
                "outgoingEventId": package.view["events"][0]["id"],
                "incomingEventId": "quote",
            }
        ]
    monkeypatch.setattr(workflow_v2, "load_verified_package_v2", lambda *_: package)
    monkeypatch.setattr(workflow_v2, "_admit_quote_templates", lambda *_: {})

    placements: list[Any] = []
    monkeypatch.setattr(
        graphic_background_native,
        "place",
        lambda placement, *_: placements.append(placement),
    )

    class Adapter(_FakeAdapter):
        timeline = object()
        pool = object()
        _v2_graphic_background: Any = None

        def connected_facts(self) -> Any:
            return _Connected(version=identity[0], build=identity[1])

        def apply_v2_transition(self, plan: Mapping[str, Any]) -> None:
            assert plan["effectIdentity"] == QUALIFIED_SWISH
            self._call("apply_v2_transition")

    adapter = Adapter()
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="Local",
        qualified_route=workflow_v2.QUALIFIED_CLI_ROUTE,
        allow_fractional_native=True,
        adapter_factory=lambda _: adapter,
    )
    if scenario == "overlapping":
        assert graphic_background_native.plan(package.view) is not None
        assert result["status"] == "stopped_safely", result
        assert "not qualified" in result["refusal"]
        assert adapter.mutations == 0
        assert not placements
        return
    assert result["status"] == "verified", (
        result.get("failureStage"),
        result.get("failureType"),
        result.get("discrepancies"),
    )
    assert adapter.calls.count("place_event") == len(package.view["events"])
    if combined or scenario == "swish-music":
        assert adapter.calls.count("apply_v2_transition") == 1
    if delivers:
        (placement,) = placements
        assert adapter._v2_graphic_background is placement
        if scenario == "before":
            assert {segment.picture["kind"] for segment in placement.segments} == {
                "primary_visual"
            }
        assert "graphicBackgroundWarning" not in result
    else:
        assert not placements
        assert adapter._v2_graphic_background is None
        warning = result["graphicBackgroundWarning"]
        assert warning["code"] == "GRAPHIC_BACKGROUND_RESOLVE_UNAVAILABLE"
        assert warning["count"] == 1
        assert "1 graphic" in warning["message"]


@pytest.mark.slow
def test_verified_v2_badge_reaches_native_configuration_and_reopen(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        quote_box_inputs,
        "verify_installed_quote_box_setting",
        lambda path=None: tmp_path / "EV24 Quote Box.setting",
    )
    case = make_package_case(tmp_path / "fixture", scenario="quote-background")
    document = json.loads(case.document_path.read_text())
    dependencies = json.loads(case.dependencies_path.read_text())
    row = document["activeDraft"]["blocks"][0]
    overlay = row["overlayEvents"][0]
    row["overlayEvents"] = [overlay]
    overlay.pop("quoteBox")
    overlay["timing"]["durationMs"] = 3000
    values = {
        "country": "otis",
        "topLineOverride": "Synthetic title",
        "bottomLineOverride": None,
        "badgeOverrideAssetId": None,
    }
    overlay["lowerThird"] = {
        "values": values,
        "templateRevision": lower_third_native.LOWER_THIRD_TEMPLATE_REVISION,
    }
    dependencies.pop("quoteBoxTemplateRevision", None)
    dependencies["lowerThirdTemplateRevision"] = (
        lower_third_native.LOWER_THIRD_TEMPLATE_REVISION
    )
    case.document_path.write_bytes(canonical_json_bytes(document))
    case.dependencies_path.write_bytes(canonical_json_bytes(dependencies))
    compiled = _compile_case(case)
    manifest, report = compiled["manifest"], compiled["report"]
    (title,) = [event for event in manifest["events"] if event["kind"] == "lower_third"]

    source, project, state = (
        tmp_path / name for name in ("source", "project", "state")
    )
    for directory in (source, project, state):
        directory.mkdir(mode=0o700)
    image = source / "badge.jpg"
    Image.new("RGB", (4, 4), "blue").save(image, format="PNG")
    badge_bytes = image.read_bytes()
    digest = "sha256:" + hashlib.sha256(badge_bytes).hexdigest()
    approval = LocalImportApproval(
        project_id=document["projectId"],
        import_id=str(uuid.uuid4()),
        asset_id=str(uuid.uuid4()),
        media_reference_id=str(uuid.uuid4()),
        source_root_id="synthetic",
        source_root=source,
        project_root=project,
        source_segments=(image.name,),
        expected_content_hash=digest,
        expected_size_bytes=len(badge_bytes),
        max_size_bytes=len(badge_bytes),
        minimum_free_bytes=0,
        kind="image",
    )
    imports = StudioBadgeImports(
        {approval.asset_id: approval},
        state,
        lambda grant: grant == approval,
        FFmpegDecoder(),
    )
    import_local_media(
        approval, state_root=state, authorize=imports.authorize, decoder=imports.decoder
    )
    image.unlink()
    asset_id = "asset_" + approval.asset_id
    # Model a future compiled custom badge while the compiler gate is active.
    values["badgeOverrideAssetId"] = asset_id
    title["lowerThird"]["values"]["badgeOverrideAssetId"] = asset_id
    _refresh_document_closure(document, dependencies, manifest, report)
    for path, value in (
        (case.document_path, document),
        (case.dependencies_path, dependencies),
        (case.manifest_path, manifest),
        (case.report_path, report),
    ):
        path.write_bytes(canonical_json_bytes(value))
    built = build_v2_package(
        case.manifest_path,
        case.report_path,
        case.document_path,
        case.dependencies_path,
        case.project_root,
        media_paths=case.media_paths,
        preparation_paths=case.preparation_paths,
        badge_imports=imports,
    )
    build_root = built.project_root / "Builds" / built.build_id
    receipt = json.loads((build_root / "package-verification.json").read_text())
    assert receipt["lowerThirdBadgeHashes"] == {asset_id: digest}
    reference = f"BadgeOverrides/{asset_id}/{digest.removeprefix('sha256:')}/badge.png"
    assert (
        receipt["fileHashes"][f"Builds/{built.build_id}/Templates/{reference}"]
        == digest
    )
    assert (build_root / "Templates" / reference).read_bytes() == badge_bytes
    attestation = attest_package_v2(built.project_root, tmp_path / "attestation.json")

    class Adapter(_FakeAdapter):
        def lower_third(self, event: dict[str, Any], *, configure: bool) -> None:
            workflow_v2.PublicResolveAdapter._read_or_configure_lower_third(
                cast(workflow_v2.PublicResolveAdapter, self),
                event,
                self.item,
                configure=configure,
            )

        def place_event(self, event: Any) -> None:
            super().place_event(event)
            if event["kind"] == "lower_third":
                self.item = LowerThirdItem(event)
                self.lower_third(event, configure=True)

        def verify(self, view: Any) -> tuple[str, ...]:
            assert "save_close_reopen" in self.calls
            (event,) = [
                entry for entry in view["events"] if entry["kind"] == "lower_third"
            ]
            self.lower_third(event, configure=False)
            return super().verify(view)

    adapter = Adapter()
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        sha256(attestation),
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=lambda _: adapter,
    )
    assert result["status"] == "verified", result
    assert adapter.item.comp.badge.GetInput("Clip") == f"Templates:/{reference}"


def _existing_project_fixture() -> tuple[Any, Any, Any]:
    """A project with two old timelines; SDK objects change on reopen."""

    class Timeline:
        def __init__(self, uid: str, name: str) -> None:
            self.uid, self.name = uid, name

        def GetUniqueId(self) -> str:
            return self.uid

        def GetName(self) -> str:
            return self.name

        def SetStartTimecode(self, _value: str) -> bool:
            return True

        def GetStartFrame(self) -> int:
            return 0

    class Folder:
        def __init__(self, name: str = "Root", uid: str = "root-bin") -> None:
            self.name, self.uid = name, uid
            self.children: list[Any] = []
            self.clips: list[Any] = []

        @property
        def names(self) -> list[str]:
            return [child.GetName() for child in self.children]

        def GetName(self) -> str:
            return self.name

        def GetUniqueId(self) -> str:
            return self.uid

        def GetSubFolderList(self) -> list[Any]:
            return list(self.children)

        def GetClipList(self) -> list[Any]:
            return list(self.clips)

    class Pool:
        def __init__(self) -> None:
            self.creates = 0
            self.bin_creates = 0
            self.moves = 0
            self.root = Folder()
            self.current_folder: Any = self.root
            self.fail_import = True

        def GetRootFolder(self) -> Folder:
            return self.root

        def GetCurrentFolder(self) -> Any:
            return self.current_folder

        def SetCurrentFolder(self, folder: Any) -> bool:
            self.current_folder = folder
            return True

        def AddSubFolder(self, parent: Any, name: str) -> Any:
            self.bin_creates += 1
            folder = Folder(name, f"bin-{self.bin_creates}")
            parent.children.append(folder)
            return folder

        def MoveFolders(self, folders: list[Any], destination: Any) -> bool:
            self.moves += 1
            for folder in folders:
                self.root.children.remove(folder)
                destination.children.append(folder)
            return True

        def ImportMedia(self, paths: list[str]) -> list[Any]:
            items = [
                SimpleNamespace(
                    GetClipProperty=lambda _key, path=path: path,
                    GetMediaId=lambda i=i, n=self.bin_creates: f"media-{n}-{i}",
                )
                for i, path in enumerate(paths)
            ]
            self.current_folder.clips.extend(items[:1] if self.fail_import else items)
            if self.fail_import:
                raise RuntimeError("fake media import failed after a partial import")
            return items

        def CreateEmptyTimeline(self, name: str) -> Timeline:
            self.creates += 1
            created = Timeline(f"new-{self.creates}", name)
            project.timelines.append(created)
            project.current = created
            return created

    class Project:
        def __init__(self) -> None:
            self.timelines = [
                Timeline("old-1", "Prior A"),
                Timeline("old-2", "Prior B"),
            ]
            self.current = self.timelines[0]
            self.pool = Pool()
            self.settings = {
                "timelineFrameRate": "25.000",
                "timelineResolutionWidth": "1920",
                "timelineResolutionHeight": "1080",
                "timelineSampleRate": "48000",
            }

        def GetUniqueId(self) -> str:
            return "existing-project-uid"

        def GetName(self) -> str:
            return "Review Project"

        def GetSetting(self, key: str) -> str:
            return self.settings[key]

        def GetTimelineCount(self) -> int:
            return len(self.timelines)

        def GetTimelineByIndex(self, index: int) -> Timeline:
            return self.timelines[index - 1]

        def GetCurrentTimeline(self) -> Timeline:
            return self.current

        def SetCurrentTimeline(self, candidate: Timeline) -> bool:
            if candidate not in self.timelines:
                return False
            self.current = candidate
            return True

        def GetMediaPool(self) -> Pool:
            return self.pool

    class Manager:
        def __init__(self) -> None:
            self.names = ["Review Project"]
            self.saves = 0
            self.closes = 0
            self.loads = 0

        def GetProjectListInCurrentFolder(self) -> list[str]:
            return self.names

        def GetCurrentProject(self) -> Project:
            return project

        def SaveProject(self) -> bool:
            self.saves += 1
            return True

        def CloseProject(self, candidate: Project) -> bool:
            assert candidate is project
            self.closes += 1
            return True

        def LoadProject(self, name: str) -> Project:
            assert name == "Review Project"
            self.loads += 1
            project.timelines = [Timeline(t.uid, t.name) for t in project.timelines]
            project.current = project.timelines[0]
            return project

    project = Project()
    manager = Manager()
    adapter = workflow_v2.PublicResolveAdapter(object())
    adapter.manager = manager
    return adapter, project, manager


def _existing_settings() -> dict[str, str]:
    return {
        "timelineFrameRate": "25",
        "timelineResolutionWidth": "1920",
        "timelineResolutionHeight": "1080",
        "timelineSampleRate": "48000",
    }


def test_existing_project_preserves_two_old_uids_and_rebinds_new_uid() -> None:
    adapter, project, manager = _existing_project_fixture()
    old = adapter._timeline_inventory(project)
    adapter.preflight_existing_project(
        "Review Project", _existing_settings(), "VERA New"
    )
    assert adapter.expected_project_id == "existing-project-uid"
    assert adapter.previous_timelines == old
    assert project.pool.creates == 0 and manager.saves == 0
    # Unlike a fresh project, existing mode starts from any selected media bin
    # and uses a uniquely named new root/bin; no prior bin gets changed.
    project.pool.current_folder = SimpleNamespace(GetUniqueId=lambda: "old-bin")
    adapter.create_bin("VERA VERA New")
    adapter.create_bin("Package Media")
    assert project.pool.root.names == ["VERA VERA New"]
    assert adapter.created_bins == ["VERA VERA New", "Package Media"]
    adapter.create_timeline("VERA New")
    created = adapter.timeline
    adapter.save_close_reopen("Review Project")
    assert adapter.timeline is not created  # SDK object rebound, not stale reference
    assert adapter.timeline.GetUniqueId() == "new-1"
    assert project.GetCurrentTimeline() is adapter.timeline
    assert adapter._timeline_inventory(project) == (*old, ("new-1", "VERA New"))
    assert manager.saves == manager.loads == manager.closes == 1

    # A second invocation selects a distinct timeline and leaves the first intact.
    again = workflow_v2.PublicResolveAdapter(object())
    again.manager = manager
    again.preflight_existing_project(
        "Review Project", _existing_settings(), "VERA Second"
    )
    again.create_timeline("VERA Second")
    again.save_close_reopen("Review Project")
    assert again._timeline_inventory(project) == (
        *old,
        ("new-1", "VERA New"),
        ("new-2", "VERA Second"),
    )


@pytest.mark.parametrize(
    "failure", ["missing", "ambiguous", "wrong-rate", "name", "bin", "switched"]
)
def test_existing_preflight_refuses_without_native_writes(failure: str) -> None:
    adapter, project, manager = _existing_project_fixture()
    target_name = "VERA New"
    if failure == "missing":
        manager.names = []
    if failure == "ambiguous":
        manager.names = ["Review Project", "Review Project"]
    if failure == "wrong-rate":
        project.settings["timelineFrameRate"] = "24"
    if failure == "name":
        target_name = "Prior A"
    if failure == "bin":
        project.pool.AddSubFolder(project.pool.root, "VERA VERA New")
    if failure == "switched":
        project.GetName = lambda: "Another Project"
    with pytest.raises(ValueError):
        adapter.preflight_existing_project(
            "Review Project", _existing_settings(), target_name
        )
    assert project.GetTimelineCount() == 2
    assert project.pool.creates == manager.saves == manager.loads == 0


def test_existing_preflight_reads_a_frame_rate_resolve_gives_as_a_number() -> None:
    # Studio 21.1.1 and 21.2 answer 24.0, not "24", once the project holds a
    # timeline with its own settings (a presenter source, #48 live check).
    adapter, project, _manager = _existing_project_fixture()
    wanted = _existing_settings()
    project.settings["timelineFrameRate"] = float(wanted["timelineFrameRate"])
    adapter.preflight_existing_project("Review Project", wanted, "VERA New")
    project.settings["timelineFrameRate"] = float(wanted["timelineFrameRate"]) + 1
    with pytest.raises(ValueError, match="rate or settings differ"):
        adapter.preflight_existing_project("Review Project", wanted, "VERA New 2")


def test_existing_project_switch_and_reopened_uid_drift_fail_closed() -> None:
    adapter, project, manager = _existing_project_fixture()
    adapter.preflight_existing_project(
        "Review Project", _existing_settings(), "VERA New"
    )
    adapter.create_timeline("VERA New")
    project.current = project.timelines[0]
    with pytest.raises(ValueError, match="current timeline changed"):
        adapter.assert_current_target()
    assert manager.saves == 0
    project.current = project.timelines[-1]
    original_load = manager.LoadProject

    def changed_uid(name: str) -> Any:
        reopened = original_load(name)
        reopened.timelines[-1].uid = "switched-uid"
        return reopened

    manager.LoadProject = changed_uid
    with pytest.raises(
        ValueError, match="reopened project changed timeline identities"
    ):
        adapter.save_close_reopen("Review Project")
    assert manager.saves == manager.loads == manager.closes == 1


def test_existing_reopen_refuses_old_timeline_uid_drift() -> None:
    adapter, project, manager = _existing_project_fixture()
    adapter.preflight_existing_project(
        "Review Project", _existing_settings(), "VERA New"
    )
    adapter.create_timeline("VERA New")
    original_load = manager.LoadProject

    def changed_prior_uid(name: str) -> Any:
        reopened = original_load(name)
        reopened.timelines[0].uid = "altered-prior-uid"
        return reopened

    manager.LoadProject = changed_prior_uid
    with pytest.raises(
        ValueError, match="reopened project changed timeline identities"
    ):
        adapter.save_close_reopen("Review Project")
    assert project.timelines[-1].GetUniqueId() == "new-1"
    assert manager.saves == manager.loads == manager.closes == 1


def test_existing_workflow_never_creates_project_or_changes_its_settings(
    tmp_path: Path,
) -> None:
    attestation, digest, details = _make_package(tmp_path)

    class ExistingAdapter(_FakeAdapter):
        def preflight_existing_project(
            self, project: str, settings: Any, name: str
        ) -> None:
            assert project == "Review Project"
            assert settings["timelineFrameRate"] == "25"
            assert name == details["timelineName"]
            self._call("existing_preflight")

    adapter = ExistingAdapter()
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="Local",
        existing_project="Review Project",
        adapter_factory=lambda _resolve: adapter,
    )
    assert result["status"] == "verified"
    assert result["projectName"] == "Review Project"
    assert "create_project" not in adapter.calls
    assert "configure_project" not in adapter.calls
    assert "collision" not in adapter.calls
    assert "existing_preflight" in adapter.calls
    assert adapter.calls.index("existing_preflight") < adapter.calls.index("create_bin")
    assert adapter.calls.index("save_close_reopen") < adapter.calls.index("verify")


def test_presenter_conform_refuses_a_same_named_project_switched_during_compile(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from test_presenter_conform import MANIFEST, SNAPSHOT, _built
    from vera_timeline_agent import presenter_conform

    resolve, intended, edit, _, recording = _built()
    intended.timelines.remove(edit)
    native, other, manager = _existing_project_fixture()
    intended.name = other.GetName()
    manager.GetCurrentProject = resolve.GetCurrentProject
    native.manager = manager
    fake = _FakeAdapter()
    native.connected_facts = fake.connected_facts
    native.probe = fake.probe
    other.pool.fail_import = False
    prior = list(other.timelines)
    attestation, digest, _ = _make_package(tmp_path)

    def prepare(*paths: Path) -> presenter_conform.Inputs:
        paths[-1].mkdir(parents=True)
        return presenter_conform.Inputs(SNAPSHOT, recording, paths[-1])

    def compile_prepared(*_args: Any, **_kwargs: Any) -> Any:
        manifest = tmp_path / "presenter-plan.json"
        _write(manifest, MANIFEST)
        resolve.project = other
        return SimpleNamespace(manifest=manifest)

    monkeypatch.setattr(presenter_conform, "prepare_inputs", prepare)
    monkeypatch.setattr(build_timeline_once, "compile_prepared", compile_prepared)
    monkeypatch.setattr(build_timeline_once, "_external_resolve", lambda *_: resolve)
    monkeypatch.setattr(build_timeline_once, "exclusive_resolve_build", nullcontext)
    monkeypatch.setattr(
        build_timeline_once,
        "package_compiled",
        lambda *a, **kw: (None, attestation, digest),
    )
    monkeypatch.setattr(workflow_v2, "PublicResolveAdapter", lambda _: native)

    with pytest.raises(NeedsAction, match="differs from the pinned project"):
        presenter_conform.build(
            tmp_path,
            tmp_path,
            recording.video,
            recording.audio,
            tmp_path / "out",
            intended.name,
        )
    assert other.timelines == prior
    assert other.pool.creates == other.pool.bin_creates == manager.saves == 0


def test_failed_existing_build_can_explicitly_recover_its_assembly_bin(
    tmp_path: Path,
) -> None:
    attestation, digest, details = _make_package(tmp_path)
    adapter, project, manager = _existing_project_fixture()
    unrelated = project.pool.AddSubFolder(project.pool.root, "Keep me")
    old = adapter._timeline_inventory(project)

    def build(**kwargs: Any) -> dict[str, Any]:
        native = workflow_v2.PublicResolveAdapter(object())
        native.manager = manager
        fake = _FakeAdapter()
        for name in (
            "connected_facts",
            "probe",
            "configure_tracks",
            "place_event",
            "add_v2_marker",
            "verify",
            "reopened_row_observation",
        ):
            setattr(native, name, getattr(fake, name))
        return workflow_v2.run_workflow_delivery_v2(
            object(),
            attestation,
            digest,
            action="build",
            authorize_new_nonproduction=True,
            external_scripting="Local",
            existing_project="Review Project",
            adapter_factory=lambda _: native,
            **kwargs,
        )

    failed = build()
    assert failed["status"] == "mutation_failed"
    assert failed["failureStage"] == "import package media"
    assert adapter._timeline_inventory(project) == old
    blocked = build()
    assert blocked["refusal"] == "new VERA media bin name already exists"
    assert project.pool.moves == 0
    retained = project.pool.root.children[-1]
    receipt = failed["failedAssemblyRecovery"]
    assert receipt["assemblyBinId"] == retained.GetUniqueId()
    assert retained.children[0].clips
    # A forged/stale receipt must not grant permission to touch a same-name bin.
    for key in ("projectId", "rootBinId", "assemblyBinId", "packageBinId"):
        refused = build(assembly_recovery={**receipt, key: "wrong-id"})
        assert refused["status"] == "stopped_safely"
        assert refused["refusal"] == "failed assembly recovery is not safely verified"
        assert project.pool.moves == 0
    package = retained.children[0]
    package.clips.append(SimpleNamespace(GetMediaId=lambda: "unrelated-media"))
    refused = build(assembly_recovery=receipt)
    assert refused["status"] == "stopped_safely"
    assert project.pool.moves == 0
    package.clips.pop()
    assert unrelated in project.pool.root.children
    assert retained in project.pool.root.children
    project.pool.fail_import = False
    repaired = build(assembly_recovery=receipt)
    assert repaired["status"] == "verified", (
        repaired.get("failureStage"),
        repaired.get("failureType"),
        repaired.get("refusal"),
    )
    assert project.pool.moves == 1
    assert unrelated in project.pool.root.children
    assert retained not in project.pool.root.children
    assert retained.children[0].clips
    assert adapter._timeline_inventory(project) == (
        *old,
        ("new-1", details["timelineName"]),
    )


def _failed_assembly_fixture(tmp_path: Path) -> tuple[Any, Any, Any, dict[str, Any]]:
    adapter, project, manager = _existing_project_fixture()
    adapter.preflight_existing_project(
        "Review Project", _existing_settings(), "VERA New"
    )
    adapter.create_bin("VERA VERA New")
    adapter.create_bin("Package Media")
    with pytest.raises(RuntimeError, match="fake media import failed"):
        adapter.import_media([("source", tmp_path / "media.mov")])
    receipt = adapter.failed_assembly_receipt()
    assert receipt is not None
    retry = workflow_v2.PublicResolveAdapter(object())
    retry.manager = manager
    return retry, project, adapter, receipt


@pytest.mark.parametrize(
    "changed", ["timeline", "extra-folder", "extra-media", "replaced-bin"]
)
def test_failed_assembly_recovery_refuses_changed_inventory(
    tmp_path: Path, changed: str
) -> None:
    retry, project, _, receipt = _failed_assembly_fixture(tmp_path)
    assembly = project.pool.root.children[0]
    if changed == "timeline":
        project.timelines[0].name = "Renamed old timeline"
    elif changed == "extra-folder":
        project.pool.AddSubFolder(assembly, "Unrelated")
    elif changed == "extra-media":
        assembly.children[0].clips.append(SimpleNamespace(GetMediaId=lambda: "other"))
    else:
        assembly.uid = "replacement"
    before = project.pool.bin_creates
    with pytest.raises(ValueError, match="not safely verified"):
        retry.preflight_existing_project(
            "Review Project",
            _existing_settings(),
            "VERA New",
            assembly_recovery=receipt,
        )
    assert project.pool.bin_creates == before
    assert project.pool.moves == 0


def test_failed_assembly_rechecks_source_after_creating_destination(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    retry, project, _, receipt = _failed_assembly_fixture(tmp_path)
    retry.preflight_existing_project(
        "Review Project", _existing_settings(), "VERA New", assembly_recovery=receipt
    )
    assembly = project.pool.root.children[0]
    add = project.pool.AddSubFolder

    def add_and_change(parent: Any, name: str) -> Any:
        destination = add(parent, name)
        assembly.children[0].clips.append(SimpleNamespace(GetMediaId=lambda: "other"))
        return destination

    monkeypatch.setattr(project.pool, "AddSubFolder", add_and_change)
    with pytest.raises(ValueError, match="not safely verified"):
        retry.recover_failed_assembly()
    assert project.pool.moves == 0
    assert assembly in project.pool.root.children


@pytest.mark.parametrize("bad_move", ["no-op", "copied-not-moved", "lost-media"])
def test_failed_assembly_requires_move_readback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, bad_move: str
) -> None:
    retry, project, _, receipt = _failed_assembly_fixture(tmp_path)
    retry.preflight_existing_project(
        "Review Project", _existing_settings(), "VERA New", assembly_recovery=receipt
    )
    move = project.pool.MoveFolders

    def incorrect_move(folders: list[Any], destination: Any) -> bool:
        if bad_move == "no-op":
            return True
        if bad_move == "copied-not-moved":
            destination.children.extend(folders)
            return True
        move(folders, destination)
        folders[0].children[0].clips.clear()
        return True

    monkeypatch.setattr(project.pool, "MoveFolders", incorrect_move)
    with pytest.raises(ValueError, match=r"still occupies|move could not be verified"):
        retry.recover_failed_assembly()
    assert project.pool.creates == 0


def test_failed_assembly_receipt_refuses_unknown_import_content(tmp_path: Path) -> None:
    _, project, adapter, _ = _failed_assembly_fixture(tmp_path)
    project.pool.root.children[0].children[0].clips.append(
        SimpleNamespace(
            GetMediaId=lambda: "unexpected",
            GetClipProperty=lambda _: str(tmp_path / "other.mov"),
        )
    )
    assert adapter.failed_assembly_receipt() is None


def test_failed_assembly_receipt_refuses_replaced_created_bin(tmp_path: Path) -> None:
    _, project, adapter, _ = _failed_assembly_fixture(tmp_path)
    project.pool.root.children[0].uid = "replacement"
    assert adapter.failed_assembly_receipt() is None


def test_failed_assembly_recovery_refuses_existing_destination(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    retry, project, _, receipt = _failed_assembly_fixture(tmp_path)
    retry.preflight_existing_project(
        "Review Project", _existing_settings(), "VERA New", assembly_recovery=receipt
    )
    existing = project.pool.AddSubFolder(project.pool.root, "Unrelated")

    def reused_destination(parent: Any, name: str) -> Any:
        existing.name = name
        return existing

    monkeypatch.setattr(project.pool, "AddSubFolder", reused_destination)
    with pytest.raises(ValueError, match=r"destination|identity is uncertain"):
        retry.recover_failed_assembly()
    assert project.pool.moves == 0
    assert existing.children == []


def test_existing_native_whole_otio_refuses_before_adapter_or_write(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    attestation, digest, _ = _make_package(tmp_path)
    monkeypatch.setattr(workflow_v2, "_requires_native_otio", lambda _view: True)
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="Local",
        existing_project="Review Project",
        adapter_factory=lambda _resolve: pytest.fail("unsafe OTIO cannot connect"),
    )
    assert result["status"] == "stopped_safely"
    assert result["partialTargetRetained"] is False
    assert result["failureStage"] == "package validation"
    assert "unsafe inside an existing project" in result["refusal"]


def test_existing_settings_refusal_is_sanitized_and_before_writes(
    tmp_path: Path,
) -> None:
    attestation, digest, _ = _make_package(tmp_path)

    class Incompatible(_FakeAdapter):
        def preflight_existing_project(self, *_args: Any) -> None:
            raise ValueError("existing project rate or settings differ from script")

    adapter = Incompatible()
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="Local",
        existing_project="Review Project",
        adapter_factory=lambda _resolve: adapter,
    )
    assert result["status"] == "stopped_safely"
    assert result["refusal"] == "existing project rate or settings differ from script"
    assert adapter.calls == ["connected_facts", "probe"]


@pytest.mark.parametrize(
    ("framing", "scaling", "accepted"),
    [
        ("contain", 2, True),
        ("contain", 3, False),
        ("cover", 3, True),
        ("cover", 1, False),
    ],
)
def test_issue336_real_adapter_imports_one_otio_without_append_or_duplicate_stamps(
    tmp_path: Path,
    framing: str,
    scaling: int,
    accepted: bool,
) -> None:
    """Model public Resolve import APIs, not native pixel output."""
    picture = {
        "kind": "still_frame",
        "framingPolicy": framing,
        "imageMotion": {"mode": "none"},
    }
    attestation, digest, _ = _make_package(tmp_path, picture_treatment=picture)
    package = workflow_v2.load_verified_package_v2(attestation, digest)
    source = package.view["sources"][0]
    source_path = package.root / source["path"]
    counts = {"import": 0, "append": 0, "delete_marker": 0, "stamped": 0}

    class Media:
        def GetMediaId(self) -> str:
            return "exact-source-id"

        def GetClipProperty(self, _name: str) -> str:
            return str(source_path)

    media = Media()

    class Clip:
        def GetStart(self, _relative: bool) -> int:
            return 0

        def GetDuration(self, _relative: bool) -> int:
            return 10

        def GetMediaPoolItem(self) -> Media:
            return media

        def GetProperties(self) -> dict[str, Any]:
            return {"DynamicZoomEnabled": False, "Scaling": scaling}

        def AddMarker(self, *_args: Any) -> bool:
            counts["stamped"] += 1
            return True

    clip = Clip()

    class Timeline:
        def __init__(self) -> None:
            self.markers: dict[int, Any] = {5: {"from_native_otio": True}}

        def GetName(self) -> str:
            return "VERA Test"

        def GetUniqueId(self) -> str:
            return "new-timeline-uid"

        def GetMediaPoolItem(self) -> None:
            return None

        def GetStartFrame(self) -> int:
            return 0

        def GetEndFrame(self) -> int:
            return 10

        def GetTrackCount(self, kind: str) -> int:
            return 2 if kind == "video" else 0

        def GetTrackName(self, _kind: str, index: int) -> str:
            return "Root" if index == 1 else "Markers"

        def GetItemListInTrack(self, _kind: str, index: int) -> list[Clip]:
            return [clip] if index == 1 else []

        def GetMarkers(self) -> dict[int, Any]:
            return self.markers

        def DeleteMarkerAtFrame(self, frame: int) -> bool:
            counts["delete_marker"] += 1
            self.markers.pop(frame)
            return True

        def AddMarker(self, frame: int, *_args: Any) -> bool:
            self.markers[frame] = {}
            counts["stamped"] += 1
            return True

    timeline = Timeline()

    class Folder:
        def GetUniqueId(self) -> str:
            return "root"

        def GetClipList(self) -> list[Media]:
            return [media]

        def GetSubFolderList(self) -> list[Any]:
            return []

    class Pool:
        def ImportTimelineFromFile(self, path: str, options: Any) -> Timeline:
            assert path.endswith("timeline.otio")
            assert options == {"timelineName": "VERA Test", "importSourceClips": True}
            counts["import"] += 1
            return timeline

        def AppendToTimeline(self, *_args: Any) -> None:
            counts["append"] += 1

        def GetRootFolder(self) -> Folder:
            return Folder()

    class Project:
        def GetTimelineCount(self) -> int:
            return counts["import"]

        def SetCurrentTimeline(self, candidate: Timeline) -> bool:
            return candidate is timeline

    adapter = workflow_v2.PublicResolveAdapter.__new__(workflow_v2.PublicResolveAdapter)
    adapter.pool = Pool()
    adapter.resolve = SimpleNamespace(SCALE_FIT="fit", SCALE_CROP="crop")
    adapter.project = Project()
    adapter.timeline = None
    adapter.expected_timeline_id = None
    adapter.expected_events = {}
    adapter.expected_stamps = {}
    adapter.expected_properties = {}
    adapter.expected_source_ranges = {}
    adapter._v2_root = package.root
    adapter.media_by_source = {}
    adapter.media_id_by_source = {}
    adapter.assert_current_target = lambda: None  # type: ignore[method-assign]

    otio = package.root / "Builds" / package.manifest["buildId"] / "timeline.otio"
    if not accepted:
        with pytest.raises(workflow_v2.WorkflowV2Error, match="scaling"):
            adapter.import_verified_otio(otio, package.view, "VERA Test")
        assert counts["import"] == 1
        assert counts["stamped"] == 0
        return
    adapter.import_verified_otio(otio, package.view, "VERA Test")
    assert counts == {"import": 1, "append": 0, "delete_marker": 1, "stamped": 1}
    assert adapter.media_id_by_source[source["id"]] == "exact-source-id"
    assert adapter.expected_properties[package.view["events"][0]["id"]] == {
        "DynamicZoomEnabled": False,
        "Scaling": 2 if framing == "contain" else 3,
    }
    with pytest.raises(workflow_v2.WorkflowV2Error, match="fresh empty target"):
        adapter.import_verified_otio(otio, package.view, "VERA Test")
    assert counts["import"] == 1


def test_issue336_native_still_hold_uses_single_source_frame() -> None:
    event = {
        "sourceRange": {"startFrame": 0, "durationFrames": 24},
        "pictureTreatment": {"kind": "still_frame", "imageMotion": {"mode": "none"}},
    }
    source = {"kind": "still"}
    manifest_source = {"sourceFrameMap": {"decodedPackageFrameCount": 1}}
    assert workflow_v2._native_otio_single_frame_hold(event, source, manifest_source)
    assert not workflow_v2._native_otio_single_frame_hold(
        event, {"kind": "video"}, manifest_source
    )
    assert not workflow_v2._native_otio_single_frame_hold(
        event, source, {"sourceFrameMap": {"decodedPackageFrameCount": 2}}
    )
    assert not workflow_v2._native_otio_single_frame_hold(
        event, source, {"sourceFrameMap": {"decodedPackageFrameCount": True}}
    )
    assert not workflow_v2._native_otio_single_frame_hold(
        {**event, "sourceRange": {"startFrame": 2, "durationFrames": 24}},
        source,
        manifest_source,
    )
    assert not workflow_v2._native_otio_single_frame_hold(
        {**event, "pictureTreatment": {"kind": "still_frame"}}, source, manifest_source
    )


def test_native_otio_refuses_mixed_plain_stills_and_allows_video() -> None:
    motion = {"kind": "still_frame", "imageMotion": {"mode": "none"}}
    plain = {"kind": "still", "composition": {"framingPolicy": "contain"}}
    view: dict[str, Any] = {
        "sources": [
            {"id": "image", "kind": "still"},
            {"id": "presenter", "kind": "video"},
        ],
        "events": [
            {"id": "motion", "sourceId": "image", "pictureTreatment": motion},
            {"id": "plain", "sourceId": "presenter", "pictureTreatment": plain},
        ],
    }
    assert workflow_v2._requires_native_otio(view)
    assert workflow_v2._native_otio_has_unqualified_plain_stills(view)
    view["events"][1]["pictureTreatment"] = None
    assert not workflow_v2._native_otio_has_unqualified_plain_stills(view)


def _native_audio_fixture(gain_db: int | float) -> tuple[Any, Any, dict[str, Any]]:
    class Media:
        def GetMediaId(self) -> str:
            return "media-id"

    class Item:
        def __init__(self, media: Media) -> None:
            self.media = media
            self.properties: dict[str, Any] = {}
            self.fades: dict[str, int] = {}
            self.marker_custom_data: str | None = None
            self.start = 0
            self.duration = 10
            self.source_start = 0
            self.source_end = 9

        def AddMarker(self, *_args: Any) -> bool:
            self.marker_custom_data = _args[-1]
            return True

        def SetProperties(self, properties: dict[str, Any]) -> bool:
            self.properties = dict(properties)
            return True

        def GetProperties(self) -> dict[str, Any]:
            return dict(self.properties)

        def SetFades(self, fades: dict[str, int]) -> bool:
            self.fades = dict(fades)
            return True

        def GetFades(self) -> dict[str, int]:
            return dict(self.fades)

        def GetStart(self, _track: bool) -> int:
            return self.start

        def GetDuration(self, _track: bool) -> int:
            return self.duration

        def GetSourceStartFrame(self) -> int:
            return self.source_start

        def GetSourceEndFrame(self) -> int:
            return self.source_end

        def GetMediaPoolItem(self) -> Media:
            return self.media

        def GetMarkerCustomData(self, _frame: int) -> str | None:
            return self.marker_custom_data

    class Pool:
        def __init__(self, item: Item) -> None:
            self.item = item
            self.infos: list[dict[str, Any]] = []

        def AppendToTimeline(self, infos: list[dict[str, Any]]) -> list[Item]:
            self.infos = infos
            record_frame = infos[0]["recordFrame"]
            self.item.start = record_frame
            self.item.duration = infos[0]["endFrame"] - infos[0]["startFrame"]
            self.item.source_start = infos[0]["startFrame"]
            self.item.source_end = infos[0]["endFrame"] - 1
            return [self.item]

    class Timeline:
        def __init__(self, item: Item) -> None:
            self.item = item
            self.track_counts = {"audio": 1}
            self.track_names = {("audio", 1): "Source Audio"}
            self.items_by_track: dict[tuple[str, int], list[Any]] = {
                ("audio", 1): [item]
            }
            self.markers: dict[int, dict[str, Any]] = {}

        def GetName(self) -> str:
            return "VERA Delivery test"

        def GetStartFrame(self) -> int:
            return 0

        def GetEndFrame(self) -> int:
            return 10

        def GetTrackCount(self, kind: str) -> int:
            return self.track_counts.get(kind, 0)

        def GetTrackName(self, kind: str, index: int) -> str:
            return self.track_names.get((kind, index), "")

        def GetItemListInTrack(self, kind: str, index: int) -> list[Item]:
            return self.items_by_track.get((kind, index), [])

        def GetMarkers(self) -> dict[int, Any]:
            return self.markers

        def AddMarker(
            self,
            frame: int,
            color: str,
            name: str,
            note: str,
            duration: int,
            custom_data: str,
        ) -> bool:
            self.markers[frame] = {
                "color": color,
                "name": name,
                "note": note,
                "duration": duration,
                "customData": custom_data,
            }
            return True

        def GetMarkerCustomData(self, frame: int) -> str | None:
            marker = self.markers.get(frame)
            return marker.get("customData") if marker is not None else None

    class Project:
        def GetName(self) -> str:
            return "VERA Delivery test"

    media = Media()
    item = Item(media)
    pool = Pool(item)
    event_id = f"source-audio-{gain_db}"
    event = {
        "id": event_id,
        "kind": "source_audio",
        "sourceId": "audio-source",
        "trackId": "audio-track",
        "trackKind": "audio",
        "recordRange": {"startFrame": 0, "durationFrames": 10},
        "sourceRange": {"startFrame": 0, "durationFrames": 10},
        "v2Event": {
            "eventId": event_id,
            "audio": {
                "audioPolicy": "quiet" if gain_db == -18 else "full",
                "gainDb": gain_db,
            },
        },
        "gainDb": gain_db,
        "pictureTreatment": None,
    }
    view: dict[str, Any] = {
        "timeline": {"startFrame": 0, "durationFrames": 10},
        "tracks": [
            {"id": "audio-track", "kind": "audio", "index": 1, "name": "Source Audio"}
        ],
        "events": [event],
    }
    adapter: Any = workflow_v2.PublicResolveAdapter.__new__(
        workflow_v2.PublicResolveAdapter
    )
    adapter.resolve = SimpleNamespace()
    adapter.assert_current_target = lambda: None
    adapter.media_by_source = {"audio-source": media}
    adapter.media_id_by_source = {"audio-source": "media-id"}
    adapter.pool = pool
    adapter.timeline = Timeline(item)
    adapter.project = Project()
    adapter.expected_project_name = "VERA Delivery test"
    adapter.expected_timeline_name = "VERA Delivery test"
    adapter.expected_settings = {}
    adapter._v2_sources = {"audio-source": {"kind": "audio"}}
    adapter._v2_tracks = tuple(view["tracks"])
    adapter._v2_timeline = {"width": 1920, "height": 1080}
    adapter.expected_events = {}
    adapter.expected_stamps = {}
    adapter.expected_properties = {}
    adapter.expected_source_ranges = {}
    adapter.timeline_marker_stamps = {}
    adapter.expected_markers = {}
    adapter._verify_bins = lambda _discrepancies: None
    adapter._verify_media_inventory = lambda _view, _discrepancies: None
    return adapter, item, view


def _native_music_fixture() -> tuple[Any, Any, dict[str, Any]]:
    """One source-bound A5 item with four truly empty preceding audio slots."""
    adapter, item, view = _native_audio_fixture(-12)
    event = view["events"][0]
    event["kind"] = "music"
    event["musicTreatment"] = {
        "gainDb": -12,
        "fadeInFrames": 5,
        "fadeOutFrames": 5,
    }
    view["tracks"][0].update({"index": 5, "name": "A5 Music"})
    adapter._v2_tracks = tuple(view["tracks"])
    adapter.timeline.track_counts["audio"] = 5
    adapter.timeline.track_names = {
        **{("audio", index): f"VERA Empty A{index}" for index in range(1, 5)},
        ("audio", 5): "A5 Music",
    }
    adapter.timeline.items_by_track = {("audio", 5): [item]}
    adapter.expected_fades = {}
    # The music readback is rate-aware; these fixtures default to exact 24 fps.
    rate = {"numerator": 24, "denominator": 1}
    adapter._v2_timeline["frameRate"] = rate
    view["timeline"]["frameRate"] = rate
    return adapter, item, view


@pytest.mark.parametrize("version,build", [("21.1.1", "10"), ("21.2.0", "6")])
def test_signed_music_package_routes_to_one_fresh_otio_not_source_audio(
    tmp_path: Path,
    version: str,
    build: str,
) -> None:
    case, music_id, source_id = _music_package_case(
        tmp_path, scenario="source-audio-no"
    )
    case.build()
    attestation = attest_package_v2(case.project_root, tmp_path / "music-att.json")
    digest = sha256(attestation)
    package = workflow_v2.load_verified_package_v2(attestation, digest)
    event = next(event for event in package.view["events"] if event["kind"] == "music")
    assert event["id"] == music_id
    assert event["sourceId"] == source_id
    assert event["musicTreatment"]["gainDb"] == -12
    assert event["trackId"] == "music-a5"
    assert workflow_v2._requires_native_otio(package.view)
    assert workflow_v2._verify_native_otio_plan(package).is_file()

    class MusicAdapter(_FakeAdapter):
        def connected_facts(self) -> Any:
            self._call("connected_facts")
            return _Connected(version=version, build=build)

    adapter = MusicAdapter()
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=lambda _resolve: adapter,
    )
    assert result["status"] == "verified"
    assert result["sourceAudioPresent"] is False
    assert adapter.calls.count("import_verified_otio") == 1
    assert "place_event" not in adapter.calls
    assert adapter.calls.index("import_verified_otio") < adapter.calls.index(
        "save_close_reopen"
    )


def test_music_existing_project_refuses_before_any_adapter(
    tmp_path: Path,
) -> None:
    case, _, _ = _music_package_case(tmp_path, scenario="source-audio-no")
    case.build()
    attestation = attest_package_v2(case.project_root, tmp_path / "music-att.json")

    def forbidden(_resolve: Any) -> Any:
        pytest.fail("music cannot enter existing project native route")

    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        sha256(attestation),
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=forbidden,
        existing_project="Existing",
    )
    assert result["status"] == "stopped_safely"
    assert "existing project" in result["refusal"]


def test_music_unmeasured_frame_rate_refuses_before_any_native_write(
    tmp_path: Path,
) -> None:
    case, _, _ = _music_package_case(tmp_path, scenario="verified-reuse")
    case.build()
    attestation = attest_package_v2(case.project_root, tmp_path / "music-att.json")

    def forbidden(_resolve: Any) -> Any:
        pytest.fail("only measured 24 fps music may reach Resolve")

    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        sha256(attestation),
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=forbidden,
    )
    assert result["status"] == "stopped_safely"
    assert result["nativeMusicRateQualified"] is False
    assert result["failureStage"] == "package validation"


def test_music_mixed_unqualified_plain_still_refuses_before_native_write(
    tmp_path: Path,
) -> None:
    case, _, _ = _music_package_case(tmp_path)
    case.build()
    attestation = attest_package_v2(case.project_root, tmp_path / "music-att.json")

    def forbidden(_resolve: Any) -> Any:
        pytest.fail("plain stills are not qualified for native music OTIO")

    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        sha256(attestation),
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=forbidden,
    )
    assert result["status"] == "stopped_safely"
    assert result["nativeOtioMixedStillsQualified"] is False


def test_missing_music_package_still_completes_without_native_music(
    tmp_path: Path,
) -> None:
    case, _, _ = _music_package_case(tmp_path, missing=True)
    case.build()
    attestation = attest_package_v2(case.project_root, tmp_path / "missing-att.json")
    package = workflow_v2.load_verified_package_v2(attestation, sha256(attestation))
    assert all(event["kind"] != "music" for event in package.view["events"])
    assert not workflow_v2._requires_native_otio(package.view)
    adapter = _FakeAdapter()
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        sha256(attestation),
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=lambda _resolve: adapter,
    )
    assert result["status"] == "verified"
    assert "import_verified_otio" not in adapter.calls
    assert "place_event" in adapter.calls


@pytest.mark.parametrize("tamper", ["source", "track", "gain", "fade"])
def test_music_native_plan_refuses_changed_signed_source_track_or_mix(
    tmp_path: Path, tamper: str
) -> None:
    case, _, _ = _music_package_case(tmp_path)
    case.build()
    attestation = attest_package_v2(case.project_root, tmp_path / "music-att.json")
    original = workflow_v2.load_verified_package_v2(attestation, sha256(attestation))
    view = deepcopy(original.view)
    event = next(event for event in view["events"] if event["kind"] == "music")
    if tamper == "source":
        event["sourceId"] = view["sources"][0]["id"]
    elif tamper == "track":
        event["trackId"] = view["tracks"][0]["id"]
    elif tamper == "gain":
        event["musicTreatment"]["gainDb"] = -6
    else:
        event["musicTreatment"]["fadeInFrames"] = 0
    changed = workflow_v2.VerifiedPackageV2(
        original.root, original.manifest, view, original.attestation
    )
    with pytest.raises(workflow_v2.WorkflowV2Error, match="native OTIO"):
        workflow_v2._verify_native_otio_plan(changed)


@pytest.mark.parametrize("fade_out", [5, 12, 72])
def test_music_native_configuration_is_exact_and_reopened_readback_agrees(
    fade_out: int,
) -> None:
    adapter, item, view = _native_music_fixture()
    event = view["events"][0]
    if fade_out > 5:
        item.duration = 96
        item.source_end = 95
        adapter.timeline.GetEndFrame = lambda: 96
        view["timeline"]["durationFrames"] = 96
        for key in ("recordRange", "sourceRange"):
            event[key]["durationFrames"] = 96
        event["musicTreatment"].update({"fadeInFrames": 6, "fadeOutFrames": fade_out})
    adapter._configure_native_music(event)
    assert item.properties == {"AudioVolumeEnabled": True, "AudioVolume": -12}
    assert item.fades == {
        "FadeIn": event["musicTreatment"]["fadeInFrames"],
        "FadeOut": fade_out,
    }
    assert adapter.expected_properties[event["id"]] == item.properties
    assert adapter.expected_fades[event["id"]] == item.fades
    adapter.expected_source_ranges[event["id"]] = (0, item.source_end)
    adapter.expected_stamps[event["id"]] = "bound-event-stamp"
    item.AddMarker(0, "Cyan", "VERA v2 event", event["id"], 1, "bound-event-stamp")
    assert adapter.verify(view) == ()
    item.fades["FadeOut"] -= 1
    assert "event-music-fades" in adapter.verify(view)


def test_music_exclusive_end_requires_matching_source_times_and_speed() -> None:
    adapter, item, view = _native_music_fixture()
    event = view["events"][0]
    rate = {"numerator": 24, "denominator": 1}
    adapter._v2_timeline["frameRate"] = rate
    view["timeline"]["frameRate"] = rate
    item.source_end = 10
    item.GetSourceStartTime = lambda: 0.0
    item.GetSourceEndTime = lambda: 10 / 24
    item.GetSpeed = lambda: {"Percentage": 100.0}
    adapter._configure_native_music(event)
    adapter.expected_source_ranges[event["id"]] = (0, 9)
    adapter.expected_stamps[event["id"]] = "bound-event-stamp"
    item.AddMarker(0, "Cyan", "VERA v2 event", event["id"], 1, "bound-event-stamp")
    assert adapter.verify(view) == ()

    item.GetSourceEndTime = lambda: 11 / 24
    assert "event-source-end" in adapter.verify(view)
    with pytest.raises(workflow_v2.WorkflowV2Error, match="source trim"):
        adapter._configure_native_music(event)


_MUSIC_RATES = [(24000, 1001), (24, 1), (25, 1), (30, 1)]


_MUSIC_SOURCE_START = 5
_MUSIC_SOURCE_FRAMES = 10


def _music_at_rate(
    rate: tuple[int, int],
    *,
    end_exclusive: bool,
    start_seconds: Fraction | None = None,
    end_seconds: Fraction | None = None,
    speed: float = 100.0,
) -> tuple[Any, Any, dict[str, Any]]:
    """A source-bound A5 cue signed [5,15) whose reopened readback is controlled."""
    adapter, item, view = _native_music_fixture()
    event = view["events"][0]
    frame_rate = {"numerator": rate[0], "denominator": rate[1]}
    adapter._v2_timeline["frameRate"] = frame_rate
    view["timeline"]["frameRate"] = frame_rate
    event["sourceRange"] = {
        "startFrame": _MUSIC_SOURCE_START,
        "durationFrames": _MUSIC_SOURCE_FRAMES,
    }
    stop = _MUSIC_SOURCE_START + _MUSIC_SOURCE_FRAMES
    item.source_start = _MUSIC_SOURCE_START
    item.source_end = stop if end_exclusive else stop - 1
    first = Fraction(_MUSIC_SOURCE_START * rate[1], rate[0])
    last = Fraction(stop * rate[1], rate[0])
    wrong_start, wrong_end = start_seconds or first, end_seconds or last
    # Exact rational seconds, never a float quotient of the rate.
    item.GetSourceStartTime = lambda: float(wrong_start)
    item.GetSourceEndTime = lambda: float(wrong_end)
    item.GetSpeed = lambda: {"Percentage": speed}
    return adapter, item, view


def _verify_music(adapter: Any, item: Any, view: dict[str, Any]) -> tuple[str, ...]:
    event = view["events"][0]
    adapter.expected_source_ranges[event["id"]] = (
        _MUSIC_SOURCE_START,
        _MUSIC_SOURCE_START + _MUSIC_SOURCE_FRAMES - 1,
    )
    adapter.expected_stamps[event["id"]] = "bound-event-stamp"
    item.AddMarker(0, "Cyan", "VERA v2 event", event["id"], 1, "bound-event-stamp")
    return tuple(adapter.verify(view))


@pytest.mark.parametrize("end_exclusive", [True, False])
@pytest.mark.parametrize("rate", _MUSIC_RATES)
def test_music_source_range_is_exact_rational_at_each_measured_rate(
    rate: tuple[int, int], end_exclusive: bool
) -> None:
    adapter, item, view = _music_at_rate(rate, end_exclusive=end_exclusive)
    adapter._configure_native_music(view["events"][0])
    assert _verify_music(adapter, item, view) == ()


@pytest.mark.parametrize("end_exclusive", [True, False])
@pytest.mark.parametrize("rate", [(24000, 1001), (25, 1), (30, 1)])
def test_music_non_24_source_clock_must_match_for_both_end_conventions(
    rate: tuple[int, int], end_exclusive: bool
) -> None:
    stop = _MUSIC_SOURCE_START + _MUSIC_SOURCE_FRAMES
    wrong_clock: dict[str, dict[str, Any]] = {
        # The 24 fps quotient for the same frames: right frames, wrong clock.
        "wrong-end": {"end_seconds": Fraction(stop, 24)},
        "wrong-start": {"start_seconds": Fraction(_MUSIC_SOURCE_START, 24)},
        "wrong-speed": {"speed": 50.0},
    }
    expected = {
        "wrong-end": "event-source-end",
        "wrong-start": "event-source-start",
        "wrong-speed": "event-source-end",
    }
    for name, drift in wrong_clock.items():
        adapter, item, view = _music_at_rate(rate, end_exclusive=end_exclusive, **drift)
        with pytest.raises(workflow_v2.WorkflowV2Error, match="source trim"):
            adapter._configure_native_music(view["events"][0])
        assert item.properties == {}
        assert expected[name] in _verify_music(adapter, item, view)


@pytest.mark.parametrize("end_exclusive", [True, False])
def test_music_at_25_fps_refuses_inclusive_frames_with_a_24_fps_clock(
    end_exclusive: bool,
) -> None:
    # The review reproduction: a 25 fps cue signed [24,120) read back as frames
    # 24..119 with 24 fps times 1.0..5.0 must not verify.
    adapter, item, view = _native_music_fixture()
    event = view["events"][0]
    rate = {"numerator": 25, "denominator": 1}
    adapter._v2_timeline["frameRate"] = rate
    view["timeline"]["frameRate"] = rate
    event["sourceRange"] = {"startFrame": 24, "durationFrames": 96}
    event["recordRange"] = {"startFrame": 0, "durationFrames": 96}
    item.duration = 96
    item.source_start = 24
    item.source_end = 120 if end_exclusive else 119
    item.GetSourceStartTime = lambda: 1.0
    item.GetSourceEndTime = lambda: 5.0
    item.GetSpeed = lambda: {"Percentage": 100.0}
    with pytest.raises(workflow_v2.WorkflowV2Error, match="source trim"):
        adapter._configure_native_music(event)
    adapter.expected_source_ranges[event["id"]] = (24, 119)
    adapter.expected_stamps[event["id"]] = "bound-event-stamp"
    item.AddMarker(0, "Cyan", "VERA v2 event", event["id"], 1, "bound-event-stamp")
    assert {"event-source-start", "event-source-end"} & set(adapter.verify(view))


def test_music_24_fps_keeps_its_inclusive_end_without_source_times() -> None:
    # #574/#576 behaviour is unchanged: the default fixture has no time getters.
    adapter, _, view = _native_music_fixture()
    adapter._configure_native_music(view["events"][0])


@pytest.mark.parametrize("rate", [(30000, 1001), (50, 1), (60, 1), (48, 1)])
def test_music_exclusive_end_is_refused_at_unmeasured_rates(
    rate: tuple[int, int],
) -> None:
    _, item, _ = _native_music_fixture()
    item.GetSourceStartTime = lambda: 0.0
    item.GetSourceEndTime = lambda: float(Fraction(10 * rate[1], rate[0]))
    item.GetSpeed = lambda: {"Percentage": 100.0}
    assert not workflow_v2._music_exclusive_end_matches(item, rate, 0, 10, 10)


@pytest.mark.parametrize("rate", _MUSIC_RATES)
@pytest.mark.parametrize("has_video", [False, True])
@pytest.mark.parametrize("prepared", [False, True])
def test_music_rate_admission_requires_the_measured_picture_profile(
    rate: tuple[int, int], has_video: bool, prepared: bool
) -> None:
    kinds = ["video"] if has_video else ["still"]
    view = {
        "sources": [
            {"id": "picture", "kind": kinds[0]},
            {"id": "bed", "kind": "audio"},
        ],
        "events": [
            {"kind": "primary_visual", "sourceId": "picture"},
            {"kind": "music", "sourceId": "bed"},
        ],
    }
    prepared_sources = frozenset({"picture"}) if prepared else frozenset()
    admitted = workflow_v2._native_music_rate_qualified(rate, view, prepared_sources)
    # 24 fps keeps its #574/#576 profile (moving picture or prepared stills);
    # the other rates admit only prepared stills beside the music.
    assert admitted is (rate == (24, 1) or (prepared and not has_video))


@pytest.mark.parametrize("rate", _MUSIC_RATES)
@pytest.mark.parametrize("kind", ["still_credit", "quote_box", "lower_third"])
def test_music_rate_admission_refuses_an_unmeasured_graphic(
    rate: tuple[int, int], kind: str
) -> None:
    view = {
        "sources": [
            {"id": "picture", "kind": "still"},
            {"id": "graphic", "kind": "still"},
            {"id": "bed", "kind": "audio"},
        ],
        "events": [
            {"kind": "still_frame", "sourceId": "picture"},
            {"kind": kind, "sourceId": "graphic"},
            {"kind": "music", "sourceId": "bed"},
        ],
    }
    admitted = workflow_v2._native_music_rate_qualified(
        rate, view, frozenset({"picture"})
    )
    assert admitted is (rate == (24, 1))


@pytest.mark.parametrize("rate", [(30000, 1001), (50, 1), (60, 1)])
def test_music_rate_admission_refuses_every_other_rate(rate: tuple[int, int]) -> None:
    view = {
        "sources": [{"id": "picture", "kind": "still"}],
        "events": [{"kind": "music", "sourceId": "picture"}],
    }
    assert not workflow_v2._native_music_rate_qualified(
        rate, view, frozenset({"picture"})
    )


@pytest.mark.parametrize("rate", _MUSIC_RATES)
@pytest.mark.parametrize("build", [("21.2.0", "6"), ("21.1.1", "10"), ("21.2.0", "7")])
def test_music_beyond_24_fps_requires_the_measured_studio_build(
    rate: tuple[int, int], build: tuple[str, str]
) -> None:
    assert workflow_v2._native_music_build_qualified(rate, build) is (
        rate == (24, 1) or build == ("21.2.0", "6")
    )


@pytest.mark.parametrize(
    ("version", "build", "verified"), [("21.2.0", "6", True), ("21.1.1", "10", False)]
)
def test_music_at_25_fps_build_reaches_resolve_only_on_the_measured_build(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    version: str,
    build: str,
    verified: bool,
) -> None:
    # The default package fixture is a 25 fps timeline. Stand in only for the
    # picture-profile checks that the unit tests above cover separately.
    case, _, _ = _music_package_case(tmp_path)
    case.build()
    attestation = attest_package_v2(case.project_root, tmp_path / "music-att.json")
    digest = sha256(attestation)
    original = workflow_v2.load_verified_package_v2

    def prepared(path: Path, expected: str) -> Any:
        return replace(
            original(path, expected), prepared_motion_sources=frozenset({"x"})
        )

    monkeypatch.setattr(workflow_v2, "load_verified_package_v2", prepared)
    monkeypatch.setattr(workflow_v2, "_native_music_rate_qualified", lambda *_: True)
    monkeypatch.setattr(
        workflow_v2, "_native_otio_has_unqualified_plain_stills", lambda _view: False
    )

    class MusicAdapter(_FakeAdapter):
        def connected_facts(self) -> Any:
            self._call("connected_facts")
            return _Connected(version=version, build=build)

    adapter = MusicAdapter()
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=lambda _resolve: adapter,
    )
    assert (result["status"] == "verified") is verified
    assert ("import_verified_otio" in adapter.calls) is verified
    if not verified:
        # The guard is prewrite: the rejected build reaches no other adapter call.
        assert adapter.calls == ["connected_facts"]
        with pytest.raises(NeedsAction, match=r"needs measured Studio 21\.2 build 6"):
            build_timeline_once._require_workflow_status(result, "verified")


def test_music_at_25_fps_without_a_measured_picture_tells_the_user_why(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        workflow_v2, "_native_otio_has_unqualified_plain_stills", lambda _view: False
    )
    case, _, _ = _music_package_case(tmp_path)
    case.build()
    attestation = attest_package_v2(case.project_root, tmp_path / "music-att.json")
    adapter = _FakeAdapter()
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        sha256(attestation),
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=lambda _resolve: adapter,
    )
    assert adapter.calls == []
    with pytest.raises(NeedsAction, match="requires a measured Studio profile"):
        build_timeline_once._require_workflow_status(result, "verified")


@pytest.mark.parametrize(
    ("identity", "graphics", "sounds", "found"),
    [
        (("21.2.0", "6"), ["table"], ["music"], "a Table and Music"),
        (("21.2.0", "6"), ["quote_box"], ["music"], "a quote box and Music"),
        (("21.2.0", "6"), ["lower_third"], ["music"], "a lower third and Music"),
        (
            ("21.2.0", "6"),
            ["table", "quote_box"],
            ["music"],
            "a quote box and a Table and Music",
        ),
        (
            ("21.2.0", "6"),
            ["table"],
            ["row_audio"],
            "a Table and sounds added to a row",
        ),
        # The older build takes another branch; there only the Table is refused.
        (("21.1.1", "10"), ["table"], ["music"], "a Table and Music"),
        (("21.1.1", "10"), ["table", "quote_box"], ["music"], "a Table and Music"),
        (("21.1.0", "14"), ["table"], ["music"], "a Table and Music"),
    ],
)
def test_music_with_a_graphic_says_they_cannot_be_built_together_yet(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    identity: tuple[str, str],
    graphics: list[str],
    sounds: list[str],
    found: str,
) -> None:
    # The installed Table title has its own check, covered in test_table_native.
    monkeypatch.setattr(workflow_v2, "_require_native_tables", lambda _events: None)

    def configure(package: workflow_v2.VerifiedPackageV2) -> None:
        events = package.view["events"]
        audio = next(e for e in events if e["kind"] == "source_audio")
        audio.update(kind=sounds[0], gainDb=None)
        pictures = [e for e in events if e["kind"] == "primary_visual"]
        for picture, kind in zip(pictures, graphics, strict=False):
            picture["kind"] = kind

    result, adapter = _issue769_run(
        tmp_path,
        monkeypatch,
        identity,
        [],
        action="preflight",
        source_audio=True,
        configure_package=configure,
    )
    assert adapter.calls == ["connected_facts"]
    assert result["status"] == "stopped_safely"
    assert result["partialTargetRetained"] is False
    # What the build command prints.
    with pytest.raises(NeedsAction) as error:
        build_timeline_once._require_workflow_status(result, "preflight_passed")
    assert str(error.value) == (
        f"This script has {found}, which can't be built together yet. "
        "Remove one or the other and build again."
    )


@pytest.mark.parametrize(
    ("attribute", "mutated", "expected"),
    [
        ("gain", 0, "event-properties"),
        ("fade", 0, "event-music-fades"),
        ("start", 2, "event-record-range"),
        ("duration", 9, "event-record-range"),
        ("source-start", 1, "event-source-start"),
        ("source-end", 8, "event-source-end"),
        ("media", "substituted-source", "event-media-identity"),
        ("track", "Renamed A5", "track-name"),
    ],
)
def test_music_postreopen_fakes_detect_changed_a5_gain_fades_source_extent(
    attribute: str, mutated: Any, expected: str
) -> None:
    adapter, item, view = _native_music_fixture()
    event = view["events"][0]
    adapter._configure_native_music(event)
    adapter.expected_source_ranges[event["id"]] = (0, 9)
    adapter.expected_stamps[event["id"]] = "bound-event-stamp"
    item.AddMarker(0, "Cyan", "VERA v2 event", event["id"], 1, "bound-event-stamp")
    assert adapter.verify(view) == ()
    if attribute == "gain":
        item.properties["AudioVolume"] = mutated
    elif attribute == "fade":
        item.fades["FadeOut"] = mutated
    elif attribute == "start":
        item.start = mutated
    elif attribute == "duration":
        item.duration = mutated
    elif attribute == "source-start":
        item.source_start = mutated
    elif attribute == "source-end":
        item.source_end = mutated
    elif attribute == "media":
        item.media.GetMediaId = lambda: mutated
    elif attribute == "track":
        adapter.timeline.track_names[("audio", 5)] = mutated
    assert expected in adapter.verify(view)


@pytest.mark.parametrize("violation", ["slot", "source", "duration", "trim"])
def test_music_native_prewrite_guard_never_sets_properties_on_wrong_item(
    violation: str,
) -> None:
    adapter, item, view = _native_music_fixture()
    event = view["events"][0]
    if violation == "slot":
        adapter._v2_tracks = ({**view["tracks"][0], "index": 2},)
    elif violation == "source":
        item.media.GetMediaId = lambda: "other"
    elif violation == "duration":
        item.duration = 9
    else:
        item.source_end = 8
    with pytest.raises(workflow_v2.WorkflowV2Error, match="native music"):
        adapter._configure_native_music(event)
    assert item.properties == {}
    assert item.fades == {}


def test_loader_checks_closed_v2_handoff_without_parsing_otio(tmp_path: Path) -> None:
    attestation, digest, _ = _make_package(tmp_path)

    loaded = workflow_v2.load_verified_package_v2(attestation, digest)

    assert loaded.view["schemaVersion"] == "resolve-native-view/v2"
    assert loaded.view["events"][0]["v2Event"] == loaded.manifest["events"][0]


def test_strict_json_rejects_overflowing_float_exponent() -> None:
    with pytest.raises(workflow_v2.WorkflowV2Error, match="non-finite"):
        workflow_v2._strict_object(b'{"value":1e999}', "test JSON")


def test_loader_rejects_attestation_symlink_and_package_drift(tmp_path: Path) -> None:
    attestation, digest, value = _make_package(tmp_path)
    linked = tmp_path / "linked.json"
    linked.symlink_to(attestation)
    with pytest.raises(workflow_v2.WorkflowV2Error):
        workflow_v2.load_verified_package_v2(linked, digest)

    root = Path(value["packageDir"])
    next((root / "Media" / "Resolved").glob("*.mov")).write_bytes(b"changed")
    with pytest.raises(workflow_v2.WorkflowV2Error):
        workflow_v2.load_verified_package_v2(attestation, digest)


def test_composition_return_must_be_strictly_inside_root_event(
    tmp_path: Path,
) -> None:
    attestation, digest, _ = _make_package(tmp_path, return_frame=5)
    workflow_v2.load_verified_package_v2(attestation, digest)

    for frame in (0, 10):
        boundary_dir = tmp_path / f"boundary-{frame}"
        boundary_dir.mkdir()
        attestation, digest, _ = _make_package(boundary_dir, return_frame=frame)
        with pytest.raises(workflow_v2.WorkflowV2Error, match="interior"):
            workflow_v2.load_verified_package_v2(attestation, digest)


@pytest.mark.parametrize(
    ("composition", "track_by_id", "message"),
    [
        (
            {
                "topology": "primary_root_child_overlay",
                "primaryRootTrackId": "root",
                "childTrackIds": ["root"],
                "overlayTrackIds": ["child"],
                "rootContinuous": True,
                "returns": [],
            },
            {
                "root": {"id": "root", "kind": "video", "index": 1},
                "child": {"id": "child", "kind": "video", "index": 2},
            },
            "roles overlap",
        ),
        (
            {
                "topology": "primary_root_child_overlay",
                "primaryRootTrackId": "root",
                "childTrackIds": ["child"],
                "overlayTrackIds": ["child"],
                "rootContinuous": True,
                "returns": [],
            },
            {
                "root": {"id": "root", "kind": "video", "index": 1},
                "child": {"id": "child", "kind": "video", "index": 2},
            },
            "roles overlap",
        ),
        (
            {
                "topology": "primary_root_child_overlay",
                "primaryRootTrackId": "root",
                "childTrackIds": ["child"],
                "overlayTrackIds": ["overlay"],
                "rootContinuous": True,
                "returns": [],
            },
            {
                "root": {"id": "root", "kind": "video", "index": 2},
                "child": {"id": "child", "kind": "video", "index": 1},
                "overlay": {"id": "overlay", "kind": "video", "index": 3},
            },
            "child tracks must follow",
        ),
        (
            {
                "topology": "primary_root_child_overlay",
                "primaryRootTrackId": "root",
                "childTrackIds": ["child"],
                "overlayTrackIds": ["overlay"],
                "rootContinuous": True,
                "returns": [],
            },
            {
                "root": {"id": "root", "kind": "video", "index": 1},
                "child": {"id": "child", "kind": "video", "index": 3},
                "overlay": {"id": "overlay", "kind": "video", "index": 2},
            },
            "overlay tracks must follow",
        ),
    ],
)
def test_composition_roles_are_disjoint_and_index_ordered(
    composition: dict[str, Any],
    track_by_id: dict[str, dict[str, Any]],
    message: str,
) -> None:
    manifest = {
        "composition": composition,
        "timeline": {"durationFrames": 10},
    }
    view = {
        "events": [
            {
                "id": "root-event",
                "trackId": "root",
                "recordRange": {"startFrame": 0, "durationFrames": 10},
            }
        ]
    }

    with pytest.raises(workflow_v2.WorkflowV2Error, match=message):
        workflow_v2._validate_composition(manifest, view, track_by_id)


def test_public_builder_handoff_preserves_root_child_overlay_return(
    tmp_path: Path,
) -> None:
    case = make_package_case(
        tmp_path, scenario="root-child-overlay-return", rate="25fps"
    )

    built = case.build()
    verified = verify_v2_package(case.project_root)
    package_dir = case.project_root / "Builds" / built.build_id
    manifest = json.loads((package_dir / "timeline-manifest.json").read_text())
    view = json.loads((package_dir / "delivery-view.json").read_text())
    tracks = {track["id"]: track for track in view["tracks"]}

    assert verified.build_id == built.build_id
    assert verified.event_count > 0
    assert manifest["composition"]["returns"]
    workflow_v2._validate_composition(manifest, view, tracks)


@pytest.mark.parametrize(
    ("project_name", "allow_2997"), [("Review Project", False), (None, True)]
)
def test_2997_write_requires_named_project_and_its_own_opt_in(
    tmp_path: Path, project_name: str | None, allow_2997: bool
) -> None:
    attestation, digest, _ = _make_package(tmp_path, frame_rate=(30000, 1001))

    def forbidden(_resolve: Any) -> Any:
        pytest.fail("unqualified 29.97 build reached Resolve")

    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        allow_fractional_native=True,
        allow_unverified_2997=allow_2997,
        existing_project=project_name,
        adapter_factory=forbidden,
    )
    assert result["status"] == "stopped_safely"
    assert result["nativeRateQualified"] is False
    assert result["partialTargetRetained"] is False
    with pytest.raises(NeedsAction, match=r"29\.97 fps builds have not been checked"):
        build_timeline_once._require_workflow_status(result, "verified")


@pytest.mark.parametrize("rate", [24, 30])
def test_2997_opt_in_refuses_even_matching_integer_packages_and_projects(
    tmp_path: Path, rate: int
) -> None:
    attestation, digest, _ = _make_package(tmp_path, frame_rate=(rate, 1))
    sdk_adapter, project, manager = _existing_project_fixture()
    project.settings["timelineFrameRate"] = str(rate)

    class ExistingAdapter(_FakeAdapter):
        preflight_existing_project = staticmethod(
            sdk_adapter.preflight_existing_project
        )

    adapter = ExistingAdapter()
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="Local",
        adapter_factory=lambda _: adapter,
        existing_project=project.GetName(),
        allow_unverified_2997=True,
    )
    assert result["status"] == "stopped_safely"
    assert result["refusal"] == "--allow-unverified-2997 requires a 30000/1001 package."
    assert result["nativeRateQualified"] is False
    assert result["partialTargetRetained"] is False
    assert adapter.calls == []
    assert project.pool.bin_creates == project.pool.creates == manager.saves == 0


@pytest.mark.parametrize("open_rate", [29.97, "24", "30"])
def test_2997_existing_project_preflight_and_opt_in_check_real_settings(
    tmp_path: Path, open_rate: str | float
) -> None:
    attestation, digest, _ = _make_package(tmp_path, frame_rate=(30000, 1001))
    sdk_adapter, project, manager = _existing_project_fixture()
    project.settings["timelineFrameRate"] = open_rate

    class ExistingAdapter(_FakeAdapter):
        def preflight_existing_project(
            self, name: str, settings: dict[str, str], timeline: str
        ) -> None:
            self._call("existing")
            sdk_adapter.preflight_existing_project(name, settings, timeline)

    adapter = ExistingAdapter()
    preflight = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        adapter_factory=lambda _: adapter,
        existing_project=project.GetName(),
    )
    assert adapter.settings["timelineFrameRate"] == "29.97"
    assert adapter.calls == ["connected_facts", "probe", "existing"]
    matches = open_rate == 29.97
    assert preflight["status"] == ("preflight_passed" if matches else "stopped_safely")
    assert preflight["nativeRateQualified"] is False
    if matches:
        assert "have not been checked" in preflight["nativeRateLimitation"]
    assert project.pool.bin_creates == project.pool.creates == manager.saves == 0

    adapter.calls.clear()
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="Local",
        adapter_factory=lambda _: adapter,
        existing_project=project.GetName(),
        allow_unverified_2997=True,
    )
    if matches:
        assert result["status"] == "verified"
        assert adapter.calls.count("create_timeline") == 1
        assert "create_project" not in adapter.calls
        assert "configure_project" not in adapter.calls
        assert adapter.calls.index("save_close_reopen") < adapter.calls.index("verify")
    else:
        assert result["status"] == "stopped_safely"
        assert (
            result["refusal"] == "existing project rate or settings differ from script"
        )
        assert result["partialTargetRetained"] is False
        assert adapter.calls == ["connected_facts", "probe", "existing"]


def test_23976_build_runs_guarded_save_reopen_and_readback(tmp_path: Path) -> None:
    attestation, digest, _ = _make_package(tmp_path, fractional=True)
    preflight_adapter = _FakeAdapter()
    preflight = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        allow_fractional_native=True,
        adapter_factory=lambda _resolve: preflight_adapter,
    )
    assert preflight["status"] == "preflight_passed"
    assert preflight["nativeRateQualified"] is True
    assert "nativeRateLimitation" not in preflight
    assert preflight_adapter.settings["timelineFrameRate"] == "23.976"

    adapter = _FakeAdapter()
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        allow_fractional_native=True,
        adapter_factory=lambda _resolve: adapter,
    )

    assert result["status"] == "verified"
    assert result["nativeRateQualified"] is True
    assert adapter.settings["timelineFrameRate"] == "23.976"
    assert adapter.calls[:5] == [
        "connected_facts",
        "probe",
        "collision",
        "create_project",
        "target",
    ]
    assert adapter.calls[-2:] == ["save_close_reopen", "verify"]


@pytest.mark.parametrize("expected_rate", ["23.976", "29.97"])
@pytest.mark.parametrize("timeline_rate_preserved", [True, False])
def test_fractional_verify_checks_reopened_timeline_rate(
    expected_rate: str, timeline_rate_preserved: bool
) -> None:
    adapter, _item, view = _native_audio_fixture(-18)
    adapter.place_event(view["events"][0])
    adapter.expected_settings = {"timelineFrameRate": expected_rate}
    adapter.project.GetSetting = lambda _key: expected_rate
    adapter.timeline.GetSetting = lambda _key: (
        expected_rate if timeline_rate_preserved else "24"
    )

    expected = () if timeline_rate_preserved else ("timeline-frame-rate",)
    assert adapter.verify(view) == expected


@pytest.mark.parametrize(
    ("rate", "reopened_rate", "ok"),
    [
        ((25, 1), "25", True),
        ((25, 1), "24", False),
        ((25, 1), "30", False),
        ((30, 1), "30", True),
        ((30, 1), "24", False),
        ((30, 1), "25", False),
    ],
)
def test_integer_music_rates_verify_reopened_timeline_rate(
    rate: tuple[int, int], reopened_rate: str, ok: bool
) -> None:
    adapter, _item, view = _native_audio_fixture(-18)
    adapter.place_event(view["events"][0])
    adapter.expected_settings = {"timelineFrameRate": str(rate[0])}
    adapter.project.GetSetting = lambda _key: str(rate[0])
    adapter.timeline.GetSetting = lambda _key: reopened_rate
    expected = () if ok else ("timeline-frame-rate",)
    assert adapter.verify(view) == expected


@pytest.mark.parametrize("rate", [(24000, 1001), (25, 1), (30, 1)])
def test_music_source_time_one_pcm_sample_off_is_refused(rate: tuple[int, int]) -> None:
    sample = Fraction(1, 48_000)
    first = Fraction(_MUSIC_SOURCE_START * rate[1], rate[0])
    last = Fraction((_MUSIC_SOURCE_START + _MUSIC_SOURCE_FRAMES) * rate[1], rate[0])
    for start, end, expected in (
        (first - sample, None, "event-source-start"),
        (None, last + sample, "event-source-end"),
    ):
        adapter, item, view = _music_at_rate(
            rate, end_exclusive=True, start_seconds=start, end_seconds=end
        )
        assert expected in _verify_music(adapter, item, view)


@pytest.mark.parametrize(
    ("shift", "stretch"), [(0.25, 0.0), (0.0, 0.25), (0.0, -0.001), (0.25, -0.25)]
)
@pytest.mark.parametrize("rate", _MUSIC_RATES)
def test_music_record_range_between_frames_is_refused(
    rate: tuple[int, int], shift: float, stretch: float
) -> None:
    # Resolve rounds these to whole frames unless asked for subframes (#658).
    adapter, item, view = _music_at_rate(rate, end_exclusive=True)
    start, duration = item.start, item.duration
    item.GetStart = lambda subframe=False: start + shift if subframe else start
    item.GetDuration = lambda subframe=False: (
        duration + stretch if subframe else duration
    )
    with pytest.raises(workflow_v2.WorkflowV2Error, match="between frames"):
        adapter._configure_native_music(view["events"][0])
    assert item.properties == {} and item.fades == {}
    assert _verify_music(adapter, item, view) == ("event-record-range",)


@pytest.mark.parametrize("rate", [(24000, 1001), (25, 1), (30, 1)])
def test_music_source_start_frame_must_be_an_int_not_bool(
    rate: tuple[int, int],
) -> None:
    adapter, item, view = _music_at_rate(rate, end_exclusive=True)
    view["events"][0]["sourceRange"]["startFrame"] = 0
    item.source_start = False
    item.GetSourceStartTime = lambda: 0.0
    stop = _MUSIC_SOURCE_FRAMES
    item.GetSourceEndTime = lambda: float(Fraction(stop * rate[1], rate[0]))
    item.source_end = stop
    adapter.expected_source_ranges[view["events"][0]["id"]] = (0, stop - 1)
    adapter.expected_stamps[view["events"][0]["id"]] = "bound-event-stamp"
    item.AddMarker(
        0, "Cyan", "VERA v2 event", view["events"][0]["id"], 1, "bound-event-stamp"
    )
    assert "event-source-start" in adapter.verify(view)


def test_native_prepare_default_bed_is_five_seconds_only_23976_is_longer() -> None:
    import importlib.util

    spec = importlib.util.spec_from_file_location(
        "issue586_native_prepare",
        Path(__file__).resolve().parents[1] / "scripts/issue586_native_prepare.py",
    )
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module._music_samples(Fraction(24, 1)) == 48_000 * 5
    assert module._music_samples(Fraction(25, 1)) == 48_000 * 5
    assert module._music_samples(Fraction(30, 1)) == 48_000 * 5
    assert module._music_samples(Fraction(24000, 1001)) == 48_000 * 6


@pytest.mark.parametrize("existing_project", [None, "Review Project"])
def test_23976_native_rate_is_opt_in_and_defaults_to_refusal(
    tmp_path: Path, existing_project: str | None
) -> None:
    attestation, digest, _ = _make_package(tmp_path, fractional=True)
    preflight_adapter = _FakeAdapter()
    preflight = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        adapter_factory=lambda _resolve: preflight_adapter,
    )
    assert preflight["status"] == "preflight_passed"
    assert preflight["nativeRateQualified"] is False
    assert preflight["nativeRateLimitation"] == (
        "24000/1001 is not natively qualified."
    )
    assert "timelineFrameRate" not in preflight_adapter.settings

    called = False

    def forbidden(_resolve: Any) -> Any:
        nonlocal called
        called = True
        raise AssertionError("default fractional build reached Resolve")

    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=forbidden,
        existing_project=existing_project,
        allow_unverified_2997=existing_project is not None,
    )
    assert result["status"] == "stopped_safely"
    assert result["nativeRateQualified"] is False
    assert called is False


def test_decimal_2997_fraction_is_rejected_before_adapter(tmp_path: Path) -> None:
    attestation, digest, _ = _make_package(tmp_path, frame_rate=(2997, 100))
    called = False

    def forbidden(_resolve: Any) -> Any:
        nonlocal called
        called = True
        raise AssertionError("unsupported rate reached Resolve")

    result = workflow_v2.run_workflow_delivery_v2(
        object(), attestation, digest, adapter_factory=forbidden
    )

    assert result["status"] == "stopped_safely"
    assert called is False


@pytest.mark.parametrize(
    ("feature", "refusal"),
    [
        ("music", "whole-timeline native OTIO is unsafe inside an existing project"),
        (
            "image_motion",
            "whole-timeline native OTIO is unsafe inside an existing project",
        ),
        ("row_audio", workflow_v2._ROW_AUDIO_RATE_REFUSAL),
        ("transition", "native Cross Dissolve is unqualified at 29.97 fps"),
        ("wipe", "Edge Wipe is unavailable"),
    ],
)
def test_2997_opt_in_preserves_native_feature_refusals(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, feature: str, refusal: str
) -> None:
    attestation, digest, _ = _make_package(
        tmp_path,
        frame_rate=(30000, 1001),
        source_audio=feature in {"music", "row_audio"},
    )
    package = workflow_v2.load_verified_package_v2(attestation, digest)
    # Feed the qualified write-route checks the feature plans after verification.
    if feature in {"music", "row_audio"}:
        sound = next(e for e in package.view["events"] if e["kind"] == "source_audio")
        sound["kind"] = feature
    elif feature == "image_motion":
        package.view["sources"][0]["kind"] = "still"
        package.view["events"][0]["pictureTreatment"] = {
            "kind": "still_frame",
            "framingPolicy": "contain",
            "imageMotion": {"mode": "none"},
        }
    else:
        package.manifest["transitions"] = [
            _issue1034_wipe() if feature == "wipe" else _issue769_two_sided(boundary=72)
        ]
    monkeypatch.setattr(workflow_v2, "load_verified_package_v2", lambda *_: package)
    adapter = _FakeAdapter()
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="Local",
        existing_project="Review Project",
        allow_unverified_2997=True,
        adapter_factory=lambda _: adapter,
    )
    assert result["status"] == "stopped_safely"
    assert result["partialTargetRetained"] is False
    assert refusal in result["refusal"]
    assert set(adapter.calls) <= {"connected_facts"}


def test_view_frame_rate_must_match_verified_manifest(tmp_path: Path) -> None:
    attestation, digest, _ = _make_package(
        tmp_path, frame_rate=(25, 1), view_frame_rate=(24, 1)
    )
    called = False

    def forbidden(_resolve: Any) -> Any:
        nonlocal called
        called = True
        raise AssertionError("mismatched view rate reached Resolve")

    result = workflow_v2.run_workflow_delivery_v2(
        object(), attestation, digest, adapter_factory=forbidden
    )

    assert result["status"] == "stopped_safely"
    assert called is False


def test_build_authorization_order_and_private_marker_text_redaction(
    tmp_path: Path,
) -> None:
    attestation, digest, _ = _make_package(tmp_path)
    adapter = _FakeAdapter()
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=lambda _resolve: adapter,
    )
    assert result["status"] == "verified"
    assert adapter.calls[:5] == [
        "connected_facts",
        "probe",
        "collision",
        "create_project",
        "target",
    ]
    assert adapter.calls.count("place_event") == 1
    assert adapter.calls.count("add_marker") == 1
    assert "PRIVATE marker text" not in json.dumps(result)


def test_changed_packaged_media_after_preflight_refuses_before_native_call(
    tmp_path: Path,
) -> None:
    attestation, digest, value = _make_package(tmp_path)
    preflight = workflow_v2.run_workflow_delivery_v2(
        object(), attestation, digest, adapter_factory=lambda _: _FakeAdapter()
    )
    assert preflight["status"] == "preflight_passed"

    media = next((Path(value["packageDir"]) / "Media" / "Resolved").glob("*.mov"))
    media.write_bytes(media.read_bytes() + b"changed-after-packaging")
    adapter = _FakeAdapter()
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=lambda _: adapter,
    )
    assert result["status"] == "stopped_safely"
    assert result["verified"] is False
    assert result["partialTargetRetained"] is False
    assert result["reasonCode"] == "package_changed"
    assert adapter.calls == []


@pytest.mark.parametrize("created", [True, False])
def test_create_project_without_media_pool_retains_named_partial_target(
    tmp_path: Path, created: bool
) -> None:
    attestation, digest, target = _make_package(tmp_path)
    calls: list[str] = []

    def create(name: str) -> object | None:
        calls.append(name)
        return SimpleNamespace(GetMediaPool=lambda: None) if created else None

    class FakeSdkAdapter(workflow_v2.PublicResolveAdapter):
        def probe(self, settings: Mapping[str, str]) -> tuple[str, ...]:
            self.manager = SimpleNamespace(
                GetProjectListInCurrentFolder=lambda: [], CreateProject=create
            )
            return ()

    result = workflow_v2.run_workflow_delivery_v2(
        SimpleNamespace(
            GetProductName=lambda: "DaVinci Resolve Studio",
            GetVersion=lambda: [21, 1, 1, 10, ""],
        ),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=FakeSdkAdapter,
    )
    assert calls == [target["projectName"]]
    assert result["status"] == "mutation_failed"
    assert result["verified"] is False
    assert result["projectName"] == target["projectName"]
    assert result.get("reasonCode") == ("stopped_partway" if created else None)


def test_media_tamper_during_read_only_preflight_refuses_before_first_native_write(
    tmp_path: Path,
) -> None:
    attestation, digest, value = _make_package(tmp_path)
    media = next((Path(value["packageDir"]) / "Media" / "Resolved").glob("*.mov"))

    class ChangingPreflight(_FakeAdapter):
        def probe(self, settings: Any) -> tuple[str, ...]:
            result = super().probe(settings)
            media.write_bytes(media.read_bytes() + b"changed-during-preflight")
            return result

    adapter = ChangingPreflight()
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=lambda _: adapter,
    )
    assert "probe" in adapter.calls
    assert result["status"] == "stopped_safely"
    assert result["verified"] is False
    assert result["partialTargetRetained"] is False
    assert "create_project" not in adapter.calls
    assert "import_media" not in adapter.calls


@pytest.mark.parametrize("change_during", ["place_event", "verify"])
def test_mid_build_media_swap_after_native_readback_cannot_verify(
    tmp_path: Path, change_during: str
) -> None:
    attestation, digest, value = _make_package(tmp_path)
    media = next((Path(value["packageDir"]) / "Media" / "Resolved").glob("*.mov"))

    class ChangingAdapter(_FakeAdapter):
        def _call(self, name: str) -> None:
            super()._call(name)
            if name == change_during:
                media.write_bytes(media.read_bytes() + b"swapped-during-native")

    adapter = ChangingAdapter()
    observed: list[tuple[str, bool]] = []
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=lambda _: adapter,
        stage_observer=lambda label, _seconds, succeeded: observed.append(
            (label, succeeded)
        ),
    )
    assert "place_event" in adapter.calls
    assert "save_close_reopen" in adapter.calls
    assert "verify" in adapter.calls
    assert result["status"] == "mutation_failed"
    assert result["verified"] is False
    assert result["partialTargetRetained"] is True
    assert result["reasonCode"] == "stopped_partway"
    assert result["failureStage"] == "final package validation"
    assert observed[-1] == ("verify", False)


@pytest.mark.parametrize("visual_event_count", [1, 7])
def test_build_deep_package_loads_do_not_scale_with_placed_clips(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, visual_event_count: int
) -> None:
    attestation, digest, _ = _make_package(
        tmp_path, visual_event_count=visual_event_count
    )
    real_loader = workflow_v2.load_verified_package_v2
    loads = 0

    def counted_loader(
        path: Path, expected_digest: str
    ) -> workflow_v2.VerifiedPackageV2:
        nonlocal loads
        loads += 1
        return real_loader(path, expected_digest)

    monkeypatch.setattr(workflow_v2, "load_verified_package_v2", counted_loader)
    adapter = _FakeAdapter()
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=lambda _: adapter,
    )
    assert result["status"] == "verified"
    assert adapter.calls.count("place_event") == visual_event_count
    assert adapter.calls.count("target") >= visual_event_count + 9
    assert loads == 3  # entry, first write, and post-readback; never per clip


def test_marker_metadata_is_preflightable_and_redacted(tmp_path: Path) -> None:
    attestation, digest, _ = _make_package(tmp_path)
    result = workflow_v2.run_workflow_delivery_v2(
        object(), attestation, digest, adapter_factory=lambda _resolve: _FakeAdapter()
    )

    assert result["status"] == "preflight_passed"
    assert result["nativeSubtitleTracksQualified"] is True
    assert "PRIVATE marker text" not in json.dumps(result)


def test_native_subtitle_tracks_refuse_before_adapter_creation(tmp_path: Path) -> None:
    attestation, digest, _ = _make_package(
        tmp_path, marker_track_kind="subtitle", marker_track_index=1
    )
    called = False

    def forbidden(_resolve: Any) -> Any:
        nonlocal called
        called = True
        raise AssertionError("unqualified subtitle track reached Resolve")

    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=forbidden,
    )

    assert result["status"] == "stopped_safely"
    assert result["nativeSubtitleTracksQualified"] is False
    assert result["partialTargetRetained"] is False
    assert called is False


@pytest.mark.parametrize("motion_bearing", [False, True])
def test_native_source_audio_is_refused_before_adapter_creation(
    tmp_path: Path, motion_bearing: bool
) -> None:
    treatment = (
        {
            "kind": "still_frame",
            "pictureKind": "image",
            "framingPolicy": "contain",
            "imageMotion": {"mode": "none"},
        }
        if motion_bearing
        else None
    )
    attestation, digest, _ = _make_package(
        tmp_path, source_audio=True, picture_treatment=treatment
    )
    called = False

    def forbidden(_resolve: Any) -> Any:
        nonlocal called
        called = True
        raise AssertionError("unqualified sidecar reached adapter")

    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=forbidden,
    )
    assert result["status"] == "stopped_safely"
    assert called is False
    assert result["sourceAudioNativeQualified"] is False


def test_fractional_source_audio_uses_the_reopened_direct_v2_route(
    tmp_path: Path,
) -> None:
    attestation, digest, _ = _make_package(tmp_path, fractional=True, source_audio=True)

    class Studio212Adapter(_FakeAdapter):
        def connected_facts(self) -> Any:
            self._call("connected_facts")
            return _Connected(version="21.2.0", build="6")

    preflight_adapter = Studio212Adapter()
    preflight = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        allow_fractional_native=True,
        adapter_factory=lambda _resolve: preflight_adapter,
    )
    assert preflight["status"] == "preflight_passed"
    assert preflight["nativeRateQualified"] is True
    assert preflight["sourceAudioNativeQualified"] is True

    adapter = Studio212Adapter()
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        allow_fractional_native=True,
        adapter_factory=lambda _resolve: adapter,
    )
    assert result["status"] == "verified", (
        result.get("failureStage"),
        result.get("failureType"),
    )
    assert result["sourceAudioNativeQualified"] is True
    assert adapter.calls.count("place_event") == 2
    assert adapter.calls[-2:] == ["save_close_reopen", "verify"]


def test_fractional_source_audio_requires_the_qualified_connected_build(
    tmp_path: Path,
) -> None:
    attestation, digest, _ = _make_package(tmp_path, fractional=True, source_audio=True)
    adapter = _FakeAdapter()

    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        allow_fractional_native=True,
        adapter_factory=lambda _resolve: adapter,
    )

    assert result["status"] == "stopped_safely"
    assert result["sourceAudioNativeQualified"] is False
    assert "probe" not in adapter.calls
    assert "create_project" not in adapter.calls


@pytest.mark.parametrize("route", ["existing_project", "otio"])
def test_fractional_source_audio_rejects_existing_and_otio_routes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, route: str
) -> None:
    attestation, digest, _ = _make_package(tmp_path, fractional=True, source_audio=True)
    kwargs: dict[str, Any] = {}
    if route == "existing_project":
        kwargs["existing_project"] = "Review Project"
    else:
        monkeypatch.setattr(workflow_v2, "_requires_native_otio", lambda _view: True)
    called = False

    def forbidden(_resolve: Any) -> Any:
        nonlocal called
        called = True
        raise AssertionError("unsupported source-audio route reached Resolve")

    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        allow_fractional_native=True,
        adapter_factory=forbidden,
        **kwargs,
    )

    assert result["status"] == "stopped_safely"
    assert result["sourceAudioNativeQualified"] is False
    assert called is False


def test_fractional_source_audio_requires_full_matched_record_geometry(
    tmp_path: Path,
) -> None:
    attestation, digest, _ = _make_package(
        tmp_path,
        fractional=True,
        source_audio=True,
        source_audio_record_start=1,
        source_audio_record_duration=9,
    )
    called = False

    def forbidden(_resolve: Any) -> Any:
        nonlocal called
        called = True
        raise AssertionError("unmatched source-audio range reached Resolve")

    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        allow_fractional_native=True,
        adapter_factory=forbidden,
    )

    assert result["status"] == "stopped_safely"
    assert result["sourceAudioNativeQualified"] is False
    assert called is False


@pytest.mark.parametrize(
    ("policy", "gain_db", "expected_status"),
    [
        ("full", -0.1, "preflight_passed"),
        ("quiet", -0.1, "stopped_safely"),
        ("full", -0.2, "stopped_safely"),
    ],
)
def test_source_audio_preflight_allows_only_approved_headroom_pair(
    tmp_path: Path,
    policy: str,
    gain_db: int | float,
    expected_status: str,
) -> None:
    attestation, digest, _ = _make_package(
        tmp_path,
        source_audio=True,
        source_audio_gain=gain_db,
        source_audio_policy=policy,
    )
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        adapter_factory=lambda _resolve: _FakeAdapter(),
    )

    assert result["status"] == expected_status


@pytest.mark.parametrize("gain_db", [-18, -0.1, 0])
def test_native_audio_adapter_writes_and_reads_back_policy_gain(
    gain_db: int | float,
) -> None:
    adapter, item, view = _native_audio_fixture(gain_db)
    event = view["events"][0]

    adapter.place_event(event)

    assert adapter.pool.infos[0]["mediaType"] == 2
    assert item.properties == {"AudioVolumeEnabled": True, "AudioVolume": gain_db}
    assert adapter.expected_properties[event["id"]] == item.properties


def test_native_audio_reopened_gain_discrepancy_is_reported() -> None:
    adapter, item, view = _native_audio_fixture(-18)
    event = view["events"][0]
    adapter.place_event(event)

    # Resolve accepted the write, but the saved/reopened item reports Full.
    item.properties["AudioVolume"] = 0

    assert adapter.verify(view) == ("event-properties",)


def test_fractional_standalone_audio_exclusive_end_requires_exact_edges() -> None:
    adapter, item, view = _native_audio_fixture(-18)
    view["timeline"]["frameRate"] = {"numerator": 24000, "denominator": 1001}
    adapter.place_event(view["events"][0])

    item.source_end = 10
    item.GetSourceStartTime = lambda: 0
    item.GetSourceEndTime = lambda: 10 * 1001 / 24_000
    item.GetSpeed = lambda: {"Percentage": 100}
    assert adapter.verify(view) == ()

    item.GetSourceEndTime = lambda: 10 * 1001 / 24_000 - 2 / 48_000
    assert adapter.verify(view) == ("event-source-end",)


def test_native_readback_captures_uid_from_reopened_matched_item() -> None:
    adapter, item, view = _native_audio_fixture(-18)
    adapter.place_event(view["events"][0])
    adapter._capture_row_map = True
    item.GetUniqueId = lambda: "reopened-item-uid"
    adapter.project.GetUniqueId = lambda: "reopened-project-uid"
    adapter.timeline.GetUniqueId = lambda: "reopened-timeline-uid"
    adapter.expected_project_id = "reopened-project-uid"
    adapter.expected_timeline_id = "reopened-timeline-uid"

    assert adapter.verify(view) == ()
    observation = adapter.reopened_row_observation()
    assert observation == {
        "resolveProjectId": "reopened-project-uid",
        "timelineId": "reopened-timeline-uid",
        "observed": [
            {
                "eventId": view["events"][0]["id"],
                "resolveItemId": "reopened-item-uid",
                "trackId": "audio-track",
                "trackKind": "audio",
                "trackIndex": 1,
                "startFrame": 0,
                "durationFrames": 10,
                "name": None,
                "mediaId": "media-id",
                "sourceStartFrame": item.source_start,
                "sourceEndFrame": item.source_end,
            }
        ],
    }
    adapter.timeline.GetUniqueId = lambda: "switched-timeline-uid"
    with pytest.raises(workflow_v2.WorkflowV2Error, match="identity differs"):
        adapter.reopened_row_observation()


@pytest.mark.parametrize("uid", [None, "", 42])
def test_reopened_item_uid_unavailable_refuses_verified_map(uid: Any) -> None:
    adapter, item, view = _native_audio_fixture(-18)
    adapter.place_event(view["events"][0])
    adapter._capture_row_map = True
    item.GetUniqueId = lambda: uid
    assert adapter.verify(view) == ("event-item-identity",)
    assert adapter._reopened_row_items == []


def test_reopened_item_stamp_or_geometry_mismatch_discards_uid_observation() -> None:
    adapter, item, view = _native_audio_fixture(-18)
    adapter.place_event(view["events"][0])
    adapter._capture_row_map = True
    item.GetUniqueId = lambda: "reopened-item-uid"
    item.marker_custom_data = "wrong-event-stamp"
    assert adapter.verify(view) == ("event-custom-data",)
    assert adapter._reopened_row_items == []
    item.marker_custom_data = adapter.expected_stamps[view["events"][0]["id"]]
    item.start = 1
    assert adapter.verify(view) == ("event-record-range",)
    assert adapter._reopened_row_items == []


@pytest.mark.parametrize("stray_slot", [2, 3])
def test_readback_checks_undeclared_and_declared_empty_track_slots(
    stray_slot: int,
) -> None:
    adapter, item, view = _native_audio_fixture(-18)
    timeline = adapter.timeline
    timeline.track_counts["audio"] = 3
    timeline.track_names[("audio", 3)] = "Declared Empty"
    timeline.items_by_track[("audio", stray_slot)] = [item]
    view["tracks"].append(
        {"id": "declared-empty", "kind": "audio", "index": 3, "name": "Declared Empty"}
    )
    adapter._v2_tracks = tuple(view["tracks"])

    assert adapter.verify(view) == ("event-count",)


@pytest.mark.parametrize(
    ("field", "changed"),
    [
        ("name", "Changed marker name"),
        ("note", "Changed marker note"),
        ("color", "Blue"),
        ("duration", 2),
    ],
)
def test_readback_checks_marker_properties(field: str, changed: Any) -> None:
    adapter, _item, view = _native_audio_fixture(-18)
    marker = {
        "id": "script-marker",
        "frame": 5,
        "color": "YELLOW",
        "name": "Script note",
        "note": "Private source text",
        "provenance": {"eventId": "script-marker"},
    }
    adapter.add_v2_marker(marker)
    adapter.timeline.markers[5][field] = changed

    assert adapter.verify(view) == ("marker-properties",)


def test_source_audio_projection_must_match_record_duration(tmp_path: Path) -> None:
    attestation, digest, _ = _make_package(
        tmp_path, source_audio=True, source_audio_range_duration=9
    )
    called = False

    def forbidden(_resolve: Any) -> Any:
        nonlocal called
        called = True
        raise AssertionError("invalid source-audio range reached Resolve")

    result = workflow_v2.run_workflow_delivery_v2(
        object(), attestation, digest, adapter_factory=forbidden
    )
    assert result["status"] == "stopped_safely"
    assert called is False


def test_slate_metadata_is_preflightable_but_native_build_refuses(
    tmp_path: Path,
) -> None:
    attestation, digest, _ = _make_package(
        tmp_path,
        picture_treatment={
            "kind": "slate",
            "purpose": "unresolved",
            "text": "PRIVATE authored slate text",
        },
    )
    adapter = _FakeAdapter()
    preflight = workflow_v2.run_workflow_delivery_v2(
        object(), attestation, digest, adapter_factory=lambda _resolve: adapter
    )
    assert preflight["status"] == "preflight_passed"
    assert preflight["nativePictureTreatmentsQualified"] is False

    called = False

    def forbidden(_resolve: Any) -> Any:
        nonlocal called
        called = True
        raise AssertionError("unrendered authored slate reached Resolve")

    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=forbidden,
    )
    assert result["status"] == "stopped_safely"
    assert called is False
    assert "PRIVATE authored slate text" not in json.dumps(result)


def test_still_frame_cover_is_preflightable_but_not_native_qualified(
    tmp_path: Path,
) -> None:
    attestation, digest, _ = _make_package(
        tmp_path,
        picture_treatment={
            "kind": "still_frame",
            "pictureKind": "image",
            "framingPolicy": "cover",
        },
    )
    preflight = workflow_v2.run_workflow_delivery_v2(
        object(), attestation, digest, adapter_factory=lambda _resolve: _FakeAdapter()
    )
    assert preflight["status"] == "preflight_passed"
    assert preflight["nativePictureTreatmentsQualified"] is False


def test_unsupported_picture_treatment_fails_before_adapter(tmp_path: Path) -> None:
    attestation, digest, _ = _make_package(
        tmp_path,
        picture_treatment={"kind": "unsupported", "value": "unknown"},
    )
    called = False

    def forbidden(_resolve: Any) -> Any:
        nonlocal called
        called = True
        return _FakeAdapter()

    result = workflow_v2.run_workflow_delivery_v2(
        object(), attestation, digest, adapter_factory=forbidden
    )
    assert result["status"] == "stopped_safely"
    assert called is False


@pytest.mark.parametrize(
    "mode", ["legacy", "wide", "tight", "refused", "readback", "invalid", "bars"]
)
def test_video_source_with_still_treatment_gets_still_composition_properties(
    mode: str,
) -> None:
    calls: list[str] = []

    class Item:
        def __init__(self) -> None:
            self.properties: dict[str, Any] = {}
            self.property_calls: list[dict[str, Any]] = []

        def AddMarker(self, *_args: Any) -> bool:
            return True

        def SetProperties(self, properties: dict[str, Any]) -> bool:
            calls.append("scaling" if "Scaling" in properties else "properties")
            self.property_calls.append(dict(properties))
            if mode == "refused" and "ZoomX" in properties:
                return False
            self.properties.update(properties)
            if mode == "readback" and "ZoomX" in properties:
                self.properties["ZoomX"] = 1.0
            if "Scaling" in properties:
                self.properties["AnchorPointX"] = 1119.12568
                self.properties["AnchorPointY"] = 629.507
            for key in ("AnchorPointX", "AnchorPointY"):
                if key in properties:
                    self.properties[key] = properties[key] * 1.1657559198542806
            return True

        def GetProperties(self) -> dict[str, Any]:
            return self.properties

    class Pool:
        def __init__(self, item: Item) -> None:
            self.item = item
            self.infos: list[dict[str, Any]] = []

        def AppendToTimeline(self, infos: list[dict[str, Any]]) -> list[Item]:
            self.infos = infos
            return [self.item]

    item = Item()
    pool = Pool(item)
    adapter: Any = workflow_v2.PublicResolveAdapter.__new__(
        workflow_v2.PublicResolveAdapter
    )
    adapter.resolve = SimpleNamespace(SCALE_FIT="fit", COMPOSITE_NORMAL="normal")
    adapter.assert_current_target = lambda: calls.append("target")
    adapter.media_by_source = {"source": object()}
    adapter.pool = pool
    adapter._v2_sources = {"source": {"kind": "video"}}
    adapter._v2_tracks = ({"id": "video-track", "kind": "video", "index": 1},)
    adapter._v2_timeline = {
        "width": 1920,
        "height": 1080,
        "frameRate": {"numerator": 24, "denominator": 1},
    }
    adapter.expected_events = {}
    adapter.expected_stamps = {}
    adapter.expected_properties = {}
    adapter.expected_source_ranges = {}
    adapter.timeline_marker_stamps = {}
    event: dict[str, Any] = {
        "id": "still-event",
        "kind": "primary_visual",
        "sourceId": "source",
        "trackId": "video-track",
        "trackKind": "video",
        "recordRange": {"startFrame": 0, "durationFrames": 10},
        "sourceRange": {"startFrame": 3, "durationFrames": 10},
        "v2Event": {"eventId": "still-event"},
        "gainDb": None,
        "pictureTreatment": {
            "kind": "still",
            "composition": {
                "framingPolicy": "contain",
                "horizontalAlignment": "center",
                "verticalAlignment": "center",
                "backgroundColor": "#000000",
                "motionPreset": "none",
            },
        },
    }

    marks: list[tuple[Any, ...]] = []
    if mode != "legacy":
        # The new crop cases exercise the real still-source Append branch,
        # including its temporary source marks and cleanup.
        def mark(*args: Any) -> bool:
            marks.append(args)
            return True

        adapter.media_by_source["source"] = SimpleNamespace(
            GetClipProperty=lambda name: "24" if name == "FPS" else None,
            SetMarkInOut=mark,
            ClearMarkInOut=mark,
        )
        adapter._v2_sources["source"]["kind"] = "still"
        event["kind"] = "placeholder"
        event["sourceRange"] = {"startFrame": 0, "durationFrames": 10}
        crop: dict[str, Any] = {
            "framing": "wide",
            "zoomPercent": 100,
            "centerX": 0.5,
            "centerY": 0.5,
        }
        if mode != "wide":
            crop = {
                "framing": "tight",
                "zoomPercent": 240,
                "centerX": 0.48,
                "centerY": 0.27,
            }
        event["pictureTreatment"]["reference"] = {"width": 1920, "height": 1080}
        event["pictureTreatment"]["composition"]["presenterCrop"] = crop
        if mode == "invalid":
            crop["zoomPercent"] = 301
        if mode == "bars":
            event["barRemoval"] = {"decision": "apply", "zoom": 1.2}
    failures = {
        "refused": "rejected v2 event properties",
        "readback": "did not retain v2 event properties",
        "invalid": "invalid presenter crop geometry",
        "bars": "cannot combine with bar removal",
    }
    if mode in failures:
        with pytest.raises(workflow_v2.WorkflowV2Error, match=failures[mode]):
            adapter.place_event(event)
        if mode in {"invalid", "bars"}:
            assert pool.infos == []
        return

    adapter.place_event(event)

    expected = (
        {"ZoomX": 2.4, "ZoomY": 2.4, "Pan": 92.16, "Tilt": -596.16}
        if mode == "tight"
        else {"ZoomX": 1.0, "ZoomY": 1.0, "Pan": 0.0, "Tilt": 0.0}
    )
    assert {key: item.properties[key] for key in expected} == pytest.approx(expected)
    assert {
        key: adapter.expected_properties["still-event"][key] for key in expected
    } == pytest.approx(expected)
    if mode != "legacy":
        assert marks == [(0, 10, "video"), ("video",)]
    assert pool.infos[0]["mediaType"] == 1
    assert item.properties["Scaling"] == "fit"
    assert item.properties["CompositeMode"] == "normal"
    assert item.property_calls[0] == {"Scaling": "fit"}
    assert item.property_calls[1]["AnchorPointX"] == 0
    assert item.property_calls[1]["AnchorPointY"] == 0
    assert item.properties["AnchorPointX"] == 0
    assert item.properties["AnchorPointY"] == 0
    assert calls == ["target", "target", "scaling", "target", "properties"]


@pytest.mark.parametrize(
    ("duration", "source_fps", "timeline_rate", "expected"),
    [
        (142, "24", {"numerator": 24000, "denominator": 1001}, 143),
        (142, "24", {"numerator": 25, "denominator": 1}, 137),
    ],
)
def test_still_source_frame_duration_uses_exact_rate_conversion(
    duration: int,
    source_fps: str,
    timeline_rate: dict[str, int],
    expected: int,
) -> None:
    assert _still_source_frame_duration(duration, source_fps, timeline_rate) == expected


def test_still_source_frame_duration_refuses_unknown_fps() -> None:
    with pytest.raises(StudioSpikeError, match="frame rate is unavailable"):
        _still_source_frame_duration(
            142, None, {"numerator": 24000, "denominator": 1001}
        )


def _fractional_still_proof() -> tuple[dict[str, Any], ...]:
    content_hash = "sha256:" + "a" * 64
    manifest_event = {
        "eventId": "still-event",
        "kind": "primary_visual",
        "sourceRange": {"startFrame": 0, "endFrame": 1},
        "provenance": {
            "sourceId": "still-source",
            "deliveredSourceHash": content_hash,
        },
    }
    event = {
        "id": "still-event",
        "kind": "primary_visual",
        "sourceId": "still-source",
        "recordRange": {"startFrame": 0, "durationFrames": 142},
        "sourceRange": {"startFrame": 0, "durationFrames": 1},
        "v2Event": manifest_event,
    }
    source = {"id": "still-source", "kind": "still", "contentHash": content_hash}
    manifest_source = {
        "id": "still-source",
        "deliveredHash": content_hash,
    }
    timeline = {
        "frameRate": {"numerator": 24000, "denominator": 1001},
        "audioSampleRate": 48000,
    }
    observations = {
        "actual_start": 91,
        "actual_end": 91,
        "source_times": {"GetSourceStartTime": 0.0, "GetSourceEndTime": 1 / 24},
        "speed": {"Percentage": 0},
        "media_properties": {"Frames": "1", "FPS": "24"},
        "record_duration": 142,
    }
    return event, source, manifest_source, timeline, observations


def _fractional_video_proof() -> tuple[dict[str, Any], ...]:
    content_hash = "sha256:" + "b" * 64
    rate = {"numerator": 24000, "denominator": 1001}
    source_frame_map = {
        "decodedPackageFrameCount": 1000,
        "decodedPackageFrameRate": rate,
        "probeHash": "probe-hash",
        "descriptorHash": "probe-hash",
        "packageFrameZeroLogicalFrame": 0,
        "packageVideoPtsOrigin": {"numerator": 0, "denominator": 1},
        "loggedTimeAtPackageFrameZero": {"numerator": 0, "denominator": 1},
    }
    mapping = {
        "sourceFrameMap": source_frame_map,
        "sourceOrigin": {"numerator": 0, "denominator": 1},
        "deliveredOrigin": {"numerator": 0, "denominator": 1},
        "sourceRate": rate,
        "deliveredRate": rate,
    }
    verification = {
        "deliveredHash": content_hash,
        "decodedFrameCount": 1000,
        "decodedFrameRate": rate,
        "probeHash": "probe-hash",
    }
    binding = {
        "requirementKey": "video-prep",
        "timeMapping": mapping,
        "verification": verification,
    }
    manifest_event = {
        "eventId": "video-event",
        "kind": "primary_visual",
        "sourceRange": {"startFrame": 396, "endFrame": 466},
        "sourceTimeMapping": mapping,
        "provenance": {
            "sourceId": "video-source",
            "deliveredSourceHash": content_hash,
        },
    }
    event = {
        "id": "video-event",
        "kind": "primary_visual",
        "sourceId": "video-source",
        "recordRange": {"startFrame": 0, "durationFrames": 70},
        "sourceRange": {"startFrame": 396, "durationFrames": 70},
        "v2Event": manifest_event,
    }
    source = {"id": "video-source", "kind": "video", "contentHash": content_hash}
    manifest_source = {
        "id": "video-source",
        "deliveredHash": content_hash,
        "deliveredProbeHash": "probe-hash",
        "sourceFrameMap": source_frame_map,
        "sourceTimeMapping": mapping,
        "preparationRequirementKey": "video-prep",
    }
    timeline = {"frameRate": rate, "audioSampleRate": 48000}
    observations = {
        "actual_start": 395,
        "actual_end": 465,
        "source_times": {
            "GetSourceStartTime": 396 * 1001 / 24000,
            "GetSourceEndTime": 466 * 1001 / 24000,
        },
        "speed": {"Percentage": 100},
        "media_properties": {"Frames": "1000"},
        "record_duration": 70,
    }
    return (
        event,
        source,
        manifest_source,
        timeline,
        observations,
        {"video-prep": binding},
    )


def _fractional_narration_proof(
    *, sample_count: int = 367_000, duration_frames: int = 184
) -> tuple[dict[str, Any], ...]:
    content_hash = "sha256:" + "c" * 64
    sample_rate = 48_000
    manifest_event = {
        "eventId": "narration-event",
        "kind": "narration",
        "sourceRange": None,
        "provenance": {"sourceId": "narration-source"},
    }
    event = {
        "id": "narration-event",
        "kind": "narration",
        "sourceId": "narration-source",
        "recordRange": {"startFrame": 0, "durationFrames": duration_frames},
        "sourceRange": {"startFrame": 0, "durationFrames": duration_frames},
        "v2Event": manifest_event,
    }
    source = {
        "id": "narration-source",
        "kind": "audio",
        "contentHash": content_hash,
    }
    manifest_source = {
        "id": "narration-source",
        "narrationAudio": {
            "audioHash": content_hash,
            "durationSamples": sample_count,
            "sampleRate": sample_rate,
        },
    }
    timeline = {
        "frameRate": {"numerator": 24000, "denominator": 1001},
        "audioSampleRate": sample_rate,
    }
    observations = {
        "actual_start": 0,
        "actual_end": duration_frames - 2,
        "source_times": {
            "GetSourceStartTime": 0.0,
            "GetSourceEndTime": sample_count / sample_rate,
        },
        "speed": {"Percentage": 100},
        "media_properties": {},
        "record_duration": duration_frames,
    }
    return event, source, manifest_source, timeline, observations


def _video_proof_at_24fps(
    *, start: int = 396, decoded_frame_count: int = 1000, actual_end: int | None = None
) -> tuple[dict[str, Any], ...]:
    event, source, manifest_source, timeline, observations, bindings = (
        _fractional_video_proof()
    )
    rate = {"numerator": 24, "denominator": 1}
    end = start + observations["record_duration"]
    timeline["frameRate"] = rate
    source_frame_map = manifest_source["sourceFrameMap"]
    source_frame_map["decodedPackageFrameCount"] = decoded_frame_count
    source_frame_map["decodedPackageFrameRate"] = rate
    manifest_source["sourceTimeMapping"]["sourceRate"] = rate
    manifest_source["sourceTimeMapping"]["deliveredRate"] = rate
    event["v2Event"]["sourceTimeMapping"]["sourceRate"] = rate
    event["v2Event"]["sourceTimeMapping"]["deliveredRate"] = rate
    bindings["video-prep"]["timeMapping"]["sourceRate"] = rate
    bindings["video-prep"]["timeMapping"]["deliveredRate"] = rate
    bindings["video-prep"]["verification"]["decodedFrameCount"] = decoded_frame_count
    bindings["video-prep"]["verification"]["decodedFrameRate"] = rate
    event["sourceRange"] = {"startFrame": start, "durationFrames": end - start}
    event["v2Event"]["sourceRange"] = {"startFrame": start, "endFrame": end}
    observations["actual_start"] = start
    observations["actual_end"] = end if actual_end is None else actual_end
    observations["source_times"] = {
        "GetSourceStartTime": start / 24,
        "GetSourceEndTime": end / 24,
    }
    return event, source, manifest_source, timeline, observations, bindings


def _fractional_source_range_matches(
    proof: tuple[dict[str, Any], ...],
) -> bool:
    event, source, manifest_source, timeline, observations, *binding_value = proof
    return workflow_v2._fractional_source_range_matches(
        event=event,
        source=source,
        manifest_source=manifest_source,
        preparation_bindings=binding_value[0] if binding_value else {},
        timeline=timeline,
        **observations,
    )


def test_fractional_still_source_clock_requires_single_held_frame_and_exact_times() -> (
    None
):
    proof = _fractional_still_proof()
    assert _fractional_source_range_matches(proof)

    event, source, manifest_source, timeline, observations = proof
    bad_times = {
        **observations,
        "source_times": {"GetSourceStartTime": 0.0, "GetSourceEndTime": 2 / 24},
    }
    assert not workflow_v2._fractional_source_range_matches(
        event=event,
        source=source,
        manifest_source=manifest_source,
        preparation_bindings={},
        timeline=timeline,
        **bad_times,
    )
    bad_frames = {**observations, "media_properties": {"Frames": "2", "FPS": "24"}}
    assert not workflow_v2._fractional_source_range_matches(
        event=event,
        source=source,
        manifest_source=manifest_source,
        preparation_bindings={},
        timeline=timeline,
        **bad_frames,
    )

    static_image_speed = {**observations, "speed": {"Percentage": 100}}
    assert workflow_v2._fractional_source_range_matches(
        event=event,
        source=source,
        manifest_source=manifest_source,
        preparation_bindings={},
        timeline=timeline,
        **static_image_speed,
    )


def test_fractional_placeholder_still_binds_its_reference_hash_to_view_source() -> None:
    content_hash = "sha256:" + "e" * 64
    manifest_event: dict[str, Any] = {
        "eventId": "placeholder-event",
        "kind": "placeholder",
        "sourceRange": None,
        "provenance": {"sourceId": None},
        "pictureTreatment": {
            "kind": "still",
            "reference": {"contentHash": content_hash},
        },
    }
    event = {
        "id": "placeholder-event",
        "kind": "placeholder",
        "sourceId": "placeholder-event",
        "recordRange": {"startFrame": 0, "durationFrames": 142},
        "sourceRange": {"startFrame": 0, "durationFrames": 142},
        "v2Event": manifest_event,
    }
    source = {
        "id": "placeholder-event",
        "kind": "still",
        "contentHash": content_hash,
    }
    timeline = {
        "frameRate": {"numerator": 24000, "denominator": 1001},
        "audioSampleRate": 48000,
    }
    observations = {
        "actual_start": 12,
        "actual_end": 12,
        "source_times": {"GetSourceStartTime": 0.0, "GetSourceEndTime": 1 / 24},
        "speed": {"Percentage": 0},
        "media_properties": {"Frames": "1", "FPS": "24"},
        "record_duration": 142,
    }
    kwargs: dict[str, Any] = {
        "event": event,
        "source": source,
        "manifest_source": {},
        "preparation_bindings": {},
        "timeline": timeline,
        **observations,
    }
    assert workflow_v2._fractional_source_range_matches(**kwargs)

    manifest_event["pictureTreatment"]["reference"]["contentHash"] = (
        "sha256:" + "f" * 64
    )
    assert not workflow_v2._fractional_source_range_matches(**kwargs)


def test_fractional_video_source_clock_requires_hash_bound_rate_and_source_times() -> (
    None
):
    proof = _fractional_video_proof()
    assert _fractional_source_range_matches(proof)

    event, source, manifest_source, timeline, observations, bindings = proof
    for changed in ("time", "frame", "end_frame", "source", "hash", "rate"):
        bad_event = json.loads(json.dumps(event))
        bad_source = dict(source)
        bad_manifest_source = json.loads(json.dumps(manifest_source))
        bad_timeline = json.loads(json.dumps(timeline))
        bad_observations = json.loads(json.dumps(observations))
        if changed == "time":
            bad_observations["source_times"]["GetSourceEndTime"] += 1 / 24_000
        elif changed == "frame":
            bad_observations["actual_start"] -= 1
        elif changed == "end_frame":
            bad_observations["actual_end"] -= 1
        elif changed == "source":
            bad_event["v2Event"]["provenance"]["sourceId"] = "other-source"
        elif changed == "hash":
            bad_observations["source_times"] = dict(observations["source_times"])
            bad_source["contentHash"] = "sha256:" + "d" * 64
        else:
            bad_timeline["frameRate"] = {"numerator": 30000, "denominator": 1001}
        assert not workflow_v2._fractional_source_range_matches(
            event=bad_event,
            source=bad_source,
            manifest_source=bad_manifest_source,
            preparation_bindings=bindings,
            timeline=bad_timeline,
            **bad_observations,
        ), changed


def test_full_fractional_derivative_uses_its_prepared_video_clock() -> None:
    proof = _fractional_video_proof()
    event, _, manifest_source, _, observations, bindings = proof
    binding = bindings["video-prep"]
    binding["mode"] = "derived_cfr"
    mapping = manifest_source["sourceTimeMapping"]
    original_rate = {"numerator": 25, "denominator": 1}
    mapping["sourceRate"] = original_rate
    mapping["sourceOrigin"] = {"numerator": 7, "denominator": 1}
    mapping["sourceFrameMap"].update(
        decodedPackageFrameCount=400,
        decodedPackageFrameRate=original_rate,
        packageFrameZeroLogicalFrame=3000,
        loggedTimeAtPackageFrameZero=mapping["sourceOrigin"],
        probeHash="original-probe-hash",
        descriptorHash="original-probe-hash",
    )
    binding["verification"]["decodedFrameCount"] = 240
    event["recordRange"]["durationFrames"] = 240
    event["sourceRange"] = {"startFrame": 0, "durationFrames": 240}
    event["v2Event"]["sourceRange"] = {"startFrame": 0, "endFrame": 240}
    observations.update(
        actual_start=0,
        actual_end=239,
        record_duration=240,
        source_times={"GetSourceStartTime": 0.0, "GetSourceEndTime": 10.01},
        media_properties={"Frames": "240"},
    )

    assert _fractional_source_range_matches(proof)
    observations["source_times"]["GetSourceEndTime"] = 10.0
    assert not _fractional_source_range_matches(proof)
    observations["source_times"]["GetSourceEndTime"] = 10.01
    binding["mode"] = "verified_reuse"
    assert not _fractional_source_range_matches(proof)


def _normal_25fps_video_verify_fixture(
    *, shape: str = "exclusive", end_time: float = 3.0
) -> tuple[Any, Any, dict[str, Any]]:
    proof = _fractional_video_proof()
    event, source, manifest_source, timeline, observations, bindings = proof
    rate = {"numerator": 25, "denominator": 1}
    source_frame_map = manifest_source["sourceFrameMap"]
    source_frame_map["decodedPackageFrameCount"] = 125
    source_frame_map["decodedPackageFrameRate"] = rate
    mapping = manifest_source["sourceTimeMapping"]
    mapping["sourceRate"] = rate
    mapping["deliveredRate"] = rate
    event["recordRange"]["durationFrames"] = 75
    event["sourceRange"] = {"startFrame": 0, "durationFrames": 75}
    event["v2Event"]["sourceRange"] = {"startFrame": 0, "endFrame": 75}
    binding = bindings["video-prep"]
    binding["verification"]["decodedFrameCount"] = 125
    binding["verification"]["decodedFrameRate"] = rate
    timeline["frameRate"] = rate
    observations["source_times"] = {
        "GetSourceStartTime": 0.0,
        "GetSourceEndTime": end_time,
    }
    observations["speed"] = {"Percentage": 100}

    adapter, item, _audio_view = _native_audio_fixture(-18)
    event.update(
        trackId="video-track",
        trackKind="video",
    )
    view = {
        "timeline": {"startFrame": 0, "durationFrames": 75, "frameRate": rate},
        "tracks": [
            {"id": "video-track", "kind": "video", "index": 1, "name": "Picture"}
        ],
        "events": [event],
    }
    adapter.media_by_source = {"video-source": item.media}
    adapter.media_id_by_source = {"video-source": "media-id"}
    adapter._v2_sources = {"video-source": source}
    adapter._v2_manifest_sources = {"video-source": manifest_source}
    adapter._v2_preparation_bindings = bindings
    adapter._v2_tracks = tuple(view["tracks"])
    adapter._v2_timeline = {"frameRate": rate}
    adapter.timeline.track_counts = {"video": 1}
    adapter.timeline.track_names = {("video", 1): "Picture"}
    adapter.timeline.items_by_track = {("video", 1): [item]}
    adapter.timeline.GetEndFrame = lambda: 75
    item.media.GetClipProperty = lambda: {"Frames": "125"}
    item.GetSourceStartTime = lambda: observations["source_times"]["GetSourceStartTime"]
    item.GetSourceEndTime = lambda: observations["source_times"]["GetSourceEndTime"]
    item.GetSpeed = lambda: observations["speed"]
    adapter.place_event(event)
    item.source_end = 74 if shape == "legacy-inclusive" else 75
    return adapter, item, view


@pytest.mark.parametrize(
    ("shape", "end_time", "expected"),
    [
        ("legacy-inclusive", 3.0, ()),
        ("exclusive", 3.0, ()),
        ("exclusive", 3.04, ("event-source-range",)),
    ],
)
def test_25fps_prepared_video_verify_accepts_exact_source_boundary_only(
    shape: str, end_time: float, expected: tuple[str, ...]
) -> None:
    adapter, _item, view = _normal_25fps_video_verify_fixture(
        shape=shape, end_time=end_time
    )

    assert adapter.verify(view) == expected


@pytest.mark.parametrize(
    "damage", ["hash", "mapping", "speed", "missing speed", "missing properties"]
)
def test_25fps_exclusive_source_end_requires_bound_video_proof(damage: str) -> None:
    adapter, item, view = _normal_25fps_video_verify_fixture()
    source = adapter._v2_sources["video-source"]
    if damage == "hash":
        source["contentHash"] = "sha256:" + "d" * 64
    elif damage == "mapping":
        adapter._v2_preparation_bindings["video-prep"]["timeMapping"] = {
            **adapter._v2_preparation_bindings["video-prep"]["timeMapping"],
            "deliveredRate": {"numerator": 24, "denominator": 1},
        }
    elif damage == "missing speed":
        item.GetSpeed = None
    elif damage == "missing properties":
        item.media.GetClipProperty = None
    else:
        item.GetSpeed = lambda: {"Percentage": 99}

    assert adapter.verify(view) == ("event-source-range",)
    # The failure names the clip and what Resolve reported, and starts afresh each time.
    (detail,) = adapter.source_range_details
    assert re.match(r"\w+ at frame \d+ for \d+, transition frames 0/0: ", detail)
    assert f"SourceEndFrame={item.GetSourceEndFrame()}" in detail
    assert adapter.verify(view) and len(adapter.source_range_details) == 1


def test_fractional_narration_source_clock_requires_sample_bound_eof() -> None:
    proof = _fractional_narration_proof()
    assert _fractional_source_range_matches(proof)

    event, source, manifest_source, timeline, observations = proof
    for changed in ("time", "frame", "source", "hash", "rate"):
        bad_event = json.loads(json.dumps(event))
        bad_source = dict(source)
        bad_manifest_source = json.loads(json.dumps(manifest_source))
        bad_timeline = json.loads(json.dumps(timeline))
        bad_observations = json.loads(json.dumps(observations))
        if changed == "time":
            bad_observations["source_times"]["GetSourceEndTime"] += 2 / 48_000
        elif changed == "frame":
            bad_observations["actual_end"] += 1
        elif changed == "source":
            bad_event["v2Event"]["provenance"]["sourceId"] = "other-source"
        elif changed == "hash":
            bad_manifest_source["narrationAudio"]["audioHash"] = "sha256:" + "d" * 64
        else:
            bad_timeline["frameRate"] = {"numerator": 30000, "denominator": 1001}
        assert not workflow_v2._fractional_source_range_matches(
            event=bad_event,
            source=bad_source,
            manifest_source=bad_manifest_source,
            preparation_bindings={},
            timeline=bad_timeline,
            **bad_observations,
        ), changed


def test_frame_aligned_narration_read_a_frame_short_needs_exact_end_time() -> None:
    # #48 live check, Studio 21.1.1 build 10 at 24 fps: a 452-frame WAV ending
    # exactly on a frame read back as source frames 0-450, end time 18.8333 s.
    event, source, manifest_source, timeline, observations = (
        _fractional_narration_proof(sample_count=904_000, duration_frames=452)
    )
    timeline = {**timeline, "frameRate": {"numerator": 24, "denominator": 1}}
    arguments: dict[str, Any] = {
        "event": event,
        "source": source,
        "manifest_source": manifest_source,
        "preparation_bindings": {},
        "timeline": timeline,
        "allow_24fps": True,
    }
    assert observations["actual_end"] == 450
    assert workflow_v2._fractional_source_range_matches(**arguments, **observations)
    early: dict[str, Any] = {
        **observations,
        "source_times": {"GetSourceStartTime": 0.0, "GetSourceEndTime": 450 / 24},
    }
    assert not workflow_v2._fractional_source_range_matches(**arguments, **early)


@pytest.mark.parametrize("sample_count", [367_000, 368_368])
def test_fractional_narration_exclusive_end_requires_exact_eof(
    sample_count: int,
) -> None:
    proof = _fractional_narration_proof(sample_count=sample_count)
    observations = proof[4]
    observations["actual_end"] = observations["record_duration"]
    assert _fractional_source_range_matches(proof)

    observations["source_times"]["GetSourceEndTime"] -= 2 / 48_000
    assert not _fractional_source_range_matches(proof)


def test_fractional_narration_accepts_authored_record_end_within_audio_extent() -> None:
    for sample_count in (400_000, 368_368):
        proof = _fractional_narration_proof(sample_count=sample_count)
        event, source, manifest_source, timeline, observations = proof
        record_end = Fraction(184 * 1001, 24000)
        authored_end = {
            **observations,
            "actual_end": 183,
            "source_times": {
                "GetSourceStartTime": 0.0,
                "GetSourceEndTime": float(record_end),
            },
        }
        assert _fractional_source_range_matches(
            (event, source, manifest_source, timeline, authored_end)
        ), sample_count

    proof = _fractional_narration_proof(sample_count=367_000, duration_frames=185)
    event, source, manifest_source, timeline, observations = proof
    assert not _fractional_source_range_matches(
        (
            event,
            source,
            manifest_source,
            timeline,
            {
                **observations,
                "actual_end": 184,
                "source_times": {
                    "GetSourceStartTime": 0.0,
                    "GetSourceEndTime": float(Fraction(185 * 1001, 24000)),
                },
            },
        )
    )


def test_24fps_video_source_clock_is_a_proof_bound_fallback() -> None:
    event, source, manifest_source, timeline, observations, bindings = (
        _video_proof_at_24fps()
    )
    arguments: dict[str, Any] = {
        "event": event,
        "source": source,
        "manifest_source": manifest_source,
        "preparation_bindings": bindings,
        "timeline": timeline,
        **observations,
    }
    assert not workflow_v2._fractional_source_range_matches(**arguments)
    assert workflow_v2._fractional_source_range_matches(**arguments, allow_24fps=True)

    bad_end = {**arguments, "actual_end": observations["actual_end"] - 1}
    assert not workflow_v2._fractional_source_range_matches(**bad_end, allow_24fps=True)
    bad_time = {
        **arguments,
        "source_times": {
            **observations["source_times"],
            "GetSourceEndTime": observations["source_times"]["GetSourceEndTime"]
            + 2 / 48_000,
        },
    }
    assert not workflow_v2._fractional_source_range_matches(
        **bad_time, allow_24fps=True
    )
    bad_binding = {
        **arguments,
        "source": {**source, "contentHash": "sha256:" + "d" * 64},
    }
    assert not workflow_v2._fractional_source_range_matches(
        **bad_binding, allow_24fps=True
    )


@pytest.mark.parametrize("handles", [(12, 0), (0, 12)])
def test_24fps_transition_source_times_can_include_exact_signed_handles(
    handles: tuple[int, int],
) -> None:
    event, source, manifest_source, timeline, observations, bindings = (
        _video_proof_at_24fps(start=24)
    )
    pre, post = handles
    source_times = {
        "GetSourceStartTime": (observations["actual_start"] - pre) / 24,
        "GetSourceEndTime": (observations["actual_end"] + post) / 24,
    }
    arguments: dict[str, Any] = {
        "event": event,
        "source": source,
        "manifest_source": manifest_source,
        "preparation_bindings": bindings,
        "timeline": timeline,
        "allow_24fps": True,
        **observations,
        "source_times": source_times,
    }
    assert not workflow_v2._fractional_source_range_matches(**arguments)
    assert workflow_v2._fractional_source_range_matches(
        **arguments, transition_handles=handles
    )
    assert not workflow_v2._fractional_source_range_matches(
        **{**arguments, "actual_end": observations["actual_end"] - 1},
        transition_handles=handles,
    )
    assert not workflow_v2._fractional_source_range_matches(
        **arguments, transition_handles=(pre + 1, post)
    )


def test_24fps_video_source_clock_keeps_only_the_proven_eof_inclusive_shape() -> None:
    event, source, manifest_source, timeline, observations, bindings = (
        _video_proof_at_24fps(start=930, decoded_frame_count=1000, actual_end=999)
    )
    arguments = {
        "event": event,
        "source": source,
        "manifest_source": manifest_source,
        "preparation_bindings": bindings,
        "timeline": timeline,
        **observations,
        "allow_24fps": True,
    }
    assert workflow_v2._fractional_source_range_matches(**arguments)
    assert not workflow_v2._fractional_source_range_matches(
        **{**arguments, "actual_end": 998}
    )


def test_24fps_still_and_narration_source_clocks_keep_exact_source_proofs() -> None:
    event, source, manifest_source, timeline, observations = _fractional_still_proof()
    timeline["frameRate"] = {"numerator": 24, "denominator": 1}
    assert workflow_v2._fractional_source_range_matches(
        event=event,
        source=source,
        manifest_source=manifest_source,
        preparation_bindings={},
        timeline=timeline,
        **observations,
        allow_24fps=True,
    )
    observations["actual_start"] = observations["actual_end"] = 0
    assert workflow_v2._fractional_source_range_matches(
        event=event,
        source=source,
        manifest_source=manifest_source,
        preparation_bindings={},
        timeline=timeline,
        **observations,
        allow_24fps=True,
    )
    bad_still = {
        **observations,
        "source_times": {"GetSourceStartTime": 0.0, "GetSourceEndTime": 2 / 24},
    }
    assert not workflow_v2._fractional_source_range_matches(
        event=event,
        source=source,
        manifest_source=manifest_source,
        preparation_bindings={},
        timeline=timeline,
        **bad_still,
        allow_24fps=True,
    )

    event, source, manifest_source, timeline, observations = (
        _fractional_narration_proof()
    )
    timeline["frameRate"] = {"numerator": 24, "denominator": 1}
    arguments = {
        "event": event,
        "source": source,
        "manifest_source": manifest_source,
        "preparation_bindings": {},
        "timeline": timeline,
        **observations,
        "allow_24fps": True,
    }
    assert workflow_v2._fractional_source_range_matches(**arguments)
    bad_eof = {
        **arguments,
        "source_times": {
            **observations["source_times"],
            "GetSourceEndTime": observations["source_times"]["GetSourceEndTime"]
            + 2 / 48_000,
        },
    }
    assert not workflow_v2._fractional_source_range_matches(**bad_eof)


def test_fractional_multiframe_video_still_refuses_before_adapter(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    treatment = {
        "kind": "still",
        "composition": {
            "framingPolicy": "contain",
            "horizontalAlignment": "center",
            "verticalAlignment": "center",
            "backgroundColor": "#000000",
            "motionPreset": "none",
        },
    }
    attestation, digest, _ = _make_package(
        tmp_path, fractional=True, picture_treatment=treatment
    )
    verified_package = workflow_v2.load_verified_package_v2(attestation, digest)

    def package_with_frame_count(frame_count: int) -> Any:
        manifest = json.loads(json.dumps(verified_package.manifest))
        manifest["sources"][0]["sourceFrameMap"] = {
            "decodedPackageFrameCount": frame_count
        }
        return SimpleNamespace(
            root=verified_package.root,
            manifest=manifest,
            view=verified_package.view,
            attestation=verified_package.attestation,
            swish_cut=False,
            intro_outro={},
        )

    single_frame_package = package_with_frame_count(1)
    monkeypatch.setattr(
        workflow_v2, "load_verified_package_v2", lambda *_args: single_frame_package
    )
    admitted = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        allow_fractional_native=True,
        adapter_factory=lambda _resolve: _FakeAdapter(),
    )
    assert admitted["status"] == "verified", (
        admitted.get("failureStage"),
        admitted.get("failureType"),
        admitted.get("nativePictureTreatmentsQualified"),
    )
    assert admitted["nativePictureTreatmentsQualified"] is True

    adapter_called = False

    def forbidden(_resolve: Any) -> Any:
        nonlocal adapter_called
        adapter_called = True
        raise AssertionError("multi-frame still reached Resolve")

    multiframe_package = package_with_frame_count(2)
    monkeypatch.setattr(
        workflow_v2, "load_verified_package_v2", lambda *_args: multiframe_package
    )
    refused = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        allow_fractional_native=True,
        adapter_factory=forbidden,
    )
    assert refused["status"] == "stopped_safely"
    assert refused["nativePictureTreatmentsQualified"] is False
    assert adapter_called is False


@pytest.mark.parametrize("decision", [None, "skip", "apply"])
def test_video_bar_removal_only_writes_a_qualified_apply(decision: str | None) -> None:
    properties = {"ZoomX": 1.0, "ZoomY": 1.0, "Pan": 0.0, "Tilt": 0.0}
    writes: list[tuple[str, float]] = []

    def set_property(key: str, value: float) -> bool:
        writes.append((key, value))
        properties[key] = value
        return True

    item = SimpleNamespace(
        AddMarker=lambda *_: True,
        SetProperty=set_property,
        GetProperties=lambda: dict(properties),
    )
    adapter: Any = workflow_v2.PublicResolveAdapter.__new__(
        workflow_v2.PublicResolveAdapter
    )
    adapter.assert_current_target = lambda: None
    adapter.media_by_source = {"source": object()}
    adapter.pool = SimpleNamespace(AppendToTimeline=lambda _: [item])
    adapter._v2_sources = {"source": {"kind": "video"}}
    adapter._v2_tracks = ({"id": "video-track", "kind": "video", "index": 1},)
    adapter._bar_removal_runtime_enabled = decision == "apply"
    adapter.expected_events = {}
    adapter.expected_stamps = {}
    adapter.expected_properties = {}
    adapter.expected_source_ranges = {}
    event: dict[str, Any] = {
        "id": "clip-event",
        "kind": "primary_visual",
        "sourceId": "source",
        "trackId": "video-track",
        "trackKind": "video",
        "recordRange": {"startFrame": 0, "durationFrames": 72},
        "sourceRange": {"startFrame": 0, "durationFrames": 72},
        "v2Event": {"eventId": "clip-event"},
        "gainDb": None,
        "pictureTreatment": None,
    }
    if decision == "apply":
        event["barRemoval"] = {"decision": "apply", "zoom": 1.25}
    elif decision == "skip":
        event["barRemoval"] = {"decision": "skip", "reason": "explicit_framing"}

    adapter.place_event(event)

    if decision == "apply":
        assert writes == [("ZoomX", 1.25), ("ZoomY", 1.25)]
        assert adapter.expected_properties["clip-event"] == properties
    else:
        assert writes == []
        assert adapter.expected_properties["clip-event"] == {}


@pytest.mark.parametrize(
    ("source_fps", "timeline_rate", "duration", "expected_duration"),
    [
        ("24", (24000, 1001), 142, 143),
        ("29.97", (30000, 1001), 1_000_001, 1_000_001),
        (29.97, (30000, 1001), 1_000_001, 1_000_001),
    ],
)
def test_still_media_placement_converts_duration_but_preserves_start(
    source_fps: str | float,
    timeline_rate: tuple[int, int],
    duration: int,
    expected_duration: int,
) -> None:
    class Media:
        def __init__(self) -> None:
            self.marked: tuple[int, int] | None = None

        def GetClipProperty(self, _name: str) -> str | float:
            return source_fps

        def SetMarkInOut(self, start: int, end: int, _kind: str) -> bool:
            self.marked = (start, end)
            return True

        def ClearMarkInOut(self, _kind: str) -> bool:
            self.marked = None
            return True

    class Item:
        def __init__(self) -> None:
            self.properties: dict[str, Any] = {}

        def AddMarker(self, *_args: Any) -> bool:
            return True

        def SetProperties(self, properties: dict[str, Any]) -> bool:
            self.properties.update(properties)
            return True

        def GetProperties(self) -> dict[str, Any]:
            return dict(self.properties)

    class Pool:
        def __init__(self, item: Item) -> None:
            self.item = item
            self.infos: list[dict[str, Any]] = []

        def AppendToTimeline(self, infos: list[dict[str, Any]]) -> list[Item]:
            self.infos = infos
            return [self.item]

    media, item = Media(), Item()
    pool = Pool(item)
    adapter: Any = workflow_v2.PublicResolveAdapter.__new__(
        workflow_v2.PublicResolveAdapter
    )
    adapter.resolve = SimpleNamespace(SCALE_FIT="fit", COMPOSITE_NORMAL="normal")
    adapter.assert_current_target = lambda: None
    adapter.media_by_source = {"source": media}
    adapter.pool = pool
    adapter._v2_sources = {"source": {"kind": "still"}}
    adapter._v2_tracks = ({"id": "video-track", "kind": "video", "index": 1},)
    adapter._v2_timeline = {
        "width": 1920,
        "height": 1080,
        "frameRate": {"numerator": timeline_rate[0], "denominator": timeline_rate[1]},
    }
    adapter.expected_events = {}
    adapter.expected_stamps = {}
    adapter.expected_properties = {}
    adapter.expected_source_ranges = {}
    adapter.timeline_marker_stamps = {}
    event = {
        "id": "still-event",
        "kind": "primary_visual",
        "sourceId": "source",
        "trackId": "video-track",
        "trackKind": "video",
        "recordRange": {"startFrame": 0, "durationFrames": duration},
        "sourceRange": {"startFrame": 3, "durationFrames": duration},
        "v2Event": {"eventId": "still-event"},
        "gainDb": None,
        "pictureTreatment": None,
    }

    adapter.place_event(event)

    assert pool.infos[0]["startFrame"] == 3
    assert pool.infos[0]["endFrame"] == 3 + expected_duration
    assert media.marked is None
    assert adapter.expected_source_ranges[event["id"]] == (3, 3 + expected_duration - 1)


@pytest.mark.parametrize("known_refusal", [False, True])
def test_failed_save_retains_named_partial_target(
    tmp_path: Path, known_refusal: bool
) -> None:
    attestation, digest, _ = _make_package(tmp_path)

    class FailedSave(_FakeAdapter):
        def save_close_reopen(self, name: str) -> None:
            if known_refusal:
                raise workflow_v2.WorkflowV2Error("Resolve refused to save")
            super().save_close_reopen(name)

    adapter = FailedSave(fail_on="save_close_reopen")
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=lambda _resolve: adapter,
    )
    assert result["status"] == "mutation_failed"
    assert result["partialTargetRetained"] is True
    assert result.get("reasonCode") == ("stopped_partway" if known_refusal else None)
    assert result["discrepancies"] == ["native-delivery-failure"]


def test_reopened_readback_mismatch_retains_partial_target(tmp_path: Path) -> None:
    attestation, digest, _ = _make_package(tmp_path)
    adapter = _FakeAdapter(verification_discrepancies=("event-properties",))

    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=lambda _resolve: adapter,
    )

    assert result["status"] == "verification_failed"
    assert result["partialTargetRetained"] is True
    assert result["discrepancies"] == ["event-properties"]
    assert adapter.calls.index("save_close_reopen") < adapter.calls.index("verify")


@pytest.mark.parametrize(
    "bad_field",
    ["missing-uid", "duplicate-uid", "missing-item", "wrong-track", "no-observation"],
)
def test_reopened_row_observation_errors_retain_target_without_verified_map(
    tmp_path: Path, bad_field: str
) -> None:
    attestation, digest, _ = _make_package(tmp_path, visual_event_count=2)

    class BadObservation(_FakeAdapter):
        def reopened_row_observation(self) -> dict[str, Any]:
            if bad_field == "no-observation":
                raise RuntimeError("native UID unavailable")
            value = super().reopened_row_observation()
            items = value["observed"]
            if bad_field == "missing-uid":
                items[0]["resolveItemId"] = None
            elif bad_field == "duplicate-uid":
                items[1]["resolveItemId"] = items[0]["resolveItemId"]
            elif bad_field == "missing-item":
                items.pop()
            else:
                items[0]["trackIndex"] = 99
            return value

    adapter = BadObservation()
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=lambda _: adapter,
    )
    assert result["status"] == "mutation_failed"
    assert result["partialTargetRetained"] is True
    assert result["verified"] is False
    assert "rowTimelineMap" not in result
    assert adapter.calls.index("save_close_reopen") < adapter.calls.index("verify")


def test_preflight_never_includes_row_map(tmp_path: Path) -> None:
    attestation, digest, _ = _make_package(tmp_path)
    adapter = _FakeAdapter()
    result = workflow_v2.run_workflow_delivery_v2(
        object(), attestation, digest, adapter_factory=lambda _: adapter
    )
    assert result["status"] == "preflight_passed"
    assert "rowTimelineMap" not in result
    assert "verify" not in adapter.calls


@pytest.mark.parametrize(
    ("version", "build", "allowed"),
    [
        ("21.1.0", "14", True),
        ("21.1.1", "10", True),
        ("21.2.0", "6", True),
        ("21.2.0", "7", False),
        ("21.2.1", "6", False),
        ("21.2.1", "7", True),
    ],
)
def test_resolve_212_general_build_admission_is_exact_and_prewrite(
    tmp_path: Path, version: str, build: str, allowed: bool
) -> None:
    attestation, digest, _ = _make_package(tmp_path, frame_rate=(24, 1))

    class SelectedBuild(_FakeAdapter):
        def connected_facts(self) -> Any:
            self._call("connected_facts")
            return _Connected(version=version, build=build)

    adapter = SelectedBuild()
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        external_scripting="Local",
        qualified_route=workflow_v2.QUALIFIED_CLI_ROUTE,
        adapter_factory=lambda _: adapter,
    )
    assert result["status"] == ("preflight_passed" if allowed else "stopped_safely")
    if not allowed:
        assert result["partialTargetRetained"] is False
        assert adapter.calls == ["connected_facts"]
    else:
        assert adapter.calls[:2] == ["connected_facts", "probe"]


@pytest.mark.parametrize(
    "options,reason",
    [
        ({"rate": (25, 1)}, "not qualified on Studio 21.2.1 build 7"),
        ({"rate": (24000, 1001)}, "not qualified on Studio 21.2.1 build 7"),
        ({"existing_project": "Review"}, "requires a new project"),
        ({"qualified_route": False}, "through the Local scripting CLI"),
        ({"external_scripting": "None"}, "through the Local scripting CLI"),
    ],
)
def test_studio_2121_refuses_unmeasured_delivery_before_project_work(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    options: dict[str, Any],
    reason: str,
) -> None:
    result, adapter = _issue769_run(
        tmp_path, monkeypatch, ("21.2.1", "7"), [], **options
    )
    assert result["status"] == "stopped_safely"
    assert reason in result["refusal"]
    assert adapter.calls == ["connected_facts"]


@pytest.mark.parametrize(
    "rate,prepared,default_zoom,qualified",
    [
        ((24000, 1001), True, True, True),
        ((24000, 1001), True, False, False),
        ((24000, 1001), False, True, False),
        ((25, 1), True, True, False),
    ],
)
def test_studio_2121_still_and_music_requires_the_measured_profile(
    tmp_path: Path,
    rate: tuple[int, int],
    prepared: bool,
    default_zoom: bool,
    qualified: bool,
) -> None:
    picture = {
        "kind": "primary_visual",
        "sourceId": "still",
        "pictureTreatment": {
            "framingPolicy": "cover",
            "imageMotion": (
                native_image_motion.DEFAULT_IMAGE_MOTION
                if default_zoom
                else {"mode": "none"}
            ),
        },
    }
    package = workflow_v2.VerifiedPackageV2(
        root=tmp_path,
        manifest={"sources": []},
        view={
            "timeline": {
                "startFrame": 0,
                "width": 1920,
                "height": 1080,
                "frameRate": {"numerator": rate[0], "denominator": rate[1]},
            },
            "events": [picture, {"kind": "music"}],
            "sources": [{"kind": "still"}],
        },
        attestation={},
        prepared_motion_sources=frozenset({"still"} if prepared else {}),
    )
    with (
        nullcontext()
        if qualified
        else pytest.raises(workflow_v2.WorkflowV2Error, match="not qualified")
    ):
        workflow_v2._require_studio_2121_build(
            package,
            [],
            existing_project=None,
            external_scripting="Local",
            qualified_route=workflow_v2.QUALIFIED_CLI_ROUTE,
            bar_removal=False,
            swish_only=False,
        )


@pytest.mark.parametrize(
    ("background", "extra", "disposition", "channels", "qualified"),
    [
        (True, None, None, 1, True),
        (True, None, "cut", 1, True),
        (False, None, None, 1, False),
        (True, "music", None, 1, False),
        (True, "row_audio", None, 1, False),
        (True, "source_audio", None, 1, False),
        (True, "table", None, 1, False),
        (True, "lower_third", None, 1, False),
        (True, None, "apply", 1, False),
        (True, None, None, 2, False),
    ],
)
def test_studio_2121_admits_only_the_measured_quote_background_mix(
    tmp_path: Path,
    background: bool,
    extra: str | None,
    disposition: str | None,
    channels: int,
    qualified: bool,
) -> None:
    kinds = ["primary_visual", "narration", "quote_box", *([extra] if extra else [])]
    package = workflow_v2.VerifiedPackageV2(
        root=tmp_path,
        manifest={"sources": [{"narrationAudio": {"channels": channels}}]},
        view={
            "timeline": {
                "startFrame": 0,
                "width": 1920,
                "height": 1080,
                "frameRate": {"numerator": 25, "denominator": 1},
            },
            "events": [{"kind": kind} for kind in kinds],
            "sources": [{"kind": "video"}, {"kind": "audio"}],
        },
        attestation={},
    )
    with (
        nullcontext()
        if qualified
        else pytest.raises(workflow_v2.WorkflowV2Error, match="not qualified")
    ):
        workflow_v2._require_studio_2121_build(
            package,
            [{"disposition": disposition}] if disposition else [],
            existing_project=None,
            external_scripting="Local",
            qualified_route=workflow_v2.QUALIFIED_CLI_ROUTE,
            bar_removal=False,
            swish_only=False,
            quote_background=background,
        )


@pytest.mark.parametrize("rate", [(24000, 1001), (25, 1), (30, 1)])
def test_older_studio_refuses_unqualified_motion_rates_before_writing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, rate: tuple[int, int]
) -> None:
    attestation, digest, _ = _make_package(tmp_path, frame_rate=rate)
    package = workflow_v2.load_verified_package_v2(attestation, digest)
    package.view["events"][0]["pictureTreatment"] = {"imageMotion": {"mode": "none"}}
    monkeypatch.setattr(workflow_v2, "load_verified_package_v2", lambda *_: package)
    monkeypatch.setattr(workflow_v2, "_validate_semantics", lambda *_: None)
    monkeypatch.setattr(workflow_v2, "_requires_native_otio", lambda _: True)
    monkeypatch.setattr(
        workflow_v2,
        "_verify_native_otio_plan",
        lambda package: package.root / "test.otio",
    )
    adapter = _FakeAdapter()
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        adapter_factory=lambda _: adapter,
        allow_fractional_native=True,
    )
    assert result["status"] == "stopped_safely"
    assert result["failureStage"] == "Resolve connection preflight"
    assert result["partialTargetRetained"] is False
    assert adapter.calls == ["connected_facts"]


def test_resolve_212_still_motion_guard_is_not_relaxed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    attestation, digest, _ = _make_package(tmp_path)
    monkeypatch.setattr(workflow_v2, "_requires_native_otio", lambda _: True)
    monkeypatch.setattr(
        workflow_v2,
        "_verify_native_otio_plan",
        lambda package: package.root / "synthetic-only.otio",
    )

    class SelectedBuild(_FakeAdapter):
        def connected_facts(self) -> Any:
            self._call("connected_facts")
            return _Connected(version="21.2.0", build="6")

    adapter = SelectedBuild()
    result = workflow_v2.run_workflow_delivery_v2(
        object(), attestation, digest, adapter_factory=lambda _: adapter
    )
    assert result["status"] == "stopped_safely"
    # Production redacts this internal guard reason; a safe prewrite refusal
    # must still report the expected stage and never invoke native mutation.
    assert result["failureType"] == "WorkflowV2Error"
    assert result["failureStage"] == "Resolve connection preflight"
    assert result["partialTargetRetained"] is False
    assert adapter.calls == ["connected_facts"]


@pytest.mark.parametrize(
    ("failure", "expected_stages"),
    [
        (None, [("build", True), ("save/reopen", True), ("verify", True)]),
        ("save_close_reopen", [("build", True), ("save/reopen", False)]),
    ],
)
def test_native_stage_observer_is_ordered_and_marks_uncertain_writes(
    tmp_path: Path,
    failure: str | None,
    expected_stages: list[tuple[str, bool]],
) -> None:
    attestation, digest, _ = _make_package(tmp_path)
    adapter = _FakeAdapter(fail_on=failure)
    seen: list[tuple[str, bool]] = []
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="Local",
        adapter_factory=lambda _resolve: adapter,
        stage_observer=lambda label, elapsed, success: (
            seen.append((label, success)) if elapsed >= 0 else pytest.fail("clock")
        ),
    )
    assert seen == expected_stages
    assert result["status"] == ("verified" if failure is None else "mutation_failed")
    assert result["partialTargetRetained"] == (failure is not None)


_ISSUE769_NATIVE_WRITES = {
    "create_project",
    "configure_project",
    "create_bin",
    "import_media",
    "import_verified_otio",
    "create_timeline",
    "configure_tracks",
    "place_event",
    "add_marker",
    "apply_v2_transition",
    "save_close_reopen",
}


def _issue769_two_sided(
    *, boundary: int = 72, duration: int = 24, alignment: str = "center"
) -> dict[str, Any]:
    left = {"left": duration, "center": duration // 2, "right": 0}[alignment]
    return {
        "id": f"cut-{boundary}",
        "fromRowId": "row-a",
        "toRowId": "row-b",
        "disposition": "apply",
        "trackId": "video-root",
        "boundaryFrame": boundary,
        "startFrame": boundary - left,
        "endFrame": boundary - left + duration,
        "requestedDurationFrames": duration,
        "alignment": alignment,
        "outgoingEventId": "out",
        "incomingEventId": "in",
    }


def _issue769_opening(
    *, duration: int = 24, alignment: str = "right"
) -> dict[str, Any]:
    return {
        "id": "opening",
        "toRowId": "row-a",
        "disposition": "apply",
        "trackId": "video-root",
        "boundaryFrame": 0,
        "startFrame": 0,
        "endFrame": duration,
        "requestedDurationFrames": duration,
        "alignment": alignment,
        "incomingEventId": "in",
    }


class _Issue769Adapter(_FakeAdapter):
    """Strict fake: a placement is accepted only for real, distinct endpoints."""

    _v2_transition_plans: tuple[dict[str, Any], ...]

    def __init__(self, version: str, build: str, event_ids: tuple[str, ...]) -> None:
        super().__init__()
        self.identity = (version, build)
        self.event_ids = event_ids
        self.placed: list[tuple[str | None, str]] = []

    def connected_facts(self) -> Any:
        self._call("connected_facts")
        return _Connected(version=self.identity[0], build=self.identity[1])

    def preflight_existing_project(
        self, project: str, settings: Any, name: str
    ) -> None:
        assert project == "Review Project"
        assert name.startswith("VERA Delivery ")
        assert settings["timelineFrameRate"] == "24"
        self._call("existing_preflight")

    def apply_v2_transition(self, plan: Any) -> None:
        self._call("apply_v2_transition")
        outgoing, incoming = plan.get("outgoingEventId"), plan.get("incomingEventId")
        assert incoming in self.event_ids
        assert outgoing is None or (outgoing in self.event_ids and outgoing != incoming)
        assert (outgoing, incoming) not in self.placed
        self.placed.append((outgoing, incoming))


def _tree_digest(root: Path) -> dict[str, str]:
    return {
        path.relative_to(root).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
        for path in sorted(root.rglob("*"))
        if path.is_file()
    }


class _GeneratedClipTools(MediaTools):
    def fingerprint(self) -> dict[str, Any]:
        return {"fixture": "generated Cross Dissolve clip"}


@pytest.fixture
def cross_dissolve_inputs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, request: pytest.FixtureRequest
) -> Path:
    """Prepared clips whose two cuts ask for a dissolve, or a parametrized effect."""
    effect, frames = getattr(request, "param", ("Cross Dissolve", 24))
    fixture = (
        Path(__file__).parent
        / "data/authoring_v2/issue_173/compiler/named-section-markers.input.golden.json"
    )
    frozen = json.loads(fixture.read_bytes())
    document, dependencies = frozen["document"], frozen["dependencies"]
    opening, first, second, section, third = document["activeDraft"]["blocks"]
    assert opening["type"] == section["type"] == "section"
    fourth = deepcopy(third)
    fourth.update(id="00000000-0000-4000-8000-000000000999", orderKey="a3")
    fourth["payload"]["payloadId"] = "00000000-0000-4000-8000-000000001999"
    section["orderKey"] = "a2z"
    # Each dissolve reserves handles on a separate pair of picture occurrences.
    document["activeDraft"]["blocks"] = [first, second, third, section, fourth]

    snapshot = _snapshot()
    snapshot["video"].update(
        canonicalUrl="https://youtu.be/dQw4w9WgXcQ", title="Synthetic picture"
    )
    snapshot["loggedSelection"].update(
        firstSegmentId=snapshot["clipId"],
        lastSegmentId=snapshot["clipId"],
        transcriptStartMs=12000,
        transcriptEndMs=15000,
        timingPrecision="cue",
        text="Synthetic picture",
    )
    snapshot["englishText"] = "Synthetic picture"
    cut = _generated_audio_cut(tmp_path / "synthetic-cut", snapshot)
    tools = _GeneratedClipTools()
    for row in (first, second, third, fourth):
        row["researchClip"] = snapshot
        row["visualOnlyTiming"] = {
            "kind": "visual_only",
            "selectedSourceRange": {"startFrame": 12, "durationFrames": 48},
        }
        bind_research_cut(row, cut, tools)
    document["rowTransitions"] = [
        {
            "id": f"00000000-0000-4000-8000-{index:012d}",
            "fromRowId": outgoing["id"],
            "toRowId": incoming["id"],
            "state": "active",
            "effect": effect,
            "settings": {"durationFrames": frames, "alignment": "center"},
        }
        for index, (outgoing, incoming) in enumerate(((first, second), (third, fourth)))
    ]
    del document["liveContentHash"]
    document["liveContentHash"] = dependencies["document"]["contentHash"] = (
        _compiler_hash(document)
    )
    script = tmp_path / "script.json"
    script.write_text(json.dumps(document))
    (tmp_path / "compiler-dependencies.json").write_text(json.dumps(dependencies))
    # Generated media exercises preparation and receipt reuse across FFmpeg builds.
    monkeypatch.setattr(
        prep_media_inputs,
        "prepare_media",
        partial(_prepare_media, qualification_run=True),
    )
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    return prepare_project(
        script,
        tmp_path,
        tmp_path,
        acquire=lambda _: cut,
        narration=lambda *_: None,
        tools=tools,
    )


class _CrossDissolveAdapter(_FakeAdapter):
    """In-memory Resolve inventory for the real transition placement and readback."""

    _v2_manifest_sources: dict[str, dict[str, Any]]
    _v2_preparation_bindings: dict[str, dict[str, Any]]
    _v2_tracks: tuple[dict[str, Any], ...]
    _v2_transition_plans: tuple[dict[str, Any], ...]

    def __init__(self) -> None:
        super().__init__()
        self.clips: list[dict[str, Any]] = []
        self.markers: list[dict[str, Any]] = []
        self.items: list[Any] = []
        self.reopened_clips: list[dict[str, Any]] = []
        self.reopened_markers: list[dict[str, Any]] = []
        self.native = cast(
            Any,
            workflow_v2.PublicResolveAdapter.__new__(workflow_v2.PublicResolveAdapter),
        )
        self.native.assert_current_target = self.assert_current_target
        self.native.expected_events = {}
        self.native.expected_stamps = {}
        self.native.media_id_by_source = {}
        self.native._v2_transition_uids = {}
        self.native.timeline = SimpleNamespace(
            GetItemListInTrack=lambda kind, index: (
                self.items if (kind, index) == ("video", 1) else []
            )
        )

    def connected_facts(self) -> Any:
        self._call("connected_facts")
        return _Connected(version="21.2.0", build="6")

    def place_event(self, event: dict[str, Any]) -> None:
        super().place_event(event)
        self.clips.append(deepcopy(event))
        start = event["recordRange"]["startFrame"]
        duration = event["recordRange"]["durationFrames"]
        end = start + duration
        source = event["sourceRange"]
        event_id, media_id = event["id"], event["sourceId"]
        requirement = self._v2_manifest_sources[media_id]["preparationRequirementKey"]
        binding = self._v2_preparation_bindings[requirement]
        source_frames = binding["verification"]["decodedFrameCount"]

        def add_transition(request: dict[str, Any]) -> bool:
            assert request["position"] == "end" and request["alignment"] == "center"
            frames = request["duration"]
            uid = f"dissolve-after-{start}"
            self.items.append(
                SimpleNamespace(
                    GetType=lambda: "transition",
                    GetName=lambda: request["type"],
                    GetFusionCompCount=lambda: 0,
                    GetStart=lambda: end - frames // 2,
                    GetEnd=lambda: end + frames // 2,
                    GetDuration=lambda: frames,
                    GetUniqueId=lambda: uid,
                )
            )
            return True

        self.native.expected_events[event_id] = event
        self.native.expected_stamps[event_id] = event_id
        self.native.media_id_by_source[media_id] = media_id
        self.items.append(
            SimpleNamespace(
                GetType=lambda: "video",
                GetStart=lambda _record=False: start,
                GetEnd=lambda _record=False: end,
                GetDuration=lambda _record=False: duration,
                GetLeftOffset=lambda: source["startFrame"],
                GetRightOffset=lambda: (
                    source_frames - source["startFrame"] - source["durationFrames"]
                ),
                GetMarkerCustomData=lambda _frame: event_id,
                GetMediaPoolItem=lambda: SimpleNamespace(GetMediaId=lambda: media_id),
                AddTransition=add_transition,
            )
        )

    def add_v2_marker(self, marker: dict[str, Any]) -> None:
        super().add_v2_marker(marker)
        self.markers.append(deepcopy(marker))

    def apply_v2_transition(self, plan: dict[str, Any]) -> None:
        self._call("apply_v2_transition")
        self.native._v2_tracks = self._v2_tracks
        self.native.apply_v2_transition(plan)

    def save_close_reopen(self, name: str) -> None:
        super().save_close_reopen(name)
        self.items = deepcopy(self.items)
        self.reopened_clips = deepcopy(self.clips)
        self.reopened_markers = deepcopy(self.markers)
        self.clips.clear()
        self.markers.clear()

    def verify(self, view: dict[str, Any]) -> tuple[str, ...]:
        self._call("verify")
        self.verified_view = {**view, "events": self.reopened_clips}
        self.native._v2_transition_plans = self._v2_transition_plans
        discrepancies: list[str] = []
        self.native._verify_v2_transitions(discrepancies)
        return tuple(discrepancies)


@pytest.mark.slow
@pytest.mark.parametrize("cross_dissolve_inputs", [("Swish", 16)], indirect=True)
def test_cli_cuts_a_swish_on_a_resolve_it_was_not_tested_in(
    cross_dissolve_inputs: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    adapter = _CrossDissolveAdapter()
    installed = adapter.connected_facts()
    adapter.calls.clear()
    monkeypatch.setattr(build_timeline_once, "_external_resolve", object)
    monkeypatch.setattr(build_timeline_once, "exclusive_resolve_build", nullcontext)
    monkeypatch.setattr(
        build_timeline_once,
        "_installed_identity",
        lambda _app: (installed.version, installed.build),
    )
    monkeypatch.setattr(workflow_v2, "PublicResolveAdapter", lambda _: adapter)
    monkeypatch.delenv("VERA_STT_QA_AUTHORING_TOKEN", raising=False)
    saved_inputs = _tree_digest(cross_dissolve_inputs)
    output = tmp_path / "compiled"
    exit_code = build_timeline_cli.main(
        [
            *("--script", str(cross_dissolve_inputs / "script.json")),
            *("--inputs", str(cross_dissolve_inputs)),
            *("--output", str(output)),
            *("--package-cache", str(tmp_path / "cache")),
        ]
    )
    assert exit_code == 0, capsys.readouterr().err
    assert "apply_v2_transition" not in adapter.calls
    assert "verify" in adapter.calls
    report = json.loads((output / "build-report.json").read_bytes())
    cuts = [
        item["message"]
        for item in report["diagnostics"]
        if item["code"] == "ROW_TRANSITION_CUT_MISSING_EFFECT"
    ]
    assert len(cuts) == 2
    assert all(m.startswith("Swish ") and m.endswith("Built as Cut.") for m in cuts)
    assert _tree_digest(cross_dissolve_inputs) == saved_inputs


def test_issue999_cli_delivers_signed_cross_dissolves(
    cross_dissolve_inputs: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    output = tmp_path / "compiled"
    original_script = tmp_path / "script.json"
    saved_script = original_script.read_bytes()
    resolve = object()
    adapter = _CrossDissolveAdapter()
    monkeypatch.setattr(build_timeline_once, "_external_resolve", lambda: resolve)
    monkeypatch.setattr(build_timeline_once, "exclusive_resolve_build", nullcontext)
    monkeypatch.setattr(workflow_v2, "PublicResolveAdapter", lambda _: adapter)
    monkeypatch.delenv("VERA_STT_QA_AUTHORING_TOKEN", raising=False)
    exit_code = build_timeline_cli.main(
        [
            "--script",
            str(cross_dissolve_inputs / "script.json"),
            "--inputs",
            str(cross_dissolve_inputs),
            "--output",
            str(output),
            "--package-cache",
            str(tmp_path / "cache"),
        ]
    )
    assert exit_code == 0, capsys.readouterr().err
    assert adapter.calls.count("connected_facts") == 2
    assert [
        call
        for call in adapter.calls
        if call in {"add_marker", "apply_v2_transition", "save_close_reopen", "verify"}
    ] == [
        "add_marker",
        "apply_v2_transition",
        "apply_v2_transition",
        "save_close_reopen",
        "verify",
    ]

    attestation = output / "v2-attestation.json"
    digest = sha256(attestation)
    signed = workflow_v2.load_verified_package_v2(attestation, digest)
    manifest = signed.manifest
    assert manifest["timeline"]["frameRate"] == {"numerator": 24, "denominator": 1}
    assert manifest["timeline"]["durationFrames"] == 192
    assert [
        (
            plan["disposition"],
            plan["boundaryFrame"],
            plan["startFrame"],
            plan["endFrame"],
        )
        for plan in manifest["transitions"]
    ] == [("apply", 48, 36, 60), ("apply", 144, 132, 156)]
    assert [
        (item.GetUniqueId(), item.GetStart(), item.GetEnd())
        for item in adapter.items
        if item.GetType() == "transition"
    ] == [("dissolve-after-0", 36, 60), ("dissolve-after-96", 132, 156)]
    assert [
        (clip["recordRange"], clip["sourceRange"]) for clip in adapter.reopened_clips
    ] == [
        (
            {"startFrame": start, "durationFrames": 48},
            {"startFrame": 12, "durationFrames": 48},
        )
        for start in (0, 48, 96, 144)
    ]
    assert [
        (marker["frame"], marker["name"]) for marker in adapter.reopened_markers
    ] == [(144, "Closing")]
    assert (output / "row-timeline-map.json").is_file()

    saved_build = _tree_digest(output)
    saved_inputs = _tree_digest(cross_dissolve_inputs)
    unqualified = _Issue769Adapter("21.2.0", "6", ())
    for action in ("preflight", "build"):
        unqualified.calls.clear()
        refused = workflow_v2.run_workflow_delivery_v2(
            resolve,
            attestation,
            digest,
            action=action,
            authorize_new_nonproduction=action == "build",
            external_scripting="Local",
            adapter_factory=lambda _: unqualified,
        )
        assert refused["status"] == "stopped_safely"
        assert "qualified CLI route" in refused["refusal"]
        assert refused["partialTargetRetained"] is False
        assert unqualified.calls == ["connected_facts"]
        assert _tree_digest(output) == saved_build
        assert _tree_digest(cross_dissolve_inputs) == saved_inputs
        assert original_script.read_bytes() == saved_script


def _issue769_run(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    identity: tuple[str, str],
    plans: list[dict[str, Any]],
    *,
    rate: tuple[int, int] = (24, 1),
    action: str = "build",
    existing_project: str | None = None,
    external_scripting: str | None = "Local",
    qualified_route: bool = True,
    bar_removal: bool = False,
    source_audio: bool = False,
    configure_package: Callable[[workflow_v2.VerifiedPackageV2], None] | None = None,
    adapter_factory: Callable[
        [str, str, tuple[str, ...]], _Issue769Adapter
    ] = _Issue769Adapter,
) -> tuple[dict[str, Any], _Issue769Adapter]:
    attestation, digest, _ = _make_package(
        tmp_path, frame_rate=rate, visual_event_count=4, source_audio=source_audio
    )
    package = workflow_v2.load_verified_package_v2(attestation, digest)
    visual_ids = tuple(
        event["eventId"]
        for event in package.manifest["events"]
        if event["kind"] == "primary_visual"
    )
    # Bind each plan to distinct real endpoints of the verified package.
    bound: list[dict[str, Any]] = []
    for plan in plans:
        plan = dict(plan)
        index = len(bound)
        if "outgoingEventId" in plan:
            plan["outgoingEventId"] = visual_ids[index]
            plan["incomingEventId"] = visual_ids[index + 1]
        else:
            plan["incomingEventId"] = visual_ids[0]
        bound.append(plan)
    package.manifest["transitions"] = bound
    if bar_removal:
        package.view["events"][-1]["barRemoval"] = {
            "decision": "apply",
            "zoom": 1.25,
        }
    if configure_package is not None:
        configure_package(package)
    monkeypatch.setattr(workflow_v2, "load_verified_package_v2", lambda *_: package)
    adapter = adapter_factory(*identity, visual_ids)
    before = _tree_digest(tmp_path / "package")
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action=action,
        authorize_new_nonproduction=action == "build",
        external_scripting=external_scripting,
        existing_project=existing_project,
        adapter_factory=lambda _: adapter,
        allow_fractional_native=existing_project is None,
        qualified_route=workflow_v2.QUALIFIED_CLI_ROUTE if qualified_route else None,
    )
    # The saved package is immutable on successful builds and refusals alike.
    assert _tree_digest(tmp_path / "package") == before
    return result, adapter


@pytest.mark.parametrize(
    "identity", [("21.1.1", "10"), ("21.2.0", "6"), ("21.2.1", "7")]
)
@pytest.mark.parametrize("opening", [False, True])
def test_issue769_build_places_measured_signed_transitions(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    identity: tuple[str, str],
    opening: bool,
) -> None:
    plans = [_issue769_two_sided(boundary=72), _issue769_two_sided(boundary=144)]
    if opening:
        plans.insert(0, _issue769_opening())
    result, adapter = _issue769_run(tmp_path, monkeypatch, identity, plans)
    assert result["status"] == "verified"
    assert "refusal" not in result
    assert adapter.calls.count("apply_v2_transition") == len(plans)
    # Placement follows marker writes and precedes the save/close/reopen proof.
    assert (
        adapter.calls.index("add_marker")
        < adapter.calls.index("apply_v2_transition")
        < adapter.calls.index("save_close_reopen")
    )


def test_issue769_studio_211_keeps_its_unmeasured_rate_behavior(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    result, adapter = _issue769_run(
        tmp_path,
        monkeypatch,
        ("21.1.1", "10"),
        [_issue769_two_sided()],
        rate=(25, 1),
        external_scripting="None",
    )
    assert result["status"] == "verified"
    assert adapter.calls.count("apply_v2_transition") == 1


_ISSUE769_21_2_REFUSALS = [
    pytest.param(
        {"rate": (25, 1)}, [_issue769_two_sided()], "only at 24 fps", id="25fps-cut"
    ),
    pytest.param(
        {"rate": (25, 1)},
        [_issue769_opening()],
        "only at 24 fps",
        id="25fps-opening",
    ),
    pytest.param(
        {"rate": (24000, 1001)},
        [_issue769_two_sided()],
        "only at 24 fps",
        id="23.976fps-cut",
    ),
    pytest.param(
        {"existing_project": "Producer Project"},
        [_issue769_two_sided()],
        "only in a new project",
        id="existing-project-cut",
    ),
    pytest.param(
        {"existing_project": "Producer Project"},
        [_issue769_opening(), _issue769_two_sided()],
        "only in a new project",
        id="existing-project-opening",
    ),
    pytest.param(
        {"external_scripting": "None"},
        [_issue769_two_sided()],
        "Local external scripting",
        id="scripting-none",
    ),
    pytest.param(
        {"qualified_route": False},
        [_issue769_two_sided()],
        "qualified CLI route",
        id="local-string-without-cli-route",
    ),
    pytest.param(
        {"qualified_route": False},
        [_issue769_opening(), _issue769_two_sided()],
        "qualified CLI route",
        id="local-string-without-cli-route-opening",
    ),
    pytest.param(
        {},
        [_issue769_two_sided(duration=12)],
        "24-frame centered",
        id="12-frame-cut",
    ),
    pytest.param(
        {},
        [_issue769_two_sided(alignment="left")],
        "24-frame centered",
        id="left-aligned-cut",
    ),
    pytest.param(
        {},
        [_issue769_opening(duration=12)],
        "24-frame frame-zero",
        id="12-frame-opening",
    ),
    pytest.param(
        {},
        [_issue769_opening(alignment="center")],
        "24-frame frame-zero",
        id="centered-opening",
    ),
]


@pytest.mark.parametrize(("options", "plans", "message"), _ISSUE769_21_2_REFUSALS)
@pytest.mark.parametrize("action", ["preflight", "build"])
def test_issue769_studio_212_refuses_unmeasured_inputs_before_any_write(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    options: dict[str, Any],
    plans: list[dict[str, Any]],
    message: str,
    action: str,
) -> None:
    result, adapter = _issue769_run(
        tmp_path, monkeypatch, ("21.2.0", "6"), plans, action=action, **options
    )
    assert result["status"] == "stopped_safely"
    assert result["partialTargetRetained"] is False
    assert message in result["refusal"]
    assert adapter.calls == ["connected_facts"]
    assert not _ISSUE769_NATIVE_WRITES & set(adapter.calls)
    with pytest.raises(NeedsAction, match=message):
        build_timeline_once._require_workflow_status(
            result, "verified" if action == "build" else "preflight_passed"
        )


@pytest.mark.parametrize(
    ("identity", "plans", "text"),
    [
        (
            ("21.1.0", "14"),
            [_issue769_opening(), _issue769_two_sided()],
            "Opening fades at frame zero require "
            "Resolve Studio 21.1.1 build 10, 21.2.0 build 6, or 21.2.1 build 7.",
        ),
        (
            ("21.1.0", "14"),
            [_issue769_two_sided()],
            "native Cross Dissolve requires measured Studio 21.1.1 build 10 "
            "or 21.2.0 build 6 or 21.2.1 build 7",
        ),
        (
            ("21.2.0", "7"),
            [_issue769_opening()],
            "unsupported connected Resolve edition or build. "
            "Found Resolve Studio 21.2.0 build 7. "
            "VERA accepts Resolve Studio 21.1.0 build 14, "
            "21.1.1 build 10, 21.2.0 build 6, 21.2.1 build 7.",
        ),
        (
            ("21.2.0", "7"),
            [_issue769_two_sided()],
            "unsupported connected Resolve edition or build. "
            "Found Resolve Studio 21.2.0 build 7. "
            "VERA accepts Resolve Studio 21.1.0 build 14, "
            "21.1.1 build 10, 21.2.0 build 6, 21.2.1 build 7.",
        ),
    ],
)
def test_issue769_other_builds_carry_the_fixed_refusal_to_the_cli(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    identity: tuple[str, str],
    plans: list[dict[str, Any]],
    text: str,
) -> None:
    result, adapter = _issue769_run(tmp_path, monkeypatch, identity, plans)
    assert result["status"] == "stopped_safely"
    assert result["refusal"] == text
    assert adapter.calls == ["connected_facts"]
    with pytest.raises(NeedsAction) as raised:
        build_timeline_once._require_workflow_status(result, "verified")
    assert str(raised.value) == text


@pytest.mark.parametrize("identity", [("21.1.1", "10"), ("21.2.0", "6")])
def test_issue769_otio_incompatibility_text_reaches_the_cli(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, identity: tuple[str, str]
) -> None:
    # An opening fade next to a whole-timeline OTIO input (e.g. music) is refused
    # by an early guard; its fixed text must survive to the CLI, not collapse to
    # "package validation refused".
    monkeypatch.setattr(workflow_v2, "_requires_native_otio", lambda _view: True)
    text = "direct native transitions cannot mix with whole-timeline OTIO import"
    result, adapter = _issue769_run(
        tmp_path, monkeypatch, identity, [_issue769_opening()]
    )
    assert result["status"] == "stopped_safely"
    assert result["refusal"] == text
    assert not _ISSUE769_NATIVE_WRITES & set(adapter.calls)
    with pytest.raises(NeedsAction) as raised:
        build_timeline_once._require_workflow_status(result, "verified")
    assert str(raised.value) == text


@pytest.mark.parametrize(
    ("identity", "qualified_route"),
    [(("21.1.1", "10"), True), (("21.2.0", "6"), False)],
)
def test_issue1034_unavailable_edge_wipe_refuses_before_any_write(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    identity: tuple[str, str],
    qualified_route: bool,
) -> None:
    result, adapter = _issue769_run(
        tmp_path,
        monkeypatch,
        identity,
        [_issue1034_wipe()],
        qualified_route=qualified_route,
    )
    assert result["status"] == "stopped_safely"
    assert "Edge Wipe is unavailable" in result["refusal"]
    assert "create_project" not in adapter.calls
    assert "import_verified_otio" not in adapter.calls
    assert "apply_v2_transition" not in adapter.calls


@pytest.mark.parametrize("action", ["preflight", "build"])
@pytest.mark.parametrize("version,build", [("21.2.0", "7"), ("21.2.1", "6")])
def test_edge_wipe_reports_unsupported_studio_before_transition_guidance(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    action: str,
    version: str,
    build: str,
) -> None:
    result, adapter = _issue769_run(
        tmp_path, monkeypatch, (version, build), [_issue1034_wipe()], action=action
    )
    assert result["status"] == "stopped_safely"
    assert result["partialTargetRetained"] is False
    assert adapter.calls == ["connected_facts"]
    with pytest.raises(NeedsAction) as refused:
        build_timeline_once._require_workflow_status(
            result, "verified" if action == "build" else "preflight_passed"
        )
    assert str(refused.value) == (
        "unsupported connected Resolve edition or build. "
        f"Found Resolve Studio {version} build {build}. "
        "VERA accepts Resolve Studio 21.1.0 build 14, 21.1.1 build 10, "
        "21.2.0 build 6, 21.2.1 build 7."
    )


def _issue1034_wipe() -> dict[str, Any]:
    return {
        **_issue769_two_sided(boundary=72),
        "effectIdentity": QUALIFIED_EDGE_WIPE,
        "angle": 180,
    }


@pytest.mark.parametrize(
    "conflict", ["bar-removal", "direct-transition", "existing-project"]
)
def test_issue1034_conflicting_build_refuses_by_name_before_write(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, conflict: str
) -> None:
    plans = [_issue1034_wipe()]
    if conflict == "direct-transition":
        plans.append(_issue769_two_sided(boundary=144))
    result, adapter = _issue769_run(
        tmp_path,
        monkeypatch,
        ("21.2.0", "6"),
        plans,
        bar_removal=conflict == "bar-removal",
        existing_project="Current project" if conflict == "existing-project" else None,
    )
    assert result["status"] == "stopped_safely"
    assert result["partialTargetRetained"] is False
    with pytest.raises(NeedsAction, match="Edge Wipe is unavailable"):
        build_timeline_once._require_workflow_status(result, "verified")
    if conflict == "bar-removal":
        assert "black-bar removal" in result["refusal"]
    assert adapter.calls == ["connected_facts"]


@pytest.mark.parametrize("action", ["preflight", "build"])
@pytest.mark.parametrize(
    "incompatible",
    [
        "still-source",
        "intentional-placeholder",
        "placeholder-kind",
        "music",
        "other-event-kind",
        "gain",
        "stereo-narration",
        "nonzero-start",
        "non-local-scripting",
    ],
)
def test_issue1076_incompatible_applied_wipe_refuses_before_write(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    action: str,
    incompatible: str,
) -> None:
    def configure(package: workflow_v2.VerifiedPackageV2) -> None:
        # Exercise dispatch after verification, not the package signing/schema
        # boundary. Keep the unrelated route predicates compatible.
        view, manifest = package.view, package.manifest
        visual = view["events"][-1]
        if incompatible in {"still-source", "intentional-placeholder"}:
            view["sources"][0]["kind"] = "still"
            if incompatible == "intentional-placeholder":
                visual.update(
                    kind="placeholder",
                    pictureTreatment={
                        "kind": "slate",
                        "purpose": "intentional",
                        "text": "Synthetic slate",
                    },
                )
        elif incompatible in {"music", "stereo-narration"}:
            # Reuse the verified synthetic audio sidecar as a narration/music
            # event, not as source_audio (which has its own earlier guard).
            audio = next(e for e in view["events"] if e["kind"] == "source_audio")
            source = next(s for s in view["sources"] if s["id"] == audio["sourceId"])
            kind = "music" if incompatible == "music" else "narration"
            audio.update(kind=kind, gainDb=None)
            audio["v2Event"].update(kind=kind, audio=None)
            audio["v2Event"]["provenance"]["sourceId"] = source["id"]
            manifest_source: dict[str, Any] = {
                "id": source["id"],
                "deliveredHash": source["contentHash"],
            }
            if incompatible == "stereo-narration":
                manifest_source["narrationAudio"] = {
                    "channels": 2,
                    "sampleRate": 48000,
                    "durationSamples": 20000,
                    "audioHash": source["contentHash"],
                }
            manifest["sources"].append(manifest_source)
        elif incompatible in {"placeholder-kind", "other-event-kind"}:
            # No music/OTIO requirement, still source, or graphic setting:
            # this is the independent event-kind predicate.
            visual["kind"] = (
                "placeholder" if incompatible == "placeholder-kind" else "child_visual"
            )
        elif incompatible == "gain":
            visual["gainDb"] = -3
        elif incompatible == "nonzero-start":
            manifest["timeline"]["startFrame"] = view["timeline"]["startFrame"] = 24
        assert workflow_v2._requires_native_otio(view) is (incompatible == "music")

    result, adapter = _issue769_run(
        tmp_path,
        monkeypatch,
        ("21.2.0", "6"),
        [_issue1034_wipe()],
        action=action,
        external_scripting="None" if incompatible == "non-local-scripting" else "Local",
        source_audio=incompatible in {"music", "stereo-narration"},
        configure_package=configure,
    )
    assert result["status"] == "stopped_safely"
    assert result["verified"] is False
    assert result["partialTargetRetained"] is False
    assert result["discrepancies"] == []
    assert not _ISSUE769_NATIVE_WRITES & set(adapter.calls)
    assert result["nativePictureTreatmentsQualified"] is True
    assert result["nativeMusicRateQualified"] is True
    assert result["sourceAudioPresent"] is False
    assert result["nativeRateQualified"] is True
    assert result["nativeOtioMixedStillsQualified"] is (
        incompatible not in {"still-source", "intentional-placeholder"}
    )
    if action == "build" and incompatible in {
        "still-source",
        "intentional-placeholder",
    }:
        # The general whole-OTIO still guard precedes connection on Build.
        assert result["nativeOtioMixedStillsQualified"] is False
        assert result["failureStage"] == "package validation"
        refusal = "native OTIO mixed plain-still composition is unqualified"
        assert adapter.calls == []
    else:
        assert result["failureStage"] == "Resolve connection preflight"
        refusal = (
            "Edge Wipe is unavailable for this Build. It requires Studio 21.2.0 "
            "build 6 or 21.2.1 build 7, Local scripting, and a fresh 24 fps "
            "picture-and-narration "
            "timeline through the supported CLI route. Change to Cut to build."
        )
        assert adapter.calls == ["connected_facts"]
    assert result["refusal"] == refusal
    with pytest.raises(NeedsAction) as caught:
        build_timeline_once._require_workflow_status(
            result, "verified" if action == "build" else "preflight_passed"
        )
    assert str(caught.value) == refusal


def _issue1076_cut_wipe(boundary: int = 10) -> dict[str, Any]:
    plan = {
        **_issue1034_wipe(),
        **_issue769_two_sided(boundary=boundary),
    }
    # The fixture has adjacent ten-frame visuals; the requested centered wipe
    # is too long. The real endpoint IDs are bound by _issue769_run.
    return {
        **plan,
        "startFrame": max(0, boundary - 12),
        "disposition": "cut_insufficient_handles",
        "reason": (
            f"Edge Wipe cut-{boundary} on row-a to row-b: insufficient handles; Cut."
        ),
    }


class _Issue1076CutAdapter(_Issue769Adapter):
    """Observe fake placements after reopening, not the expected plan."""

    def __init__(
        self,
        version: str,
        build: str,
        event_ids: tuple[str, ...],
        *,
        unexpected_transition: bool = False,
    ) -> None:
        super().__init__(version, build, event_ids)
        self.unexpected_transition = unexpected_transition
        self.live_items: list[Any] = []
        self.reopened_items: list[Any] | None = None
        self.inventory_reads: list[int] = []

    def place_event(self, event: Any) -> None:
        super().place_event(event)
        assert event["trackId"] == "video-root"
        self.live_items.append(SimpleNamespace(GetType=lambda: "clip"))

    def save_close_reopen(self, name: str) -> None:
        super().save_close_reopen(name)
        self.reopened_items = deepcopy(self.live_items)
        if self.unexpected_transition:
            self.reopened_items.append(
                SimpleNamespace(
                    GetType=lambda: "transition",
                    GetUniqueId=lambda: "unexpected-reopened-transition",
                )
            )

    def verify(self, view: Any) -> tuple[str, ...]:
        discrepancies = list(super().verify(view))
        assert self.reopened_items is not None
        assert self.calls.index("save_close_reopen") < self.calls.index("verify")

        def items(kind: str, index: int) -> list[Any]:
            assert kind == "video"
            self.inventory_reads.append(index)
            return (self.reopened_items or []) if index == 1 else []

        reader = workflow_v2.PublicResolveAdapter.__new__(
            workflow_v2.PublicResolveAdapter
        )
        reader._v2_tracks = tuple(view["tracks"])
        reader._v2_transition_plans = self._v2_transition_plans
        reader.timeline = SimpleNamespace(GetItemListInTrack=items)
        reader._verify_v2_transitions(discrepancies)
        return tuple(discrepancies)


@pytest.mark.parametrize("action", ["preflight", "build"])
@pytest.mark.parametrize(
    ("identity", "options"),
    [
        pytest.param(("21.1.1", "10"), {}, id="older-supported-studio"),
        pytest.param(
            ("21.2.0", "6"),
            {"existing_project": "Review Project"},
            id="existing-project",
        ),
        pytest.param(
            ("21.2.0", "6"),
            {"external_scripting": "None", "qualified_route": False},
            id="ordinary-non-cli-route",
        ),
    ],
)
def test_issue1076_named_cut_uses_ordinary_route(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    identity: tuple[str, str],
    options: dict[str, Any],
    action: str,
) -> None:
    result, adapter = _issue769_run(
        tmp_path,
        monkeypatch,
        identity,
        [_issue1076_cut_wipe()],
        action=action,
        adapter_factory=_Issue1076CutAdapter,
        **options,
    )
    assert isinstance(adapter, _Issue1076CutAdapter)
    assert result["status"] == ("verified" if action == "build" else "preflight_passed")
    assert result["partialTargetRetained"] is False
    assert "refusal" not in result
    assert result["nativeOtioMotionRoute"] is False
    assert "import_verified_otio" not in adapter.calls
    assert "apply_v2_transition" not in adapter.calls
    if options.get("existing_project"):
        assert result["projectName"] == "Review Project"
        assert adapter.calls[:3] == ["connected_facts", "probe", "existing_preflight"]
        assert not {"create_project", "configure_project", "collision"} & set(
            adapter.calls
        )
    if action == "preflight":
        assert adapter.calls == [
            "connected_facts",
            "probe",
            "existing_preflight" if options.get("existing_project") else "collision",
        ]
        assert not _ISSUE769_NATIVE_WRITES & set(adapter.calls)
    else:
        assert result["verified"] is True
        assert "rowTimelineMap" in result
        assert adapter.calls.count("place_event") == 4
        assert adapter.inventory_reads == [1, 2]
        assert result["discrepancies"] == []
        assert adapter.calls.index("save_close_reopen") < adapter.calls.index("verify")
        if options.get("existing_project"):
            assert adapter.calls.index("existing_preflight") < adapter.calls.index(
                "create_bin"
            )
        assert (
            adapter._v2_transition_plans[0]["disposition"] == "cut_insufficient_handles"
        )


def test_issue1076_named_cut_reopened_extra_transition_fails_verification(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    result, adapter = _issue769_run(
        tmp_path,
        monkeypatch,
        ("21.1.1", "10"),
        [_issue1076_cut_wipe()],
        adapter_factory=lambda *args: _Issue1076CutAdapter(
            *args, unexpected_transition=True
        ),
    )
    assert isinstance(adapter, _Issue1076CutAdapter)
    assert adapter.inventory_reads == [1, 2]
    assert adapter.calls.count("place_event") == 4
    assert "apply_v2_transition" not in adapter.calls
    assert "import_verified_otio" not in adapter.calls
    assert result["status"] == "verification_failed"
    assert result["verified"] is False
    assert result["partialTargetRetained"] is True
    assert result["discrepancies"] == ["transition-inventory", "transition-extra"]
    assert "rowTimelineMap" not in result


@pytest.mark.parametrize("action", ["preflight", "build"])
def test_issue1076_named_cut_does_not_bypass_existing_otio_guard(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, action: str
) -> None:
    monkeypatch.setattr(workflow_v2, "_requires_native_otio", lambda _: True)
    result, adapter = _issue769_run(
        tmp_path,
        monkeypatch,
        ("21.2.0", "6"),
        [_issue1076_cut_wipe()],
        action=action,
        existing_project="Review Project",
    )
    assert result["status"] == "stopped_safely"
    assert result["partialTargetRetained"] is False
    assert result["failureStage"] == "package validation"
    assert (
        result["refusal"]
        == "whole-timeline native OTIO is unsafe inside an existing project"
    )
    assert adapter.calls == []


@pytest.mark.parametrize("action", ["preflight", "build"])
@pytest.mark.parametrize(
    ("identity", "options"),
    [
        (("21.1.1", "10"), {}),
        (("21.2.0", "6"), {"existing_project": "Review Project"}),
        (("21.2.0", "6"), {"qualified_route": False}),
    ],
)
def test_issue1076_mixed_applied_and_cut_wipes_still_require_qualified_route(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    identity: tuple[str, str],
    options: dict[str, Any],
    action: str,
) -> None:
    applied = {**_issue1034_wipe(), **_issue769_two_sided(boundary=20)}
    result, adapter = _issue769_run(
        tmp_path,
        monkeypatch,
        identity,
        [_issue1076_cut_wipe(), applied],
        action=action,
        **options,
    )
    assert result["status"] == "stopped_safely"
    assert result["partialTargetRetained"] is False
    assert result["failureStage"] == "Resolve connection preflight"
    assert "Edge Wipe is unavailable" in result["refusal"]
    assert adapter.calls == ["connected_facts"]


@pytest.mark.parametrize("action", ["preflight", "build"])
def test_issue1076_named_cut_still_refuses_unsupported_identity(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, action: str
) -> None:
    result, adapter = _issue769_run(
        tmp_path, monkeypatch, ("21.2.0", "7"), [_issue1076_cut_wipe()], action=action
    )
    assert result["status"] == "stopped_safely"
    assert result["partialTargetRetained"] is False
    assert result["reasonCode"] == "unsupported_resolve"
    assert result["refusal"] == (
        "unsupported connected Resolve edition or build. "
        "Found Resolve Studio 21.2.0 build 7. "
        "VERA accepts Resolve Studio 21.1.0 build 14, 21.1.1 build 10, "
        "21.2.0 build 6, 21.2.1 build 7."
    )
    assert adapter.calls == ["connected_facts"]


@pytest.mark.parametrize("identity", [("21.2.0", "6"), ("21.2.1", "7")])
def test_issue1076_applied_wipe_dispatches_checked_host_otio(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, identity: tuple[str, str]
) -> None:
    attestation, digest, _ = _make_package(
        tmp_path, frame_rate=(24, 1), visual_event_count=2
    )
    package = workflow_v2.load_verified_package_v2(attestation, digest)
    manifest, view = package.manifest, package.view
    manifest["timeline"]["durationFrames"] = view["timeline"]["durationFrames"] = 144
    outgoing, incoming = view["events"]
    for event, row, start in ((outgoing, "row-a", 0), (incoming, "row-b", 72)):
        event["recordRange"] = {"startFrame": start, "durationFrames": 72}
        event["sourceRange"] = {"startFrame": 12, "durationFrames": 72}
        original = event["v2Event"]
        original["recordRange"] = {"startFrame": start, "endFrame": start + 72}
        original["sourceRange"] = {"startFrame": 12, "endFrame": 84}
        original["provenance"]["blockId"] = row
        original["sourceTimeMapping"] = {"deliveredRate": view["timeline"]["frameRate"]}
    by_id = {event["id"]: event["v2Event"] for event in view["events"]}
    manifest["events"] = [
        by_id.get(event["eventId"], event) for event in manifest["events"]
    ]
    wipe = {
        **_issue1034_wipe(),
        "outgoingEventId": outgoing["id"],
        "incomingEventId": incoming["id"],
    }
    manifest["transitions"] = [wipe]
    portable = package.root / "Builds" / manifest["buildId"] / "timeline.otio"
    portable.write_text(
        _build_otio(
            view, manifest["id"], manifest["buildId"], manifest, {}, {}
        ).to_json_string(),
        encoding="utf-8",
    )
    # Post-verification fixture: only cryptographic admission is stubbed.
    # The workflow still validates portable OTIO and derives the host import.
    monkeypatch.setattr(workflow_v2, "load_verified_package_v2", lambda *_: package)
    before = _tree_digest(package.root)
    portable_doc = json.loads(portable.read_bytes())
    assert [
        item["OTIO_SCHEMA"]
        for item in portable_doc["tracks"]["children"][0]["children"]
    ] == ["Clip.2", "Clip.2"]

    class StrictImport(_Issue769Adapter):
        imported_digest: str
        imported_items: list[dict[str, Any]]
        reopened_items: list[dict[str, Any]]

        def import_verified_otio(
            self, path: Path, imported_view: Any, name: str
        ) -> None:
            assert "import_verified_otio" not in self.calls
            super().import_verified_otio(path, imported_view, name)
            assert name == package.attestation["timelineName"]
            assert imported_view == view
            assert path.is_absolute() and not path.is_relative_to(package.root)
            data = path.read_bytes()
            self.imported_digest = hashlib.sha256(data).hexdigest()
            document = json.loads(data)
            verify_edge_wipe_otio(document, [wipe], 1)
            left, effect, right = document["tracks"]["children"][0]["children"]
            assert effect["metadata"]["Resolve_OTIO"]["Effects"]["Type"] == 13
            assert [clip["metadata"]["vera"]["event_id"] for clip in (left, right)] == [
                outgoing["id"],
                incoming["id"],
            ]
            sources = {source["id"]: source for source in view["sources"]}
            self.imported_items = []
            for index, clip in enumerate((left, right)):
                meta = clip["metadata"]["vera"]
                source = sources[meta["source_id"]]
                reference = clip["media_references"][clip["active_media_reference_key"]]
                assert reference["target_url"] == str(package.root / source["path"])
                self.imported_items.append(
                    {
                        "eventId": meta["event_id"],
                        "resolveItemId": f"reopened-imported-{index}",
                        "trackId": document["tracks"]["children"][0]["metadata"][
                            "vera"
                        ]["track_id"],
                        "trackKind": "video",
                        "trackIndex": 1,
                        **meta["record_range"],
                        "name": clip["name"],
                        "mediaId": None,
                        "sourceStartFrame": None,
                        "sourceEndFrame": None,
                    }
                )

        def save_close_reopen(self, name: str) -> None:
            assert self.calls.count("import_verified_otio") == 1
            assert self.calls.index("import_verified_otio") < self.calls.index(
                "add_marker"
            )
            super().save_close_reopen(name)
            self.reopened_items = deepcopy(self.imported_items)

        def verify(self, reopened_view: Any) -> tuple[str, ...]:
            assert self.calls.index("add_marker") < self.calls.index(
                "save_close_reopen"
            )
            assert [item["eventId"] for item in self.reopened_items] == [
                event["id"] for event in reopened_view["events"]
            ]
            return super().verify(reopened_view)

        def reopened_row_observation(self) -> dict[str, Any]:
            assert self.calls[-1] == "verify"
            return {
                "resolveProjectId": "reopened-project-uid",
                "timelineId": "reopened-timeline-uid",
                "observed": self.reopened_items,
            }

    adapter = StrictImport(*identity, (outgoing["id"], incoming["id"]))
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        digest,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="Local",
        adapter_factory=lambda _: adapter,
        allow_fractional_native=True,
        qualified_route=workflow_v2.QUALIFIED_CLI_ROUTE,
    )
    assert result["status"] == "verified", result
    assert result["verified"] is True
    assert result["partialTargetRetained"] is False
    assert result["discrepancies"] == []
    assert result["nativeOtioMotionRoute"] is True
    assert result["nativeBoundOtioSha256"] == adapter.imported_digest
    assert adapter.calls.count("import_verified_otio") == 1
    assert not {
        "place_event",
        "apply_v2_transition",
        "create_timeline",
        "import_media",
    } & set(adapter.calls)
    assert adapter.calls.index("save_close_reopen") < adapter.calls.index("verify")
    assert adapter._v2_transition_plans == (wipe,)
    row_map = result["rowTimelineMap"]
    assert row_map["version"] == 2
    assert row_map["timelineId"] == "reopened-timeline-uid"
    assert [
        (
            row["rowId"],
            row["startFrame"],
            row["lengthFrames"],
            row["items"][0]["eventId"],
        )
        for row in row_map["rows"]
    ] == [("row-a", 0, 72, outgoing["id"]), ("row-b", 72, 72, incoming["id"])]
    assert [row["items"][0]["resolveItemId"] for row in row_map["rows"]] == [
        "reopened-imported-0",
        "reopened-imported-1",
    ]
    assert _tree_digest(package.root) == before


@pytest.mark.parametrize("source_audio", [False, True])
def test_issue1034_native_otio_binding_and_reopened_readback(
    tmp_path: Path, source_audio: bool
) -> None:
    attestation, digest, _ = _make_package(
        tmp_path,
        frame_rate=(24, 1),
        source_audio=True,
        visual_event_count=2,
        source_audio_gain=0,
    )
    package = workflow_v2.load_verified_package_v2(attestation, digest)
    view = package.view
    view["timeline"]["durationFrames"] = 144
    outgoing, narration, incoming = view["events"]
    for event, start in ((outgoing, 0), (incoming, 72), (narration, 0)):
        event["recordRange"] = {"startFrame": start, "durationFrames": 72}
        event["sourceRange"] = {"startFrame": 0, "durationFrames": 72}
        event["v2Event"]["sourceTimeMapping"] = {
            "deliveredRate": view["timeline"]["frameRate"]
        }
    if not source_audio:
        narration.update(kind="narration", gainDb=None)
    else:
        narration["sourceRange"]["startFrame"] = 12
    audio_track = next(track for track in view["tracks"] if track["kind"] == "audio")
    audio_track.update(index=3, name="Narration")
    wipe = {
        **_issue1034_wipe(),
        "outgoingEventId": outgoing["id"],
        "incomingEventId": incoming["id"],
    }
    manifest = package.manifest
    signed_path = package.root / "Builds" / manifest["buildId"] / "timeline.otio"
    signed_path.write_text(
        _build_otio(
            view, manifest["id"], manifest["buildId"], manifest, {}, {}
        ).to_json_string()
    )
    signed_bytes = signed_path.read_bytes()
    bound_path, _ = workflow_v2._bind_native_otio_media_to_host(
        package, signed_path, attestation, digest, [wipe]
    )
    assert signed_path.read_bytes() == signed_bytes
    document = json.loads(bound_path.read_bytes())
    root, _, a1, a2, a3 = document["tracks"]["children"]
    left, effect, right = root["children"]
    assert [clip["metadata"]["vera"]["event_id"] for clip in (left, right)] == [
        outgoing["id"],
        incoming["id"],
    ]
    verify_edge_wipe_otio(document, [wipe], 1)
    for padding, index in ((a1, 1), (a2, 2)):
        assert padding["name"] == f"Audio {index}"
        assert "vera" not in padding["metadata"]
        (gap,) = padding["children"]
        assert gap["OTIO_SCHEMA"] == "Gap.1"
        assert gap["source_range"]["duration"]["value"] == 144
    assert a3["name"] == "Narration"
    for track in (a1, a2, a3):
        assert track["metadata"]["Resolve_OTIO"] == {
            "Audio Type": "Stereo",
            "Locked": False,
            "SoloOn": False,
        }
    voice = a3["children"][0]
    assert voice["metadata"]["Resolve_OTIO"]["Channels"] == [
        {"Source Channel ID": 0, "Source Track ID": 0},
    ]
    media = {
        source["id"]: SimpleNamespace(
            GetMediaId=lambda source=source: source["id"],
            GetClipProperty=lambda _, source=source: str(package.root / source["path"]),
        )
        for source in view["sources"]
    }
    for clip in (left, right, voice):
        source_id = clip["metadata"]["vera"]["source_id"]
        reference = clip["media_references"][clip["active_media_reference_key"]]
        assert reference["target_url"] == media[source_id].GetClipProperty("File Path")

    stamps: dict[str, str] = {}
    mapping = {
        "embedded_audio_channels": 1,
        "linked_audio": {},
        "track_mapping": {"1": {"channel_idx": [1], "mute": False, "type": "mono"}},
    }
    audio_state = {"stereo": True, "enabled": True}

    def clip_item(event: dict[str, Any]) -> Any:
        event_id = event["id"]

        def stamp(*args: Any) -> bool:
            assert event_id not in stamps
            stamps[event_id] = args[-1]
            return True

        properties: dict[str, Any] = {}

        def set_properties(values: dict[str, Any]) -> bool:
            properties.update(values)
            return True

        source_start = event["sourceRange"]["startFrame"]
        return SimpleNamespace(
            GetUniqueId=lambda: event_id,
            GetSourceStartFrame=lambda: source_start,
            GetSourceEndFrame=lambda: source_start + 71,
            GetSourceStartTime=lambda: source_start / 24,
            GetSourceEndTime=lambda: (source_start + 72) / 24,
            GetSpeed=lambda: {"Percentage": 100},
            GetFades=lambda: {"FadeIn": 0, "FadeOut": 0},
            GetProperties=lambda: dict(properties),
            SetProperties=set_properties,
            GetType=lambda: "clip",
            GetStart=lambda _: event["recordRange"]["startFrame"],
            GetDuration=lambda _: 72,
            GetMediaPoolItem=lambda: media[event["sourceId"]],
            AddMarker=stamp,
            GetMarkerCustomData=lambda _: stamps.get(event_id),
            GetSourceAudioChannelMapping=lambda: json.dumps(mapping),
        )

    transition = SimpleNamespace(
        GetType=lambda: "transition",
        GetName=lambda: "Edge Wipe",
        GetProperties=lambda: {"TransitionCategory": "simple"},
        GetFusionCompCount=lambda: 0,
        GetStart=lambda *args: 72 if args else 60,
        GetEnd=lambda: 84,
        GetDuration=lambda: 24,
        GetUniqueId=lambda: "imported-wipe",
    )
    items = {
        ("video", 1): [clip_item(outgoing), transition, clip_item(incoming)],
        ("audio", 3): [clip_item(narration)],
    }
    names = {(t["kind"], t["index"]): t["name"] for t in view["tracks"]}
    calls: list[str] = []

    def export(path: str, mode: str) -> bool:
        assert calls[-1] == "reopen"
        assert mode == "OTIO"
        Path(path).write_text(json.dumps(document))
        return True

    timeline = SimpleNamespace(
        GetUniqueId=lambda: "timeline",
        GetName=lambda: "T",
        GetMediaPoolItem=lambda: None,
        GetStartFrame=lambda: 0,
        GetEndFrame=lambda: 144,
        GetTrackCount=lambda kind: {"audio": 3, "video": 2, "subtitle": 0}[kind],
        GetTrackName=lambda kind, index: names[kind, index],
        GetTrackSubType=lambda *_: "stereo" if audio_state["stereo"] else "mono",
        GetIsTrackEnabled=lambda *_: audio_state["enabled"],
        GetItemListInTrack=lambda kind, index: items.get((kind, index), []),
        GetMarkers=lambda: {},
        Export=export,
    )
    active: dict[str, Any] = {"timeline": None}

    def import_timeline(path: str, options: Any) -> Any:
        assert Path(path) == bound_path
        assert options == {"timelineName": "T", "importSourceClips": True}
        calls.append("import")
        return timeline

    def select(candidate: Any) -> bool:
        active["timeline"] = candidate
        return True

    pool = SimpleNamespace(
        ImportTimelineFromFile=import_timeline,
        GetRootFolder=lambda: SimpleNamespace(
            GetUniqueId=lambda: "root",
            GetClipList=lambda: list(media.values()),
            GetSubFolderList=lambda: [],
        ),
    )
    project = SimpleNamespace(
        GetUniqueId=lambda: "project",
        GetTimelineCount=lambda: int("import" in calls),
        SetCurrentTimeline=select,
        GetCurrentTimeline=lambda: active["timeline"],
        GetMediaPool=lambda: pool,
    )
    active["project"] = project

    def save() -> bool:
        calls.append("save")
        return True

    def close(candidate: Any) -> bool:
        assert candidate is project
        calls.append("close")
        active.update(project=None, timeline=None)
        return True

    def reopen(name: str) -> Any:
        assert name == "P" and active["project"] is None
        calls.append("reopen")
        active.update(project=project, timeline=deepcopy(timeline))
        return project

    manager = SimpleNamespace(
        GetCurrentProject=lambda: active["project"],
        SaveProject=save,
        CloseProject=close,
        LoadProject=reopen,
    )
    adapter = workflow_v2.PublicResolveAdapter(
        SimpleNamespace(GetProjectManager=lambda: manager, EXPORT_OTIO="OTIO")
    )
    adapter.manager = manager
    adapter.project, adapter.pool = project, pool
    adapter.expected_project_id = "project"
    adapter._v2_root = package.root
    adapter._v2_tracks = tuple(view["tracks"])
    adapter._v2_transition_plans = (wipe,)
    adapter.import_verified_otio(bound_path, view, "T")
    if source_audio:
        assert adapter.expected_properties[narration["id"]] == {
            "AudioVolumeEnabled": True,
            "AudioVolume": 0,
        }
    assert stamps == {
        event["id"]: workflow_v2._stamp(event) for event in view["events"]
    }
    assert adapter._v2_transition_uids == {wipe["id"]: "imported-wipe"}
    adapter.save_close_reopen("P")
    assert calls == ["import", "save", "close", "reopen"]
    assert adapter.timeline is not timeline
    if source_audio:
        (reopened_audio,) = adapter.timeline.GetItemListInTrack("audio", 3)
        adapter._check_24fps_source_audio(narration, reopened_audio, check_gain=True)
        reopened_audio.SetProperties({"AudioVolume": -18})
        with pytest.raises(
            workflow_v2.WorkflowV2Error, match="24 fps source audio gain"
        ):
            adapter._check_24fps_source_audio(
                narration, reopened_audio, check_gain=True
            )
        reopened_audio.SetProperties({"AudioVolume": 0})

    def discrepancies() -> list[str]:
        found: list[str] = []
        adapter._verify_v2_transitions(found)
        return found

    assert discrepancies() == []
    angle = effect["metadata"]["Resolve_OTIO"]["Effects"]["Parameters"][1]
    angle["Parameter Value"] = 90
    assert discrepancies() == ["edge-wipe-angle"]
    angle["Parameter Value"] = 180
    transition.GetUniqueId = lambda: "changed-wipe"
    assert "transition-uid" in discrepancies()
    transition.GetUniqueId = lambda: "imported-wipe"
    for key in audio_state:
        audio_state[key] = False
        assert discrepancies() == ["edge-wipe-audio-routing"]
        audio_state[key] = True
    mapping["embedded_audio_channels"] = 2
    assert discrepancies() == ["edge-wipe-audio-routing"]


@pytest.mark.parametrize(
    ("drift", "expected_error"),
    [
        (None, None),
        ("angle", "boundary or Angle"),
        ("type", "identity"),
        ("span", "duration"),
        ("cut", "boundary or Angle"),
    ],
)
def test_issue1034_export_checks_exact_effect_angle_and_span(
    drift: str | None, expected_error: str | None
) -> None:
    clip = {
        "OTIO_SCHEMA": "Clip.2",
        "source_range": {"duration": {"value": 72, "rate": 24}},
    }
    wipe: dict[str, Any] = {
        "OTIO_SCHEMA": "Transition.1",
        "name": "Edge Wipe",
        "transition_type": "Custom_Transition",
        "in_offset": {"value": 12, "rate": 24},
        "out_offset": {"value": 12, "rate": 24},
        "metadata": {
            "Resolve_OTIO": {
                "Transition Type": "Edge Wipe",
                "Effects": {
                    "Type": 13,
                    "Name": "Edge Wipe",
                    "Effect Name": "Edge Wipe",
                    "Enabled": True,
                    "Parameters": [
                        {
                            "Parameter ID": "angle",
                            "Variant Type": "Int",
                            "Parameter Value": 180,
                        }
                    ],
                },
            }
        },
    }
    document = {
        "global_start_time": {"value": 0, "rate": 24},
        "tracks": {
            "children": [
                {"kind": "Video", "children": [clip, wipe, clip]},
            ]
        },
    }
    plan = {"boundaryFrame": 73 if drift == "cut" else 72, "angle": 180}
    effect = wipe["metadata"]["Resolve_OTIO"]["Effects"]
    if drift == "angle":
        effect["Parameters"][0]["Parameter Value"] = 90
    elif drift == "type":
        effect["Type"] = 12
    elif drift == "span":
        wipe["out_offset"]["value"] = 11
    if expected_error is None:
        verify_edge_wipe_otio(document, [plan], 1)
    else:
        with pytest.raises(TransitionRefusal, match=expected_error):
            verify_edge_wipe_otio(document, [plan], 1)


def test_fractional_narration_head_trim_requires_matching_source_start() -> None:
    proof = _fractional_narration_proof(duration_frames=172)
    event, _, _, _, observations = proof
    event["sourceRange"]["startFrame"] = 12
    event["v2Event"]["sourceRange"] = {"startFrame": 12, "endFrame": 184}
    observations["actual_start"] = 12
    observations["actual_end"] = 182
    observations["source_times"]["GetSourceStartTime"] = 12 * 1001 / 24000
    assert _fractional_source_range_matches(proof)
    observations["actual_start"] = 0
    assert not _fractional_source_range_matches(proof)


_ROW_AUDIO_LANES = [("ambience", 6), ("effects", 7), ("dialogue", 8)]


def _native_row_audio_fixture(role: str, lane: int) -> tuple[Any, Any, dict[str, Any]]:
    adapter, item, view = _native_music_fixture()
    event = view["events"][0]
    event["kind"] = "row_audio"
    event["v2Event"] = {**event.get("v2Event", {}), "trackRole": role}
    fade = {"ambience": 5}.get(role, 0)
    event["musicTreatment"].update({"fadeInFrames": fade, "fadeOutFrames": fade})
    view["tracks"][0].update({"index": lane, "name": f"A{lane} {role.title()}"})
    adapter._v2_tracks = tuple(view["tracks"])
    adapter.timeline.track_counts["audio"] = lane
    adapter.timeline.track_names = {
        **{("audio", index): f"VERA Empty A{index}" for index in range(1, lane)},
        ("audio", lane): f"A{lane} {role.title()}",
    }
    adapter.timeline.items_by_track = {("audio", lane): [item]}
    return adapter, item, view


@pytest.mark.parametrize(("role", "lane"), _ROW_AUDIO_LANES)
def test_row_audio_is_set_and_reread_on_its_own_track(role: str, lane: int) -> None:
    adapter, item, view = _native_row_audio_fixture(role, lane)
    event = view["events"][0]
    adapter._configure_native_music(event)
    fade = event["musicTreatment"]["fadeInFrames"]
    assert item.properties == {"AudioVolumeEnabled": True, "AudioVolume": -12}
    assert item.fades == {"FadeIn": fade, "FadeOut": fade}
    adapter.expected_source_ranges[event["id"]] = (0, 9)
    adapter.expected_stamps[event["id"]] = "bound-event-stamp"
    item.AddMarker(0, "Cyan", "VERA v2 event", event["id"], 1, "bound-event-stamp")
    assert adapter.verify(view) == ()
    for attribute, value, expected in (
        ("properties", {"AudioVolumeEnabled": True, "AudioVolume": 0}, "properties"),
        ("fades", {"FadeIn": fade + 1, "FadeOut": fade}, "music-fades"),
        ("source_start", 1, "source-start"),
        ("source_end", 8, "source-end"),
        ("start", 0.25, "record-range"),
    ):
        original = getattr(item, attribute)
        setattr(item, attribute, value)
        assert f"event-{expected}" in adapter.verify(view)
        setattr(item, attribute, original)
    assert adapter.verify(view) == ()


@pytest.mark.parametrize(("role", "lane"), _ROW_AUDIO_LANES)
@pytest.mark.parametrize("violation", ["track", "role", "music", "trim", "source"])
def test_row_audio_refuses_a_wrong_binding_before_writing(
    role: str, lane: int, violation: str
) -> None:
    adapter, item, view = _native_row_audio_fixture(role, lane)
    event = view["events"][0]
    if violation == "track":
        adapter._v2_tracks = ({**view["tracks"][0], "index": 5},)
    elif violation in {"role", "music"}:
        other = "music" if violation == "music" else "source_audio"
        event["v2Event"]["trackRole"] = other
    elif violation == "trim":
        item.source_end = 8
    else:
        item.media.GetMediaId = lambda: "other"
    with pytest.raises(workflow_v2.WorkflowV2Error, match="native music"):
        adapter._configure_native_music(event)
    assert item.properties == {} and item.fades == {}


def _row_audio_package(
    tmp_path: Path, role: str, lane: int
) -> tuple[Path, workflow_v2.VerifiedPackageV2]:
    """A verified package whose only placed sound is one non-music cue."""
    case, event_id, _ = _music_package_case(
        tmp_path, scenario="root-child-overlay-return", pin_mode="word"
    )
    paths = (
        case.document_path,
        case.dependencies_path,
        case.manifest_path,
        case.report_path,
    )
    values = [json.loads(path.read_text()) for path in paths]
    document, dependencies, manifest, report = values
    span = document["rowAudioSpans"][0]
    span["role"] = role
    if role == "dialogue":
        span["settings"]["narrationOverlapAcknowledged"] = True
    track_id = f"{role}-a{lane}"
    for payload in (dependencies, manifest):
        del payload["roles"]["musicTrackId"]
        payload["roles"][f"{role}TrackId"] = track_id
        payload["tracks"][-1] = {
            "id": track_id,
            "kind": "audio",
            "index": lane,
            "name": f"A{lane} {role.title()}",
        }
    event = next(event for event in manifest["events"] if event["eventId"] == event_id)
    event.update({"kind": "row_audio", "trackId": track_id, "trackRole": role})
    fade = {"ambience": 6, "effects": 1, "dialogue": 2}[role]
    event["music"].update({"fadeInFrames": fade, "fadeOutFrames": fade})
    result = next(row for row in report["eventResults"] if row["eventId"] == event_id)
    result.update({"kind": "row_audio", "trackId": track_id})
    _refresh_document_closure(document, dependencies, manifest, report)
    for path, value in zip(paths, values, strict=True):
        path.write_bytes(canonical_json_bytes(value))
    case.build()
    attestation = attest_package_v2(case.project_root, tmp_path / "sound-att.json")
    return attestation, workflow_v2.load_verified_package_v2(
        attestation, sha256(attestation)
    )


@pytest.mark.parametrize(("role", "lane"), _ROW_AUDIO_LANES)
def test_row_audio_alone_reaches_only_a_new_project_on_the_qualified_build(
    tmp_path: Path, role: str, lane: int
) -> None:
    attestation, package = _row_audio_package(tmp_path, role, lane)
    assert not any(event["kind"] == "music" for event in package.view["events"])
    assert workflow_v2._requires_native_otio(package.view)
    assert workflow_v2._verify_native_otio_plan(package).is_file()

    def run(identity: tuple[str, str], **extra: Any) -> tuple[dict[str, Any], Any]:
        class Adapter(_FakeAdapter):
            def connected_facts(self) -> Any:
                self._call("connected_facts")
                return _Connected(version=identity[0], build=identity[1])

        adapter = Adapter()
        result = workflow_v2.run_workflow_delivery_v2(
            object(),
            attestation,
            sha256(attestation),
            authorize_new_nonproduction=True,
            external_scripting="None",
            adapter_factory=lambda _resolve: adapter,
            **{"action": "build", **extra},
        )
        return result, adapter

    built, adapter = run(("21.2.0", "6"))
    assert built["status"] == "verified"
    assert adapter.calls.count("import_verified_otio") == 1
    assert "place_event" not in adapter.calls

    old, adapter = run(("21.1.1", "10"))
    assert old["status"] == "stopped_safely"
    assert old["refusal"] == workflow_v2._ROW_AUDIO_BUILD_REFUSAL
    assert adapter.calls == ["connected_facts"]

    # A Build runs the preflight first, so it must give the same reasons.
    for action in ("build", "preflight"):
        existing, adapter = run(
            ("21.2.0", "6"), existing_project="Existing", action=action
        )
        assert existing["refusal"] == workflow_v2._ROW_AUDIO_PROJECT_REFUSAL
        assert adapter.calls == []
    early, _ = run(("21.1.1", "10"), action="preflight")
    assert early["refusal"] == workflow_v2._ROW_AUDIO_BUILD_REFUSAL
    ready, _ = run(("21.2.0", "6"), action="preflight")
    assert ready["status"] == "preflight_passed", ready


@pytest.mark.parametrize("rate", [(24000, 1001), (25, 1), (30, 1)])
def test_row_audio_at_any_other_rate_refuses_before_resolve(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, rate: tuple[int, int]
) -> None:
    attestation, _ = _row_audio_package(tmp_path, "effects", 7)
    monkeypatch.setattr(workflow_v2, "_frame_rate", lambda _timeline: rate)
    adapter = _FakeAdapter()
    result = workflow_v2.run_workflow_delivery_v2(
        object(),
        attestation,
        sha256(attestation),
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=lambda _resolve: adapter,
        allow_fractional_native=True,
    )
    assert result["status"] == "stopped_safely"
    assert result["refusal"] == workflow_v2._ROW_AUDIO_RATE_REFUSAL
    assert adapter.calls == []


def test_overlapping_music_needs_the_same_admission_as_other_sounds(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#1194 puts the second bed on A6, which only #646's profile admits."""
    case, _ = _overlapping_music_case(tmp_path)
    case.build()
    attestation = attest_package_v2(case.project_root, tmp_path / "overlap-att.json")
    package = workflow_v2.load_verified_package_v2(attestation, sha256(attestation))
    assert workflow_v2._verify_native_otio_plan(package).is_file()
    audio = {
        track["index"]
        for track in workflow_v2._native_otio_transport_tracks(package.view)
        if track["kind"] == "audio"
    }
    assert audio == set(range(1, 7))

    def run(**extra: Any) -> dict[str, Any]:
        class Adapter(_FakeAdapter):
            def connected_facts(self) -> Any:
                return _Connected(version="21.2.0", build="6")

        return workflow_v2.run_workflow_delivery_v2(
            object(),
            attestation,
            sha256(attestation),
            action="build",
            authorize_new_nonproduction=True,
            external_scripting="None",
            adapter_factory=lambda _resolve: Adapter(),
            **extra,
        )

    built = run()
    assert built["status"] == "verified", built["refusal"]
    refused = run(existing_project="Existing")
    assert refused["refusal"] == workflow_v2._ROW_AUDIO_PROJECT_REFUSAL
    monkeypatch.setattr(workflow_v2, "_frame_rate", lambda _timeline: (25, 1))
    assert run()["refusal"] == workflow_v2._ROW_AUDIO_RATE_REFUSAL


def test_row_audio_cannot_carry_a_picture(tmp_path: Path) -> None:
    _, package = _row_audio_package(tmp_path, "dialogue", 8)
    view, manifest = deepcopy(package.view), deepcopy(package.manifest)
    cue = next(event for event in view["events"] if event["kind"] == "row_audio")
    assert cue["pictureTreatment"] is None
    assert not any(
        event["sourceId"] == cue["sourceId"] and event["trackKind"] == "video"
        for event in view["events"]
    )
    picture = {"kind": "still_frame", "framingPolicy": "contain"}
    cue["pictureTreatment"] = cue["v2Event"]["pictureTreatment"] = picture
    signed = next(e for e in manifest["events"] if e["eventId"] == cue["id"])
    signed["pictureTreatment"] = picture
    inventory = {item["path"]: item for item in package.attestation["packageFiles"]}
    with pytest.raises(workflow_v2.WorkflowV2Error, match="signed audio A5-A8"):
        workflow_v2._validate_view(view, manifest, package.root, inventory)


@pytest.mark.parametrize(
    "failure",
    [
        None,
        "media",
        "source-start",
        "source-end",
        "record",
        "sample",
        "channel",
        "linked",
        "muted",
        "speed",
        "fade",
        "gain",
        "disabled",
    ],
)
def test_issue2572_exact_native_audio_readback(failure: str | None) -> None:
    adapter, item, view = _native_audio_fixture(-0.1)
    event = view["events"][0]
    event["sourceRange"]["startFrame"] = 12
    item.source_start, item.source_end = 12, 21
    item.GetSourceStartTime = lambda: 12 / 24
    item.GetSourceEndTime = lambda: 22 / 24
    item.GetSpeed = lambda: {"Percentage": 100}
    item.GetType = lambda: "clip"
    mapping: dict[str, Any] = {
        "embedded_audio_channels": 1,
        "linked_audio": {},
        "track_mapping": {"1": {"channel_idx": [1], "mute": False, "type": "mono"}},
    }
    item.GetSourceAudioChannelMapping = lambda: json.dumps(mapping)
    item.fades = {"FadeIn": 0, "FadeOut": 0}
    item.properties = {"AudioVolumeEnabled": True, "AudioVolume": -0.1}
    adapter.timeline.GetTrackSubType = lambda *_: "stereo"
    adapter.timeline.GetIsTrackEnabled = lambda *_: True
    rate = {"numerator": 24, "denominator": 1}
    adapter._v2_timeline["frameRate"] = view["timeline"]["frameRate"] = rate
    adapter.place_event(event)
    assert adapter.pool.infos[0]["mediaType"] == 2
    assert adapter.pool.infos[0]["startFrame"] == 12
    assert adapter.pool.infos[0]["endFrame"] == 22
    assert adapter.verify(view) == ()
    if failure == "media":
        adapter.media_id_by_source[event["sourceId"]] = "wrong"
    elif failure == "source-start":
        item.source_start += 1
    elif failure == "source-end":
        item.source_end += 1
    elif failure == "record":
        item.start += 1
    elif failure == "sample":
        item.GetSourceEndTime = lambda: 22 / 24 + 1 / 48000
    elif failure == "channel":
        mapping["embedded_audio_channels"] = 2
    elif failure == "linked":
        mapping["linked_audio"] = {"other": 1}
    elif failure == "muted":
        mapping["track_mapping"]["1"]["mute"] = True
    elif failure == "speed":
        item.GetSpeed = lambda: {"Percentage": 99}
    elif failure == "fade":
        item.fades["FadeIn"] = 1
    elif failure == "gain":
        item.properties["AudioVolume"] = 0
    elif failure == "disabled":
        adapter.timeline.GetIsTrackEnabled = lambda *_: False
    if failure is None:
        adapter._check_24fps_source_audio(event, item, check_gain=True)
    else:
        with pytest.raises(workflow_v2.WorkflowV2Error, match="24 fps source audio"):
            adapter._check_24fps_source_audio(event, item, check_gain=True)
        assert "source-audio-24fps-readback" in adapter.verify(view)


@pytest.mark.parametrize(
    "effect,side",
    [
        ("Cross Dissolve", "outgoing"),
        ("Edge Wipe", "incoming"),
        ("Swish", "both"),
    ],
)
def test_issue2572_signed_candidate_and_route(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, effect: str, side: str
) -> None:
    # Real generated media, compiler, preparation receipts, package and
    # attestation; only Resolve's API and process-local qualification are fake.

    from importlib import import_module

    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / "scripts"))
    prepare = cast(
        Callable[[Path, str, str], Path],
        import_module("issue2572_source_audio_case").prepare,
    )
    root = prepare(tmp_path / "fixture", effect, side)
    attestation = attest_package_v2(root, tmp_path / "attestation.json")
    digest = sha256(attestation)
    package = workflow_v2.load_verified_package_v2(attestation, digest)

    def profile_for(candidate: workflow_v2.VerifiedPackageV2) -> tuple[str, ...] | None:
        return workflow_v2._source_audio_24fps_candidate(
            candidate,
            existing_project=None,
            native_otio=False,
            external_scripting="Local",
            qualified_route=workflow_v2.QUALIFIED_CLI_ROUTE,
        )

    profile = (effect, "0.0")
    assert profile_for(package) == profile
    events = [e for e in package.view["events"] if e["kind"] == "source_audio"]
    assert len(events) == (2 if side == "both" else 1)
    for event in events:
        assert event["sourceRange"]["durationFrames"] == 72
        assert event["sourceRange"]["startFrame"] != 24
        assert event["recordRange"]["startFrame"] in (0, 72)
    for change in ("source", "range", "stream", "identity", "mixed"):
        candidate = deepcopy(package)
        audio = next(e for e in candidate.view["events"] if e["kind"] == "source_audio")
        if change == "source":
            audio["v2Event"]["provenance"]["sourceId"] = "wrong"
        elif change == "range":
            audio["sourceRange"]["startFrame"] += 1
        elif change == "stream":
            audio["v2Event"]["audio"]["streamIndex"] += 1
        elif change == "identity":
            audio["v2Event"]["provenance"]["payloadId"] = "wrong"
        else:
            other = deepcopy(candidate.manifest["transitions"][0])
            other["effectIdentity"] = (
                QUALIFIED_EFFECT if effect == "Edge Wipe" else QUALIFIED_EDGE_WIPE
            )
            candidate.manifest["transitions"].append(other)
        assert profile_for(candidate) is None
    visual_ids = tuple(
        e["eventId"]
        for e in package.manifest["events"]
        if e["kind"] == "primary_visual"
    )
    identity = ("21.2.1", "7")

    def run(connected: tuple[str, str]) -> tuple[dict[str, Any], _Issue769Adapter]:
        adapter = _Issue769Adapter(*connected, visual_ids)
        result = workflow_v2.run_workflow_delivery_v2(
            object(),
            attestation,
            digest,
            action="build",
            authorize_new_nonproduction=True,
            external_scripting="Local",
            adapter_factory=lambda _: adapter,
            qualified_route=workflow_v2.QUALIFIED_CLI_ROUTE,
        )
        return result, adapter

    # Shipping configuration does not qualify this new profile.
    monkeypatch.setattr(workflow_v2, "SOURCE_AUDIO_24FPS_PROFILES", ())
    result, adapter = run(identity)
    assert not result["verified"] and "create_project" not in adapter.calls
    monkeypatch.setattr(
        workflow_v2, "SOURCE_AUDIO_24FPS_PROFILES", ((identity, profile),)
    )
    result, adapter = run(("21.2.0", "6"))
    assert not result["verified"] and "create_project" not in adapter.calls
    result, adapter = run(identity)
    assert result["verified"], json.dumps(result, indent=2)
    if effect == "Edge Wipe":
        assert adapter.calls.count("import_verified_otio") == 1
        assert "place_event" not in adapter.calls
    else:
        assert adapter.calls.count("apply_v2_transition") == 1
        assert "import_verified_otio" not in adapter.calls
    assert "save_close_reopen" in adapter.calls
    assert "verify" in adapter.calls
