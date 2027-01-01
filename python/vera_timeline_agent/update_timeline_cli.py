"""Update only the changed rows of the open, hand-finished VERA timeline.

Shows what it would do and changes nothing until rows are agreed. Before any
change it duplicates the timeline and keeps the copy as the archive.
"""

from __future__ import annotations

import argparse
import contextlib
import sys
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

from . import timeline_retime_native as retime
from . import timeline_update as planning
from . import timeline_update_native as native
from .build_jobs import BuildJobError, NeedsAction, UncertainResult
from .build_timeline_once import (
    BuildOptions,
    StageTimings,
    _external_resolve,
    _read_json,
    compile_prepared,
    exclusive_resolve_build,
    package_compiled,
)
from .observe_timeline_cli import observe_current
from .package_cache import default_cache_root
from .presenter_warning_validation import narration_trim_warnings
from .production_notes import (
    NOTES_ROW,
    NoteChanges,
    live_note_markers,
    omitted_note_warnings,
    plan_note_changes,
    same_timing,
    split_markers,
    without_notes,
)
from .resolve_studio_versions import (
    RETIME_IDENTITIES,
    STUDIO_21_2_1,
    UPDATE_IN_PLACE_IDENTITIES,
    unsupported_resolve_message,
)
from .table_native import highlight_word_warnings
from .three_way_compare import _document_rows, compare_three_way_rows
from .timeline_baseline import (
    Baseline,
    _with_note_markers,
    baseline_evidence,
    compose,
    finished_row_audio_treatment,
    load_baseline,
    read_record,
    swapped_document,
)
from .timeline_mixed import (
    MixedLayoutError,
    project_mixed,
    same_timeline,
    timeline_wide,
)
from .timeline_rows import (
    ROUTE_PLACE,
    ROUTE_REMOVE,
    RowChanges,
    fixed_music,
    misplaced_hand_moves,
    mixed_document,
    row_changes,
    stale_copies,
    with_own_spans,
)
from .timeline_rows_native import RowPlacer
from .timeline_update_baseline import (
    clear_started,
    discard_baseline,
    mark_started,
    publish,
    read_started,
    rehearse_baseline,
    unfinished_update,
    write_backup,
    write_baseline,
)
from .transition_delivery_v2 import is_edge_wipe, is_swish
from .update_plan_job import remember_update_baseline
from .workflow_v2 import (
    _UNVERIFIED_2997_RATE,
    VerifiedPackageV2,
    _current_readback_target,
    _frame_rate,
    _marker_stamp,
    _package_path,
    _plain_video_timeline,
    _stamp,
)

Choice = Sequence[str] | str | None
Chooser = Callable[[Sequence[Mapping[str, Any]]], Choice]


class ResolveClosed(NeedsAction):
    """The updater could not connect to Resolve."""


@dataclass(frozen=True)
class UpdateOptions:
    baseline_output: Path
    script: Path
    output: Path
    inputs: Path | None = None
    package_cache: Path | None = None
    resolve_app: Path | None = None


def prepare_current(options: UpdateOptions, timings: StageTimings) -> VerifiedPackageV2:
    """Compile and package the current script. Never contacts Resolve."""
    compiled = compile_prepared(
        BuildOptions(
            script=options.script,
            output=options.output,
            inputs=options.inputs,
            row_audio_treatment=finished_row_audio_treatment(options.baseline_output),
        ),
        timings=timings,
    )
    checked, _, _ = package_compiled(
        compiled,
        timings=timings,
        package_cache=options.package_cache or default_cache_root(),
    )
    return checked


@dataclass
class Batch:
    """A structural change's edits, sorted by what Resolve has to do."""

    ops: list[dict[str, Any]]
    transitions: list[dict[str, Any]]
    removed: list[dict[str, Any]]
    placed: list[dict[str, Any]]


def _batch(
    edits: Sequence[Mapping[str, Any]],
    timeline: Any,
    view: Mapping[str, Any],
    saved: Mapping[str, Any],
) -> Batch:
    batch = Batch([], [], [], [])
    tracks = {track["id"]: track for track in view["tracks"]}
    for edit in edits:
        if edit["route"] == planning.ROUTE_TRANSITION:
            batch.transitions.append(dict(edit))
        elif edit["route"] == ROUTE_REMOVE:
            batch.removed.append(dict(edit))
        elif edit["route"] == ROUTE_PLACE:
            track = tracks[edit["trackId"]]
            batch.placed.append(
                {
                    **edit,
                    "slot": (track["kind"], track["index"]),
                    "trackName": track["name"],
                }
            )
        elif edit["route"] == planning.ROUTE_RETIME:
            batch.ops.append(dict(edit))
        else:  # A same-length swap is a retime that goes nowhere.
            item = native.live_items(timeline)[edit["resolveItemId"]][2]
            batch.ops.append(
                {
                    **edit,
                    "startFrame": item.GetStart(False),
                    "previousStartFrame": item.GetStart(False),
                    "previousDurationFrames": edit["durationFrames"],
                    "replaceAudio": False,
                }
            )
    if batch.placed:
        leaving = {edit["resolveItemId"] for edit in batch.removed}
        leaving.update(
            edit["resolveItemId"] for edit in batch.ops if edit["replaceAudio"]
        )
        surviving = native.live_items(timeline).keys() - leaving
        for edit in batch.placed:
            edit["trackAnchors"] = [
                item["resolveItemId"]
                for row in saved["rows"]
                for item in row["items"]
                if item["trackId"] == edit["trackId"]
                and item["resolveItemId"] in surviving
            ]
    return batch


def _knows_notes(package: VerifiedPackageV2) -> bool:
    """Whether the build was told about production notes, even that there are none.

    Prepared inputs from before #1280 say nothing. Reading that as "no notes"
    would take every note marker off the timeline.
    """
    path = (
        package.root
        / "Builds"
        / package.manifest["buildId"]
        / "compiler-dependencies.json"
    )
    return path.is_file() and "productionNotes" in _read_json(path)


def _note_changes(
    baseline: Baseline,
    current: VerifiedPackageV2,
    live: Any,
    *,
    script_markers: Sequence[Mapping[str, Any]] | None = None,
    rulers: Mapping[int, int] | None = None,
) -> NoteChanges:
    """Plan notes around the other markers at their final frames."""
    old, old_script = split_markers(baseline.view)
    new, _ = split_markers(current.view)
    taken = {int(float(frame)): marker for frame, marker in without_notes(live).items()}
    if script_markers is not None:
        stamps = {marker["frame"]: _marker_stamp(marker) for marker in old_script}
        taken = {
            (rulers or {}).get(frame, frame): marker
            for frame, marker in taken.items()
            if marker.get("customData") != stamps.get(frame)
        }
        taken.update({marker["frame"]: marker for marker in script_markers})
    return plan_note_changes(
        live,
        old,
        new,
        stamps={marker["id"]: _marker_stamp(marker) for marker in new},
        duration=current.view["timeline"]["durationFrames"],
        taken=taken.keys(),
        retiming=script_markers is not None,
    )


@dataclass(frozen=True)
class UpdatePreview:
    """The planner's row decisions and the result of choosing all safe rows."""

    rows: Sequence[Mapping[str, Any]]
    selected: Sequence[str]
    moved: Sequence[Mapping[str, str]]
    timeline_digest: str
    package_digest: str
    baseline_files: Mapping[str, str]


@dataclass(frozen=True)
class ReviewedUpdate:
    """App approval checks, executed under the same lock as the native write."""

    choose: Callable[[UpdatePreview], Choice]
    before_write: Callable[
        [str, Sequence[str], Sequence[Mapping[str, str]], Baseline], None
    ]
    backup: Path
    archive_tag: str


def plan_update(
    options: UpdateOptions,
    *,
    resolve_factory: Callable[[], Any] | None = None,
    prepare: Callable[
        [UpdateOptions, StageTimings], VerifiedPackageV2
    ] = prepare_current,
) -> UpdatePreview:
    """Read the same plan shown by the CLI without entering the apply path."""
    result = _run_update(
        options,
        None,
        emit=lambda _: None,
        resolve_factory=resolve_factory,
        prepare=prepare,
    )
    assert isinstance(result, UpdatePreview)
    return result


def update_once(
    options: UpdateOptions,
    choose: Chooser,
    *,
    emit: Callable[[str], None] = print,
    resolve_factory: Callable[[], Any] | None = None,
    prepare: Callable[
        [UpdateOptions, StageTimings], VerifiedPackageV2
    ] = prepare_current,
    now: Callable[[], datetime] = datetime.now,
    review: ReviewedUpdate | None = None,
) -> dict[str, Any]:
    """Plan, ask, then update the agreed rows. Returns the report."""
    result = _run_update(
        options,
        choose,
        emit=emit,
        resolve_factory=resolve_factory,
        prepare=prepare,
        now=now,
        review=review,
    )
    assert isinstance(result, dict)
    return result


def _run_update(
    options: UpdateOptions,
    choose: Chooser | None,
    *,
    emit: Callable[[str], None],
    resolve_factory: Callable[[], Any] | None,
    prepare: Callable[[UpdateOptions, StageTimings], VerifiedPackageV2],
    now: Callable[[], datetime] = datetime.now,
    review: ReviewedUpdate | None = None,
) -> dict[str, Any] | UpdatePreview:
    try:
        baseline = load_baseline(options.baseline_output)
    except ValueError as error:
        raise NeedsAction(
            f"the earlier build cannot be used as a baseline: {error}"
        ) from error
    saved, baseline_document = baseline.saved, baseline.document
    baseline_files = baseline_evidence(baseline) if choose is None or review else {}
    current_document = _read_json(options.script)
    current = prepare(options, StageTimings(emit=lambda _: None))
    if any(
        _frame_rate(view["timeline"]) == _UNVERIFIED_2997_RATE
        for view in (baseline.view, current.view)
    ):
        raise NeedsAction("29.97 fps in-place Update has not been checked in Resolve.")
    if any(
        is_edge_wipe(plan) and plan["disposition"] == "apply"
        for manifest in (baseline.manifest, current.manifest)
        for plan in manifest.get("transitions", ())
    ):
        raise NeedsAction(
            "Edge Wipe is unavailable for in-place Update. Use a fresh Build."
        )
    if any(
        is_swish(plan) and plan["disposition"] == "apply"
        for manifest in (baseline.manifest, current.manifest)
        for plan in manifest.get("transitions", ())
    ):
        raise NeedsAction(
            "Swish is unavailable for in-place Update. Use a fresh Build."
        )
    output = options.output.absolute()

    with exclusive_resolve_build():
        resolve = (
            resolve_factory()
            if resolve_factory
            else _external_resolve(options.resolve_app)
        )
        if resolve is None:
            raise ResolveClosed("open Resolve Studio before updating the timeline")
        fields = resolve.GetVersion()[:4]
        version = ".".join(map(str, fields[:3]))
        build = str(fields[3]) if len(fields) == 4 else ""
        edition = "studio" if resolve.IsStudio() else "free"
        identity = (version, build)
        if (
            edition != "studio"
            or not isinstance(fields, list)
            or any(type(field) is not int for field in fields)
            or identity not in UPDATE_IN_PLACE_IDENTITIES
        ):
            raise NeedsAction(
                unsupported_resolve_message(
                    edition, version, build, UPDATE_IN_PLACE_IDENTITIES
                )
            )
        can_retime = identity in RETIME_IDENTITIES
        row_edits = row_changes(baseline_document, current_document)
        if identity == STUDIO_21_2_1 and (
            row_edits.added
            or row_edits.removed
            or row_edits.moved
            or not all(
                _plain_video_timeline(view) for view in (baseline.view, current.view)
            )
            or any(
                plan["disposition"] == "apply"
                for manifest in (baseline.manifest, current.manifest)
                for plan in manifest.get("transitions", ())
            )
            or any(
                isinstance(removal := event.get("barRemoval"), Mapping)
                and removal.get("decision") == "apply"
                for view in (baseline.view, current.view)
                for event in view["events"]
            )
            or any(split_markers(view)[0] for view in (baseline.view, current.view))
        ):
            raise NeedsAction(
                "Studio 21.2.1 build 7 Update is qualified for an existing 24 fps "
                "picture-and-narration timeline without native effects, production "
                "notes, or added, removed or reordered rows."
            )

        def read(
            *, first: bool = False
        ) -> tuple[Any, Any, dict[str, Any], dict[str, Any], str | None]:
            manager, timeline, _, _ = _current_readback_target(
                resolve,
                project_name=saved["projectName"],
                timeline_name=saved["timelineName"],
                project_uid=saved["resolveProjectId"],
                timeline_uid=saved["timelineId"],
            )
            seen = native.snapshot(timeline)
            digest = (
                native.plan_fingerprint(resolve, timeline, seen)
                if choose is None or review is not None
                else None
            )
            if first:
                # Before the clips are matched to the baseline: a half-finished
                # update can leave markers that cannot be matched at all.
                refuse_half_updated(seen, manager.GetCurrentProject())
            return (
                manager,
                timeline,
                # A clip he cut in two is his work, not a reason to stop.
                observe_current(resolve, saved, baseline.view, allow_copies=True),
                seen,
                digest,
            )

        def setup_recovery(setup: Mapping[str, Any]) -> str:
            if setup.get("saved") is False:
                return (
                    "No archive or update bin was attempted. Preserve your work "
                    "and retry after Resolve can save the project."
                )
            return (
                f"The unfinished setup is archive {setup.get('archiveName')!r} "
                f"(ID {setup.get('archiveId')!r}) and bin {setup.get('binName')!r} "
                f"(ID {setup.get('binId')!r}). VERA will not create another copy. "
                "Only if there is no later work to keep and the project has not "
                "been saved since setup, close without saving and reopen. Otherwise, "
                "preserve your work. If the setup is still present "
                "(for example with Live Save), use a fresh Build instead."
            )

        def refuse_half_updated(seen: Mapping[str, Any], project: Any) -> None:
            fingerprint = native.fingerprint(seen)
            note = read_started(baseline)
            if note is not None and note.get("timelineId") == saved["timelineId"]:
                setup = note.get("setup")
                if review is not None or (
                    isinstance(setup, dict) and setup.get("reviewedUpdate")
                ):
                    raise NeedsAction(
                        "an earlier app update may have written to this timeline"
                    )
                # A durable pre-save intent cannot have created any setup objects.
                # After save, exact inventories are needed to prove rollback:
                # even a failed native import may have created an unrecorded item.
                try:
                    discarded = isinstance(setup, dict) and (
                        (
                            setup.get("saved") is False
                            and setup.get("archiveId") is None
                            and setup.get("binId") is None
                            and setup.get("media") == {}
                            and setup.get("editsStarted") is False
                        )
                        or (
                            (
                                setup.get("editsStarted") is False
                                or note.get("before") == fingerprint
                            )
                            and native.setup_absent(project, setup)
                        )
                    )
                except native.NativeUpdateError as error:
                    raise NeedsAction(
                        f"could not verify the unfinished setup: {error}"
                    ) from error
                if discarded:
                    if choose is None:
                        return  # A plan leaves the recovery record alone.
                    clear_started(baseline)
                    if read_started(baseline) is not None:
                        raise NeedsAction(
                            "the discarded update note could not be cleared"
                        )
                elif (
                    isinstance(setup, dict)
                    and setup.get("editsStarted") is False
                    and note.get("before") != fingerprint
                ):
                    raise NeedsAction(
                        "the earlier setup stopped before editing any clip, "
                        "but the original timeline has since changed. "
                        + setup_recovery(setup)
                    )
            stopped = unfinished_update(baseline, fingerprint)
            if stopped is not None:
                raise NeedsAction(
                    "an earlier update from this folder stopped partway and this "
                    "timeline is not as it was before it; its report is in "
                    f"{stopped}. {planning.AFTER_A_STOP}"
                )

        manager, timeline, observation, before, plan_digest = read(first=True)
        if not isinstance(before["markers"], Mapping):
            raise NeedsAction("Resolve did not return this timeline's markers")
        if identity == STUDIO_21_2_1 and (
            any(item["type"] == "transition" for item in before["items"])
            or live_note_markers(before["markers"])
        ):
            raise NeedsAction(
                "Studio 21.2.1 build 7 Update has not been checked with "
                "Resolve transitions or production-note markers."
            )
        old_notes, old_script = split_markers(baseline.view)
        new_notes, _ = split_markers(current.view)
        base_manifest, base_view = (
            _with_note_markers(baseline.manifest, baseline.view, [])
            if old_notes
            else (baseline.manifest, baseline.view)
        )
        next_manifest, next_view = (
            _with_note_markers(current.manifest, current.view, [])
            if new_notes
            else (current.manifest, current.view)
        )
        knows_notes = _knows_notes(current)
        steady_notes = None
        note_gap = None
        if not knows_notes:
            if live_note_markers(before["markers"]) or old_notes:
                note_gap = "these inputs do not say which notes the script has"
        elif same_timing(baseline.manifest, current.manifest):
            steady_notes = _note_changes(baseline, current, before["markers"])
        elif old_notes or new_notes or live_note_markers(before["markers"]):
            note_gap = "the script's timing changed and is not updated here"
        takes = {row["id"]: row["takes"] for row in before["items"]}
        trimmed_music = planning.hand_trimmed_music(
            baseline.view, saved, observation, baseline.hand_music_ends
        )
        hand_music_ends = {uid: end for uid, (_, end) in trimmed_music.items()}

        def make_plan(
            manifest: Mapping[str, Any],
            view: Mapping[str, Any],
            document: Mapping[str, Any],
            changes: RowChanges,
            *,
            retime_rows: frozenset[str] = frozenset(),
            retime_editor_moves: Mapping[str, int] | None = None,
        ) -> tuple[dict[str, Any], list[dict[str, Any]]]:
            comparison = with_own_spans(
                compare_three_way_rows(
                    baseline.manifest,
                    saved,
                    baseline_document,
                    manifest,
                    document,
                    observation,
                    retime_rows=retime_rows,
                    retime_editor_moves=retime_editor_moves,
                ),
                baseline.manifest,
                manifest,
            )
            plans = planning.plan_rows(
                baseline_manifest=baseline.manifest,
                baseline_view=baseline.view,
                baseline_document=baseline_document,
                current_manifest=manifest,
                current_view=view,
                current_document=current_document,
                saved_map=saved,
                comparison=comparison,
                observation=observation,
                takes=takes,
                can_retime=can_retime,
                changes=changes,
                hand_music_ends=hand_music_ends,
            )
            return comparison, plans

        script_stamps = {
            marker["frame"]: _marker_stamp(marker) for marker in old_script
        }
        comparison, plans = make_plan(
            current.manifest, current.view, current_document, row_edits
        )
        note_plan = planning.plan_notes_row(steady_notes) if steady_notes else None
        if note_plan:
            plans.append(note_plan)
        # Rows that only swap a picture. Nothing moves, so what they leave is
        # known exactly and the rules for a changed layout do not apply.
        swaps = {
            plan["rowId"]
            for plan in plans
            if plan["refusal"] is None
            and plan["edits"]
            and plan["group"] != planning.ROUTE_RETIME
        }

        def uids_after(edits: Sequence[Mapping[str, Any]]) -> dict[str, str]:
            """Which Resolve clip shows each event once these edits are made."""
            uids = {
                item["eventId"]: item["resolveItemId"]
                for row in saved["rows"]
                for item in row["items"]
            }
            renamed = [edit for edit in edits if "previousEventId" in edit]
            for edit in renamed:
                uids.pop(edit["previousEventId"], None)
            for edit in renamed:
                if "eventId" in edit:
                    uids[edit["eventId"]] = edit["resolveItemId"]
            return uids

        def unrecordable(
            manifest: Mapping[str, Any],
            view: Mapping[str, Any],
            edits: Sequence[Mapping[str, Any]],
            *,
            whole: bool,
        ) -> str | None:
            """Why the timeline these edits leave could not be recorded, or None.

            It has to be known here, not after Resolve has been edited.
            """
            placed = {
                edit["eventId"]: f"new clip {edit['eventId']}"
                for edit in edits
                if edit["route"] == ROUTE_PLACE
            }
            uids = uids_after(edits)
            # A clip no edit touches keeps the VERA marker it has. If the record
            # asked for another, the next update could not match the clip.
            marked = {event["id"]: _stamp(event) for event in baseline.view["events"]}
            touched = {edit["eventId"] for edit in edits if "eventId" in edit}
            present = {item["id"] for item in before["items"]}
            if any(
                event["id"] not in touched
                and uids.get(event["id"]) in present
                and marked.get(event["id"]) != _stamp(event)
                for event in view["events"]
            ):
                return (
                    "VERA could not record the timeline this change would leave, "
                    "so it is not made (a clip changes in a way VERA cannot carry "
                    "out in place, such as where its music was asked to end)."
                )
            try:
                rehearse_baseline(baseline, manifest, view, uids | placed, whole=whole)
            except Exception as error:
                return (
                    "VERA could not record the timeline this change would leave, "
                    f"so it is not made ({error})."
                )
            return None

        idle = {
            plan["rowId"]
            for plan in plans
            if plan["refusal"] == planning.NOTHING_TO_UPDATE
        }

        def places(view: Mapping[str, Any]) -> list[tuple[Any, ...]]:
            return sorted(
                (event["trackId"], *sorted(event["recordRange"].items()))
                for event in view["events"]
            )

        old_order = _document_rows(baseline_document)
        new_order = _document_rows(current_document)
        together_reason = (
            "markers or clips that belong to no row sit at fixed frames "
            "and follow the whole timeline's length"
            if timeline_wide(base_manifest, base_view)
            or timeline_wide(next_manifest, next_view)
            else None
        )

        def evaluate(
            chosen: frozenset[str], named: frozenset[str] = frozenset()
        ) -> planning.Evaluation:
            """Plan exactly these rows against the live timeline. Writes nothing."""
            by_id = {plan["rowId"]: plan for plan in plans}
            if (
                identity == STUDIO_21_2_1
                and chosen
                and (
                    len(chosen) != 1
                    or not any(
                        plan["rowId"] in chosen
                        and plan["group"] == planning.ROUTE_RETIME
                        and plan["lengthDelta"] > 0
                        for plan in plans
                    )
                )
            ):
                reason = (
                    "Studio 21.2.1 build 7 Update can lengthen "
                    "one existing row at a time."
                )
                return planning.Evaluation([], [reason], chosen)
            # Half of one change, such as a join, would lose or repeat words. This
            # holds however the rows were chosen.
            own = {p["rowId"] for p in plans if p["own"]} - idle
            blockers = [
                f"{by_id[row]['label']} goes with {by_id[other]['label']} "
                f"({reason}), so both have to be updated together"
                for row, (members, reason) in row_edits.units.items()
                for other in members
                if row in chosen and other in own - chosen
            ][:1]
            changing = {
                plan["rowId"]
                for plan in plans
                if plan["own"]
                and plan["rowId"] not in idle
                and plan.get("selection", {}).get("kind") != "follows"
            }
            rows = chosen - {NOTES_ROW}
            swapped = bool(chosen) and rows <= swaps
            document = (
                swapped_document(baseline_document, current_document, sorted(rows))
                if swapped
                else mixed_document(baseline_document, current_document, rows)
            )
            changes = row_edits.only(rows)
            try:
                manifest, view = (
                    compose(
                        base_manifest,
                        base_view,
                        next_manifest,
                        next_view,
                        sorted(rows),
                    )
                    if swapped
                    else project_mixed(
                        base_manifest,
                        base_view,
                        next_manifest,
                        next_view,
                        rows,
                        old_order,
                        current_order=new_order,
                        blocks=[
                            block["id"] for block in document["activeDraft"]["blocks"]
                        ],
                        fixed_music=fixed_music(baseline_document, current_document),
                    )
                )
                # Only a timeline that is exactly the current build's may be
                # recorded as the whole script; a row that was not chosen can
                # never be swept in by the rows that were.
                full = same_timeline(manifest, view, next_manifest, next_view)
                if (
                    not full
                    and chosen >= changing
                    and _document_rows(document) == new_order
                    # Clips move or change length; a picture swap writes no marker.
                    and places(view) != places(baseline.view)
                ):
                    # Every row with a change is chosen, so this is the script's
                    # own timeline, headings, notes and messages included.
                    full = True
            except ValueError as error:
                if not swapped and not isinstance(error, MixedLayoutError):
                    raise
                if swapped or not chosen >= changing or any(map(changes.kind, chosen)):
                    return planning.Evaluation([], [str(error)], chosen)
                full = True
            if full:
                manifest, view = next_manifest, next_view
                document = current_document
            chosen_comparison, chosen_plans = make_plan(
                manifest, view, document, changes
            )
            structural = any(p["group"] == planning.ROUTE_RETIME for p in chosen_plans)
            notes = steady_notes if NOTES_ROW in chosen else None
            kept_notes = new_notes if notes is not None else old_notes
            extra: dict[str, Any] = {
                "full": full,
                "swapped": swapped,
                "manifest": manifest,
                "view": view,
                "comparison": chosen_comparison,
                "structural": structural,
                "editor": {},
                "rulers": {},
                "copies": stale_copies(observation, baseline.view, view),
                "batch": Batch([], [], [], []),
                "checked": {"expect": {}, "bonds": [], "end": 0},
            }
            if structural:
                editor, problems = planning.editor_moves(observation, chosen_comparison)
                rulers, lost = planning.ruler_moves(
                    without_notes(before["markers"]), script_stamps, chosen_comparison
                )
                if full and knows_notes:
                    notes = _note_changes(
                        baseline,
                        current,
                        before["markers"],
                        script_markers=view.get("markers", []),
                        rulers=rulers,
                    )
                    kept_notes = new_notes
                problems += lost
                blockers += problems + planning.global_gaps_for_group(chosen_comparison)
                blockers += misplaced_hand_moves(
                    observation,
                    chosen_comparison,
                    saved,
                    preserved_trims=hand_music_ends.keys(),
                )
                for plan in chosen_plans:
                    # A row that was not chosen and has no clip to change cannot
                    # stand in the way of the rows that were.
                    if plan["refusal"] is not None and (
                        plan["rowId"] in chosen
                        or plan["refusal"] != planning.NOTHING_TO_UPDATE
                    ):
                        blockers.append(
                            f"{plan['label']} cannot be updated ({plan['refusal']})"
                            if plan["rowId"] in chosen
                            else f"{plan['label']} would have to move, but "
                            f"cannot ({plan['refusal']})"
                        )
                if not blockers:
                    try:
                        batch = _batch(
                            [e for p in chosen_plans for e in p["edits"]],
                            timeline,
                            view,
                            saved,
                        )
                        extra["checked"] = retime.precheck(
                            timeline,
                            batch.ops,
                            editor,
                            batch.transitions,
                            view.get("markers", []),
                            old_script,
                            removed=batch.removed,
                            placed=batch.placed,
                            copies=extra["copies"],
                            rulers=rulers,
                            freed=notes.remove if notes is not None else (),
                        )
                        extra.update(batch=batch, editor=editor, rulers=rulers)
                    except retime.RetimePrecheckError as error:
                        blockers.append(str(error))
                if not blockers and editor:
                    chosen_comparison, chosen_plans = make_plan(
                        manifest,
                        view,
                        document,
                        changes,
                        retime_rows=frozenset(
                            p["rowId"]
                            for p in chosen_plans
                            if p["group"] == planning.ROUTE_RETIME
                        ),
                        retime_editor_moves=editor,
                    )
                    extra["comparison"] = chosen_comparison
            if note_plan is not None and NOTES_ROW in chosen and not structural:
                chosen_plans.append(note_plan)
            if old_notes or new_notes:
                manifest, view = _with_note_markers(manifest, view, kept_notes)
            extra.update(
                manifest=manifest,
                view=view,
                notes=notes,
                kept_notes=kept_notes
                if (old_notes or new_notes)
                and ((structural and not full) or (full and kept_notes != new_notes))
                else None,
            )
            for plan in chosen_plans:
                row = plan["rowId"]
                if row in chosen and plan["refusal"] is not None and not structural:
                    blockers.append(
                        f"{plan['label']} cannot be updated ({plan['refusal']})"
                    )
                if plan["conflict"] and plan["edits"]:
                    if row not in chosen:
                        blockers.append(
                            f"{plan['label']} would have to move, but it is in "
                            f"conflict ({plan['conflictReason']})"
                        )
                    elif row not in named:
                        blockers.append(
                            f"{plan['label']} is in conflict and must be named "
                            f"to be updated ({plan['conflictReason']})"
                        )
            # A moved row can end up on its old frames once others are gone.
            done = {p["rowId"] for p in chosen_plans if p["edits"]} | (
                row_edits.moved if structural else frozenset()
            )
            blockers += [
                f"{by_id[row]['label']} has nothing to update"
                for row in sorted(chosen - done, key=list(by_id).index)
            ]
            if not blockers:
                problem = unrecordable(
                    manifest,
                    view,
                    [edit for plan in chosen_plans for edit in plan["edits"]],
                    whole=full,
                )
                blockers += [problem] if problem else []
            result = planning.Evaluation(chosen_plans, blockers, chosen)
            result.extra = extra
            return result

        for plan in plans:  # Its reason is shown as the row's own refusal.
            if plan["rowId"] in swaps and plan["rowId"] not in row_edits.units:
                alone = evaluate(frozenset([plan["rowId"]]))
                left = alone.extra
                problem = (
                    unrecordable(
                        left["manifest"],
                        left["view"],
                        plan["edits"],
                        whole=left["full"],
                    )
                    if left
                    else alone.blockers[0]
                )
                if problem:
                    plan["refusal"], plan["edits"] = problem, []
        if row_edits.units or (
            can_retime and any(p["group"] == planning.ROUTE_RETIME for p in plans)
        ):
            planning.analyze_selection(
                plans,
                lambda chosen: evaluate(chosen, chosen),
                together_reason=together_reason,
                units=row_edits.units,
            )
        safe, left_out = planning.settle_safe(plans, evaluate)
        for plan in plans:
            plan["leftOut"] = left_out.get(plan["rowId"])
        # A length change brings its rows to the script, markers too.
        lengthy = can_retime and any(
            p["group"] == planning.ROUTE_RETIME and p["refusal"] is None for p in plans
        )
        gaps = planning.global_gaps(baseline.view, current.view, comparison)
        if lengthy:
            gaps = (
                [
                    "Section headings or other script markers changed. They are "
                    "updated only when every changed row is."
                ]
                if planning.markers_reworded(base_view, next_view)
                else []
            )
        preview_notes = (
            evaluate(frozenset(safe)).extra.get("notes") if lengthy and safe else None
        )
        if note_gap and preview_notes is None:
            gaps.append(f"Production-note markers stay as they are: {note_gap}.")
        if preview_notes is not None:
            for line in preview_notes.lines:
                emit(f"Production note. {line}")
            for title in preview_notes.reworded:
                emit(f"Your wording in {title} is replaced. The archive keeps it.")
        if choose is None or review is not None:
            moved = evaluate(frozenset(safe)).moved_along if safe else ()
            assert plan_digest is not None
            if plan_digest != read()[4]:
                raise NeedsAction("the open timeline changed while making the plan")
            preview = UpdatePreview(
                plans,
                safe,
                moved,
                plan_digest,
                native.fingerprint(
                    {
                        "manifest": current.manifest,
                        "view": current.view,
                        "files": current.attestation.get("packageFiles"),
                    }
                ),
                baseline_files,
            )
            if choose is None:
                return preview
        emit(planning.render_plan(plans, gaps))
        # The same warnings the build prints, so a short file is not missed.
        report_path = output / "build-report.json"
        if report_path.is_file():
            build_report = _read_json(report_path)
            for warning in narration_trim_warnings(build_report):
                emit(f"Narration trim not used: {warning}")
            for warning in omitted_note_warnings(build_report):
                emit(f"Production note omitted: {warning}")
            for warning in highlight_word_warnings(build_report):
                emit(warning)
            for diagnostic in build_report.get("diagnostics", []):
                if diagnostic.get("code") in {
                    "MUSIC_FILE_MISSING",
                    "MUSIC_SOURCE_SHORTER",
                    "MUSIC_SPAN_INVALID",
                    "MUSIC_SETTINGS_UNSUPPORTED",
                    "SPEECH_OVER_NARRATION",
                }:
                    emit(f"Music warning: {diagnostic.get('message')}")

        chosen_rows: tuple[str, ...] = ()
        moved_rows: Sequence[Mapping[str, str]] = ()
        baseline_saved = True
        applied_notes: NoteChanges | None = None
        update_warnings: list[str] = []
        archived_from = baseline
        while archived_from.backup_of is not None:
            archived_from = archived_from.backup_of
        retained_media_paths = set(
            (read_record(archived_from.root) or {}).get("retainedMediaPaths", [])
        )

        def make_report(
            attempt: Mapping[str, Any] | None, archive: str | None, status: str
        ) -> dict[str, Any]:
            unread = native.unread_facts(before) if status == "updated" else []
            report = planning.build_report(
                plans,
                gaps,
                attempt,
                archive_name=archive,
                kept=(
                    [
                        f"{fact} (where Resolve returned it)"
                        if fact in unread
                        else fact
                        for fact in native.READABLE
                    ]
                    if status == "updated"
                    else ()
                ),
                not_checked=(
                    (
                        *native.UNREADABLE,
                        *(
                            f"{fact} (Resolve did not return this for every clip)"
                            for fact in unread
                        ),
                    )
                    if status == "updated"
                    else ()
                ),
                status=status,
                chosen=chosen_rows,
                moved_along=moved_rows,
                baseline_saved=baseline_saved,
            )
            if status == "updated" and update_warnings:
                report["warnings"] = update_warnings
            if status == "updated" and applied_notes:
                report["noteChanges"] = applied_notes.lines
            if retained_media_paths:
                report["retainedMediaPaths"] = sorted(retained_media_paths)
            return report

        def finish(
            attempt: Mapping[str, Any] | None, archive: str | None, status: str
        ) -> dict[str, Any]:
            report = make_report(attempt, archive, status)
            publish(output / "update-report.json", report)
            emit(planning.render_report(report))
            return report

        choice = review.choose(preview) if review is not None else choose(plans)
        try:
            selected = (
                safe
                if choice == "safe"
                else planning.choose_rows(plans, choice, exact_ids=review is not None)
            )
        except planning.UpdatePlanError as error:
            raise NeedsAction(str(error)) from error
        if choice != "safe":
            for plan in plans:
                plan["leftOut"] = None
        if not selected:
            return finish(None, None, "unchanged")
        # Check exactly these rows together, against the live timeline, before
        # anything is written. Rows named by hand may be in conflict.
        evaluation = evaluate(
            frozenset(selected),
            frozenset(selected) if not isinstance(choice, str) else frozenset(),
        )
        if evaluation.blockers:
            raise NeedsAction("; ".join(evaluation.blockers) + "; nothing was changed")
        shape = evaluation.extra
        moved_music = {
            edit["resolveItemId"]: (
                edit["startFrame"],
                edit["startFrame"] + edit["durationFrames"],
            )
            for edit in shape["batch"].ops
            if edit.get("preserveTrim")
        }
        update_warnings = []
        for row in shape["comparison"]["rows"]:
            old_span, new_span = row["ownSpan"], row["ownNewSpan"]
            if (
                row["rowId"] in selected
                and old_span is not None
                and new_span is not None
                and old_span[1] - old_span[0] != new_span[1] - new_span[0]
                and any(
                    (old_span[0] < end and start < old_span[1])
                    or (new_span[0] < new_end and new_start < new_span[1])
                    for uid, (start, end) in trimmed_music.items()
                    for new_start, new_end in [moved_music.get(uid, (start, end))]
                )
            ):
                update_warnings.append(
                    "The music still ends where you trimmed it in Resolve. "
                    "The music may need a look after this change."
                )
                break
        for plan in plans:
            if plan["rowId"] in selected:
                plan["refusal"] = None  # Refused alone, but these work together.
        chosen_rows = tuple(selected)
        moved_rows = evaluation.moved_along
        structural = bool(shape["structural"])
        applied_notes = shape["notes"]
        if shape["full"]:
            # Rows with no clip to change are at the script now as well.
            plans = [plan for plan in plans if plan["rowId"] not in idle]
        gaps = (
            []
            if shape["full"]
            else planning.unowned_gaps(comparison)
            + planning.marker_gaps(shape["manifest"], shape["view"], current)
            + planning.transition_gaps(
                plans, selected, shape["manifest"], current.manifest
            )
        )

        if note_gap and applied_notes is None:
            gaps.append(f"Production-note markers stay as they are: {note_gap}.")

        # He may have kept working while the plan was on screen.
        manager, timeline, observation_now, now_snapshot, now_digest = read()
        if (
            observation_now != observation
            or now_snapshot != before
            or (review is not None and now_digest != plan_digest)
        ):
            raise NeedsAction(
                "the timeline changed while the plan was shown; run the update again"
            )
        try:
            retime.check_placement_tracks(timeline, shape["batch"].placed)
        except retime.RetimePrecheckError as error:
            raise NeedsAction(str(error)) from error
        project = manager.GetCurrentProject()
        frozen = planning.freeze_plan(
            plans,
            selected,
            source=str(current.manifest["document"]["contentHash"]),
            target=saved["timelineId"],
            baseline=native.fingerprint(before),
            evaluation=evaluation,
        )
        attempt = planning.start_attempt(frozen)
        publish(output / "update-plan.json", frozen)
        publish(output / "update-attempt.json", attempt)
        edits = [
            edit
            for plan in evaluation.plans
            for edit in plan["edits"]
            if edit["route"] != planning.ROUTE_NOTES
        ]
        sources = {source["id"]: source for source in current.view["sources"]}
        paths = {
            edit["sourceId"]: _package_path(
                current.root, sources[edit["sourceId"]]["path"], "replacement source"
            )
            for edit in edits
            if edit.get("swapPicture")
            or edit.get("replaceAudio")
            or edit["route"] == ROUTE_PLACE
        }
        stamps = {event["id"]: _stamp(event) for event in shape["view"]["events"]}
        timeline_name = (
            saved["timelineName"] if review is None else saved["timelineName"][:400]
        )
        archive_name = f"{timeline_name} archive {now():%Y-%m-%d %H%M%S}"
        if review is not None:
            archive_name += f" {review.archive_tag}"
        retiming = structural
        batch: Batch = shape["batch"]
        ops = batch.ops
        editor: dict[str, int] = shape["editor"]
        checked: dict[str, Any] = shape["checked"]

        stamp = archive_name.rsplit(" archive ", 1)[1]
        bin_name = f"VERA update {stamp}"
        note = read_started(baseline)
        if note is not None and "setup" not in note:
            raise NeedsAction(
                "an earlier update has no recorded setup IDs; build the timeline "
                "afresh rather than guessing which archive and media bin it made"
            )
        if note is None:
            try:
                timeline_inventory = native.timeline_inventory(project)
                bin_inventory = native.update_bin_inventory(project)
                prior_pool = native.pool_inventory(project)
            except native.NativeUpdateError as error:
                raise NeedsAction(
                    f"could not read the setup inventory: {error}"
                ) from error
            if (
                archive_name in timeline_inventory.values()
                or bin_name in bin_inventory.values()
            ):
                raise BuildJobError(
                    "the archive or update bin name is already in use; "
                    "wait a second and run the update again"
                )
            setup = {
                "plan": frozen["hash"],
                "archiveName": archive_name,
                "archiveId": None,
                "binName": bin_name,
                "binId": None,
                "priorTimelineIds": sorted(timeline_inventory),
                "priorBinIds": sorted(bin_inventory),
                "priorPool": prior_pool,
                "saved": False,
                "editsStarted": False,
                "media": {},
                **(
                    {"reviewedUpdate": review.archive_tag} if review is not None else {}
                ),
            }
        else:
            setup = note["setup"]
            if not isinstance(setup, dict):
                raise NeedsAction("the unfinished update setup record is invalid")
            if setup.get("plan") != frozen["hash"]:
                raise NeedsAction(
                    "an earlier update has an unfinished setup; retry its "
                    "same script and selected rows. " + setup_recovery(setup)
                )
            archive_name = setup["archiveName"]
            bin_name = setup["binName"]

        # Until this retry can edit clips, preserve the previous attempt's
        # report location rather than pointing at an unfinished setup folder.
        journal_output = output
        if note is not None and setup.get("editsStarted") is True:
            previous_output = note.get("output")
            if isinstance(previous_output, str) and Path(previous_output).is_absolute():
                journal_output = Path(previous_output)

        def checkpoint() -> None:
            mark_started(baseline, journal_output, native.fingerprint(before), setup)

        if review is not None:
            if baseline_evidence(baseline) != baseline_files:
                raise NeedsAction("the baseline changed while applying the plan")
            review.before_write(archive_name, selected, moved_rows, baseline)

        try:
            # SaveProject is also a Resolve write. Persist the intended names
            # and plan first; each returned object ID is checkpointed below.
            checkpoint()
            # A retained setup was preceded by a successful save. Do not
            # persist its partial writes just to attempt a retry.
            if note is None:
                if not manager.SaveProject():
                    raise native.NativeUpdateError("Resolve could not save the project")
                setup["saved"] = True
                checkpoint()
            elif setup.get("saved") is not True:
                raise native.NativeUpdateError(
                    "the earlier setup has no confirmed save"
                )
            if setup["archiveId"] is None:
                archive = native.duplicate_archive(
                    project, timeline, archive_name, setup["priorTimelineIds"]
                )
                archive_uid = native.identity(archive.GetUniqueId())
                setup["archiveId"] = archive_uid
                checkpoint()
            else:
                archive_uid = native.identity(setup["archiveId"])
            archive = native.timeline_by_uid(project, archive_uid)
            if archive.GetName() != archive_name or archive_uid == saved["timelineId"]:
                raise native.NativeUpdateError(
                    "the recorded archive cannot be identified"
                )
            native.select(project, timeline)
            archive_before = native.snapshot(archive)
            if not native.same_content(archive_before, before):
                raise native.NativeUpdateError("the archive copy differs")
            if native.unexpected_changes(before, native.snapshot(timeline), {}):
                raise native.NativeUpdateError(
                    "making the archive changed the timeline"
                )
            if review is not None:
                write_backup(review.backup, baseline, before, archive)
            media = native.import_sources(project, bin_name, paths, setup, checkpoint)
            # Handles do not survive closing the project; keep the IDs.
            media_ids = {key: item.GetMediaId() for key, item in media.items()}
            retained_media_paths.update(
                receipt["path"]
                for key, receipt in setup["media"].items()
                if Path(receipt["path"]) != paths[key]
            )
            native.select(project, timeline)
            retime.check_placement_tracks(timeline, batch.placed)
            # Distinguish a setup-only failure from any possible clip edit.
            journal_output = output
            setup["editsStarted"] = True
            checkpoint()
        except Exception as error:
            # VERA has not edited a clip, but Resolve is not as it was found.
            raise UncertainResult(
                "the archive copy or the new pictures could not be set up "
                f"({error}). VERA did not edit any clip. Check in Resolve that "
                f"the open timeline is the original, not {archive_name!r}, "
                "before working on or running the update again. "
                + setup_recovery(setup)
            ) from error

        uid_by_event = uids_after(edits)
        changed_events = {
            edit["eventId"]
            for edit in edits
            if "eventId" in edit and not edit.get("slide")
        }

        def record_baseline() -> None:
            """Keep the updated timeline as the next baseline."""
            nonlocal baseline_saved
            try:
                write_baseline(
                    output,
                    baseline,
                    current.manifest["buildId"],
                    shape["manifest"],
                    shape["view"],
                    updated_rows=None if shape["full"] else selected,
                    swapped=shape["swapped"],
                    kept_note_markers=shape["kept_notes"],
                    uid_by_event=uid_by_event,
                    changed_events=changed_events,
                    hand_music_ends={
                        uid: moved_music.get(uid, trimmed_music[uid])[1]
                        for uid in uid_by_event.values()
                        if uid in trimmed_music
                    },
                    items=native.live_items(timeline),
                    archive_name=archive_name,
                    retained_media_paths=sorted(retained_media_paths),
                )
                clear_started(baseline)
            except Exception as error:
                baseline_saved = False
                discard_baseline(output)
                gaps.append(
                    "The rows were updated, but the new baseline could not be "
                    f"written ({error}). Build the timeline afresh before the "
                    "next update."
                )

        def checkpoint_verified() -> None:
            # The final report can be interrupted after the successor baseline
            # is saved. Keep the verified result in the same journal checkpoint.
            if review is not None:
                attempt["completedReport"] = make_report(
                    attempt, archive_name, "updated"
                )
            publish(output / "update-attempt.json", attempt)

        if retiming:
            window = shape["view"]["timeline"]
            # A clip he added may run past the script's last frame, and one he
            # trimmed may stop short of it. The end follows the last clip.
            script_end = window["startFrame"] + window["durationFrames"]
            last_clip = max(
                (row["start"] + row["duration"] for row in before["items"]), default=0
            )
            bounds = [
                window["startFrame"],
                checked["end"]
                if before["bounds"][1] == last_clip
                else max(script_end, checked["end"]),
            ]
            try:
                attempt = planning.record_outcome(
                    attempt, planning.LENGTH_CHANGE, "uncertain"
                )
                publish(output / "update-attempt.json", attempt)
                made = retime.apply(
                    project,
                    timeline,
                    ops,
                    editor,
                    batch.transitions,
                    media=media,
                    stamps=stamps,
                    uid_by_event=uid_by_event,
                    old_markers=old_script,
                    new_markers=split_markers(shape["view"])[1],
                    bonds=checked["bonds"],
                    removed=batch.removed,
                    placed=batch.placed,
                    place=RowPlacer(
                        resolve, project, timeline, shape["view"], media
                    ).place
                    if batch.placed
                    else None,
                    copies=shape["copies"],
                    rulers=shape["rulers"],
                    notes=applied_notes,
                )
                uid_by_event.update(made["placed"])
                for old_uid, new_uid in made["created"].items():
                    for event_id, uid in uid_by_event.items():
                        if uid == old_uid:
                            uid_by_event[event_id] = new_uid

                def verify(target: Any) -> dict[str, Any]:
                    retime.check_placement_tracks(target, batch.placed)
                    seen = native.snapshot(target)
                    problems = retime.check(
                        before,
                        seen,
                        checked["expect"],
                        created=made["created"],
                        transitions=made["transitions"],
                        bounds=bounds,
                        required_transitions=[
                            (edit["startFrame"], edit["endFrame"])
                            for edit in batch.transitions
                        ],
                        placed={
                            made["placed"][edit["eventId"]]: edit
                            for edit in batch.placed
                        },
                        rulers=shape["rulers"],
                    )
                    if applied_notes is not None:
                        problems += applied_notes.problems(seen["markers"])
                    elif live_note_markers(before["markers"]) != live_note_markers(
                        seen["markers"]
                    ):
                        problems.append("production-note markers changed")
                    live = native.live_items(target)
                    for op in (*ops, *batch.placed):
                        if op.get("slide"):
                            continue  # As it was; the check above compared it.
                        item = live[uid_by_event[op["eventId"]]][2]
                        pool_item = item.GetMediaPoolItem()
                        new_media = op["route"] == ROUTE_PLACE or (
                            op["swapPicture"] or op["replaceAudio"]
                        )
                        if item.GetSourceStartFrame() != op["sourceStartFrame"] or (
                            new_media
                            and (
                                pool_item is None
                                or pool_item.GetMediaId() != media_ids[op["sourceId"]]
                            )
                        ):
                            problems.append(
                                f"updated clip did not read back: {op['sourceId']}"
                            )
                    if problems:
                        raise native.NativeUpdateError("; ".join(problems))
                    return seen

                verify(timeline)
                project = native.save_close_reopen(
                    manager, project, saved["projectName"], saved["resolveProjectId"]
                )
                timeline = native.timeline_by_uid(project, saved["timelineId"])
                archive = native.timeline_by_uid(project, archive_uid)
                archive_after = native.snapshot(archive)
                if archive_after[
                    "timelineId"
                ] != archive_uid or native.unexpected_changes(
                    archive_before, archive_after, {}
                ):
                    raise native.NativeUpdateError("the archive copy changed")
                native.select(project, timeline)
                final_print = native.fingerprint(verify(timeline))
                attempt = planning.record_outcome(
                    attempt, planning.LENGTH_CHANGE, "verified", after=final_print
                )
                checkpoint_verified()
            except Exception as error:
                # The stop itself must still be reported if the report cannot be saved.
                with contextlib.suppress(Exception):
                    finish(attempt, archive_name, "uncertain")
                raise UncertainResult(
                    f"a change to Resolve could not be confirmed ({error}). The "
                    f"archive copy is {archive_name!r}. {planning.AFTER_A_STOP}"
                ) from error
            record_baseline()
            return finish(attempt, archive_name, "updated")

        replaced: dict[str, bool] = {}
        wrote_notes = False
        final: tuple[str, str] | None = None
        try:
            for position, row_id in enumerate(selected):
                attempt = planning.record_outcome(attempt, row_id, "uncertain")
                publish(output / "update-attempt.json", attempt)
                items = native.live_items(timeline)
                if position == 0:
                    copied: dict[str, str | None] = shape["copies"]
                    native.restamp_copies(
                        {uid: items[uid][2] for uid in copied}, copied, stamps
                    )
                    replaced.update(dict.fromkeys(copied, False))
                if row_id == NOTES_ROW and applied_notes is not None:
                    applied_notes.take_off(timeline)
                    applied_notes.put_on(timeline)
                    wrote_notes = True
                for edit in next(p for p in evaluation.plans if p["rowId"] == row_id)[
                    "edits"
                ]:
                    if edit["route"] == planning.ROUTE_NOTES:
                        continue
                    item = items[edit["resolveItemId"]][2]
                    if edit["swapPicture"]:
                        native.swap_picture(
                            item,
                            media[edit["sourceId"]],
                            edit["sourceStartFrame"],
                            edit["durationFrames"],
                        )
                    native.restamp(item, edit["eventId"], stamps[edit["eventId"]])
                    replaced[edit["resolveItemId"]] = edit["swapPicture"]
                after = native.snapshot(timeline)
                problems = native.unexpected_changes(
                    before, after, replaced, notes_changed=wrote_notes
                )
                if wrote_notes and applied_notes is not None:
                    problems += applied_notes.problems(after["markers"])
                if problems:
                    raise native.NativeUpdateError("; ".join(problems))
                if position == len(selected) - 1:
                    # The last row is confirmed only after save, close and reopen.
                    final = (row_id, native.fingerprint(after))
                else:
                    attempt = planning.record_outcome(
                        attempt, row_id, "verified", after=native.fingerprint(after)
                    )
                    publish(output / "update-attempt.json", attempt)

            project = native.save_close_reopen(
                manager, project, saved["projectName"], saved["resolveProjectId"]
            )
            timeline = native.timeline_by_uid(project, saved["timelineId"])
            archive = native.timeline_by_uid(project, archive_uid)
            archive_after = native.snapshot(archive)
            if archive_after["timelineId"] != archive_uid or native.unexpected_changes(
                archive_before, archive_after, {}
            ):
                raise native.NativeUpdateError("the archive copy changed")
            native.select(project, timeline)
            reopened = native.snapshot(timeline)
            problems = native.unexpected_changes(
                before, reopened, replaced, notes_changed=wrote_notes
            )
            if wrote_notes and applied_notes is not None:
                problems += applied_notes.problems(reopened["markers"])
            items = native.live_items(timeline)
            for edit in edits:
                kind, _, item = items[edit["resolveItemId"]]
                source = sources[edit["sourceId"]]
                pool_item = item.GetMediaPoolItem()
                if (
                    kind != "video"
                    or item.GetSourceStartFrame() != edit["sourceStartFrame"]
                    or item.GetDuration(False) != edit["durationFrames"]
                    or (
                        edit["swapPicture"]
                        and (
                            pool_item is None
                            or pool_item.GetMediaId() != media_ids[edit["sourceId"]]
                        )
                    )
                ):
                    problems.append(f"updated clip did not read back: {source['id']}")
            if problems or final is None:
                raise native.NativeUpdateError("; ".join(problems) or "no row applied")
            attempt = planning.record_outcome(
                attempt, final[0], "verified", after=final[1]
            )
            checkpoint_verified()
        except Exception as error:
            # The stop itself must still be reported if the report cannot be saved.
            with contextlib.suppress(Exception):
                finish(attempt, archive_name, "uncertain")
            raise UncertainResult(
                f"a change to Resolve could not be confirmed ({error}). The archive "
                f"copy is {archive_name!r}. {planning.AFTER_A_STOP}"
            ) from error

        record_baseline()
        return finish(attempt, archive_name, "updated")


def parser() -> argparse.ArgumentParser:
    command = argparse.ArgumentParser(description=__doc__)
    command.add_argument(
        "--baseline-output",
        type=Path,
        required=True,
        help="results folder of the build (or update) the open timeline came from",
    )
    command.add_argument("--script", type=Path, required=True, help="current v2 script")
    command.add_argument("--inputs", type=Path, help="prepared inputs for the script")
    command.add_argument(
        "--output", type=Path, required=True, help="new, unused results folder"
    )
    command.add_argument("--package-cache", type=Path, metavar="FOLDER")
    command.add_argument(
        "--resolve-app",
        type=Path,
        metavar="APP",
        help="the Resolve Studio .app to connect to, when it is not at the usual path",
    )
    go = command.add_mutually_exclusive_group()
    go.add_argument(
        "--rows", nargs="+", metavar="ROW", help="update these row numbers or row IDs"
    )
    go.add_argument(
        "--all-safe-rows",
        action="store_true",
        help="update every row that is safe (never a row in conflict)",
    )
    return command


def _ask(plans: Sequence[Mapping[str, Any]]) -> Choice:
    if not sys.stdin.isatty() or all(plan["refusal"] for plan in plans):
        return None
    answer = input(
        'Type "all safe rows", or row numbers separated by commas, '
        "or press Return to change nothing: "
    ).strip()
    if not answer:
        return None
    if answer.lower() == "all safe rows":
        return "safe"
    return [part for part in answer.replace(",", " ").split() if part]


def main(argv: Sequence[str] | None = None) -> int:
    args = parser().parse_args(argv)
    choose: Chooser = _ask
    if args.all_safe_rows:
        choose = lambda _: "safe"  # noqa: E731
    elif args.rows:
        choose = lambda _: list(args.rows)  # noqa: E731
    options = UpdateOptions(
        baseline_output=args.baseline_output,
        script=args.script,
        output=args.output,
        inputs=args.inputs,
        package_cache=args.package_cache,
        resolve_app=args.resolve_app,
    )
    try:
        report = update_once(options, choose)
        if report["status"] == "updated" and report["baselineSaved"]:
            remember_update_baseline(options.output)
    except UncertainResult as error:
        print(f"STOPPED: {error}", file=sys.stderr)
        return 3
    except (BuildJobError, NeedsAction) as error:
        print(f"Update refused, nothing changed: {error}", file=sys.stderr)
        return 2
    except (OSError, ValueError) as error:
        print(f"Update stopped: {error}", file=sys.stderr)
        return 2
    return 0 if report["status"] in {"updated", "unchanged"} else 3


if __name__ == "__main__":
    raise SystemExit(main())
