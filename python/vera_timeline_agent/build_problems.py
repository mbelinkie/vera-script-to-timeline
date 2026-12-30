"""Public codes for the local build outcomes that have positive evidence."""

from enum import StrEnum


class BuildProblemCode(StrEnum):
    PACKAGE_CHANGED = "package_changed"
    PACKAGE_MISMATCH = "package_mismatch"
    UNSUPPORTED_RESOLVE = "unsupported_resolve"
    FINISHED_WITH_DIFFERENCES = "finished_with_differences"
    STOPPED_BEFORE_RESOLVE = "stopped_before_resolve"
    STOPPED_PARTWAY = "stopped_partway"
    BUILD_INTERRUPTED = "build_interrupted"
    REQUEST_ALREADY_USED = "request_already_used"
