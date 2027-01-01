"""Injected Studio delivery: standard library only, no external connection."""

from __future__ import annotations

import platform
from collections.abc import Callable, Mapping, Sequence
from dataclasses import asdict
from datetime import UTC, datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

from .resolve_studio_versions import (
    LEGACY_BUILD_IDENTITIES,
    STUDIO_21_1_0,
    unsupported_resolve_message,
)
from .studio_spike import (
    PublicResolveAdapter as AcceptedResolveAdapter,
)
from .studio_spike import _project_settings
from .workflow_package import SOURCE_PINS, load_verified_package, sha256

DELIVERY_VERSION = "1"


class PublicResolveAdapter(AcceptedResolveAdapter):
    """Keep #34 assembly calibration and add complete package inventory readback."""

    def __init__(self, resolve: Any) -> None:
        super().__init__(resolve)
        self.expected_project_id: str | None = None
        self.expected_timeline_id: str | None = None
        self.existing_project_mode = False
        self.previous_timelines: tuple[tuple[str, str], ...] = ()
        self._created_bin_ids: list[str] = []
        self._assembly_recovery: Mapping[str, Any] | None = None
        self._assembly_name: str | None = None
        self._assembly_root_id: str | None = None
        self._failed_import_paths: set[Path] | None = None

    @staticmethod
    def _timeline_inventory(project: Any) -> tuple[tuple[str, str], ...]:
        count = project.GetTimelineCount()
        if type(count) is not int or count < 0:
            raise ValueError("existing project timeline count is unavailable")
        rows: list[tuple[str, str]] = []
        for index in range(1, count + 1):
            timeline = project.GetTimelineByIndex(index)
            if timeline is None:
                raise ValueError("existing project timeline inventory is unavailable")
            uid, name = timeline.GetUniqueId(), timeline.GetName()
            if (
                not isinstance(uid, str)
                or not uid
                or not isinstance(name, str)
                or not name
            ):
                raise ValueError("existing timeline identity is unavailable")
            rows.append((uid, name))
        if (
            len({uid for uid, _ in rows}) != count
            or len({name for _, name in rows}) != count
        ):
            raise ValueError("existing project has ambiguous timeline identities")
        return tuple(rows)

    def preflight_existing_project(
        self,
        project_name: str,
        settings: Mapping[str, str],
        timeline_name: str,
        *,
        assembly_recovery: Mapping[str, Any] | None = None,
        expected_project_id: str | None = None,
    ) -> None:
        """Require the *already open* named project; no LoadProject or SetSetting."""
        names = self.manager.GetProjectListInCurrentFolder()
        current = self.manager.GetCurrentProject()
        if (
            not isinstance(names, (list, tuple))
            or names.count(project_name) != 1
            or current is None
            or current.GetName() != project_name
        ):
            raise ValueError("named existing project must be uniquely listed and open")
        project_uid = current.GetUniqueId()
        if not isinstance(project_uid, str) or not project_uid:
            raise ValueError("named existing project has no unique identity")
        if expected_project_id is not None and project_uid != expected_project_id:
            raise ValueError("the open Resolve project differs from the pinned project")
        for key, expected in settings.items():
            actual = current.GetSetting(key)
            # Resolve gives the rate as a number once a project holds a
            # timeline with its own settings, such as a presenter source.
            if key == "timelineFrameRate" and type(actual) in (int, float):
                actual = str(actual)
            if not isinstance(actual, str) or not actual:
                raise ValueError("existing project setting is unavailable")
            if key == "timelineFrameRate":
                try:
                    same = Decimal(actual) == Decimal(expected)
                except InvalidOperation:
                    same = False
            else:
                same = actual == expected
            if not same:
                raise ValueError("existing project rate or settings differ from script")
        previous = self._timeline_inventory(current)
        if timeline_name in {name for _, name in previous}:
            raise ValueError("new timeline name collides with an existing timeline")
        pool = current.GetMediaPool()
        if pool is None or pool.GetRootFolder() is None:
            raise ValueError("existing project has no available media pool")
        root = pool.GetRootFolder()
        assembly_name = f"VERA {timeline_name}"
        if assembly_recovery is None and any(
            folder.GetName() == assembly_name for folder in root.GetSubFolderList()
        ):
            raise ValueError("new VERA media bin name already exists")
        self.project = current
        self.pool = pool
        self.expected_project_id = project_uid
        self.expected_project_name = project_name
        self.expected_settings = dict(settings)
        self.previous_timelines = previous
        self.existing_project_mode = True
        self._assembly_name = assembly_name
        self._assembly_root_id = self._folder_id(root)
        self.assert_current_target()
        if assembly_recovery is not None:
            self._checked_failed_assembly(assembly_recovery)
            self._assembly_recovery = assembly_recovery

    @staticmethod
    def _folder_id(folder: Any) -> str:
        uid = folder.GetUniqueId()
        if not isinstance(uid, str) or not uid:
            raise ValueError("media bin identity is unavailable")
        return uid

    @staticmethod
    def _folder_children(folder: Any) -> list[Any]:
        children = folder.GetSubFolderList()
        if not isinstance(children, (list, tuple)):
            raise ValueError("media bin inventory is unavailable")
        return list(children)

    @staticmethod
    def _clip_ids(folder: Any) -> list[str]:
        clips = folder.GetClipList()
        if not isinstance(clips, (list, tuple)):
            raise ValueError("media bin inventory is unavailable")
        ids = [clip.GetMediaId() for clip in clips]
        if any(not isinstance(uid, str) or not uid for uid in ids) or (
            len(set(ids)) != len(ids)
        ):
            raise ValueError("media bin clip identities are unavailable")
        return sorted(ids)

    def _assembly_snapshot(self, assembly: Any) -> dict[str, Any]:
        children = self._folder_children(assembly)
        if (
            len(children) != 1
            or children[0].GetName() != "Package Media"
            or self._folder_children(children[0])
            or self._clip_ids(assembly)
        ):
            raise ValueError("failed assembly recovery is not safely verified")
        return {
            "assemblyBinId": self._folder_id(assembly),
            "packageBinId": self._folder_id(children[0]),
            "packageMediaIds": self._clip_ids(children[0]),
        }

    def _checked_failed_assembly(self, receipt: Mapping[str, Any]) -> Any:
        self.assert_current_target()
        root = self.pool.GetRootFolder()
        matches = [
            child
            for child in self._folder_children(root)
            if child.GetName() == self._assembly_name
        ]
        if len(matches) != 1:
            raise ValueError("failed assembly recovery is not safely verified")
        expected = {
            "projectId": self.expected_project_id,
            "rootBinId": self._folder_id(root),
            "assemblyName": self._assembly_name,
            "priorTimelines": [list(pair) for pair in self.previous_timelines],
            **self._assembly_snapshot(matches[0]),
        }
        if receipt != expected:
            raise ValueError("failed assembly recovery is not safely verified")
        return matches[0]

    def failed_assembly_receipt(self) -> dict[str, Any] | None:
        """Only record a positively identified assembly before timeline creation."""
        if (
            not self.existing_project_mode
            or len(self._created_bin_ids) != 2
            or self._failed_import_paths is None
        ):
            return None
        self.assert_current_target()
        root = self.pool.GetRootFolder()
        matches = [
            child
            for child in self._folder_children(root)
            if child.GetName() == self._assembly_name
        ]
        if len(matches) != 1:
            return None
        snapshot = self._assembly_snapshot(matches[0])
        package_folder = self._folder_children(matches[0])[0]
        for item in package_folder.GetClipList():
            path = item.GetClipProperty("File Path")
            if (
                not isinstance(path, str)
                or not path
                or Path(path).resolve() not in self._failed_import_paths
            ):
                return None
        if (
            self._folder_id(root) != self._assembly_root_id
            or [
                snapshot["assemblyBinId"],
                snapshot["packageBinId"],
            ]
            != self._created_bin_ids
        ):
            return None
        return {
            "projectId": self.expected_project_id,
            "rootBinId": self._folder_id(root),
            "assemblyName": self._assembly_name,
            "priorTimelines": [list(pair) for pair in self.previous_timelines],
            **snapshot,
        }

    def recover_failed_assembly(self) -> None:
        """Free the root name without deleting any imported media or other bin."""
        receipt = self._assembly_recovery
        if receipt is None:
            raise ValueError("failed assembly recovery was not authorized")
        assembly = self._checked_failed_assembly(receipt)
        root = self.pool.GetRootFolder()
        name = f"VERA Failed Build {uuid4().hex}"
        before_ids = {self._folder_id(child) for child in self._folder_children(root)}
        self.assert_current_target()
        recovery = self.pool.AddSubFolder(root, name)
        if recovery is None:
            raise ValueError("could not create failed build recovery bin")
        recovery_id = self._folder_id(recovery)
        if (
            recovery_id in before_ids
            or recovery.GetName() != name
            or (self._folder_children(recovery) or self._clip_ids(recovery))
        ):
            raise ValueError("failed build recovery bin identity is uncertain")
        # Read back the exact new destination, then repeat the source check
        # immediately before moving anything.
        destinations = [
            child
            for child in self._folder_children(root)
            if self._folder_id(child) == recovery_id and child.GetName() == name
        ]
        if len(destinations) != 1 or (
            self._folder_children(destinations[0]) or self._clip_ids(destinations[0])
        ):
            raise ValueError("failed build recovery destination is unavailable")
        assembly = self._checked_failed_assembly(receipt)
        if not self.pool.MoveFolders([assembly], destinations[0]):
            raise ValueError("could not move failed build assembly bin")
        self.assert_current_target()
        children = self._folder_children(root)
        if any(child.GetName() == self._assembly_name for child in children):
            raise ValueError("failed build assembly still occupies its original name")
        destinations = [
            child for child in children if self._folder_id(child) == recovery_id
        ]
        if len(destinations) != 1:
            raise ValueError("failed build recovery destination is unavailable")
        moved = self._folder_children(destinations[0])
        if len(moved) != 1 or self._assembly_snapshot(moved[0]) != {
            key: receipt[key]
            for key in ("assemblyBinId", "packageBinId", "packageMediaIds")
        }:
            raise ValueError("failed build assembly move could not be verified")

    def create_bin(self, name: str) -> None:
        if not self.existing_project_mode:
            super().create_bin(name)
            return
        self.assert_current_target()
        if not self.created_bins and not self.pool.SetCurrentFolder(
            self.pool.GetRootFolder()
        ):
            raise ValueError("cannot select existing project root media bin")
        parent = self.pool.GetCurrentFolder()
        expected_parent = (
            self._created_bin_ids[-1]
            if self._created_bin_ids
            else self._assembly_root_id
        )
        if self._folder_id(parent) != expected_parent:
            raise ValueError("current media bin changed before creation")
        children = self._folder_children(parent)
        if any(child.GetName() == name for child in children):
            raise ValueError("media bin name appeared before creation")
        before_ids = {self._folder_id(child) for child in children}
        folder = self.pool.AddSubFolder(parent, name)
        if folder is None:
            raise ValueError("could not create media bin")
        uid = self._folder_id(folder)
        matches = [
            child for child in self._folder_children(parent) if child.GetName() == name
        ]
        if uid in before_ids or len(matches) != 1 or self._folder_id(matches[0]) != uid:
            raise ValueError("created media bin identity is uncertain")
        self._created_bin_ids.append(uid)
        if not self.pool.SetCurrentFolder(folder):
            raise ValueError("could not select created media bin")
        self.created_bins.append(name)

    def create_project(self, name: str) -> None:
        super().create_project(name)
        identity = self.project.GetUniqueId()
        if not isinstance(identity, str) or not identity:
            raise ValueError("created project has no unique identity")
        self.expected_project_id = identity
        self.assert_current_target()

    def create_timeline(self, name: str) -> None:
        if self.existing_project_mode:
            self.assert_current_target()
            if self._timeline_inventory(self.project) != self.previous_timelines:
                raise ValueError("existing timeline inventory changed before creation")
        super().create_timeline(name)
        identity = self.timeline.GetUniqueId()
        if not isinstance(identity, str) or not identity:
            raise ValueError("created timeline has no unique identity")
        self.expected_timeline_id = identity
        if self.existing_project_mode:
            inventory = self._timeline_inventory(self.project)
            if inventory != (*self.previous_timelines, (identity, name)):
                raise ValueError(
                    "new timeline creation changed earlier timeline identities"
                )
            if not self.project.SetCurrentTimeline(self.timeline):
                raise ValueError("could not select the newly created timeline")
        self.assert_current_target()

    def assert_current_target(self) -> None:
        current = self.manager.GetCurrentProject()
        if (
            self.expected_project_id is None
            or current is None
            or current.GetUniqueId() != self.expected_project_id
            or self.project.GetUniqueId() != self.expected_project_id
        ):
            raise ValueError("current project changed; refusing native mutation")
        if self.expected_timeline_id is not None:
            timeline = current.GetCurrentTimeline()
            if timeline is None or timeline.GetUniqueId() != self.expected_timeline_id:
                raise ValueError("current timeline changed; refusing native mutation")
        if self.existing_project_mode:
            expected = self.previous_timelines
            if self.expected_timeline_id is not None:
                expected = (
                    *expected,
                    (self.expected_timeline_id, cast(str, self.expected_timeline_name)),
                )
            if self._timeline_inventory(current) != expected:
                raise ValueError("existing project timeline inventory changed")

    def save_close_reopen(self, project_name: str) -> None:
        self.assert_current_target()
        if self.existing_project_mode and self._timeline_inventory(self.project) != (
            *self.previous_timelines,
            (self.expected_timeline_id, self.expected_timeline_name),
        ):
            raise ValueError("existing timeline inventory changed before save")
        if not self.manager.SaveProject():
            raise ValueError("SaveProject failed")
        self.assert_current_target()
        if not self.manager.CloseProject(self.project):
            raise ValueError("CloseProject failed after save")
        self.project = self.manager.LoadProject(project_name)
        if self.project is None:
            raise ValueError("LoadProject failed after close")
        if self.project.GetUniqueId() != self.expected_project_id:
            raise ValueError("reopened project unique identity differs")
        if self.existing_project_mode:
            inventory = self._timeline_inventory(self.project)
            if inventory != (
                *self.previous_timelines,
                (self.expected_timeline_id, self.expected_timeline_name),
            ):
                raise ValueError("reopened project changed timeline identities")
            target = self.project.GetTimelineByIndex(len(inventory))
            if target is None or target.GetUniqueId() != self.expected_timeline_id:
                raise ValueError("reopened new timeline identity differs")
            if not self.project.SetCurrentTimeline(target):
                raise ValueError("cannot select reopened new timeline")
        elif self.project.GetTimelineCount() != 1 + self._support_timelines():
            raise ValueError("reopened project must contain exactly one timeline")
        self.pool = self.project.GetMediaPool()
        self.timeline = self.project.GetCurrentTimeline()
        self.assert_current_target()

    def _support_timelines(self) -> int:
        """Timelines this Build made besides its own, such as the Intro's bubble."""
        return 0

    def _still_end_frame_compensation(self) -> int:
        # 21.1.1/10 is a calibration candidate; reopened ranges must prove this.
        return 0

    def import_media(self, sources: Sequence[tuple[str, Path]]) -> None:
        if self.existing_project_mode:
            self.assert_current_target()
            folder = self.pool.GetCurrentFolder()
            if (
                len(self._created_bin_ids) != 2
                or self._folder_id(folder) != self._created_bin_ids[-1]
                or self._folder_children(folder)
                or self._clip_ids(folder)
            ):
                raise ValueError("current package media bin changed before import")
        try:
            super().import_media(sources)
        except Exception:
            if self.existing_project_mode:
                self._failed_import_paths = {path.resolve() for _, path in sources}
            raise
        self.expected_paths = {source_id: path.resolve() for source_id, path in sources}

    def verify(self, manifest: Mapping[str, Any]) -> tuple[str, ...]:
        discrepancies = list(super().verify(manifest))
        for track in manifest.get("tracks", []):
            if track["index"] > self.timeline.GetTrackCount(track["kind"]):
                continue
            expected = sorted(
                (
                    event
                    for event in manifest["events"]
                    if event["trackId"] == track["id"]
                ),
                key=lambda event: event["recordRange"]["startFrame"],
            )
            actual_items = sorted(
                self.timeline.GetItemListInTrack(track["kind"], track["index"]),
                key=lambda item: item.GetStart(False),
            )
            if len(expected) != len(actual_items):
                continue
            for event, item in zip(expected, actual_items, strict=True):
                source_range = event.get("sourceRange")
                if source_range is not None and item.GetSourceEndFrame() != (
                    source_range["startFrame"] + source_range["durationFrames"] - 1
                ):
                    # GetSourceEndFrame is inclusive in retained #141/#144 readback.
                    discrepancies.append(f"event {event['id']}: source end mismatch")
        markers = self.timeline.GetMarkers()
        expected_frames = {marker["frame"] for marker in manifest["markers"]}
        if not isinstance(markers, dict) or set(markers) != expected_frames:
            discrepancies.append("marker inventory differs from manifest")
        discrepancies.extend(self._verify_v1_media_inventory(manifest))
        return tuple(discrepancies)

    def _verify_v1_media_inventory(
        self, manifest: Mapping[str, Any]
    ) -> tuple[str, ...]:
        discrepancies: list[str] = []
        folder = self.pool.GetRootFolder()
        for name in self.created_bins:
            folder = next(
                (
                    child
                    for child in folder.GetSubFolderList()
                    if child.GetName() == name
                ),
                None,
            )
            if folder is None:
                return (*discrepancies, "package media folder is unavailable")
        timeline_media = self.timeline.GetMediaPoolItem()
        timeline_media_id = timeline_media.GetMediaId() if timeline_media else None
        media = [
            item
            for item in folder.GetClipList()
            if item.GetMediaId() != timeline_media_id
        ]
        if len(media) != len(manifest["sources"]):
            discrepancies.append("package media count differs from manifest")
        actual = {
            item.GetMediaId(): item.GetClipProperty("File Path") for item in media
        }
        for source in manifest["sources"]:
            source_id = source["id"]
            media_id = self.media_id_by_source[source_id]
            file_path = actual.get(media_id)
            if (
                not isinstance(file_path, str)
                or not file_path
                or Path(file_path).resolve() != self.expected_paths[source_id]
            ):
                discrepancies.append(
                    f"source {source_id}: reopened media identity differs"
                )
        pending = [self.pool.GetRootFolder()]
        while pending:
            current = pending.pop()
            if current.GetUniqueId() != folder.GetUniqueId() and any(
                item.GetMediaId() != timeline_media_id for item in current.GetClipList()
            ):
                discrepancies.append(
                    "unexpected media outside the package media folder"
                )
            pending.extend(current.GetSubFolderList())
        return tuple(discrepancies)


def run_workflow_delivery(
    resolve: Any,
    attestation_path: Path,
    attestation_sha256: str,
    *,
    action: str = "preflight",
    authorize_new_nonproduction: bool = False,
    external_scripting: str | None = None,
    adapter_factory: Callable[[Any], PublicResolveAdapter] | None = None,
    handoff_guard: Callable[[], None] | None = None,
) -> dict[str, Any]:
    """One audited operator action; failures never delete or reuse a target."""
    result: dict[str, Any] = {
        "schemaVersion": "vera-injected-delivery-result/v1",
        "deliveryVersion": DELIVERY_VERSION,
        "sourcePins": SOURCE_PINS,
        "startedAt": datetime.now(UTC).isoformat(),
        "pythonVersion": platform.python_version(),
        "platform": platform.platform(),
        "injectedObjectAvailable": resolve is not None,
        "externalScriptingOperatorStatement": external_scripting,
        "action": action,
        "attestationSha256": attestation_sha256,
        "status": "stopped_safely",
        "verified": False,
        "discrepancies": [],
        "partialTargetRetained": False,
    }
    mutation_started = False
    try:
        if action not in {"preflight", "build"}:
            raise ValueError("action must be preflight or build")
        if action == "build" and (
            authorize_new_nonproduction is not True or external_scripting != "None"
        ):
            raise ValueError(
                "build requires explicit new nonproduction target authorization "
                "and operator confirmation of External Scripting None"
            )
        if handoff_guard is not None:
            handoff_guard()
        package = load_verified_package(attestation_path, attestation_sha256)
        manifest = package.manifest
        attestation = package.attestation
        result.update(
            {
                "buildId": attestation["buildId"],
                "projectName": attestation["projectName"],
                "timelineName": attestation["timelineName"],
                "packageDir": str(package.root),
                "verification": attestation["verification"],
                "verifier": attestation["verifier"],
                "packageVerifiedAt": attestation["verifiedAt"],
                "manifestSha256": sha256(
                    package.root
                    / "Builds"
                    / attestation["buildId"]
                    / "timeline-manifest.json"
                ),
            }
        )
        if resolve is None:
            raise ValueError("Resolve did not inject an API object")
        if manifest["timeline"]["startFrame"] != 0:
            raise ValueError("delivery supports only frame-zero timelines")
        adapter = (adapter_factory or PublicResolveAdapter)(resolve)
        connected = adapter.connected_facts()
        result["connected"] = asdict(connected)
        if (
            connected.edition != "studio"
            or not connected.scripting_available
            or connected.suffix
            or (connected.version, connected.build) not in LEGACY_BUILD_IDENTITIES
        ):
            raise ValueError(
                unsupported_resolve_message(
                    connected.edition,
                    connected.version,
                    connected.build,
                    LEGACY_BUILD_IDENTITIES,
                )
            )
        result["versionEvidence"] = (
            "accepted-34-baseline"
            if (connected.version, connected.build) == STUDIO_21_1_0
            else "21.1.1-10-calibration-candidate-awaiting-producer-acceptance"
        )
        settings = _project_settings(manifest["timeline"])
        result["manualCompletion"] = list(adapter.probe(settings))
        adapter.check_project_name_available(attestation["projectName"])
        load_verified_package(attestation_path, attestation_sha256)
        if action == "preflight":
            result["status"] = "preflight_passed"
            result["message"] = "Read-only injected preflight passed."
            return result

        def mutate(method: Any, *arguments: Any) -> None:
            nonlocal mutation_started
            if handoff_guard is not None:
                handoff_guard()
            current = load_verified_package(attestation_path, attestation_sha256)
            if current != package:
                raise ValueError("handoff changed before native mutation")
            if mutation_started:
                adapter.assert_current_target()
            mutation_started = True
            method(*arguments)

        mutate(adapter.create_project, attestation["projectName"])
        mutate(adapter.configure_project, settings)
        mutate(adapter.create_bin, "VERA Studio Assembly")
        mutate(adapter.create_bin, "Package Media")
        sources: list[tuple[str, Path]] = []
        for source in manifest["sources"]:
            path = (
                package.root / "Media" / "Placeholders" / f"{source['id']}.png"
                if source["kind"] == "placeholder"
                else package.root / source["path"]
            )
            sources.append((cast(str, source["id"]), path.resolve(strict=True)))
        mutate(adapter.import_media, sources)
        mutate(adapter.create_timeline, attestation["timelineName"])
        mutate(adapter.configure_tracks, manifest["tracks"])
        mutate(adapter.place_events, manifest["events"])
        import json

        for marker in manifest["markers"]:
            custom = json.dumps(
                {"markerId": marker["id"], "provenance": marker["provenance"]},
                sort_keys=True,
                separators=(",", ":"),
            )
            mutate(adapter.add_marker, marker, custom)
        mutate(adapter.save_close_reopen, attestation["projectName"])
        if handoff_guard is not None:
            handoff_guard()
        load_verified_package(attestation_path, attestation_sha256)
        discrepancies = adapter.verify(manifest)
        result["discrepancies"] = list(discrepancies)
        result["verified"] = not discrepancies
        result["status"] = "verification_failed" if discrepancies else "verified"
        result["partialTargetRetained"] = bool(discrepancies)
        result["message"] = (
            "New project saved, reopened, and compared against the canonical manifest."
        )
    except Exception as error:
        result["status"] = "mutation_failed" if mutation_started else "stopped_safely"
        result["partialTargetRetained"] = mutation_started
        result["message"] = str(error)
        result["failureType"] = type(error).__name__
        result["discrepancies"] = [str(error)] if mutation_started else []
    finally:
        result["finishedAt"] = datetime.now(UTC).isoformat()
    return result
