"""Private cache tests using generated photos and injected publication failures."""

from __future__ import annotations

import dataclasses
import hashlib
import os
import threading
from concurrent.futures import ThreadPoolExecutor
from fractions import Fraction
from pathlib import Path

import pytest
from PIL import Image
from vera_timeline_agent import script_preview_cache as module
from vera_timeline_agent.media_preparation import MediaPreparationError, MediaTools
from vera_timeline_agent.script_preview_cache import (
    PreviewCacheError,
    ScriptPreviewCache,
)
from vera_timeline_agent.script_preview_media import (
    PreviewClock,
    PreviewSource,
    prepare_preview,
)


def photo(path: Path, color: str) -> PreviewSource:
    Image.new("RGB", (64, 64), color).save(path)
    data = path.read_bytes()
    return PreviewSource(
        path, "sha256:" + hashlib.sha256(data).hexdigest(), len(data), "photo", 64, 64
    )


def setup(tmp_path: Path, limit: int = 10000) -> tuple[Path, ScriptPreviewCache]:
    originals = tmp_path / "originals"
    originals.mkdir()
    return originals, ScriptPreviewCache(
        tmp_path / "cache", protected_roots=(originals,), max_bytes=limit
    )


def test_hit_restart_new_hash_and_corrupt_entry(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    originals, cache = setup(tmp_path)
    source = photo(originals / "a.png", "red")
    first = cache.prepare(source, MediaTools())
    assert first.metadata()["key"] == source.key
    assert cache.lookup(source, MediaTools()) == first
    restarted = ScriptPreviewCache(cache.root, protected_roots=(originals,))
    real_prepare = prepare_preview
    calls: list[str] = []

    def counted(s: PreviewSource, stage: Path, tools: MediaTools) -> tuple[Path, ...]:
        calls.append(s.key)
        return real_prepare(s, stage, tools)

    monkeypatch.setattr(module, "prepare_preview", counted)
    assert restarted.prepare(source, MediaTools()) == first
    assert calls == []
    changed = photo(source.path, "blue")
    assert changed.key != source.key
    with pytest.raises(PreviewCacheError, match="original changed"):
        cache.lookup(source, MediaTools())
    second = restarted.prepare(changed, MediaTools())
    assert calls == [changed.key]
    assert first != second
    assert changed.path.read_bytes() == source.path.read_bytes()
    artifact = second.artifacts[0].path
    data = artifact.read_bytes()
    artifact.write_bytes(data[:-1] + bytes([data[-1] ^ 1]))
    assert restarted.lookup(changed, MediaTools()) is None
    assert restarted.prepare(changed, MediaTools()) == second
    assert artifact.read_bytes() == data


def test_quota_lru_and_oversize_preserve_originals(tmp_path: Path) -> None:
    originals, cache = setup(tmp_path)
    sources = [
        photo(originals / f"{i}.png", c) for i, c in enumerate(("red", "green", "blue"))
    ]
    originals_before = {p: p.read_bytes() for p in originals.iterdir()}
    a, b, c = sources
    cache.prepare(a, MediaTools())
    cache.prepare(b, MediaTools())
    a_dir, b_dir = cache.root / a.key, cache.root / b.key
    # Explicit times ensure the test never relies on filesystem tick precision.
    os.utime(a_dir, ns=(1, 1))
    os.utime(b_dir, ns=(2, 2))
    assert cache.lookup(a, MediaTools()) is not None
    size = sum(p.stat().st_size for p in a_dir.iterdir())
    # Keep exactly two small entries, including manifests.
    limit = size * 2 + 20
    limited = ScriptPreviewCache(
        cache.root, protected_roots=(originals,), max_bytes=limit
    )
    limited.prepare(c, MediaTools())
    assert a_dir.is_dir()
    assert not b_dir.exists()
    assert (cache.root / c.key).is_dir()
    assert sum(p.stat().st_size for p in cache.root.rglob("*") if p.is_file()) <= limit
    assert {p: p.read_bytes() for p in originals.iterdir()} == originals_before
    tiny = ScriptPreviewCache(
        tmp_path / "tiny", protected_roots=(originals,), max_bytes=1
    )
    with pytest.raises(PreviewCacheError, match="exceeds"):
        tiny.prepare(a, MediaTools())
    assert not (tiny.root / a.key).exists()
    assert not list(tiny.root.glob(".stage-*"))
    assert {p: p.read_bytes() for p in originals.iterdir()} == originals_before


def test_atomic_failure_cancel_and_restart_cleanup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    originals, cache = setup(tmp_path)
    source = photo(originals / "a.png", "red")
    before = source.path.read_bytes()
    real_rename = os.rename

    def fail_rename(src: Path, dst: Path) -> None:
        assert src.is_dir()
        assert not dst.exists()
        raise OSError("injected ENOSPC")

    monkeypatch.setattr(os, "rename", fail_rename)
    with pytest.raises(OSError, match="ENOSPC"):
        cache.prepare(source, MediaTools())
    assert not (cache.root / source.key).exists()
    assert not list(cache.root.glob(".stage-*"))
    monkeypatch.setattr(os, "rename", real_rename)
    cancel = threading.Event()
    cancel.set()
    with pytest.raises(MediaPreparationError, match="cancelled"):
        cache.prepare(source, MediaTools(cancel=cancel))
    # Simulate process death before chmod/publication.
    orphan = cache.root / (".stage-" + "0" * 32)
    orphan.mkdir(mode=0o700)
    (orphan / "photo.webp").write_bytes(b"partial")
    assert cache.lookup(source, MediaTools()) is None
    assert cache.prepare(source, MediaTools()).artifacts
    assert not orphan.exists()
    assert source.path.read_bytes() == before


def test_concurrent_prepare_encodes_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    originals, cache = setup(tmp_path)
    source = photo(originals / "a.png", "red")
    real = prepare_preview
    calls = []

    def counted(s: PreviewSource, stage: Path, tools: MediaTools) -> tuple[Path, ...]:
        calls.append(s.key)
        return real(s, stage, tools)

    monkeypatch.setattr(module, "prepare_preview", counted)
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(cache.prepare, source, MediaTools()) for _ in range(2)]
        first, second = [f.result(timeout=10) for f in futures]
    assert first == second
    assert calls == [source.key]


def test_refuses_overlap_non_owned_and_links(tmp_path: Path) -> None:
    originals, cache = setup(tmp_path)
    source = photo(originals / "a.png", "red")
    with pytest.raises(PreviewCacheError, match="separate"):
        ScriptPreviewCache(originals / "cache", protected_roots=(originals,))
    foreign = tmp_path / "foreign"
    foreign.mkdir(mode=0o700)
    (foreign / "precious").write_bytes(b"keep")
    with pytest.raises(PreviewCacheError, match="dedicated"):
        ScriptPreviewCache(foreign, protected_roots=(originals,))
    assert (foreign / "precious").read_bytes() == b"keep"
    outside = photo(tmp_path / "unapproved.png", "blue")
    with pytest.raises(PreviewCacheError, match="outside"):
        cache.prepare(outside, MediaTools())
    link = cache.root / source.key
    link.symlink_to(originals, target_is_directory=True)
    with pytest.raises(PreviewCacheError, match="Unsafe"):
        cache.prepare(source, MediaTools())
    assert source.path.is_file()
    with pytest.raises(PreviewCacheError, match="outside"):
        cache.prepare(dataclasses.replace(source, path=outside.path), MediaTools())


def test_active_reader_is_not_evicted(tmp_path: Path) -> None:
    originals, cache = setup(tmp_path)
    a = photo(originals / "a.png", "red")
    b = photo(originals / "b.png", "blue")
    entry = cache.prepare(a, MediaTools())
    size = sum(p.stat().st_size for p in (cache.root / a.key).iterdir())
    limited = ScriptPreviewCache(
        cache.root, protected_roots=(originals,), max_bytes=size + 20
    )
    with limited.pin(a, MediaTools()) as leased:
        assert leased == entry
        with pytest.raises(PreviewCacheError, match="active readers"):
            limited.prepare(b, MediaTools())
        assert entry.artifacts[0].path.exists()
        assert not (cache.root / b.key).exists()
    assert limited.prepare(b, MediaTools()).artifacts
    assert not (cache.root / a.key).exists()


def test_cached_reader_does_not_wait_for_background_encode(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    originals, cache = setup(tmp_path)
    a = photo(originals / "a.png", "red")
    b = photo(originals / "b.png", "blue")
    entry = cache.prepare(a, MediaTools())
    started, release = threading.Event(), threading.Event()

    def hold(s: PreviewSource, stage: Path, tools: MediaTools) -> tuple[Path, ...]:
        started.set()
        assert release.wait(10)
        return prepare_preview(s, stage, tools)

    monkeypatch.setattr(module, "prepare_preview", hold)
    with ThreadPoolExecutor(max_workers=2) as pool:
        encoding = pool.submit(cache.prepare, b, MediaTools())
        try:
            assert started.wait(5)
            assert pool.submit(cache.lookup, a, MediaTools()).result(timeout=3) == entry
        finally:
            release.set()
        assert encoding.result(timeout=10).artifacts


def test_staged_bytes_reserve_budget_before_publication(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    originals, cache = setup(tmp_path)
    a = photo(originals / "a.png", "red")
    b = photo(originals / "b.png", "blue")
    before = {p: p.read_bytes() for p in originals.iterdir()}
    entry = cache.prepare(a, MediaTools())
    sample = cache.prepare(b, MediaTools())
    size_a = cache._entry_size(cache.root / a.key)
    size_b = sample.artifacts[0].size_bytes
    cache._remove(cache.root / b.key)
    limited = ScriptPreviewCache(
        cache.root, protected_roots=(originals,), max_bytes=size_a + size_b - 1
    )
    reached = []

    def check_before_return(
        source: PreviewSource, stage: Path, tools: MediaTools
    ) -> tuple[Path, ...]:
        paths = prepare_preview(source, stage, tools)
        # This is before the cache has written a manifest or attempted publication.
        assert not (cache.root / b.key).exists()
        assert not (cache.root / a.key).exists()
        assert (
            sum(p.stat().st_size for p in cache.root.rglob("*") if p.is_file())
            <= limited.max_bytes
        )
        reached.append(True)
        return paths

    monkeypatch.setattr(module, "prepare_preview", check_before_return)
    with limited.pin(a, MediaTools()) as lease:
        assert lease == entry
        with pytest.raises(PreviewCacheError, match="active readers"):
            limited.prepare(b, MediaTools())
        assert entry.artifacts[0].path.exists()
        assert not list(cache.root.glob(".stage-*"))
        assert not reached
    assert limited.prepare(b, MediaTools()).artifacts
    assert reached == [True]
    assert not list(cache.root.glob(".stage-*"))
    assert {p: p.read_bytes() for p in originals.iterdir()} == before


@pytest.mark.slow
def test_staged_clip_pair_counts_both_outputs(tmp_path: Path) -> None:
    originals, cache = setup(tmp_path, limit=500_000)
    path = originals / "clip.mov"
    MediaTools().run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=64x64:rate=24",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000",
            "-t",
            "1",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-bf",
            "0",
            "-c:a",
            "pcm_s16le",
            str(path),
        ]
    )
    original = path.read_bytes()
    source = PreviewSource(
        path,
        "sha256:" + hashlib.sha256(original).hexdigest(),
        len(original),
        "clip",
        64,
        64,
        PreviewClock(24, Fraction(24), Fraction(0), Fraction(0), 0, 1),
    )
    recipe = cache.prepare(source, MediaTools())
    assert {a.path.name for a in recipe.artifacts} == {"video.mp4", "sound.wav"}
    output_bytes = sum(a.size_bytes for a in recipe.artifacts)
    # Each separate output fits, but the staged pair must not.
    assert max(a.size_bytes for a in recipe.artifacts) < output_bytes - 1
    limited = ScriptPreviewCache(
        tmp_path / "limited", protected_roots=(originals,), max_bytes=output_bytes - 1
    )
    tools = MediaTools()
    with pytest.raises(PreviewCacheError, match="exceeds"):
        limited.prepare(source, tools)
    assert any(command[-1].endswith("sound.wav") for command in tools.commands)
    assert not (limited.root / source.key).exists()
    assert not list(limited.root.glob(".stage-*"))
    assert path.read_bytes() == original
