"""Pure regression checks for the retained product presenter warning validator."""

from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path
from typing import Any, cast

import pytest
from vera_timeline_agent.presenter_warning_validation import (
    OutputConsistencyError,
    validate_temporary_presenter_report,
)

FIXTURES = Path(__file__).parent / "data" / "authoring_v2"


def _empty_case() -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    return (
        {"activeDraft": {"blocks": []}},
        {"events": [], "document": {"documentId": "doc"}},
        {"diagnostics": [], "recoveryActions": []},
    )


def _golden_case(
    suite: str, scenario: str
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    base = FIXTURES / suite / "compiler" if suite == "issue_173" else FIXTURES / suite

    def load(role: str) -> dict[str, Any]:
        return cast(
            dict[str, Any],
            json.loads((base / f"{scenario}.{role}.golden.json").read_text()),
        )

    document = load("input")["document"]
    return document, load("manifest"), load("report")


def test_table_highlight_warning_must_be_canonical_and_authored() -> None:
    from vera_timeline_agent.presenter_warning_validation import _stable_compiler_id

    document, manifest, report = _empty_case()
    document["activeDraft"]["blocks"] = [
        {
            "id": "row",
            "type": "narration",
            "state": "active",
            "overlayEvents": [
                {"id": "table", "table": {"values": {"highlightWord": {}}}}
            ],
        }
    ]
    code = "TABLE_HIGHLIGHT_WORD_UNAPPLIED"
    path = "table/values/highlightWord"
    message = (
        "The Table highlight word is not applied yet. "
        "Highlighted rows remain lit for the whole clip."
    )
    warning = {
        "code": code,
        "id": _stable_compiler_id(f"{code}:overlay_event:table:{path}:{message}"),
        "entity": {"kind": "overlay_event", "id": "table", "path": path},
        "severity": "warning",
        "message": message,
        "evidence": {"kind": "details", "message": message},
        "recoveryActionKinds": ["none"],
    }
    report["diagnostics"] = [warning]
    report["recoveryActions"] = [
        {"kind": "none", "instruction": "No repair action is required."}
    ]
    assert validate_temporary_presenter_report(document, manifest, report) == set()
    for diagnostics, reason in (
        ([], "exactly one unapplied warning"),
        ([warning, warning], "non-canonical Table highlight warning"),
        ([{**warning, "message": "Applied"}], "non-canonical Table highlight warning"),
        (
            [{**warning, "severity": "blocking"}],
            "non-canonical Table highlight warning",
        ),
    ):
        with pytest.raises(OutputConsistencyError, match=reason):
            validate_temporary_presenter_report(
                document, manifest, {**report, "diagnostics": diagnostics}
            )
    document["activeDraft"]["blocks"][0]["state"] = "excluded"
    with pytest.raises(OutputConsistencyError, match="non-canonical Table highlight"):
        validate_temporary_presenter_report(document, manifest, report)


def test_no_temporary_presenter_is_valid() -> None:
    assert validate_temporary_presenter_report(*_empty_case()) == set()


@pytest.mark.parametrize(
    ("suite", "scenario", "warning_count"),
    [
        ("issue_173", "presenter-still-fallback", 1),
        ("issue_180", "final-tail-25-1", 2),
    ],
)
def test_real_compiler_goldens_accept_exact_temporary_presenter_events(
    suite: str, scenario: str, warning_count: int
) -> None:
    document, manifest, report = _golden_case(suite, scenario)
    event_ids = validate_temporary_presenter_report(document, manifest, report)
    assert len(report["diagnostics"]) == warning_count
    assert len(event_ids) == warning_count
    assert event_ids <= {event["eventId"] for event in manifest["events"]}


def test_rejects_recovery_without_diagnostics() -> None:
    document, manifest, report = _empty_case()
    report["recoveryActions"] = [{"kind": "REPLACE_TEMPORARY_PRESENTER"}]
    with pytest.raises(
        OutputConsistencyError, match="recovery actions without diagnostics"
    ):
        validate_temporary_presenter_report(document, manifest, report)


def test_rejects_manual_completion_without_diagnostics() -> None:
    document, manifest, report = _empty_case()
    report["manualCompletionItems"] = [{"kind": "unexpected"}]
    with pytest.raises(
        OutputConsistencyError, match="manual completion items without diagnostics"
    ):
        validate_temporary_presenter_report(document, manifest, report)


def test_rejects_malformed_active_blocks() -> None:
    document, manifest, report = _empty_case()
    document["activeDraft"]["blocks"] = "not a list"
    with pytest.raises(OutputConsistencyError, match="active narration blocks"):
        validate_temporary_presenter_report(document, manifest, report)


@pytest.mark.parametrize(
    ("mutation", "reason"),
    [
        ("missing_warning", "missing its canonical warning"),
        ("wrong_warning_id", "non-canonical presenter warning"),
        ("wrong_warning_entity", "non-canonical presenter warning"),
        ("wrong_warning_slot", "non-canonical presenter warning"),
        ("wrong_still", "no matching concrete still event"),
        ("wrong_recovery", "recovery action is not canonical"),
        ("missing_completion", "manual completion items are not canonical"),
    ],
)
def test_pure_warning_refuses_mutated_compiler_golden(
    mutation: str, reason: str
) -> None:
    document, manifest, report = deepcopy(
        _golden_case("issue_173", "presenter-still-fallback")
    )
    warning = report["diagnostics"][0]
    if mutation == "missing_warning":
        report["diagnostics"] = []
    elif mutation == "wrong_warning_id":
        warning["id"] = "noncanonical-id"
    elif mutation == "wrong_warning_entity":
        warning["entity"]["kind"] = "event"
    elif mutation == "wrong_warning_slot":
        warning["entity"]["id"] = "other-slot"
    elif mutation == "wrong_still":
        temporary_events = validate_temporary_presenter_report(
            document, manifest, report
        )
        for event in manifest["events"]:
            if event["eventId"] in temporary_events:
                event["pictureTreatment"]["kind"] = "video"
    elif mutation == "wrong_recovery":
        report["recoveryActions"][0]["slotId"] = "other-slot"
    elif mutation == "missing_completion":
        report["manualCompletionItems"] = []
    with pytest.raises(OutputConsistencyError, match=reason):
        validate_temporary_presenter_report(document, manifest, report)


def test_warning_diagnostics_must_be_in_canonical_order() -> None:
    document, manifest, report = _golden_case("issue_180", "final-tail-25-1")
    assert len(report["diagnostics"]) == 2
    report["diagnostics"].reverse()
    with pytest.raises(OutputConsistencyError, match="do not exactly cover"):
        validate_temporary_presenter_report(document, manifest, report)


def test_package_admits_only_canonical_speech_cut_warnings() -> None:
    from vera_timeline_agent.presenter_warning_validation import (
        SPEECH_CUT_WARNING,
        _stable_compiler_id,
    )

    document, manifest, report = _empty_case()
    document["activeDraft"]["blocks"] = [
        {
            "id": "row",
            "type": "narration",
            "state": "active",
            "primaryVisualSequence": {
                "id": "sequence",
                "slots": [
                    {
                        "id": "shot",
                        "kind": "content",
                        "payload": {"kind": "visual"},
                        "relation": {"kind": "sequential"},
                        "boundaryBefore": {"kind": "spoken_word"},
                    }
                ],
            },
        }
    ]
    manifest["compiler"] = {"version": "compiler/v2-speech-cuts"}
    warning = {
        "id": _stable_compiler_id(
            f"WORD_TIMING_REQUIRED:slot:shot:boundaryBefore:{SPEECH_CUT_WARNING}"
        ),
        "code": "WORD_TIMING_REQUIRED",
        "message": SPEECH_CUT_WARNING,
        "entity": {"id": "shot", "kind": "slot", "path": "boundaryBefore"},
        "severity": "warning",
        "evidence": {
            "kind": "anchor_issue",
            "anchorId": "shot",
            "reason": "word_timing_required",
        },
        "recoveryActionKinds": [],
    }
    report["diagnostics"] = [warning]
    assert validate_temporary_presenter_report(document, manifest, report) == set()
    warning["severity"] = "blocking"
    with pytest.raises(
        OutputConsistencyError, match="non-canonical speech cut warning"
    ):
        validate_temporary_presenter_report(document, manifest, report)


def _music_warning_case(
    code: str = "MUSIC_SOURCE_SHORTER",
    *,
    severity: str = "warning",
    recovery: list[str] | None = None,
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    from vera_timeline_agent.presenter_warning_validation import _stable_compiler_id

    message = f"Synthetic compiler message for {code}."
    document = {
        "id": "doc",
        "activeDraft": {"blocks": []},
        "rowAudioSpans": [{"id": "span"}],
    }
    diagnostic = {
        "id": _stable_compiler_id(f"{code}:block:span:rowAudioSpans/span:{message}"),
        "severity": severity,
        "code": code,
        "message": message,
        "entity": {"id": "span", "kind": "block", "path": "rowAudioSpans/span"},
        "evidence": {"kind": "details", "message": message},
        "recoveryActionKinds": recovery or ["none"],
    }
    recovery_actions = (
        [{"kind": "none", "instruction": "No repair action is required."}]
        if diagnostic["recoveryActionKinds"] == ["none"]
        else [
            {
                "kind": "manual_review",
                "entity": {"id": "doc", "kind": "document", "path": "document"},
                "instruction": "Review the compiler diagnostic.",
            }
        ]
    )
    return (
        document,
        {"events": [], "document": {"documentId": "doc"}},
        {"diagnostics": [diagnostic], "recoveryActions": recovery_actions},
    )


@pytest.mark.parametrize(
    "code",
    [
        "MUSIC_FILE_MISSING",
        "MUSIC_SOURCE_SHORTER",
        "MUSIC_SPAN_INVALID",
        "MUSIC_SETTINGS_UNSUPPORTED",
    ],
)
def test_package_admits_canonical_compiler_music_warnings(code: str) -> None:
    assert validate_temporary_presenter_report(*_music_warning_case(code)) == set()


def test_package_admits_canonical_invalid_music_timing_for_manual_review() -> None:
    case = _music_warning_case(
        "MUSIC_SPAN_INVALID", severity="blocking", recovery=["manual_review"]
    )
    assert validate_temporary_presenter_report(*case) == set()


@pytest.mark.parametrize(
    ("mutation", "reason"),
    [
        ("wrong_id", "non-canonical music warning"),
        ("wrong_entity", "non-canonical music warning"),
        ("wrong_evidence", "non-canonical music warning"),
        ("wrong_recovery", "severity or recovery action"),
        ("unbound_span", "does not name an authored span"),
        ("unsupported_code", "non-canonical presenter warning"),
    ],
)
def test_package_refuses_noncanonical_music_warning(mutation: str, reason: str) -> None:
    document, manifest, report = _music_warning_case()
    diagnostic = report["diagnostics"][0]
    if mutation == "wrong_id":
        diagnostic["id"] = "not-the-compiler-id"
    elif mutation == "wrong_entity":
        diagnostic["entity"]["path"] = "rowAudioSpans/other"
    elif mutation == "wrong_evidence":
        diagnostic["evidence"]["message"] = "different text"
    elif mutation == "wrong_recovery":
        diagnostic["recoveryActionKinds"] = ["manual_review"]
    elif mutation == "unbound_span":
        diagnostic["entity"]["id"] = "other"
    elif mutation == "unsupported_code":
        diagnostic["code"] = "MUSIC_UNTRUSTED"
    with pytest.raises(OutputConsistencyError, match=reason):
        validate_temporary_presenter_report(document, manifest, report)


def test_music_recovery_action_must_match_canonical_no_op() -> None:
    document, manifest, report = _music_warning_case()
    report["recoveryActions"] = []
    with pytest.raises(
        OutputConsistencyError,
        match="recovery actions are not canonical for music diagnostics",
    ):
        validate_temporary_presenter_report(document, manifest, report)


def test_named_transition_cut_passes_report_admission() -> None:
    document, manifest, report = _empty_case()
    golden = json.loads(
        (FIXTURES / "issue_88" / "two-row-short-handles.golden.json").read_text()
    )
    manifest["transitions"] = golden["transitions"]
    report["diagnostics"] = golden["shortHandleWarnings"]
    report["recoveryActions"] = [
        {"kind": "none", "instruction": "No repair action is required."}
    ]
    assert validate_temporary_presenter_report(document, manifest, report) == set()
    report["diagnostics"][0]["evidence"] = {}
    with pytest.raises(OutputConsistencyError, match="non-canonical transition"):
        validate_temporary_presenter_report(document, manifest, report)


def _intentional_quote_case() -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    """Synthetic validator specimen; the real compiler/package test is separate."""
    from vera_timeline_agent.presenter_warning_validation import _stable_compiler_id

    document, manifest, report = _empty_case()
    quote = {"backgroundPayloadId": "picture"}
    payload = {
        "kind": "visual",
        "payloadId": "picture",
        "pictureKind": "intentional_placeholder",
        "source": {"kind": "intentional_placeholder", "text": "Need to Find"},
    }
    document["activeDraft"]["blocks"] = [
        {
            "type": "narration",
            "state": "active",
            "id": "row",
            "primaryVisualSequence": {
                "id": "sequence",
                "slots": [
                    {"id": "slot", "kind": "content", "payload": payload},
                ],
            },
            "overlayEvents": [
                {"id": "quote", "payload": {"payloadId": "graphic"}, "quoteBox": quote},
            ],
        }
    ]
    manifest["tracks"] = [
        {"id": "root", "kind": "video", "index": 1},
        {"id": "graphics", "kind": "video", "index": 4},
    ]
    manifest["roles"] = {"overlayTrackIds": ["graphics"]}
    manifest["events"] = [
        {
            "eventId": "slate",
            "kind": "placeholder",
            "trackId": "root",
            "recordRange": {"startFrame": 0, "endFrame": 48},
            "provenance": {
                "blockId": "row",
                "sequenceId": "sequence",
                "slotId": "slot",
                "overlayEventId": None,
                "payloadId": "picture",
            },
            "pictureTreatment": {
                "kind": "slate",
                "purpose": "intentional",
                "text": "Need to Find",
            },
        },
        {
            "eventId": "quote-event",
            "kind": "quote_box",
            "trackId": "graphics",
            "trackRole": "overlay",
            "recordRange": {"startFrame": 12, "endFrame": 36},
            "provenance": {"blockId": "row", "overlayEventId": "quote"},
            "quoteBox": deepcopy(quote),
        },
    ]
    message = "Quote box background is an intentional Need to Find placeholder."
    path = "quoteBox/backgroundPayloadId"
    report["diagnostics"] = [
        {
            "id": _stable_compiler_id(
                f"VISUAL_UNDEFINED:overlay_event:quote:{path}:{message}"
            ),
            "code": "VISUAL_UNDEFINED",
            "severity": "warning",
            "message": message,
            "entity": {"kind": "overlay_event", "id": "quote", "path": path},
            "evidence": {"kind": "details", "message": message},
            "recoveryActionKinds": ["repair_document"],
        }
    ]
    report["recoveryActions"] = [
        {
            "kind": "repair_document",
            "documentId": "doc",
            "entity": {"kind": "document", "id": "doc", "path": "document"},
            "instruction": "Repair the authored source and compile again.",
        }
    ]
    return document, manifest, report


def test_intentional_quote_warning_is_canonical() -> None:
    assert validate_temporary_presenter_report(*_intentional_quote_case()) == set()


def _research_quote_case() -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    from vera_timeline_agent.presenter_warning_validation import _stable_compiler_id

    document, manifest, report = _intentional_quote_case()
    row = document["activeDraft"]["blocks"][0]
    payload = row["primaryVisualSequence"]["slots"][0]["payload"]
    description = "Find a picture for this Research quote."
    payload.update(
        pictureKind="unresolved_visual",
        source={"kind": "unresolved_visual", "description": description},
    )
    row["overlayEvents"][0]["quoteBox"]["researchQuoteUseId"] = "research-use"
    manifest["events"][1]["quoteBox"]["researchQuoteUseId"] = "research-use"
    manifest["events"][0]["pictureTreatment"].update(
        purpose="unresolved", text=description
    )
    warning = report["diagnostics"][0]
    message = "Quote box background still needs a picture."
    warning.update(
        message=message,
        evidence={"kind": "details", "message": message},
        id=_stable_compiler_id(
            f"VISUAL_UNDEFINED:overlay_event:quote:quoteBox/backgroundPayloadId:{message}"
        ),
    )
    return document, manifest, report


def test_research_quote_need_to_find_warning_is_canonical() -> None:
    slates: set[str] = set()
    assert (
        validate_temporary_presenter_report(
            *_research_quote_case(), research_slate_events=slates
        )
        == set()
    )
    assert slates == {"slate"}


def test_intentional_quote_does_not_count_as_unresolved_slate() -> None:
    slates: set[str] = set()
    assert (
        validate_temporary_presenter_report(
            *_intentional_quote_case(), research_slate_events=slates
        )
        == set()
    )
    assert slates == set()


@pytest.mark.parametrize(
    "difference", ["no_research_use", "wrong_purpose", "wrong_text", "no_warning"]
)
def test_research_quote_need_to_find_requires_matching_evidence(
    difference: str,
) -> None:
    document, manifest, report = _research_quote_case()
    if difference == "no_research_use":
        del document["activeDraft"]["blocks"][0]["overlayEvents"][0]["quoteBox"][
            "researchQuoteUseId"
        ]
        del manifest["events"][1]["quoteBox"]["researchQuoteUseId"]
    elif difference == "wrong_purpose":
        manifest["events"][0]["pictureTreatment"]["purpose"] = "intentional"
    elif difference == "wrong_text":
        manifest["events"][0]["pictureTreatment"]["text"] = "Other slate"
    else:
        report["diagnostics"] = []
        report["recoveryActions"] = []
    slates: set[str] = set()
    with pytest.raises(OutputConsistencyError):
        validate_temporary_presenter_report(
            document, manifest, report, research_slate_events=slates
        )
    assert slates == set()


@pytest.mark.parametrize(
    "mutation",
    [
        "stashed",
        "no_link",
        "source_kind",
        "duplicate_payload",
        "quote_owner",
        "quote_missing",
        "quote_duplicate",
        "quote_link",
        "quote_track",
        "slate_owner",
        "slate_missing",
        "slate_payload",
        "slate_short",
        "slate_track",
        "slate_purpose",
        "slate_text",
        "slate_bound",
        "warning_id",
        "warning_entity",
        "warning_message",
        "warning_severity",
        "warning_evidence",
        "warning_action",
        "warning_missing",
        "warning_duplicate",
        "recovery_missing",
        "recovery_wrong",
        "recovery_duplicate",
    ],
)
def test_intentional_quote_warning_refuses_mutations(mutation: str) -> None:
    document, manifest, report = _intentional_quote_case()
    row = document["activeDraft"]["blocks"][0]
    slot = row["primaryVisualSequence"]["slots"][0]
    overlay = row["overlayEvents"][0]
    slate, quote = manifest["events"]
    warning = report["diagnostics"][0]
    if mutation == "stashed":
        row["state"] = "stashed"
    elif mutation == "no_link":
        overlay["quoteBox"]["backgroundPayloadId"] = "unrelated"
    elif mutation == "source_kind":
        slot["payload"]["source"]["kind"] = "unresolved_visual"
    elif mutation == "duplicate_payload":
        row["primaryVisualSequence"]["slots"].append(deepcopy(slot))
    elif mutation == "quote_owner":
        quote["provenance"]["blockId"] = "unrelated"
    elif mutation == "quote_missing":
        manifest["events"].remove(quote)
    elif mutation == "quote_duplicate":
        manifest["events"].append({**quote, "eventId": "second-quote"})
    elif mutation == "quote_link":
        quote["quoteBox"]["backgroundPayloadId"] = "unrelated"
    elif mutation == "quote_track":
        quote["trackId"] = "root"
    elif mutation == "slate_owner":
        slate["provenance"]["slotId"] = "unrelated"
    elif mutation == "slate_missing":
        manifest["events"].remove(slate)
    elif mutation == "slate_payload":
        slate["provenance"]["payloadId"] = "unrelated"
    elif mutation == "slate_short":
        slate["recordRange"]["endFrame"] = 35
    elif mutation == "slate_track":
        slate["trackId"] = "graphics"
    elif mutation == "slate_purpose":
        slate["pictureTreatment"]["purpose"] = "unresolved"
    elif mutation == "slate_text":
        slate["pictureTreatment"]["text"] = "Other slate"
    elif mutation == "slate_bound":
        slate["provenance"]["sourceId"] = "unrelated"
    elif mutation == "warning_id":
        warning["id"] = "unrelated"
    elif mutation == "warning_entity":
        warning["entity"]["id"] = "unrelated"
    elif mutation == "warning_message":
        warning["message"] = "Unrelated warning"
    elif mutation == "warning_severity":
        warning["severity"] = "blocking"
    elif mutation == "warning_evidence":
        warning["evidence"]["message"] = "Unrelated warning"
    elif mutation == "warning_action":
        warning["recoveryActionKinds"] = ["none"]
    elif mutation == "warning_missing":
        report["diagnostics"] = []
        report["recoveryActions"] = []
    elif mutation == "warning_duplicate":
        report["diagnostics"].append(deepcopy(warning))
    elif mutation == "recovery_missing":
        report["recoveryActions"] = []
    elif mutation == "recovery_wrong":
        report["recoveryActions"][0]["documentId"] = "unrelated"
    elif mutation == "recovery_duplicate":
        report["recoveryActions"].append(deepcopy(report["recoveryActions"][0]))
    else:
        pytest.fail(f"unhandled mutation {mutation}")
    with pytest.raises(OutputConsistencyError):
        validate_temporary_presenter_report(document, manifest, report)


@pytest.mark.parametrize("additional", [False, True])
def test_intentional_quote_background_visual_only_owner(additional: bool) -> None:
    document, manifest, report = _intentional_quote_case()
    row = document["activeDraft"]["blocks"][0]
    payload = row["primaryVisualSequence"]["slots"].pop()["payload"]
    standalone = {"type": "visual_only", "id": "standalone", "payload": payload}
    if additional:
        standalone["payload"] = {**payload, "payloadId": "other-picture"}
        standalone["additionalVisuals"] = [{"payload": payload}]
    document["activeDraft"]["blocks"].insert(0, standalone)
    manifest["events"][0]["provenance"].update(
        blockId="standalone", sequenceId=None, slotId=None
    )
    assert validate_temporary_presenter_report(document, manifest, report) == set()
    manifest["events"][0]["provenance"]["blockId"] = "row"
    with pytest.raises(OutputConsistencyError, match="authored covering slate"):
        validate_temporary_presenter_report(document, manifest, report)


def test_research_quote_noncovering_intentional_slate_has_no_warning() -> None:
    document, manifest, report = _intentional_quote_case()
    overlay = document["activeDraft"]["blocks"][0]["overlayEvents"][0]
    overlay["quoteBox"]["researchQuoteUseId"] = "research-use"
    manifest["events"][1]["quoteBox"]["researchQuoteUseId"] = "research-use"
    manifest["events"][0]["recordRange"]["endFrame"] = 10
    with pytest.raises(OutputConsistencyError, match="non-canonical quote"):
        validate_temporary_presenter_report(document, manifest, report)
    report["diagnostics"] = []
    report["recoveryActions"] = []
    assert validate_temporary_presenter_report(document, manifest, report) == set()
    manifest["events"].pop(0)
    with pytest.raises(OutputConsistencyError, match="no compiled background event"):
        validate_temporary_presenter_report(document, manifest, report)


def test_intentional_quote_mixed_recovery_keeps_compiler_order() -> None:
    document, manifest, report = _intentional_quote_case()
    presenter_doc, presenter_manifest, presenter_report = _golden_case(
        "issue_173", "presenter-still-fallback"
    )
    music_doc, _, music_report = _music_warning_case()
    document["activeDraft"]["blocks"].extend(presenter_doc["activeDraft"]["blocks"])
    document["rowAudioSpans"] = music_doc["rowAudioSpans"]
    manifest["events"].extend(presenter_manifest["events"])
    manifest["document"] = presenter_manifest["document"]
    transition = json.loads(
        (FIXTURES / "issue_88" / "two-row-short-handles.golden.json").read_text()
    )
    manifest["transitions"] = transition["transitions"]
    report["diagnostics"] = (
        music_report["diagnostics"]
        + transition["shortHandleWarnings"]
        + presenter_report["diagnostics"]
        + report["diagnostics"]
    )
    repair = report["recoveryActions"][0]
    repair["documentId"] = repair["entity"]["id"] = manifest["document"]["documentId"]
    report["recoveryActions"] = (
        music_report["recoveryActions"] + presenter_report["recoveryActions"] + [repair]
    )
    report["manualCompletionItems"] = presenter_report["manualCompletionItems"]
    presenter_ids = {
        event["eventId"]
        for event in presenter_manifest["events"]
        if event["kind"] == "placeholder"
    }
    assert (
        validate_temporary_presenter_report(document, manifest, report) == presenter_ids
    )
    report["recoveryActions"][-2:] = reversed(report["recoveryActions"][-2:])
    with pytest.raises(
        OutputConsistencyError, match="recovery action is not canonical"
    ):
        validate_temporary_presenter_report(document, manifest, report)


@pytest.mark.parametrize("mutation", ["warning", "text", "empty", "duplicate", "row"])
def test_moved_research_slate_refuses_invalid_evidence(mutation: str) -> None:
    document, manifest, report = _research_quote_case()
    slate = manifest["events"][0]
    slate["recordRange"]["endFrame"] = 10
    if mutation != "warning":
        report["diagnostics"] = []
        report["recoveryActions"] = []
    if mutation == "text":
        slate["pictureTreatment"]["text"] = "Other"
    elif mutation == "empty":
        slate["recordRange"]["endFrame"] = 0
    elif mutation == "duplicate":
        manifest["events"].append({**slate, "eventId": "extra"})
    elif mutation == "row":
        blocks = document["activeDraft"]["blocks"]
        other = deepcopy(blocks[0])
        other.update(id="other", overlayEvents=[])
        blocks[0]["primaryVisualSequence"] = None
        blocks.append(other)
        slate["provenance"]["blockId"] = "other"
    slates: set[str] = set()
    with pytest.raises(OutputConsistencyError):
        validate_temporary_presenter_report(
            document, manifest, report, research_slate_events=slates
        )
    assert not slates
