"""Local recording setup and the explicit defaults for each shoot day."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from datetime import date
from math import isfinite
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Any

from .presenter_framing import _INVARIANTS, _property_matches
from .recorded_word_evidence import canonical_json

Json = dict[str, Any]
_PROPERTIES = ("ZoomX", "ZoomY", "Pan", "Tilt", "RotationAngle")
_SCHEMA = "presenter-recording-setup/v1"


class SetupError(ValueError):
    """A recording setup is missing, invalid, or did not read back."""


@dataclass(frozen=True)
class Composition:
    zoom_x: float
    zoom_y: float
    pan: float = 0.0
    tilt: float = 0.0
    rotation: float = 0.0

    def properties(self) -> dict[str, float]:
        return dict(
            zip(
                _PROPERTIES,
                (self.zoom_x, self.zoom_y, self.pan, self.tilt, self.rotation),
                strict=True,
            )
        )

    @classmethod
    def parse(cls, raw: Any) -> Composition:
        if not isinstance(raw, dict) or set(raw) != set(_PROPERTIES):
            raise SetupError(
                "The composition is missing one or more transform readings."
            )
        values = []
        for key in _PROPERTIES:
            value = raw[key]
            if type(value) not in (int, float):
                raise SetupError(f"{key} has no finite numeric reading.")
            try:
                value = float(value)
            except OverflowError as error:
                raise SetupError(f"{key} has no finite numeric reading.") from error
            if not isfinite(value) or (key.startswith("Zoom") and value <= 0):
                raise SetupError(f"{key} has an invalid transform reading.")
            values.append(value)
        return cls(*values)

    @classmethod
    def read(cls, item: Any) -> Composition:
        try:
            raw = {key: item.GetProperty(key) for key in _PROPERTIES}
        except Exception as error:
            raise SetupError("Resolve transform readings are unavailable.") from error
        return cls.parse(raw)

    @classmethod
    def capture(cls, item: Any) -> Composition:
        try:
            properties = item.GetProperties()
        except Exception as error:
            raise SetupError("Resolve sample properties are unavailable.") from error
        if not isinstance(properties, dict) or any(
            not _property_matches(properties.get(key), expected)
            for key, expected in _INVARIANTS.items()
            if key != "RotationAngle"
        ):
            raise SetupError(
                "Keep the sample transform enabled with neutral anchor, "
                "flip and dynamic zoom."
            )
        return cls.parse({key: properties.get(key) for key in _PROPERTIES})

    def matches(self, item: Any) -> bool:
        actual = self.read(item).properties()
        return all(
            abs(actual[key] - value) <= 1e-6 for key, value in self.properties().items()
        )

    def apply(self, item: Any) -> None:
        for key, value in self.properties().items():
            if item.SetProperty(key, value) is not True:
                raise SetupError(f"Resolve refused {key}.")
        if not self.matches(item):
            raise SetupError("Resolve did not read back the composition as applied.")


@dataclass(frozen=True)
class Framings:
    wide: Composition
    tight: Composition

    @classmethod
    def neutral(cls, tight_zoom: float) -> Framings:
        return cls(Composition(1.0, 1.0), Composition(tight_zoom, tight_zoom))

    @classmethod
    def parse(cls, raw: Any) -> Framings:
        if not isinstance(raw, dict) or set(raw) != {"wide", "tight"}:
            raise SetupError("Both the wide and tight compositions are required.")
        return cls(Composition.parse(raw["wide"]), Composition.parse(raw["tight"]))

    def properties(self) -> Json:
        return {"wide": self.wide.properties(), "tight": self.tight.properties()}

    def for_piece(self, framing: str) -> Composition:
        if framing == "wide":
            return self.wide
        if framing == "tight":
            return self.tight
        raise SetupError(f"Unknown presenter framing: {framing}.")


def require_day(day: Any) -> str:
    if not isinstance(day, str):
        raise SetupError("An explicit shoot day (YYYY-MM-DD) is required.")
    try:
        if date.fromisoformat(day).isoformat() == day:
            return day
    except ValueError:
        pass
    raise SetupError("Use an explicit shoot day in YYYY-MM-DD format.")


def load_setup(path: Path, project_id: str, *, create: bool = False) -> Json:
    try:
        data = json.loads(path.read_bytes())
    except FileNotFoundError as error:
        if create and path.parent.is_dir():
            return {
                "schema": _SCHEMA,
                "project": project_id,
                "recordings": {},
                "days": {},
            }
        raise SetupError(f"Recording setup file is missing: {path}.") from error
    except (OSError, ValueError) as error:
        raise SetupError(f"Cannot read recording setup file: {path}.") from error
    if (
        not isinstance(data, dict)
        or data.get("schema") != _SCHEMA
        or data.get("project") != project_id
        or not isinstance(data.get("recordings"), dict)
        or not isinstance(data.get("days"), dict)
    ):
        raise SetupError(
            "The setup file is invalid or belongs to a different Resolve project."
        )
    return data


def save_setup(path: Path, data: Json) -> None:
    # The CLIs hold the existing host Resolve lock across load, edit and save.
    staged = None
    try:
        with NamedTemporaryFile(
            dir=path.parent, prefix=".presenter-setup-", delete=False
        ) as stream:
            staged = Path(stream.name)
            stream.write(canonical_json(data))
            stream.flush()
            os.fsync(stream.fileno())
        staged.replace(path)
    except (OSError, ValueError) as error:
        raise SetupError(f"Cannot save recording setup file: {path}.") from error
    finally:
        if staged is not None:
            staged.unlink(missing_ok=True)


def grade_status(profile: Json) -> str:
    status = profile.get("grade")
    if status not in ("pending", "confirmed"):
        raise SetupError("The recording's grade status is missing or invalid.")
    return str(status)


def require_id(value: Any, label: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise SetupError(f"Resolve did not provide the {label} identity.")
    return value
