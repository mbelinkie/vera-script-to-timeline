#!/usr/bin/env bash
# Qualify the pinned PDF crop renderer on a disposable Linux machine (#1810).
#
#   packages/public-page-capture/runtime/qualify.sh OUTPUT_DIRECTORY
#
# Needs systemd 254+, cgroup v2, bubblewrap, a static busybox, zstd, Chromium
# for Playwright and sudo. Provides what LinuxPdfCropSandbox requires of its
# host: the digest-checked Poppler tree and an exclusive delegated cgroup. The
# tests and the worker run as the calling user, never as root.
set -euo pipefail
out=$(realpath -m "$1"); here=$(cd "$(dirname "$0")" && pwd); package=$(dirname "$here")
mkdir -p "$out"; : > "$out/evidence.jsonl"
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT

digest=$(python3 -I "$here/provision.py" "$work/runtime")

# A second tree with a shell in Poppler's place, for the isolation checks.
probe="$work/probe"; mkdir -p "$probe"/{dev,proc,tmp,usr/bin}
cp "$(command -v busybox)" "$probe/usr/bin/busybox"
for applet in $(busybox --list); do [ "$applet" = busybox ] || ln -s busybox "$probe/usr/bin/$applet"; done
printf '#!/usr/bin/busybox sh\nexec /usr/bin/busybox "$@"\n' > "$probe/usr/bin/pdfinfo"
chmod 755 "$probe/usr/bin/pdfinfo"

# systemd owns the cgroup and hands this user the subtree. The worker sits in
# its own leaf, so the unit's cgroup can pass controllers to the render lane.
unit="vera-pdf-crop-$$"; cgroup="/sys/fs/cgroup/system.slice/$unit.service"
run() {
  sudo systemd-run --quiet --wait --pipe --collect --unit="$unit" --uid="$(id -un)" \
    --property=Delegate=yes --property=DelegateSubgroup=worker --working-directory="$package" \
    --setenv=PATH="$PATH" --setenv=HOME="$HOME" --setenv=CI=true --setenv=VERA_PDF_CROP_QUALIFY=1 \
    --setenv=VERA_PDF_CROP_RUNTIME_ROOT="$work/runtime" --setenv=VERA_PDF_CROP_RUNTIME_DIGEST="$digest" \
    --setenv=VERA_PDF_CROP_PROBE_ROOT="$probe" --setenv=VERA_PDF_CROP_BWRAP="$(command -v bwrap)" \
    --setenv=VERA_PDF_CROP_CGROUP="$cgroup" --setenv=VERA_PDF_CROP_EVIDENCE="$out/evidence.jsonl" \
    bash -c "echo '+cpu +memory +pids' > '$cgroup/cgroup.subtree_control' && exec npx vitest run --no-file-parallelism --reporter=verbose $*"
}
run test/pdf-crop-worker.test.ts test/pdf-crop-qualification.browser.test.ts
# A second worker process must reproduce the same bytes from the same input.
run test/pdf-crop-worker.test.ts -t replays
jq -c 'select(.replay == "synthetic") | {crop, digest}' "$out/evidence.jsonl" | sort | uniq -c | tee "$out/replay.txt"
awk '$1 != 2 { exit 1 } END { if (NR != 2) exit 1 }' "$out/replay.txt"
