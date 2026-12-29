"""Materialize and read back the pinned EV24 Table on a V2 carrier."""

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


def highlight_word_warnings(report: Mapping[str, Any]) -> tuple[str, ...]:
    """What a build says about Table highlight words it could not apply yet."""
    return tuple(
        dict.fromkeys(
            str(diagnostic["message"])
            for diagnostic in report.get("diagnostics", [])
            if diagnostic.get("code") == "TABLE_HIGHLIGHT_WORD_UNAPPLIED"
        )
    )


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


# Accepted source and native receipts: belinkie-fusion PR #6 / VERA #1040.
# Only the seven authored controls are written. Fit, geometry, Box Width,
# Panel Opacity and other template defaults are not author-controlled here.
TABLE_ROOT = "EV24Table"
TABLE_RENDER_OUTPUT = "DiagnosticOver"
_TABLE_LAYOUTS = {"auto": 0, "single": 1, "two_groups": 2}


def table_controls(snapshot: Mapping[str, Any]) -> dict[str, str | int | float]:
    """Translate saved values without losing rows or clamping native inputs."""
    validate_table_snapshot(snapshot)
    values = snapshot["values"]
    rows = values["tableData"]
    # The pinned Lua parser explicitly rejects embedded delimiters and drops
    # whitespace-only trailing records, even if they are quoted. Refuse rather
    # than deliver a different table or the template's error graphic.
    if any(any(c in cell for c in "\t\r\n\x00") for row in rows for cell in row):
        raise TableNativeError(
            "EV24 Table cells must be single-line and cannot contain tabs or NUL."
        )
    if not "".join(rows[-1]).strip(" \t\r\n\v\f"):
        raise TableNativeError("EV24 Table cannot retain a blank final data row.")
    if not 24 <= values["tableTextSize"] <= 100:
        raise TableNativeError("EV24 Table text size must be between 24 and 100.")
    data = encode_table_tsv(rows)
    # The template strips an initial BOM. Quoting the first cell preserves it.
    if data.startswith("\ufeff"):
        first = rows[0][0]
        data = '"' + first.replace('"', '""') + '"' + data[len(first) :]
    return {
        "TableTitle": values["title"],
        "TableData": data,
        "LayoutMode": _TABLE_LAYOUTS[values["layout"]],
        "TableTextSize": values["tableTextSize"],
        "ShrinkToFit": int(values["shrinkToFit"]),
        "ColumnWidths": ",".join(
            str(width) for width in values.get("columnWidths", [])
        ),
        "HighlightRows": ",".join(str(row) for row in values["highlightRows"]),
    }


def require_native_table(snapshot: Mapping[str, Any]) -> None:
    """Check the frozen values and installed bytes before native mutation."""
    table_controls(snapshot)
    verify_installed_table()


def _graph(item: Any) -> tuple[Any, Any, list[Any]]:
    if item.GetFusionCompCount() != 1:
        raise TableNativeError("EV24 Table requires exactly one Fusion composition.")
    comp = item.GetFusionCompByIndex(1)
    tools = comp.GetToolList(False)
    if not isinstance(tools, dict):
        raise TableNativeError("EV24 Table graph is unreadable.")
    roots = [
        tool for tool in tools.values() if tool.GetAttrs("TOOLS_Name") == TABLE_ROOT
    ]
    if len(roots) != 1 or roots[0].GetAttrs("TOOLS_RegID") != "MacroOperator":
        raise TableNativeError("Expected exactly one EV24Table MacroOperator.")
    controls = comp.FindTool("Controls")
    if (
        controls is None
        or controls.GetAttrs("TOOLS_Name") != "Controls"
        or controls.GetAttrs("TOOLS_RegID") != "Background"
    ):
        raise TableNativeError("EV24 Table Controls graph differs.")
    outputs = [
        tool for tool in tools.values() if tool.GetAttrs("TOOLS_RegID") == "MediaOut"
    ]
    return comp, roots[0], outputs


def _read_value(root: Any, name: str, expected: str | int | float) -> Any:
    actual = root.GetInput(name)
    if isinstance(expected, str):
        if not isinstance(actual, str):
            raise TableNativeError(f"EV24 Table control {name} is not text.")
    elif type(actual) not in {int, float} or not math.isfinite(actual):
        raise TableNativeError(f"EV24 Table control {name} is not numeric.")
    return actual


def verify_table(item: Any, snapshot: Mapping[str, Any]) -> None:
    """Independently read the actual reopened item; never repair in readback."""
    values = table_controls(snapshot)
    try:
        if item.GetName() != TABLE_TITLE:
            raise TableNativeError("EV24 Table title name differs.")
        comp, root, outputs = _graph(item)
        if len(outputs) != 1:
            raise TableNativeError("EV24 Table requires exactly one MediaOut.")
        source = outputs[0].FindMainInput(1).GetConnectedOutput().GetTool()
        if (
            source.GetAttrs("TOOLS_Name") != TABLE_RENDER_OUTPUT
            or source.GetAttrs("TOOLS_RegID") != "Merge"
        ):
            raise TableNativeError("EV24 Table output is not connected to MediaOut.")
        for name, expected in values.items():
            if _read_value(root, name, expected) != expected:
                raise TableNativeError(
                    f"EV24 Table control {name} differs after readback."
                )
        if comp.FindTool("Controls").GetInput("Diagnostic") != "":
            raise TableNativeError("EV24 Table reported a data error after readback.")
    except TableNativeError:
        raise
    except (AttributeError, KeyError, TypeError, ValueError) as error:
        raise TableNativeError(
            "EV24 Table graph or controls could not be read."
        ) from error


def configure_table(item: Any, setting: Path, snapshot: Mapping[str, Any]) -> None:
    """Import the exact installed setting and configure the existing carrier."""
    values = table_controls(snapshot)
    try:
        # Check again at the import boundary, not just at package admission.
        verify_installed_table(setting)
        if item.ImportFusionComp(str(setting)) in (None, False):
            raise TableNativeError("Resolve rejected the pinned EV24 Table setting.")
        comp, root, outputs = _graph(item)
        if len(outputs) > 1:
            raise TableNativeError(
                "EV24 Table graph contains duplicate MediaOut tools."
            )
        if comp.Lock() is False:
            raise TableNativeError("Resolve rejected the EV24 Table composition lock.")
        try:
            output = outputs[0] if outputs else comp.AddTool("MediaOut", 0, 0)
            if output is None or output.GetAttrs("TOOLS_RegID") != "MediaOut":
                raise TableNativeError("Resolve did not create EV24 Table MediaOut.")
            if output.ConnectInput("Input", root) is False:
                raise TableNativeError(
                    "Resolve rejected the EV24 Table output connection."
                )
            # Read the controls before writing; missing/mistyped IDs refuse.
            for name, expected in values.items():
                _read_value(root, name, expected)
            for name, expected in values.items():
                if root.SetInput(name, expected) is False:
                    raise TableNativeError(
                        f"Resolve rejected EV24 Table control {name}."
                    )
        finally:
            if comp.Unlock() is False:
                raise TableNativeError(
                    "Resolve rejected the EV24 Table composition unlock."
                )
        if not item.SetName(TABLE_TITLE):
            raise TableNativeError("Resolve could not name the EV24 Table item.")
    except TableNativeError:
        raise
    except (AttributeError, KeyError, TypeError, ValueError) as error:
        raise TableNativeError("EV24 Table could not be configured.") from error
    verify_table(item, snapshot)
