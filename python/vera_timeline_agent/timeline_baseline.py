"""Load the baseline a finished timeline is compared against.

A build's results folder is a baseline as it stands. An in-place update (#104)
changes only some rows, so its folder describes the timeline as "the earlier
baseline, with the updated rows taken from this build". That keeps a usable
baseline even when other rows were refused or left out of sync.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any, cast

from .build_stage_receipt import hash_file
from .production_notes import NOTES_ROW, is_note_event, split_markers
from .readback_timeline_cli import _load_readback_package, _read_saved_row_map
from .row_timeline_map import SCHEMA_VERSION_V2, validate_saved_row_map
from .three_way_compare import _document_rows
from .timeline_mixed import MixedLayoutError, project_mixed
from .timeline_rows import fixed_music, mixed_document
from .workflow_v2 import (
    VerifiedPackageV2,
    _read_regular,
    _regular_absolute,
    _strict_object,
)

RECORD_NAME = "timeline-update.json"
BACKUP_NAME = "timeline-update-backup.json"
RECORD_SCHEMA = "vera-timeline-update/v1"
# Some rows changed length and the rest kept their earlier clips (#593).
MIXED_MODE = "mixed"
_MAX_JSON = 16 * 1024 * 1024
_MAX_CHAIN = 200


@dataclass(frozen=True)
class Baseline:
    root: Path
    manifest: dict[str, Any]
    view: dict[str, Any]
    saved: dict[str, Any]
    document: dict[str, Any]
    updated_in_place: bool
    package: VerifiedPackageV2 | None = None
    earlier: Baseline | None = None
    hand_music_ends: Mapping[str, int] = field(default_factory=dict)
    backup_of: Baseline | None = None


def compose(
    manifest: Mapping[str, Any],
    view: Mapping[str, Any],
    new_manifest: Mapping[str, Any],
    new_view: Mapping[str, Any],
    updated_rows: Sequence[str],
) -> tuple[dict[str, Any], dict[str, Any]]:
    """The earlier manifest and view with the updated rows' clips swapped in.

    Only rows updated in place qualify: their clips keep their positions, so
    the timeline's length, tracks and every other row are the earlier ones.
    """
    rows = set(updated_rows)

    def updated(event: Mapping[str, Any]) -> bool:
        if is_note_event(event):
            return NOTES_ROW in rows
        return event["provenance"].get("blockId") in rows

    events = [event for event in manifest["events"] if not updated(event)]
    events += [event for event in new_manifest["events"] if updated(event)]
    events.sort(
        key=lambda event: (event["recordRange"]["startFrame"], event["eventId"])
    )
    view_events = [e for e in view["events"] if not updated(e["v2Event"])]
    view_events += [e for e in new_view["events"] if updated(e["v2Event"])]
    view_events.sort(key=lambda e: (e["recordRange"]["startFrame"], e["id"]))
    used = {event["sourceId"] for event in view_events}
    sources = {source["id"]: source for source in view["sources"]}
    sources.update({source["id"]: source for source in new_view["sources"]})
    replacements = {plan["id"]: plan for plan in new_manifest.get("transitions", [])}
    transitions = []
    for plan in manifest.get("transitions", []):
        if rows & {plan.get("fromRowId"), plan["toRowId"]}:
            if plan["id"] not in replacements:
                raise ValueError("an updated row lost its transition plan")
            earlier, plan = plan, dict(replacements[plan["id"]])
            # A row left out still has its earlier clip on its side of the cut.
            for row, clip in (
                ("fromRowId", "outgoingEventId"),
                ("toRowId", "incomingEventId"),
            ):
                if clip in earlier and earlier.get(row) not in rows:
                    plan[clip] = earlier[clip]
        transitions.append(plan)
    tracks = {track["id"] for track in view["tracks"]}
    if any(event["trackId"] not in tracks for event in view_events):
        raise ValueError("an updated clip is on a track the timeline does not have")
    composed_manifest = {**manifest, "events": events}
    if "transitions" in manifest:
        composed_manifest["transitions"] = transitions
    if "sources" in manifest:
        by_id = {source["id"]: source for source in manifest["sources"]}
        by_id.update({source["id"]: source for source in new_manifest["sources"]})
        composed_manifest["sources"] = [by_id[key] for key in sorted(by_id)]
    composed_view = {
        **view,
        "events": view_events,
        "sources": [sources[key] for key in sorted(used)],
    }
    if NOTES_ROW in rows:
        composed_view["markers"] = sorted(
            [*split_markers(view)[1], *split_markers(new_view)[0]],
            key=lambda marker: (marker["frame"], marker["id"]),
        )
    return composed_manifest, composed_view


def _with_note_markers(
    manifest: Mapping[str, Any],
    view: Mapping[str, Any],
    notes: Sequence[Mapping[str, Any]],
) -> tuple[dict[str, Any], dict[str, Any]]:
    """The note markers a length change left alone, because it was not told of any."""
    events = [event for event in manifest["events"] if not is_note_event(event)]
    return (
        {**manifest, "events": [*events, *(marker["provenance"] for marker in notes)]},
        {**view, "markers": [*split_markers(view)[1], *notes]},
    )


def swapped_document(
    before: Mapping[str, Any], after: Mapping[str, Any], updated_rows: Sequence[str]
) -> dict[str, Any]:
    """The earlier script with the swapped rows' text; every row stays in place."""
    blocks = {block["id"]: block for block in after["activeDraft"]["blocks"]}
    draft = {
        **before["activeDraft"],
        "blocks": [
            blocks.get(block["id"], block) if block["id"] in updated_rows else block
            for block in before["activeDraft"]["blocks"]
        ],
    }
    return {**before, "activeDraft": draft}


def check_chain(baseline: Baseline) -> None:
    """Refuse an update whose own folder would be one too many to load."""
    links, earlier = 1, baseline.backup_of or baseline.earlier
    while earlier is not None:
        links, earlier = links + 1, earlier.backup_of or earlier.earlier
    if links > _MAX_CHAIN:
        raise ValueError("the chain of timeline updates is too long or loops")


def read_record(root: Path) -> dict[str, Any] | None:
    path = root / RECORD_NAME
    if not path.exists() and not path.is_symlink():
        return None
    record = _strict_object(
        _read_regular(path, "timeline update record", max_bytes=_MAX_JSON),
        "timeline update record",
    )
    rows = record.get("updatedRows")
    previous = record.get("previousBaseline")
    full = record.get("mode") == "full"
    retained = record.get("retainedMediaPaths", [])
    music_ends = record.get("handMusicEnds", {})
    if (
        record.get("schemaVersion") != RECORD_SCHEMA
        or record.get("mode") not in (None, "full", MIXED_MODE)
        or (
            not full
            and (
                not isinstance(rows, list)
                or not rows
                or any(not isinstance(row, str) or not row for row in rows)
                or len(set(rows)) != len(rows)
            )
        )
        or not isinstance(retained, list)
        or any(
            not isinstance(path, str) or not Path(path).is_absolute()
            for path in retained
        )
        or len(set(retained)) != len(retained)
        or not isinstance(music_ends, dict)
        or any(
            not uid or type(end) is not int or end < 0
            for uid, end in music_ends.items()
        )
        or not isinstance(previous, str)
        or not Path(previous).is_absolute()
    ):
        raise ValueError("timeline update record is invalid")
    return record


def _attested(package: VerifiedPackageV2, name: str, label: str) -> dict[str, Any]:
    """Read one signed input of a build."""
    return _strict_object(
        _read_regular(
            package.root / "Builds" / package.manifest["buildId"] / name,
            label,
            max_bytes=_MAX_JSON,
        ),
        label,
    )


def _script_document(package: VerifiedPackageV2) -> dict[str, Any]:
    return _attested(package, "script-document.json", "attested original script")


def _dependencies(package: VerifiedPackageV2) -> dict[str, Any]:
    return _attested(
        package, "compiler-dependencies.json", "attested compiler dependencies"
    )


def word_timing(baseline: Baseline) -> dict[str, Any]:
    """The word timing each narrated row was built with, by row ID."""
    if baseline.backup_of is not None:
        return word_timing(baseline.backup_of)
    if baseline.package is None:
        return {}
    dependencies = _dependencies(baseline.package)
    timing = {
        row["blockId"]: row
        for key in ("narrationTimingMaps", "narrationBoundaryEvidence")
        for row in dependencies.get(key, [])
    }
    if baseline.earlier is None:
        return timing
    record = read_record(baseline.root)
    updated = record["updatedRows"] if record else []
    return word_timing(baseline.earlier) | {
        row: timing[row] for row in updated if row in timing
    }


def finished_row_audio_treatment(output: Path) -> dict[str, Any] | None:
    """The sound defaults a finished build froze, or none for an older build.

    Compiling the current script with these keeps later defaults from looking
    like edits to its music, ambience, effects and speech. Only the signed inputs
    are read, so media moved since the build does not matter here.
    """
    if (output / BACKUP_NAME).exists():
        baseline = load_baseline(output, allow_missing_media=True)
        assert baseline.package is not None
        package = baseline.package
    else:
        package = _load_readback_package(output.absolute(), allow_missing_media=True)
    return cast(dict[str, Any] | None, _dependencies(package).get("rowAudioTreatment"))


def load_baseline(
    output: Path, *, allow_missing_media: bool = False, _depth: int = 0
) -> Baseline:
    """Verify and load a build or update folder as a comparison baseline."""
    if _depth > _MAX_CHAIN:
        raise ValueError("the chain of timeline updates is too long or loops")
    root = _regular_absolute(output.absolute(), "baseline output", directory=True)
    saved = _read_saved_row_map(root)
    if saved is None:
        raise ValueError("this output has no row-timeline-map.json baseline")
    if saved.get("version") == 1:
        raise ValueError("this build has a version 1 row map; it needs a new baseline")
    if saved.get("schemaVersion") != SCHEMA_VERSION_V2:
        raise ValueError("unrecognized Resolve baseline format")
    backup_path = root / BACKUP_NAME
    if backup_path.exists() or backup_path.is_symlink():
        backup = _strict_object(
            _read_regular(backup_path, "update backup record", max_bytes=_MAX_JSON),
            "update backup record",
        )
        source = Path(backup["source"])
        original = load_baseline(
            source, allow_missing_media=allow_missing_media, _depth=_depth + 1
        )
        if (
            baseline_evidence(original) != backup["sourceFiles"]
            or any(
                original.saved[key] != saved[key]
                for key in ("resolveProjectId", "projectName")
            )
            or saved["timelineId"] == original.saved["timelineId"]
        ):
            raise ValueError("the backup no longer matches its original baseline")
        validate_saved_row_map(original.manifest, original.view, saved)
        return replace(
            original,
            root=root,
            saved=saved,
            backup_of=original,
            earlier=None,
            hand_music_ends=backup["handMusicEnds"],
        )
    package = _load_readback_package(root, allow_missing_media=allow_missing_media)
    record = read_record(root)
    if record is not None and record.get("buildId") != package.manifest["buildId"]:
        raise ValueError("timeline update record is for a different build")
    if record is None or record.get("mode") == "full":
        # A build, or an update that brought the whole timeline to its script.
        validate_saved_row_map(package.manifest, package.view, saved)
        if record is None and (
            saved["timelineName"] != package.attestation["timelineName"]
        ):
            raise ValueError("baseline timeline name differs from the verified build")
        if record is not None and saved.get("timelineId") != record.get("timelineId"):
            raise ValueError("update baseline is for a different Resolve timeline")
        document = _script_document(package)
        manifest, view = package.manifest, package.view
        kept = (record or {}).get("keptNoteMarkers")
        if kept is not None:
            if not isinstance(kept, list) or not all(
                is_note_event(marker["provenance"]) for marker in kept
            ):
                raise ValueError("timeline update record is invalid")
            manifest, view = _with_note_markers(manifest, view, kept)
        return Baseline(
            root,
            manifest,
            view,
            saved,
            document,
            record is not None,
            package,
            hand_music_ends=(record or {}).get("handMusicEnds", {}),
        )
    try:
        earlier = load_baseline(
            Path(record["previousBaseline"]),
            allow_missing_media=allow_missing_media,
            _depth=_depth + 1,
        )
    except (OSError, ValueError) as error:
        raise ValueError(
            f"the earlier baseline this update builds on is unusable ({error})"
        ) from error
    kept = record.get("keptNoteMarkers")
    if kept is not None and (
        not isinstance(kept, list)
        or not all(
            isinstance(marker, dict)
            and isinstance(marker.get("provenance"), dict)
            and is_note_event(marker["provenance"])
            for marker in kept
        )
    ):
        raise ValueError("timeline update record is invalid")
    if record.get("mode") == MIXED_MODE:
        try:
            current = _script_document(package)
            document = mixed_document(earlier.document, current, record["updatedRows"])
            previous = (earlier.manifest, earlier.view)
            current_projected = (package.manifest, package.view)
            if kept is not None:
                previous = _with_note_markers(*previous, [])
                current_projected = _with_note_markers(*current_projected, [])
            manifest, view = project_mixed(
                *previous,
                *current_projected,
                record["updatedRows"],
                _document_rows(earlier.document),
                current_order=_document_rows(current),
                blocks=[block["id"] for block in document["activeDraft"]["blocks"]],
                fixed_music=fixed_music(earlier.document, current),
            )
        except (MixedLayoutError, KeyError) as error:
            raise ValueError(
                f"the mixed update record does not fit: {error}"
            ) from error
    else:
        manifest, view = compose(
            earlier.manifest,
            earlier.view,
            package.manifest,
            package.view,
            record["updatedRows"],
        )
        document = swapped_document(
            earlier.document, _script_document(package), record["updatedRows"]
        )
    if kept is not None:
        manifest, view = _with_note_markers(manifest, view, kept)
    validate_saved_row_map(manifest, view, saved)
    if any(
        saved.get(key) != earlier.saved.get(key)
        for key in ("timelineId", "timelineName", "resolveProjectId", "projectName")
    ):
        raise ValueError("update baseline is for a different Resolve timeline")
    return Baseline(
        root,
        manifest,
        view,
        saved,
        document,
        True,
        package,
        earlier,
        hand_music_ends=record.get("handMusicEnds", {}),
    )


def baseline_evidence(baseline: Baseline) -> dict[str, str]:
    """Pin the comparison records across a mixed or backup baseline chain."""
    files = {}
    current: Baseline | None = baseline
    while current is not None:
        for name in (
            "row-timeline-map.json",
            "v2-attestation.json",
            RECORD_NAME,
            BACKUP_NAME,
        ):
            path = current.root / name
            if path.is_file():
                files[str(path)] = hash_file(path)
        current = current.backup_of or current.earlier
    return files
