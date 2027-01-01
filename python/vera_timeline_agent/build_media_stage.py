"""Real P5 media-needs to qualified #174 CFR preparation composition.

No synthetic prepared-media bindings are constructed: the accepted #174
adapter returns all bindings, locators and immutable hash/probe receipts.
"""

from __future__ import annotations

import copy
import json
import tempfile
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any, cast

from .article_frame_stage import has_article_intent, stage_article_frames
from .build_compiler_bridge import invoke_bridge
from .build_composition import (
    EffectState,
    FrozenBuildSnapshot,
    Inspection,
    StageEvidence,
)
from .build_jobs import (
    BuildJobError,
    NeedsAction,
    StageContext,
    UncertainResult,
    publish_immutable_output,
)
from .build_stage_receipt import canonical_json, hash_file
from .generated.contracts.compiler_dependencies_v2_schema import (
    OccurrenceMediaResolutionV2,
)
from .local_media_import import IMAGE_SUFFIXES
from .media_preparation import (
    MediaTools,
    PreparationAuthorization,
    PreparedMedia,
    _reuse,
    prepare_media,
)
from .ordinary_pdf_delivery import verify_ordinary_pdf_artifacts
from .prep_media_inputs import (
    frozen_still_background,
    planned_still_backgrounds,
    prepare_still_media,
)
from .quote_box_inputs import (
    freeze_lower_third_inputs,
    freeze_quote_box_inputs,
    freeze_table_inputs,
)
from .still_credit import freeze_still_credit_inputs
from .wall_countdown import has_wall_of_text


@dataclass(frozen=True)
class MediaStageAuthorization:
    project_id: str
    snapshot_id: str
    preparation: PreparationAuthorization
    streams: Mapping[str, tuple[int, int | None]]


class MediaStagePort:
    """One immutable project-media preparation stage with an explicit P5 authority."""

    def __init__(
        self,
        authorization: MediaStageAuthorization,
        *,
        tools: MediaTools | None = None,
        prepare: Callable[..., PreparedMedia] = prepare_media,
        verify: Callable[..., PreparedMedia] = _reuse,
    ) -> None:
        self.authorization = authorization
        self.tools = tools or MediaTools()
        self.prepare = prepare
        self.verify = verify

    @staticmethod
    def paths(context: StageContext, snapshot: FrozenBuildSnapshot) -> dict[str, Path]:
        directory = snapshot.write_root / context.job_id / context.stage
        return {
            k: directory / v
            for k, v in {
                "intent": "intent.json",
                "needsInput": "media-needs.dependencies.json",
                "needs": "media-needs.json",
                "dependencies": "compiler-dependencies.json",
                "preparations": "preparation-paths.json",
            }.items()
        }

    def _authorized(self, snapshot: FrozenBuildSnapshot) -> PreparationAuthorization:
        value = self.authorization
        if (
            value.project_id != snapshot.project_id
            or value.snapshot_id != snapshot.snapshot_id
        ):
            raise NeedsAction(
                "media preparation is not authorized for this frozen build"
            )
        if not value.preparation.write_root.absolute().is_relative_to(
            snapshot.write_root
        ):
            raise BuildJobError("media output must be under frozen build write root")
        sources = [
            path
            for name, path in snapshot.inputs.items()
            if name.startswith(("source:", "ordinary-pdf:"))
        ]
        for source in sources:
            if not any(
                source.is_relative_to(root.resolve())
                for root in value.preparation.read_roots
            ):
                raise NeedsAction("media authorization excludes frozen source")
        return value.preparation

    @staticmethod
    def _narration_maps(
        context: StageContext, snapshot: FrozenBuildSnapshot
    ) -> list[Any]:
        path = (
            snapshot.write_root
            / context.job_id
            / "generating_speech"
            / "timing-maps.json"
        )
        try:
            value = json.loads(path.read_bytes())
        except (OSError, ValueError) as error:
            raise NeedsAction("verified narration timing maps not published") from error
        if not isinstance(value, list):
            raise BuildJobError("narration timing maps are not a list")
        return value

    @staticmethod
    def _frozen_deps(snapshot: FrozenBuildSnapshot) -> dict[str, Any]:
        original = json.loads(snapshot.file("dependencies").read_bytes())
        if (
            not isinstance(original, dict)
            or original.get("schemaVersion") != "compiler-dependencies/v2"
        ):
            raise BuildJobError("frozen compiler dependencies have unknown schema")
        if "articleFrameDelivery" in original:
            raise BuildJobError("article delivery must be derived from staged frames")
        return original

    def _input_deps(
        self, context: StageContext, snapshot: FrozenBuildSnapshot
    ) -> dict[str, Any]:
        result = copy.deepcopy(self._frozen_deps(snapshot))
        document = json.loads(snapshot.build_document.read_bytes())
        freeze_quote_box_inputs(document, result)
        freeze_lower_third_inputs(document, result)
        freeze_table_inputs(document, result)
        freeze_still_credit_inputs(document, result)
        if "countdown:manifest.json" in snapshot.inputs:
            settings = json.loads(snapshot.file("settings").read_bytes())
            result["wallOfTextCountdown"] = {
                key: settings["wallOfTextCountdown"][key]
                for key in ("assetId", "contentHash", "frameCount")
            }
        result["narrationTimingMaps"] = self._narration_maps(context, snapshot)
        if result.get("compiler", {}).get("version") == "compiler/v2-speech-cuts":
            path = (
                snapshot.write_root
                / context.job_id
                / "generating_speech"
                / "speech-gaps.json"
            )
            try:
                if path.is_symlink():
                    raise ValueError("quiet-gap evidence is a symlink")
                gaps = json.loads(path.read_bytes())
                if not isinstance(gaps, list):
                    raise ValueError("quiet-gap evidence is not a list")
            except (OSError, ValueError) as error:
                raise NeedsAction(
                    "verified narration quiet-gap evidence not published"
                ) from error
            result["narrationQuietGapEvidence"] = gaps
        result["preparedMedia"] = []
        return result

    def _requirements(
        self, context: StageContext, snapshot: FrozenBuildSnapshot, *, needs_input: Path
    ) -> dict[str, Any]:
        response = invoke_bridge("needs", snapshot.build_document, needs_input)
        return response.needs

    @staticmethod
    def _reqs(
        needs: dict[str, Any], descriptors: list[Any]
    ) -> list[tuple[dict[str, Any], dict[str, Any]]]:
        rows: list[tuple[dict[str, Any], dict[str, Any]]] = []
        seen: dict[str, dict[str, Any]] = {}
        for item in needs["requirements"]:
            if item.get("sourceSufficiency") != "sufficient":
                occurrence = item.get("occurrenceKey")
                raise NeedsAction(
                    f"source range cannot satisfy occurrence {occurrence}"
                )
            key = item.get("requirementKey")
            if key is None:
                continue
            matches = [
                descriptor
                for descriptor in descriptors
                if descriptor.get("preparedMediaRequirementKey") == key
                and descriptor.get("mediaReferenceId") == item.get("mediaReferenceId")
            ]
            if len(matches) != 1:
                raise BuildJobError(
                    f"media requirement {key} does not identify one frozen source"
                )
            if key in seen:
                if seen[key] != item:
                    raise BuildJobError("conflicting repeated preparation requirement")
                continue
            seen[key] = item
            rows.append((item, matches[0]))
        return rows

    @staticmethod
    def _still_rows(
        needs: dict[str, Any], descriptors: list[Any], snapshot: FrozenBuildSnapshot
    ) -> list[tuple[dict[str, Any], dict[str, Any]]]:
        rows = []
        seen: set[str] = set()
        for item in needs["requirements"]:
            matches = [
                descriptor
                for descriptor in descriptors
                if descriptor.get("payloadId") == item.get("payloadId")
                and descriptor.get("mediaReferenceId") == item.get("mediaReferenceId")
            ]
            if len(matches) != 1 or (
                matches[0].get("sourceSnapshot", {}).get("system") != "local_import"
                and not (
                    matches[0].get("sourceSnapshot", {}).get("system")
                    == "captured_frame"
                    and matches[0].get("selectedPage")
                )
            ):
                continue
            descriptor = matches[0]
            source = snapshot.file(f"source:{item['mediaReferenceId']}")
            if source.suffix.lower() not in IMAGE_SUFFIXES:
                continue
            payload = item["payloadId"]
            if payload in seen:
                raise BuildJobError("compiler planned a local still more than once")
            if item.get("sourceSufficiency") != "sufficient":
                raise NeedsAction("local still cannot satisfy requested range")
            seen.add(payload)
            rows.append((item, descriptor))
        return rows

    @staticmethod
    def _video_rows(
        needs: dict[str, Any], descriptors: list[Any], still_rows: list[Any]
    ) -> list[tuple[dict[str, Any], dict[str, Any]]]:
        still_ids = {id(item) for item, _ in still_rows}
        return MediaStagePort._reqs(
            {
                "requirements": [
                    item for item in needs["requirements"] if id(item) not in still_ids
                ]
            },
            descriptors,
        )

    def inspect(
        self, context: StageContext, snapshot: FrozenBuildSnapshot
    ) -> Inspection:
        if context.stage != "resolving_media":
            raise BuildJobError("wrong media preparation stage")
        self._frozen_deps(snapshot)
        paths = self.paths(context, snapshot)
        if not paths["preparations"].exists() or not paths["dependencies"].exists():
            if any(path.exists() for path in paths.values()):
                return Inspection(
                    EffectState.UNCERTAIN,
                    reason="partial CFR preparation; preserve outputs for inspection",
                )
            return Inspection(EffectState.ABSENT)
        if any(
            not paths[name].is_file()
            for name in ("needsInput", "needs", "dependencies", "preparations")
        ):
            return Inspection(
                EffectState.UNCERTAIN, reason="incomplete media preparation record"
            )
        authorization = self._authorized(snapshot)
        # Every inspection rehashes each picture and mask. The receipt already
        # binds them: the dependencies list each digest, and the snapshot pins
        # each file. Naming up to 1,200 per move would overflow the receipt.
        verify_ordinary_pdf_artifacts(
            self._frozen_deps(snapshot),
            snapshot.inputs,
            authorization.read_roots,
        )
        expected_input = canonical_json(self._input_deps(context, snapshot))
        if paths["needsInput"].read_bytes() != expected_input:
            raise BuildJobError(
                "media-needs dependencies differ from frozen narration/dependencies"
            )
        needs = self._requirements(context, snapshot, needs_input=paths["needsInput"])
        if paths["needs"].read_bytes() != canonical_json(needs):
            raise BuildJobError("media-needs output changed")
        final = self._input_deps(context, snapshot)
        frozen_duration = final["timeline"]["durationFrames"]
        descriptors = final["occurrenceResolutions"]
        still_rows = self._still_rows(needs, descriptors, snapshot)
        backgrounds = planned_still_backgrounds(needs, final, still_rows)
        has_wall = has_wall_of_text(json.loads(snapshot.file("document").read_bytes()))
        if still_rows or has_wall:
            final["timeline"]["durationFrames"] = needs["durationFrames"]
        rows = self._video_rows(needs, descriptors, still_rows)
        try:
            published = json.loads(paths["preparations"].read_bytes())
        except (ValueError, OSError) as error:
            raise UncertainResult(
                "cannot read existing media preparation locators"
            ) from error
        if not isinstance(published, dict):
            raise BuildJobError("invalid media preparation locators")
        bindings = []
        outputs = dict(paths)
        expected_keys = set()
        has_normalized_still = False
        for item, descriptor in still_rows:
            checked = prepare_still_media(
                snapshot.file(f"source:{item['mediaReferenceId']}"),
                cast(OccurrenceMediaResolutionV2, descriptor),
                item["requestedRange"],
                final["timeline"]["frameRate"],
                authorization=authorization,
                tools=self.tools,
                verify_only=True,
                still_background=backgrounds.get(item["payloadId"]),
            )
            key = checked.binding["requirementKey"]
            if published.get(key) != str(checked.receipt_path):
                raise BuildJobError("prepared still identity changed")
            descriptor["preparedMediaRequirementKey"] = key
            if key not in expected_keys:
                bindings.append(checked.binding)
            expected_keys.add(key)
            outputs[f"prep:{key}"] = checked.receipt_path
            if checked.binding["mode"] == "derived_cfr":
                has_normalized_still = True
                outputs[f"video:{key}"] = checked.video_path
        for item, _descriptor in rows:
            key = item["requirementKey"]
            expected_keys.add(key)
            locator = published.get(key)
            if not isinstance(locator, str):
                raise BuildJobError("untrusted media preparation path")
            receipt = Path(locator)
            if not receipt.is_absolute() or not receipt.is_relative_to(
                snapshot.write_root
            ):
                raise BuildJobError("preparation receipt outside frozen build root")
            hash_file(receipt)
            record = json.loads(receipt.read_bytes())
            source = snapshot.file(f"source:{item['mediaReferenceId']}")
            if record.get("inputs", {}).get("requestedRange") != item["requestedRange"]:
                raise BuildJobError("preparation source range changed")
            checked = self.verify(
                receipt.parent, source, record["inputs"], authorization, self.tools
            )
            if (
                checked.receipt_path != receipt
                or checked.binding["requirementKey"] != key
            ):
                raise BuildJobError("prepared media identity changed")
            bindings.append(checked.binding)
            outputs[f"prep:{key}"] = receipt
            if checked.video_path.is_relative_to(snapshot.write_root):
                outputs[f"video:{key}"] = checked.video_path
            if checked.audio_path is not None:
                outputs[f"audio:{key}"] = checked.audio_path
        if set(published) != expected_keys:
            raise BuildJobError("media preparation requirement keys changed")
        final["preparedMedia"] = bindings
        published_dependencies = paths["dependencies"].read_bytes()
        if published_dependencies != canonical_json(final):
            # Older preparations recorded the frozen duration verbatim.
            final["timeline"]["durationFrames"] = frozen_duration
            if (
                not still_rows
                or has_wall
                or has_normalized_still
                or published_dependencies != canonical_json(final)
            ):
                raise BuildJobError(
                    "compiled media bindings differ from qualified receipts"
                )
        # Article frame inventories are separate from CFR receipts. Do not
        # advertise them as compiler deliveries until the downstream contract exists.
        if (
            has_article_intent(snapshot.build_document)
            or (paths["dependencies"].parent / "article-frames").exists()
        ):
            inventory = stage_article_frames(
                snapshot,
                paths["dependencies"],
                paths["dependencies"].parent / "article-frames",
                renew=context.renew_lease,
                verify_only=True,
            )
            if inventory is not None:
                outputs["articleFrames"] = inventory
        return Inspection(
            EffectState.VERIFIED,
            StageEvidence(
                adapter_id="prepare-media-v2",
                adapter_version="authoring-media-preparation/v1",
                inputs={
                    snapshot.build_document_key: snapshot.build_document,
                    "dependencies": snapshot.file("dependencies"),
                    "narrationTiming": snapshot.write_root
                    / context.job_id
                    / "generating_speech"
                    / "timing-maps.json",
                },
                outputs=outputs,
            ),
        )

    def execute(self, context: StageContext, snapshot: FrozenBuildSnapshot) -> None:
        authorization = self._authorized(snapshot)
        paths = self.paths(context, snapshot)
        source = self._input_deps(context, snapshot)
        verify_ordinary_pdf_artifacts(source, snapshot.inputs, authorization.read_roots)
        context.renew_lease()
        # Preflight background plans before publishing stage records, so a correctable
        # mixed-framing refusal does not leave a partially published stage.
        raw_input = canonical_json(source)
        has_background = frozen_still_background(source) is not None
        if has_background:
            with tempfile.TemporaryDirectory(
                prefix=".media-needs-", dir=snapshot.write_root
            ) as attempt:
                needs_input = Path(attempt) / "dependencies.json"
                needs_input.write_bytes(raw_input)
                needs = self._requirements(context, snapshot, needs_input=needs_input)
        else:
            publish_immutable_output(paths["needsInput"], raw_input)
            needs = self._requirements(
                context, snapshot, needs_input=paths["needsInput"]
            )
            publish_immutable_output(paths["needs"], canonical_json(needs))
        output = copy.deepcopy(source)
        still_rows = self._still_rows(needs, output["occurrenceResolutions"], snapshot)
        backgrounds = planned_still_backgrounds(needs, output, still_rows)
        if has_background:
            publish_immutable_output(paths["needsInput"], raw_input)
            publish_immutable_output(paths["needs"], canonical_json(needs))
        if still_rows or has_wall_of_text(
            json.loads(snapshot.file("document").read_bytes())
        ):
            output["timeline"]["durationFrames"] = needs["durationFrames"]
        requirements = self._video_rows(
            needs, output["occurrenceResolutions"], still_rows
        )
        if any(
            item["requirementKey"] not in self.authorization.streams
            for item, _ in requirements
        ):
            raise NeedsAction(
                "explicitly qualified source streams required for each preparation"
            )
        publish_immutable_output(
            paths["intent"],
            canonical_json(
                {
                    "schemaVersion": "vera-build-media-intent/v1",
                    "snapshotSha256": snapshot.sha256,
                    "stageKey": context.stage_key,
                }
            ),
        )
        prepared: dict[str, str] = {}
        bindings = []
        for item, descriptor in still_rows:
            context.renew_lease()
            result = prepare_still_media(
                snapshot.file(f"source:{item['mediaReferenceId']}"),
                cast(OccurrenceMediaResolutionV2, descriptor),
                item["requestedRange"],
                source["timeline"]["frameRate"],
                authorization=authorization,
                tools=self.tools,
                still_background=backgrounds.get(item["payloadId"]),
            )
            key = result.binding["requirementKey"]
            descriptor["preparedMediaRequirementKey"] = key
            if key in prepared and prepared[key] != str(result.receipt_path):
                raise BuildJobError("conflicting prepared still identity")
            if key not in prepared:
                bindings.append(result.binding)
            prepared[key] = str(result.receipt_path)
        for item, descriptor in requirements:
            context.renew_lease()
            key = item["requirementKey"]
            if key not in self.authorization.streams:
                raise NeedsAction(f"no explicitly verified source streams for {key}")
            video_index, audio_index = self.authorization.streams[key]
            result = self.prepare(
                snapshot.file(f"source:{item['mediaReferenceId']}"),
                descriptor,
                item["requestedRange"],
                source["timeline"]["frameRate"],
                authorization=authorization,
                video_stream_index=video_index,
                audio_stream_index=audio_index,
                tools=self.tools,
            )
            if result.binding["requirementKey"] != key:
                raise BuildJobError(
                    "#174 preparation returned a different occurrence identity"
                )
            if not result.receipt_path.is_relative_to(snapshot.write_root):
                raise BuildJobError("CFR receipt outside frozen build root")
            hash_file(result.receipt_path)
            prepared[key] = str(result.receipt_path)
            bindings.append(result.binding)
        output["preparedMedia"] = bindings
        publish_immutable_output(paths["dependencies"], canonical_json(output))
        if has_article_intent(snapshot.build_document):
            stage_article_frames(
                snapshot,
                paths["dependencies"],
                paths["dependencies"].parent / "article-frames",
                renew=context.renew_lease,
                verify_only=False,
                minimum_free_bytes=authorization.minimum_free_bytes,
            )
        publish_immutable_output(paths["preparations"], canonical_json(prepared))
