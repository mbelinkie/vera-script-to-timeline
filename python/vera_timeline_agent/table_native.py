"""EV24 Table inputs and the fail-closed native qualification boundary."""

from __future__ import annotations

import hashlib
import math
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

TABLE_TEMPLATE_REVISION = (
    "sha256:1fc770b580cb205824a693dee592d7e044764b25e1d58a407fc8d2eb294cb274"
)
TABLE_MINIMUM_FRAMES = 48
TABLE_SETTING = "EV24 Table.setting"
TABLE_TITLE = "EV24 Table"


class TableNativeError(ValueError):
    """The pinned Table or its saved inputs cannot be used."""


def table_setting_path() -> Path:
    return (
        Path.home()
        / "Library/Application Support/Blackmagic Design/DaVinci Resolve"
        / "Fusion/Templates/Edit/Titles/Eurovision"
        / TABLE_SETTING
    )


def installed_table_revision(path: Path | None = None) -> str | None:
    """Return the observed pin, even if wrong; absence is a distinct refusal."""
    path = table_setting_path() if path is None else path
    try:
        if path.is_symlink() or not path.is_file():
            return None
        return "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError:
        return None


def verify_installed_table(path: Path | None = None) -> Path:
    path = table_setting_path() if path is None else path
    revision = installed_table_revision(path)
    if revision is None:
        raise TableNativeError("Install the pinned EV24 Table.setting and build again.")
    if revision != TABLE_TEMPLATE_REVISION:
        raise TableNativeError("Restore the pinned EV24 Table.setting and build again.")
    return path


def encode_table_tsv(rows: Sequence[Sequence[str]]) -> str:
    """Inverse of the spreadsheet TSV parser, with no terminal row separator."""

    def encode(cell: str, *, single: bool) -> str:
        if any(char in cell for char in '\t\r\n"') or (single and not cell):
            return '"' + cell.replace('"', '""') + '"'
        return cell

    return "\n".join(
        "\t".join(encode(cell, single=len(row) == 1) for cell in row) for row in rows
    )


def _positive_number(value: object) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
        and value > 0
    )


def validate_table_snapshot(snapshot: Mapping[str, Any]) -> None:
    """Independently enforce the authored template's semantic rectangle limits."""
    if snapshot.get("templateRevision") != TABLE_TEMPLATE_REVISION:
        raise TableNativeError(
            "The Table template revision differs from the pinned setting."
        )
    values = snapshot.get("values")
    if not isinstance(values, Mapping):
        raise TableNativeError("The Table fields are missing.")
    rows = values.get("tableData")
    if (
        not isinstance(rows, list)
        or len(rows) < 2
        or any(not isinstance(row, list) or not row for row in rows)
        or any(not isinstance(cell, str) for row in rows for cell in row)
        or any(len(row) != len(rows[0]) for row in rows)
    ):
        raise TableNativeError("The Table needs a rectangular header and data rows.")
    columns, body_rows = len(rows[0]), len(rows) - 1
    layout = values.get("layout")
    if layout == "auto":
        layout = "two_groups" if body_rows > 13 and 2 <= columns <= 3 else "single"
    if not (
        (layout == "single" and 1 <= columns <= 6 and body_rows <= 13)
        or (layout == "two_groups" and 2 <= columns <= 3 and body_rows <= 26)
    ):
        raise TableNativeError("The Table exceeds its layout limits.")
    highlights = values.get("highlightRows")
    if (
        not isinstance(highlights, list)
        or any(type(row) is not int or not 1 <= row <= body_rows for row in highlights)
        or len(set(highlights)) != len(highlights)
    ):
        raise TableNativeError("The Table has invalid highlighted rows.")
    if "columnWidths" in values:
        widths = values["columnWidths"]
        if (
            not isinstance(widths, list)
            or len(widths) != columns
            or not all(_positive_number(width) for width in widths)
        ):
            raise TableNativeError("The Table needs one positive width per column.")
    if (
        not isinstance(values.get("title"), str)
        or not _positive_number(values.get("tableTextSize"))
        or not isinstance(values.get("shrinkToFit"), bool)
    ):
        raise TableNativeError("The Table has invalid display values.")


# The accepted #1040 setting and its inspector/readback evidence are not
# available in this checkout. The older #219 graph is for a different hash.
# Do not infer a native control ID, enum value, width/highlight serialization
# or output port from authored field names or from that older graph.
TABLE_NATIVE_REFUSAL = (
    "EV24 Table native placement is not qualified for the pinned template. "
    "The seven control bindings and output graph need Mac verification."
)


def require_native_table(snapshot: Mapping[str, Any]) -> None:
    """Refuse before any native mutation until the exact mapping is qualified."""
    validate_table_snapshot(snapshot)
    verify_installed_table()
    raise TableNativeError(TABLE_NATIVE_REFUSAL)
