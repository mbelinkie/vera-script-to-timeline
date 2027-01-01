"""Pure product checks for canonical renderable build-report warnings.

Extracted intact from the archived qualification output records so packaging
can continue to refuse malformed warnings after proof-code retirement.
"""

from __future__ import annotations

import hashlib
import unicodedata
from collections.abc import Callable, Iterable
from functools import wraps
from typing import Any, ParamSpec, TypeVar, cast

from .ordinary_pdf_package import soft_saved_pages
from .transition_delivery_v2 import (
    MISSING_TRANSITION_CODE,
    missing_transition_message,
)

Json = dict[str, Any]
P = ParamSpec("P")
T = TypeVar("T")


class OutputConsistencyError(ValueError):
    """Refusal; the controller must retain the attempt, including partial effects."""


SPEECH_CUT_WARNING = (
    "No measured pause supports an early picture cut. "
    "The cut stays at the incoming word start."
)

SPEECH_CUT_SOURCE_WARNING = (
    "The incoming clip has too few source frames for the full early cut. "
    "The lead was shortened."
)

TEMPORARY_PRESENTER_MESSAGE = "On Camera uses the effective temporary presenter still."
TEMPORARY_PRESENTER_COMPLETION_MESSAGE = (
    "Replace the temporary presenter still when an accepted presenter source "
    "is available."
)
TEMPORARY_PRESENTER_RECOVERY_INSTRUCTION = (
    "Replace the temporary still with an accepted presenter source when available."
)
NARRATION_TRIM_UNNAMED_WARNING = (
    "The narration trim accepted from Resolve does not say which recording it was "
    "made for, so the narration plays in full. Trim it again in Resolve to keep the "
    "cut."
)
NARRATION_TRIM_OTHER_WARNING = (
    "The narration trim accepted from Resolve was made for another recording, so the "
    "new narration plays in full."
)
_TABLE_HIGHLIGHT = "TABLE_HIGHLIGHT_WORD_UNAPPLIED"
_TABLE_HIGHLIGHT_MESSAGE = (
    "The Table highlight word is not applied yet. "
    "Highlighted rows remain lit for the whole clip."
)
_TABLE_HIGHLIGHT_PATH = "table/values/highlightWord"
_SOFT_PAGE = "SAVED_PAGE_SHOT_SOFT"
_PLAYER_REVIEW = "YOUTUBE_PLAYER_REVIEW_REQUIRED"
_PLAYER_REVIEW_MESSAGE = (
    "Check where the clip sits on its YouTube page. The player position was not "
    "confirmed for this page version."
)
_MUSIC_WARNING_CODES = frozenset(
    {
        "MUSIC_FILE_MISSING",
        "MUSIC_SOURCE_SHORTER",
        "MUSIC_SPAN_INVALID",
        "MUSIC_SETTINGS_UNSUPPORTED",
        "SPEECH_OVER_NARRATION",
    }
)


def _refusal[**P, T](function: Callable[P, T]) -> Callable[P, T]:
    @wraps(function)
    def guarded(*args: P.args, **kwargs: P.kwargs) -> T:
        try:
            return function(*args, **kwargs)
        except (
            KeyError,
            TypeError,
            IndexError,
            AttributeError,
            StopIteration,
            OverflowError,
        ) as error:
            raise OutputConsistencyError("malformed qualification input") from error

    return guarded


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise OutputConsistencyError(message)


def _identity(value: Any) -> str:
    _require(type(value) is str and 0 < len(value) <= 512, "bounded identity required")
    _require(
        all(unicodedata.category(c) not in {"Cc", "Cs"} for c in value),
        "unsupported Unicode control",
    )
    return value  # type: ignore[no-any-return]


def _stable_compiler_id(label: str) -> str:
    hex_id = hashlib.sha256(label.encode("utf-8")).hexdigest()[:32]
    return (
        f"{hex_id[:8]}-{hex_id[8:12]}-5{hex_id[13:16]}-8{hex_id[17:20]}-{hex_id[20:]}"
    )


def speech_over_narration_spans(events: Iterable[Json]) -> set[str]:
    """Name each speech cue whose placed range meets a placed narration clip."""
    placed = list(events)
    narration = [
        event["recordRange"] for event in placed if event.get("kind") == "narration"
    ]
    return {
        event["music"]["spanId"]
        for event in placed
        if event.get("kind") == "row_audio" and event.get("trackRole") == "dialogue"
        if any(
            spoken["startFrame"] < event["recordRange"]["endFrame"]
            and spoken["endFrame"] > event["recordRange"]["startFrame"]
            for spoken in narration
        )
    }


def _validate_music_diagnostic(
    diagnostic: Any,
    spans: set[str],
    events: dict[str, Json],
) -> None:
    """Accept compiler-shaped music diagnostics for authored spans."""
    _require(
        type(diagnostic) is dict, "build report contains an unsupported diagnostic"
    )
    code = diagnostic.get("code")
    span_id = _identity(diagnostic.get("entity", {}).get("id"))
    _require(span_id in spans, "music warning does not name an authored span")
    _require(
        code != "SPEECH_OVER_NARRATION"
        or span_id in speech_over_narration_spans(events.values()),
        "speech warning does not name speech placed over narration",
    )
    message = diagnostic.get("message")
    _require(
        type(message) is str
        and bool(message)
        and len(message) <= 4096
        and all(unicodedata.category(c) not in {"Cc", "Cf", "Cs"} for c in message),
        "music warning message is malformed",
    )
    entity = {"id": span_id, "kind": "block", "path": f"rowAudioSpans/{span_id}"}
    warning = diagnostic.get("severity") == "warning"
    invalid_timing = (
        code == "MUSIC_SPAN_INVALID"
        and diagnostic.get("severity") == "blocking"
        and diagnostic.get("recoveryActionKinds") == ["manual_review"]
    )
    _require(
        (warning and diagnostic.get("recoveryActionKinds") == ["none"])
        or invalid_timing,
        "music warning severity or recovery action is non-canonical",
    )
    _require(
        diagnostic
        == {
            "id": _stable_compiler_id(
                f"{code}:block:{span_id}:rowAudioSpans/{span_id}:{message}"
            ),
            "severity": diagnostic["severity"],
            "code": code,
            "message": message,
            "entity": entity,
            "evidence": {"kind": "details", "message": message},
            "recoveryActionKinds": diagnostic["recoveryActionKinds"],
        },
        "build report contains a non-canonical music warning",
    )


def _validate_production_note_warning(diagnostic: Json) -> None:
    """Accept only the compiler's exact warning for one note it left out."""
    thread_id = _identity(diagnostic.get("entity", {}).get("id"))
    path = f"productionNotes/{thread_id}"
    message = diagnostic.get("message")
    code = "PRODUCTION_NOTE_OMITTED"
    _require(
        type(message) is str
        and 0 < len(message) <= 4096
        and all(unicodedata.category(c) not in {"Cc", "Cf", "Cs"} for c in message)
        and diagnostic
        == {
            "id": _stable_compiler_id(
                f"{code}:supporting_item:{thread_id}:{path}:{message}"
            ),
            "severity": "warning",
            "code": code,
            "message": message,
            "entity": {"id": thread_id, "kind": "supporting_item", "path": path},
            "evidence": {"kind": "details", "message": message},
            "recoveryActionKinds": ["none"],
        },
        "build report contains a non-canonical production note warning",
    )


_QUOTE_BACKGROUND_MESSAGE = (
    "Quote box background is an intentional Need to Find placeholder."
)


def _expected_quote_background_warnings(
    blocks: list[Any], events: dict[str, Json], manifest: Json
) -> tuple[dict[str, Json], set[str]]:
    """Derive warnings from active authored owners and their concrete events."""
    quotes: list[tuple[Json, Json]] = [
        (block, overlay)
        for block in blocks
        if block.get("type") == "narration" and block.get("state") == "active"
        for overlay in block.get("overlayEvents", [])
        if overlay.get("quoteBox") is not None
    ]
    if not quotes:
        return {}, set()

    payloads: dict[str, tuple[Json, Json]] = {}

    def add(payload: Json, owner: Json) -> None:
        payload_id = _identity(payload.get("payloadId"))
        _require(
            payload_id not in payloads, "duplicate authored visual payload identity"
        )
        payloads[payload_id] = (payload, owner)

    for block in blocks:
        if block.get("type") == "visual_only":
            block_id = _identity(block.get("id"))
            for visual in (block, *block.get("additionalVisuals", [])):
                add(
                    visual["payload"],
                    {
                        "blockId": block_id,
                        "sequenceId": None,
                        "slotId": None,
                        "overlayEventId": None,
                    },
                )
        elif block.get("type") == "narration" and block.get("state") == "active":
            block_id = _identity(block.get("id"))
            sequence = block.get("primaryVisualSequence")
            if sequence is not None:
                for slot in sequence["slots"]:
                    if (
                        slot.get("kind") == "content"
                        and slot["payload"].get("kind") == "visual"
                    ):
                        add(
                            slot["payload"],
                            {
                                "blockId": block_id,
                                "sequenceId": _identity(sequence["id"]),
                                "slotId": _identity(slot["id"]),
                                "overlayEventId": None,
                            },
                        )
            for overlay in block.get("overlayEvents", []):
                add(
                    overlay["payload"],
                    {
                        "blockId": block_id,
                        "sequenceId": None,
                        "slotId": None,
                        "overlayEventId": _identity(overlay["id"]),
                    },
                )

    expected: dict[str, Json] = {}
    research_slate_events: set[str] = set()
    quote_ids: set[str] = set()
    tracks = {track["id"]: track for track in manifest.get("tracks", [])}
    for block, overlay in quotes:
        quote = overlay["quoteBox"]
        overlay_id = _identity(overlay.get("id"))
        _require(overlay_id not in quote_ids, "duplicate authored quote identity")
        quote_ids.add(overlay_id)
        background_id = _identity(quote.get("backgroundPayloadId"))
        background = payloads.get(background_id)
        if background is None:
            continue
        payload, owner = background
        source = payload.get("source", {})
        source_kind = source.get("kind")
        # Research's actual Need to Find card differs from Onscreen Placeholder.
        # Match the compiler's linked-Research-only unresolved slate exception.
        research_placeholder = source_kind == "unresolved_visual" and bool(
            quote.get("researchQuoteUseId")
        )
        if source_kind != "intentional_placeholder" and not research_placeholder:
            continue
        slate_purpose = "unresolved" if research_placeholder else "intentional"
        slate_text = source.get("description" if research_placeholder else "text")
        _require(
            payload.get("pictureKind") == source_kind
            and background_id != overlay["payload"]["payloadId"],
            "quote background is not an independent placeholder visual payload",
        )
        matches = [
            event
            for event in events.values()
            if event.get("kind") == "quote_box"
            and event["provenance"].get("overlayEventId") == overlay_id
        ]
        _require(
            len(matches) == 1, "intentional quote has no unique compiled quote event"
        )
        event = matches[0]
        provenance = event["provenance"]
        graphics = tracks.get(event["trackId"], {})
        _require(
            provenance.get("blockId") == block["id"]
            and all(
                provenance.get(key) is None
                for key in (
                    "sequenceId",
                    "slotId",
                    "payloadId",
                    "sourceId",
                    "originalSourceHash",
                    "deliveredSourceHash",
                )
            )
            and event.get("quoteBox") == quote
            and event.get("trackRole") == "overlay"
            and event["trackId"] in manifest.get("roles", {}).get("overlayTrackIds", [])
            and graphics.get("kind") == "video"
            and graphics.get("index") == 4,
            "intentional quote differs from its authored overlay or graphics track",
        )
        start, end = (
            event["recordRange"]["startFrame"],
            event["recordRange"]["endFrame"],
        )
        _require(
            type(start) is int and type(end) is int and 0 <= start < end,
            "intentional quote has an invalid record range",
        )
        background_events = [
            picture
            for picture in events.values()
            if picture.get("kind")
            in {"primary_visual", "overlay_visual", "placeholder"}
            and picture["provenance"].get("payloadId") == background_id
        ]
        _require(
            bool(background_events),
            "intentional quote has no compiled background event",
        )
        covering = [
            picture
            for picture in background_events
            if type(picture["recordRange"]["startFrame"]) is int
            and type(picture["recordRange"]["endFrame"]) is int
            and 0 <= picture["recordRange"]["startFrame"] <= start
            and picture["recordRange"]["endFrame"] >= end
        ]
        # A moved Research card still emits an unresolved slate in its own
        # primary slot. Only a covering card also emits a quote warning.
        if not covering and quote.get("researchQuoteUseId"):
            if not research_placeholder:
                continue
            _require(
                len(background_events) == 1
                and owner["blockId"] == block["id"]
                and owner["slotId"] is not None,
                "moved Research slate needs a unique primary slot in the quote row",
            )
            picture = background_events[0]
            bounds = picture["recordRange"]
            _require(
                type(bounds["startFrame"]) is int
                and type(bounds["endFrame"]) is int
                and 0 <= bounds["startFrame"] < bounds["endFrame"],
                "moved Research slate has an invalid record range",
            )
        else:
            _require(
                len(covering) == 1,
                "intentional quote needs one covering background event",
            )
            picture = covering[0]
        picture_provenance = picture["provenance"]
        track = tracks.get(picture["trackId"], {})
        _require(
            picture.get("kind") == "placeholder"
            and all(
                picture_provenance.get(key) == value for key, value in owner.items()
            )
            and all(
                picture_provenance.get(key) is None
                for key in (
                    "sourceId",
                    "originalSourceHash",
                    "deliveredSourceHash",
                )
            )
            and all(
                picture.get(key) is None
                for key in (
                    "sourceRange",
                    "sourceTimeMapping",
                    "preparationBindingHash",
                    "audio",
                )
            )
            and type(slate_text) is str
            and picture.get("pictureTreatment")
            == {
                "kind": "slate",
                "purpose": slate_purpose,
                "text": slate_text,
            }
            and track.get("kind") == "video"
            and type(track.get("index")) is int
            and 0 < track["index"] < graphics["index"],
            "intentional quote background does not match its authored covering slate",
        )
        if research_placeholder:
            research_slate_events.add(_identity(picture.get("eventId")))
            if not covering:
                continue
        path = "quoteBox/backgroundPayloadId"
        code = "VISUAL_UNDEFINED"
        message = (
            "Quote box background still needs a picture."
            if research_placeholder
            else _QUOTE_BACKGROUND_MESSAGE
        )
        expected[overlay_id] = {
            "id": _stable_compiler_id(
                f"{code}:overlay_event:{overlay_id}:{path}:{message}"
            ),
            "code": code,
            "severity": "warning",
            "message": message,
            "entity": {"kind": "overlay_event", "id": overlay_id, "path": path},
            "evidence": {"kind": "details", "message": message},
            "recoveryActionKinds": ["repair_document"],
        }
    return expected, research_slate_events


def _expected_narration_trim_warnings(
    blocks: list[Any], events: dict[str, Json]
) -> dict[str, Json]:
    """The warning for each row whose saved Resolve trim is not for its recording."""
    playing = {
        source.get("blockId"): source.get("deliveredSourceHash")
        for event in events.values()
        if event.get("kind") == "narration"
        for source in [event.get("provenance") or {}]
    }
    expected: dict[str, Json] = {}
    for block in blocks:
        cut = block.get("resolveCut") or {}
        row = block.get("id")
        if row not in playing or not (
            "narrationFrames" in cut or "narrationSourceStartFrame" in cut
        ):
            continue
        made_for = cut.get("narrationAudioHash")
        if made_for == playing[row]:
            continue
        code = "SOURCE_MAPPING_MISMATCH"
        message = (
            NARRATION_TRIM_OTHER_WARNING if made_for else NARRATION_TRIM_UNNAMED_WARNING
        )
        expected[row] = {
            "id": _stable_compiler_id(f"{code}:block:{row}:resolveCut:{message}"),
            "severity": "warning",
            "code": code,
            "message": message,
            "entity": {"kind": "block", "id": row, "path": "resolveCut"},
            "evidence": {"kind": "details", "message": message},
            "recoveryActionKinds": ["none"],
        }
    return expected


def narration_trim_warnings(report: Json) -> tuple[str, ...]:
    """The rows whose saved Resolve trim this build left out, for its output."""
    return tuple(
        f"row {diagnostic['entity']['id']}: {diagnostic['message']}"
        for diagnostic in report.get("diagnostics", [])
        if diagnostic.get("code") == "SOURCE_MAPPING_MISMATCH"
        and diagnostic.get("entity", {}).get("path") == "resolveCut"
    )


def _diagnostic_recovery_actions(diagnostics: list[Json], manifest: Json) -> list[Json]:
    """Derive canonical recovery rows in the compiler's global diagnostic order."""
    kinds: list[str] = []
    ordered = sorted(
        diagnostics,
        key=lambda row: (
            row["code"],
            row["entity"]["id"],
            row["id"],
        ),
    )
    for diagnostic in ordered:
        for kind in diagnostic["recoveryActionKinds"]:
            if kind not in kinds:
                kinds.append(kind)

    actions: list[Json] = []
    for kind in kinds:
        if kind == "none":
            actions.append(
                {"kind": "none", "instruction": "No repair action is required."}
            )
        elif kind == "REPLACE_TEMPORARY_PRESENTER":
            document_id = _identity(manifest["document"]["documentId"])
            first = next(row for row in ordered if kind in row["recoveryActionKinds"])
            actions.append(
                {
                    "kind": kind,
                    "documentId": document_id,
                    "slotId": first["entity"]["id"],
                    "instruction": TEMPORARY_PRESENTER_RECOVERY_INSTRUCTION,
                }
            )
        elif kind == "repair_document":
            document_id = _identity(manifest["document"]["documentId"])
            actions.append(
                {
                    "kind": kind,
                    "documentId": document_id,
                    "entity": {
                        "id": document_id,
                        "kind": "document",
                        "path": "document",
                    },
                    "instruction": "Repair the authored source and compile again.",
                }
            )
        elif kind == "manual_review":
            manifest_document = manifest.get("document")
            if type(manifest_document) is not dict:
                raise OutputConsistencyError("manifest document identity is required")
            document_id = _identity(manifest_document.get("documentId"))
            actions.append(
                {
                    "kind": "manual_review",
                    "entity": {
                        "id": document_id,
                        "kind": "document",
                        "path": "document",
                    },
                    "instruction": "Review the compiler diagnostic.",
                }
            )
    return actions


@_refusal
def validate_temporary_presenter_report(
    document: Any,
    manifest: Any,
    report: Any,
    *,
    research_slate_events: set[str] | None = None,
) -> set[str]:
    """Validate renderable v2 warnings against their authored owners and events.

    This stdlib-only check is shared by host packaging, cached admission replay,
    and the installed native boundary. Music, transition and speech warnings
    are admitted independently. Quote background warnings require authored links
    and concrete slates. A narration trim warning requires a saved trim that was
    not made for the recording its row plays. Presenter warnings require concrete
    still events and matching recovery and manual-completion rows. The optional
    slate set receives exact Research Need to Find event IDs only after validation
    succeeds.
    """
    _require(
        type(document) is dict and type(manifest) is dict and type(report) is dict,
        "temporary presenter validation requires document, manifest, and report "
        "objects",
    )
    active_draft = document.get("activeDraft")
    _require(type(active_draft) is dict, "active narration draft required")
    blocks_value = active_draft.get("blocks")
    _require(type(blocks_value) is list, "active narration blocks required")
    blocks = cast(list[Any], blocks_value)

    events_raw = manifest.get("events")
    _require(type(events_raw) is list, "manifest events are required")
    events: dict[str, Json] = {}
    for event in events_raw:
        _require(type(event) is dict, "manifest event must be an object")
        event_id = _identity(event.get("eventId"))
        _require(event_id not in events, "duplicate manifest event identity")
        events[event_id] = event

    music_spans: set[str] = set()
    raw_music_spans = document.get("rowAudioSpans", [])
    _require(type(raw_music_spans) is list, "music spans are malformed")
    for span in cast(list[Any], raw_music_spans):
        _require(type(span) is dict, "music span is malformed")
        span_id = _identity(span.get("id"))
        _require(span_id not in music_spans, "duplicate music span identity")
        music_spans.add(span_id)

    authored_slots: dict[str, tuple[str, str]] = {}
    speech_cut_slots: set[str] = set()
    speech_cut_compiler = (
        manifest.get("compiler", {}).get("version") == "compiler/v2-speech-cuts"
    )
    for block in blocks:
        _require(type(block) is dict, "narration block must be an object")
        if block.get("type") != "narration" or block.get("state") != "active":
            continue
        sequence = block.get("primaryVisualSequence")
        if type(sequence) is not dict:
            continue
        sequence_id = _identity(sequence.get("id"))
        block_id = _identity(block.get("id"))
        slots_value = sequence.get("slots")
        _require(type(slots_value) is list, "primary visual slots are required")
        slots = cast(list[Any], slots_value)
        for slot in slots:
            _require(type(slot) is dict, "primary visual slot must be an object")
            payload = slot.get("payload")
            if (
                speech_cut_compiler
                and slot.get("relation", {}).get("kind") == "sequential"
                and slot.get("boundaryBefore", {}).get("kind") == "spoken_word"
                and type(payload) is dict
                and payload.get("kind") == "visual"
            ):
                speech_cut_slots.add(_identity(slot.get("id")))
            if (
                type(payload) is dict
                and payload.get("kind") == "on_camera"
                and payload.get("presenterChoiceId") is None
            ):
                slot_id = _identity(slot.get("id"))
                _require(
                    slot_id not in authored_slots,
                    "temporary presenter slot identity is duplicated",
                )
                authored_slots[slot_id] = (block_id, sequence_id)

    events_by_temporary_slot: dict[str, set[str]] = {}
    for event_id, event in events.items():
        provenance = event.get("provenance")
        if type(provenance) is not dict:
            continue
        event_slot_id = provenance.get("slotId")
        if type(event_slot_id) is not str:
            continue
        authored_identity = authored_slots.get(event_slot_id)
        if authored_identity is None:
            continue
        block_id, sequence_id = authored_identity
        treatment = event.get("pictureTreatment")
        _require(
            provenance.get("blockId") == block_id
            and provenance.get("sequenceId") == sequence_id
            and event.get("kind") == "placeholder"
            and type(treatment) is dict
            and treatment.get("kind") == "still",
            "authored temporary presenter has no matching concrete still event",
        )
        events_by_temporary_slot.setdefault(event_slot_id, set()).add(event_id)

    _require(
        set(events_by_temporary_slot) == set(authored_slots),
        "authored temporary presenter slots have no concrete still events",
    )

    diagnostic_values = report.get("diagnostics")
    _require(
        type(diagnostic_values) is list, "build report diagnostics are not an array"
    )
    expected_quotes, validated_research_slates = _expected_quote_background_warnings(
        blocks, events, manifest
    )
    expected_trims = _expected_narration_trim_warnings(blocks, events)
    expected_table_highlights = {
        _identity(overlay["id"])
        for block in blocks
        if block.get("type") == "narration" and block.get("state") == "active"
        for overlay in block.get("overlayEvents", [])
        if "highlightWord" in overlay.get("table", {}).get("values", {})
    }
    seen_quotes: set[str] = set()
    presenter_diagnostics = []
    warned_speech_slots: set[str] = set()
    recovery_diagnostics: list[Json] = []
    soft_pages = soft_saved_pages(manifest)
    unchecked_players = [
        event["provenance"]["payloadId"]
        for event in manifest["events"]
        if (event.get("youtubePageComposite") or {})
        .get("player", {})
        .get("reviewRequired")
    ]
    for diagnostic in diagnostic_values:
        if type(diagnostic) is dict and diagnostic.get("code") == "VISUAL_UNDEFINED":
            overlay_id = _identity(diagnostic.get("entity", {}).get("id"))
            _require(
                overlay_id not in seen_quotes
                and diagnostic == expected_quotes.get(overlay_id),
                "build report contains a non-canonical quote background warning",
            )
            seen_quotes.add(overlay_id)
            recovery_diagnostics.append(diagnostic)
            continue
        if (
            type(diagnostic) is dict
            and diagnostic.get("code") == "SOURCE_MAPPING_MISMATCH"
        ):
            row = _identity(diagnostic.get("entity", {}).get("id"))
            _require(
                diagnostic == expected_trims.pop(row, None),
                "build report contains a non-canonical narration trim warning",
            )
            recovery_diagnostics.append(diagnostic)
            continue
        if (
            type(diagnostic) is dict
            and isinstance(diagnostic.get("code"), str)
            and diagnostic["code"] in _MUSIC_WARNING_CODES
        ):
            _validate_music_diagnostic(
                diagnostic,
                music_spans,
                events,
            )
            recovery_diagnostics.append(diagnostic)
            continue
        if (
            type(diagnostic) is dict
            and diagnostic.get("code") == "PRODUCTION_NOTE_OMITTED"
        ):
            _validate_production_note_warning(diagnostic)
            recovery_diagnostics.append(diagnostic)
            continue
        if type(diagnostic) is dict and diagnostic.get("code") in (
            "ROW_TRANSITION_CUT_SHORT_HANDLES",
            MISSING_TRANSITION_CODE,
        ):
            ident = _identity(diagnostic.get("entity", {}).get("id"))
            path = f"rowTransitions/{ident}"
            message = diagnostic.get("message")
            code = diagnostic["code"]
            if code == MISSING_TRANSITION_CODE:
                matches = any(
                    pair.get("id") == ident
                    and pair.get("state") == "active"
                    and pair.get("effect") in ("Cross Dissolve", "Edge Wipe", "Swish")
                    and missing_transition_message(pair) == message
                    for pair in document.get("rowTransitions", [])
                ) and all(
                    plan.get("id") != ident for plan in manifest.get("transitions", [])
                )
            else:
                matches = any(
                    plan.get("id") == ident
                    and plan.get("disposition") == "cut_insufficient_handles"
                    and plan.get("reason") == message
                    for plan in manifest.get("transitions", [])
                )
            _require(
                type(message) is str
                and matches
                and diagnostic
                == {
                    "code": code,
                    "id": _stable_compiler_id(
                        f"{code}:row_transition:{ident}:{path}:{message}"
                    ),
                    "entity": {"kind": "row_transition", "id": ident, "path": path},
                    "severity": "warning",
                    "message": message,
                    "evidence": {"kind": "details", "message": message},
                    "recoveryActionKinds": ["none"],
                },
                "build report contains a non-canonical transition cut warning",
            )
            recovery_diagnostics.append(diagnostic)
            continue
        if type(diagnostic) is dict and diagnostic.get("code") == _TABLE_HIGHLIGHT:
            overlay_id = _identity(diagnostic.get("entity", {}).get("id"))
            message = _TABLE_HIGHLIGHT_MESSAGE
            _require(
                overlay_id in expected_table_highlights
                and diagnostic
                == {
                    "code": _TABLE_HIGHLIGHT,
                    "id": _stable_compiler_id(
                        f"{_TABLE_HIGHLIGHT}:overlay_event:{overlay_id}:"
                        f"{_TABLE_HIGHLIGHT_PATH}:{message}"
                    ),
                    "entity": {
                        "kind": "overlay_event",
                        "id": overlay_id,
                        "path": _TABLE_HIGHLIGHT_PATH,
                    },
                    "severity": "warning",
                    "message": message,
                    "evidence": {"kind": "details", "message": message},
                    "recoveryActionKinds": ["none"],
                },
                "build report contains a non-canonical Table highlight warning",
            )
            expected_table_highlights.remove(overlay_id)
            recovery_diagnostics.append(diagnostic)
            continue
        if type(diagnostic) is dict and diagnostic.get("code") == _SOFT_PAGE:
            payload_id = _identity(diagnostic.get("entity", {}).get("id"))
            message = soft_pages.pop(payload_id, None)
            _require(
                message is not None
                and diagnostic
                == {
                    "code": _SOFT_PAGE,
                    "id": _stable_compiler_id(
                        f"{_SOFT_PAGE}:occurrence:{payload_id}:pageFraming:{message}"
                    ),
                    "entity": {
                        "kind": "occurrence",
                        "id": payload_id,
                        "path": "pageFraming",
                    },
                    "severity": "warning",
                    "message": message,
                    "evidence": {"kind": "details", "message": message},
                    "recoveryActionKinds": ["none"],
                },
                "build report contains a non-canonical saved page warning",
            )
            recovery_diagnostics.append(diagnostic)
            continue
        if type(diagnostic) is dict and diagnostic.get("code") == _PLAYER_REVIEW:
            payload_id = _identity(diagnostic.get("entity", {}).get("id"))
            message = _PLAYER_REVIEW_MESSAGE
            _require(
                payload_id in unchecked_players
                and diagnostic
                == {
                    "code": _PLAYER_REVIEW,
                    "id": _stable_compiler_id(
                        f"{_PLAYER_REVIEW}:occurrence:{payload_id}:"
                        f"youtubePresentation:{message}"
                    ),
                    "entity": {
                        "kind": "occurrence",
                        "id": payload_id,
                        "path": "youtubePresentation",
                    },
                    "severity": "warning",
                    "message": message,
                    "evidence": {"kind": "details", "message": message},
                    "recoveryActionKinds": ["manual_review"],
                },
                "build report contains a non-canonical YouTube player warning",
            )
            unchecked_players.remove(payload_id)
            recovery_diagnostics.append(diagnostic)
            continue
        if (
            speech_cut_compiler
            and type(diagnostic) is dict
            and diagnostic.get("code") == "WORD_TIMING_REQUIRED"
        ):
            slot_id = _identity(diagnostic.get("entity", {}).get("id"))
            message = diagnostic.get("message")
            _require(
                message in (SPEECH_CUT_WARNING, SPEECH_CUT_SOURCE_WARNING)
                and slot_id in speech_cut_slots
                and slot_id not in warned_speech_slots
                and diagnostic
                == {
                    "id": _stable_compiler_id(
                        f"WORD_TIMING_REQUIRED:slot:{slot_id}:boundaryBefore:{message}"
                    ),
                    "code": "WORD_TIMING_REQUIRED",
                    "message": message,
                    "entity": {"id": slot_id, "kind": "slot", "path": "boundaryBefore"},
                    "severity": "warning",
                    "evidence": {
                        "kind": "anchor_issue",
                        "anchorId": slot_id,
                        "reason": "word_timing_required",
                    },
                    "recoveryActionKinds": [],
                },
                "build report contains a non-canonical speech cut warning",
            )
            warned_speech_slots.add(slot_id)
        else:
            presenter_diagnostics.append(diagnostic)
    _require(not soft_pages, "build report leaves out a soft saved page")
    _require(
        not unchecked_players, "build report leaves out an unconfirmed YouTube player"
    )
    _require(
        seen_quotes == set(expected_quotes),
        "quote background warnings do not exactly cover authored intentional slates",
    )
    if expected_quotes:
        _require(
            diagnostic_values
            == sorted(
                diagnostic_values,
                key=lambda row: (row["code"], row["entity"]["id"], row["id"]),
            ),
            "quote background warnings are not in canonical diagnostic order",
        )
    _require(
        not expected_table_highlights,
        "Table highlight words must carry exactly one unapplied warning",
    )
    diagnostic_values = presenter_diagnostics
    recovery_actions = _diagnostic_recovery_actions(recovery_diagnostics, manifest)
    if not diagnostic_values:
        _require(
            not events_by_temporary_slot,
            "temporary presenter event is missing its canonical warning",
        )
        if recovery_diagnostics:
            _require(
                report.get("recoveryActions") == recovery_actions,
                "build report recovery actions are not canonical for music diagnostics",
            )
        else:
            _require(
                report.get("recoveryActions") == [],
                "build report has recovery actions without diagnostics",
            )
        _require(
            report.get("manualCompletionItems") in (None, []),
            "build report has manual completion items without diagnostics",
        )
        if research_slate_events is not None:
            research_slate_events.update(validated_research_slates)
        return set()

    expected_slots = set(events_by_temporary_slot)
    warnings: list[Json] = []
    seen_slots: set[str] = set()
    for diagnostic in diagnostic_values:
        _require(
            type(diagnostic) is dict, "build report contains an unsupported diagnostic"
        )
        entity = diagnostic.get("entity")
        _require(
            type(entity) is dict, "build report contains an unsupported diagnostic"
        )
        slot_id = _identity(entity.get("id"))
        _require(
            diagnostic.get("code") == "TEMPORARY_PRESENTER_STILL"
            and diagnostic.get("severity") == "warning"
            and diagnostic.get("message") == TEMPORARY_PRESENTER_MESSAGE
            and entity == {"id": slot_id, "kind": "slot", "path": "presenterStill"}
            and slot_id not in seen_slots
            and diagnostic.get("evidence")
            == {"kind": "details", "message": TEMPORARY_PRESENTER_MESSAGE}
            and diagnostic.get("recoveryActionKinds") == ["REPLACE_TEMPORARY_PRESENTER"]
            and diagnostic.get("id")
            == _stable_compiler_id(
                f"TEMPORARY_PRESENTER_STILL:slot:{slot_id}:presenterStill:"
                f"{TEMPORARY_PRESENTER_MESSAGE}"
            ),
            "build report contains a non-canonical presenter warning",
        )
        seen_slots.add(slot_id)
        warnings.append(diagnostic)

    warnings.sort(
        key=lambda row: (
            row["code"],
            row["entity"]["id"],
            row["id"],
        )
    )
    _require(
        diagnostic_values == warnings and seen_slots == expected_slots,
        "presenter warnings do not exactly cover concrete temporary still events",
    )

    manifest_document = manifest.get("document")
    _require(type(manifest_document) is dict, "manifest document identity is required")
    document_id = _identity(manifest_document.get("documentId"))
    expected_recoveries = _diagnostic_recovery_actions(
        recovery_diagnostics + warnings, manifest
    )
    _require(
        report.get("recoveryActions") == expected_recoveries,
        "presenter warning recovery action is not canonical",
    )

    expected_completions = [
        {
            "entity": row["entity"],
            "id": _stable_compiler_id(
                f"manual-completion:{document_id}:{row['entity']['id']}"
            ),
            "kind": "placeholder",
            "message": TEMPORARY_PRESENTER_COMPLETION_MESSAGE,
        }
        for row in warnings
    ]
    _require(
        report.get("manualCompletionItems") == expected_completions,
        "presenter manual completion items are not canonical",
    )
    if research_slate_events is not None:
        research_slate_events.update(validated_research_slates)
    return {
        event_id
        for slot_events in events_by_temporary_slot.values()
        for event_id in slot_events
    }
