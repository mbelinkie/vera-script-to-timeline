"""Authorized/cache-first narration v2 stage, with no speculative paid retries."""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any, cast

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
from .build_stage_receipt import canonical_json
from .generated.contracts.compiler_dependencies_v2_schema import (
    NarrationTokenTimingMapV2,
)
from .generated.contracts.script_document_v2_schema import NarrationBlockV2
from .narration.cache import CacheError
from .narration.compiler_dependencies_v2 import narration_v2_dependency_from_asset
from .narration.models import NarrationAudioAsset, sha256_bytes
from .narration.provider import SpeechProviderError
from .narration.service import BlockPlan, NarrationService
from .narration.speech_gaps import detect_speech_gaps
from .narration.stage_directions import is_direction_only


@dataclass(frozen=True)
class NarrationAuthorization:
    """Local synthetic or explicit one-job provider consent; default is cache-only."""

    allow_uncached_provider: bool = False
    authorized_project: str | None = None
    authorized_snapshot: str | None = None
    max_estimated_usd: float = 0.0


@dataclass(frozen=True)
class NarrationEstimate:
    profile_id: str
    uncached_block_ids: tuple[str, ...]
    reused_rows: int
    estimated_cost_usd: float


class NarrationStagePort:
    def __init__(
        self,
        service: NarrationService,
        authorization: NarrationAuthorization | None = None,
        *,
        additional_voices: tuple[NarrationService, ...] = (),
    ) -> None:
        self.service = service
        self.authorization = authorization or NarrationAuthorization()
        self.additional_voices = additional_voices

    def _service_for(self, settings: Mapping[str, Any]) -> NarrationService:
        # Older settings and snapshots use the host's existing service (Arthur
        # by default). Only the host may supply services for saved profile IDs.
        if "narratorVoice" not in settings:
            return self.service
        voice = settings["narratorVoice"]
        if not isinstance(voice, dict) or not isinstance(voice.get("profileId"), str):
            raise BuildJobError("invalid frozen narrator voice")
        for service in (self.service, *self.additional_voices):
            if service.config.profile.profile_id == voice["profileId"]:
                # The pipeline pins one adapter version and packages audio
                # from the primary service's cache.
                if (
                    service.provider.adapter_version
                    != self.service.provider.adapter_version
                    or service.cache.root != self.service.cache.root
                ):
                    break
                return service
        raise NeedsAction("project narrator voice is unavailable on this build host")

    def _frozen_service(self, snapshot: FrozenBuildSnapshot) -> NarrationService:
        if "settings" not in snapshot.inputs:
            return self.service
        try:
            settings = json.loads(snapshot.file("settings").read_bytes())
        except (OSError, ValueError) as error:
            raise BuildJobError("could not read frozen narration settings") from error
        if not isinstance(settings, dict):
            raise BuildJobError("invalid frozen narration settings")
        return self._service_for(settings)

    @staticmethod
    def _estimate_plans(
        service: NarrationService, plans: list[BlockPlan]
    ) -> NarrationEstimate:
        missing = [plan for plan in plans if not plan.cached]
        return NarrationEstimate(
            profile_id=service.config.profile.profile_id,
            uncached_block_ids=tuple(plan.block_id for plan in missing),
            reused_rows=len(plans) - len(missing),
            estimated_cost_usd=sum((plan.estimated_cost_usd for plan in missing), 0.0),
        )

    def estimate(
        self, document: Mapping[str, Any], settings: Mapping[str, Any]
    ) -> NarrationEstimate:
        """Price a candidate build on this host without starting it or voicing it."""
        service = self._service_for(settings)
        plans = [service.plan_block(block) for block in self._spoken_rows(document)]
        return self._estimate_plans(service, plans)

    @staticmethod
    def _block_rows(snapshot: FrozenBuildSnapshot) -> list[dict[str, Any]]:
        try:
            document = json.loads(snapshot.file("document").read_bytes())
        except (OSError, ValueError) as error:
            raise BuildJobError("could not read frozen narration script") from error
        if not isinstance(document, dict):
            raise BuildJobError("frozen script lacks v2 narration blocks")
        return NarrationStagePort._spoken_rows(document)

    @staticmethod
    def _spoken_rows(document: Mapping[str, Any]) -> list[dict[str, Any]]:
        try:
            blocks = document["activeDraft"]["blocks"]
        except (KeyError, TypeError) as error:
            raise BuildJobError("frozen script lacks v2 narration blocks") from error
        if not isinstance(blocks, list):
            raise BuildJobError("invalid frozen narration block list")
        try:
            selected = [
                b
                for b in blocks
                if isinstance(b, dict)
                and b.get("type") == "narration"
                and b.get("state") == "active"
                and not is_direction_only(b)
            ]
        except ValueError as error:
            raise BuildJobError(f"invalid frozen direction intent: {error}") from error
        selected.sort(key=lambda b: (str(b.get("orderKey", "")), str(b.get("id", ""))))
        return selected

    @staticmethod
    def _paths(
        context: StageContext, snapshot: FrozenBuildSnapshot
    ) -> tuple[Path, Path, Path]:
        directory = snapshot.write_root / context.job_id / context.stage
        return (
            directory / "intent.json",
            directory / "assets.json",
            directory / "timing-maps.json",
        )

    def _check_assets(
        self,
        context: StageContext,
        snapshot: FrozenBuildSnapshot,
        raw: bytes,
        service: NarrationService,
    ) -> list[NarrationTokenTimingMapV2]:
        try:
            data = json.loads(raw)
            if (
                set(data) != {"schemaVersion", "stageKey", "snapshotSha256", "assets"}
                or data["schemaVersion"] != "vera-build-narration/v1"
            ):
                raise ValueError("unknown narration evidence")
            if (
                data["stageKey"] != context.stage_key
                or data["snapshotSha256"] != snapshot.sha256
            ):
                raise ValueError("narration effect identity changed")
            assets = data["assets"]
            blocks = self._block_rows(snapshot)
            if not isinstance(assets, list) or len(assets) != len(blocks):
                raise ValueError("missing narration blocks")
            maps: list[NarrationTokenTimingMapV2] = []
            for row, block in zip(assets, blocks, strict=True):
                if not isinstance(row, dict) or set(row) != {
                    "blockId",
                    "requestHash",
                    "assetId",
                }:
                    raise ValueError("unexpected narration asset pin")
                if row["blockId"] != block["id"]:
                    raise ValueError("frozen narration block differs")
                plan = service.plan_block(block)
                if plan.request_hash != row["requestHash"]:
                    raise ValueError("voice/text request changed")
                cached = service.cache.read(
                    "assets", f"{row['blockId']}/{row['assetId']}", "asset.json"
                )
                if (
                    cached is None
                    or "timing.json" not in cached.files
                    or "narration.wav" not in cached.files
                ):
                    raise ValueError("narration asset cache is incomplete")
                saved = cached.metadata.get("asset")
                if (
                    not isinstance(saved, dict)
                    or saved.get("status") != "ready"
                    or saved.get("request_hash") != plan.request_hash
                ):
                    raise ValueError(
                        "failed/placeholder audio cannot satisfy speech stage"
                    )
                asset = NarrationAudioAsset(**saved)
                maps.append(
                    narration_v2_dependency_from_asset(
                        asset,
                        cached.files["timing.json"],
                        cast(NarrationBlockV2, block),
                    )
                )
            return maps
        except (CacheError, KeyError, TypeError, ValueError) as error:
            raise UncertainResult(
                f"narration cache/effect needs inspection: {error}"
            ) from error

    @staticmethod
    def _speech_cuts_enabled(snapshot: FrozenBuildSnapshot) -> bool:
        dependencies = json.loads(snapshot.file("dependencies").read_bytes())
        compiler = (
            dependencies.get("compiler") if isinstance(dependencies, dict) else None
        )
        return (
            isinstance(compiler, dict)
            and compiler.get("version") == "compiler/v2-speech-cuts"
        )

    @staticmethod
    def _speech_gaps(
        raw: bytes, maps: list[NarrationTokenTimingMapV2], service: NarrationService
    ) -> bytes:
        assets = json.loads(raw)["assets"]
        result = []
        for row, timing in zip(assets, maps, strict=True):
            cached = service.cache.read(
                "assets", f"{row['blockId']}/{row['assetId']}", "asset.json"
            )
            if cached is None or "narration.wav" not in cached.files:
                raise UncertainResult(
                    "narration audio unavailable for quiet-gap measurement"
                )
            result.append(detect_speech_gaps(timing, cached.files["narration.wav"]))
        return canonical_json(result)

    def _recover_ready_cache(
        self,
        context: StageContext,
        snapshot: FrozenBuildSnapshot,
        service: NarrationService,
    ) -> tuple[bytes, bytes] | None:
        """Rebuild only lost *local* proofs from independently ready cache assets.

        No provider or normalizer is invoked here.  An unfinished/ambiguous
        provider effect remains uncertain and is never retried automatically.
        """
        rows: list[dict[str, Any]] = []
        maps: list[NarrationTokenTimingMapV2] = []
        for block in self._block_rows(snapshot):
            plan = service.plan_block(block)
            directory = service.cache.root / "assets" / block["id"]
            if not directory.exists():
                return None
            if directory.is_symlink() or not directory.is_dir():
                raise UncertainResult("narration cache asset directory is unsafe")
            matches: list[tuple[dict[str, Any], NarrationTokenTimingMapV2]] = []
            for candidate in directory.iterdir():
                if candidate.name.startswith("."):
                    # An interrupted cache publication is not a completed asset.
                    continue
                if candidate.is_symlink() or not re.fullmatch(
                    r"[0-9a-f]{64}", candidate.name
                ):
                    raise UncertainResult("untrusted narration cache entry")
                try:
                    cached = service.cache.read(
                        "assets", f"{block['id']}/{candidate.name}", "asset.json"
                    )
                    if cached is None:
                        continue
                    saved = cached.metadata.get("asset")
                    if not isinstance(saved, dict) or saved.get("status") != "ready":
                        continue
                    asset = NarrationAudioAsset(**saved)
                    if (
                        asset.request_hash != plan.request_hash
                        or asset.block_id != block["id"]
                        or asset.block_revision
                        != service._request(block).block_revision
                        or asset.normalization_profile != service.normalizer.profile_id
                        or asset.tool_fingerprint != service.normalizer.tool_fingerprint
                    ):
                        continue
                    if (
                        sha256_bytes(cached.files["narration.wav"])
                        != asset.normalized_audio_hash
                        or sha256_bytes(cached.files["timing.json"])
                        != asset.raw_timing_hash
                    ):
                        raise UncertainResult("ready narration cache hashes disagree")
                    mapping = narration_v2_dependency_from_asset(
                        asset,
                        cached.files["timing.json"],
                        cast(NarrationBlockV2, block),
                    )
                except (CacheError, KeyError, TypeError, ValueError) as error:
                    raise UncertainResult(
                        f"narration cache cannot independently confirm ready: {error}"
                    ) from error
                matches.append(
                    (
                        {
                            "blockId": asset.block_id,
                            "requestHash": plan.request_hash,
                            "assetId": asset.asset_id,
                        },
                        mapping,
                    )
                )
            if len(matches) != 1:
                return None
            row, mapping = matches[0]
            rows.append(row)
            maps.append(mapping)
        return (
            canonical_json(
                {
                    "schemaVersion": "vera-build-narration/v1",
                    "stageKey": context.stage_key,
                    "snapshotSha256": snapshot.sha256,
                    "assets": rows,
                }
            ),
            canonical_json(maps),
        )

    def inspect(
        self, context: StageContext, snapshot: FrozenBuildSnapshot
    ) -> Inspection:
        if context.stage != "generating_speech":
            raise BuildJobError("wrong narration stage")
        service = self._frozen_service(snapshot)
        intent, record, maps_file = self._paths(context, snapshot)
        if intent.exists():
            expected_intent = canonical_json(
                {
                    "schemaVersion": "vera-build-narration-intent/v1",
                    "stageKey": context.stage_key,
                    "snapshotSha256": snapshot.sha256,
                    "requests": [
                        service.plan_block(block).request_hash
                        for block in self._block_rows(snapshot)
                    ],
                }
            )
            if not intent.is_file() or intent.read_bytes() != expected_intent:
                raise BuildJobError("narration intent differs from frozen requests")
            if not record.exists() or not maps_file.exists():
                # This may be a lost response after the provider completed and
                # cached its ready output. Never initiate provider work here.
                recovered = self._recover_ready_cache(context, snapshot, service)
                if recovered is not None:
                    context.renew_lease()
                    published_record, published_maps = recovered
                    if record.exists() and record.read_bytes() != published_record:
                        raise UncertainResult(
                            "partial narration record conflicts with cache"
                        )
                    if maps_file.exists() and maps_file.read_bytes() != published_maps:
                        raise UncertainResult(
                            "partial narration timing conflicts with cache"
                        )
                    publish_immutable_output(maps_file, published_maps)
                    publish_immutable_output(record, published_record)
        if record.exists() or maps_file.exists():
            if not record.is_file() or not maps_file.is_file():
                return Inspection(
                    EffectState.UNCERTAIN, reason="partial narration artifact"
                )
            rows = self._check_assets(context, snapshot, record.read_bytes(), service)
            if maps_file.read_bytes() != canonical_json(rows):
                return Inspection(
                    EffectState.UNCERTAIN,
                    reason="narration token timing differs from cache",
                )
            outputs = {"assets": record, "timingMaps": maps_file}
            if self._speech_cuts_enabled(snapshot):
                gaps_file = maps_file.parent / "speech-gaps.json"
                expected = self._speech_gaps(record.read_bytes(), rows, service)
                if gaps_file.is_symlink():
                    raise UncertainResult("quiet-gap evidence is not a regular file")
                if not gaps_file.exists():
                    context.renew_lease()
                    publish_immutable_output(gaps_file, expected)
                if not gaps_file.is_file() or gaps_file.read_bytes() != expected:
                    raise UncertainResult(
                        "quiet-gap evidence differs from verified narration"
                    )
                outputs["speechGaps"] = gaps_file
            return Inspection(
                EffectState.VERIFIED,
                StageEvidence(
                    adapter_id="narration-v2",
                    adapter_version=service.provider.adapter_version,
                    inputs={"document": snapshot.file("document")},
                    outputs=outputs,
                ),
            )
        if intent.exists():
            return Inspection(
                EffectState.UNCERTAIN,
                reason="narration request started without complete proof",
            )
        return Inspection(EffectState.ABSENT)

    def execute(self, context: StageContext, snapshot: FrozenBuildSnapshot) -> None:
        intent, record, maps_file = self._paths(context, snapshot)
        blocks = self._block_rows(snapshot)
        service = self._frozen_service(snapshot)
        plans = [service.plan_block(block) for block in blocks]
        if any(not plan.cached for plan in plans):
            estimate = self._estimate_plans(service, plans)
            permit = self.authorization
            if (
                service is not self.service
                or not permit.allow_uncached_provider
                or permit.authorized_project != snapshot.project_id
                or permit.authorized_snapshot != snapshot.snapshot_id
                or not service.config.data_policy_attestation
                or estimate.estimated_cost_usd > permit.max_estimated_usd
            ):
                raise NeedsAction(
                    "uncached narration needs explicit project/snapshot provider, "
                    "data and cost authorization"
                )
        context.renew_lease()
        publish_immutable_output(
            intent,
            canonical_json(
                {
                    "schemaVersion": "vera-build-narration-intent/v1",
                    "stageKey": context.stage_key,
                    "snapshotSha256": snapshot.sha256,
                    "requests": [plan.request_hash for plan in plans],
                }
            ),
        )
        assets: list[dict[str, Any]] = []
        maps: list[NarrationTokenTimingMapV2] = []
        for block, plan in zip(blocks, plans, strict=True):
            context.renew_lease()
            no_provider = (
                SpeechProviderError("planned narration cache entry is missing")
                if plan.cached
                else None
            )
            asset = service.process_block(block, _provider_error=no_provider)
            if asset.status != "ready" or asset.request_hash != plan.request_hash:
                raise NeedsAction(
                    f"narration {block['id']} failed; "
                    "placeholder cannot satisfy a real build"
                )
            cached = service.cache.read(
                "assets", f"{asset.block_id}/{asset.asset_id}", "asset.json"
            )
            if cached is None or "timing.json" not in cached.files:
                raise UncertainResult(
                    "provider completed but narration cache lacks timing"
                )
            maps.append(
                narration_v2_dependency_from_asset(
                    asset,
                    cached.files["timing.json"],
                    cast(NarrationBlockV2, block),
                )
            )
            assets.append(
                {
                    "blockId": asset.block_id,
                    "requestHash": plan.request_hash,
                    "assetId": asset.asset_id,
                }
            )
        publish_immutable_output(maps_file, canonical_json(maps))
        publish_immutable_output(
            record,
            canonical_json(
                {
                    "schemaVersion": "vera-build-narration/v1",
                    "stageKey": context.stage_key,
                    "snapshotSha256": snapshot.sha256,
                    "assets": assets,
                }
            ),
        )
