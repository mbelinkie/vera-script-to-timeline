import json
from pathlib import Path
from typing import Any

import pytest
from jsonschema import Draft202012Validator  # type: ignore[import-untyped]
from vera_timeline_agent.generated.contracts import (
    PresenterAnalysisSubmissionV1,
    PresenterAnalysisV1,
)

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = json.loads(
    (ROOT / "contracts/presenter-recordings-v1.schema.json").read_text()
)
EXAMPLE: dict[str, Any] = json.loads(
    (ROOT / "tests/data/presenter_recordings/example.v1.json").read_text()
)


def _errors(value: Any, definition: str | None = None) -> list[Any]:
    schema = SCHEMA
    if definition is not None:
        schema = {"$defs": SCHEMA["$defs"], "$ref": f"#/$defs/{definition}"}
    checker = Draft202012Validator.FORMAT_CHECKER
    return list(Draft202012Validator(schema, format_checker=checker).iter_errors(value))


def test_shared_example_matches_the_contract() -> None:
    submissions: list[PresenterAnalysisSubmissionV1] = EXAMPLE["submissions"]
    analyses: list[PresenterAnalysisV1] = EXAMPLE["analyses"]
    assert not _errors(EXAMPLE["catalogue"])
    for submission in submissions:
        assert not _errors(submission, "PresenterAnalysisSubmissionV1")
    for analysis in analyses:
        assert not _errors(analysis, "PresenterAnalysisV1")


@pytest.mark.parametrize(
    "change",
    [
        {"startMs": None, "endMs": None},
        {"timing": None},
        {"timing": "missing"},
    ],
)
def test_a_word_needs_a_time_or_a_missing_mark(change: dict[str, Any]) -> None:
    submission = json.loads(json.dumps(EXAMPLE["submissions"][0]))
    submission["takes"][0]["readings"][0]["words"][0].update(change)
    assert _errors(submission, "PresenterAnalysisSubmissionV1")


@pytest.mark.parametrize(
    "name", ["/Users/a/b.mov", "a/b.mov", "C:\\b.mov", "C:b.mov", "..", "b\n.mov"]
)
def test_file_names_never_carry_a_path(name: str) -> None:
    submission = json.loads(json.dumps(EXAMPLE["submissions"][0]))
    submission["recordings"][0]["file"]["name"] = name
    assert _errors(submission, "PresenterAnalysisSubmissionV1")
