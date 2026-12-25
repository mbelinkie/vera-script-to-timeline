"""Row order facts that both a script review and a timeline update use.

This sits below both sides and imports nothing of theirs, so the update's
baseline can use the rules without loading the whole review (#593).
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence

RESOLVE_FIRST = "Resolve changed this row too. Review Resolve changes first."


def _stable_order(before: Sequence[str], after: Sequence[str]) -> set[str]:
    """T4: the rows that moved, as the fewest rows that explain the new order.

    Every unmoved subset must increase in old index. Conversely keep any
    increasing subsequence and insert the other rows around it in target
    order. Thus n minus the longest subsequence length is both necessary
    and sufficient. Each optimum ending at i extends one earlier optimum
    or starts at i. Ignore insertions and deletions even in tie-breaking.
    On a tie, the rows that went later are the ones that moved (an editor picks
    a passage up and drops it further on).
    """
    shared = set(before).intersection(after)
    common = [r for r in after if r in shared]
    old_index = {r: i for i, r in enumerate(r for r in before if r in shared)}
    new_index = {r: i for i, r in enumerate(common)}
    # best[i] = (length, earlier-or-same rows kept, previous index)
    best: list[tuple[int, int, int]] = []
    for i, row in enumerate(common):
        keep = 1 if new_index[row] <= old_index[row] else 0
        choice = (1, keep, -1)
        for j in range(i):
            if old_index[common[j]] < old_index[row]:
                length, kept, _ = best[j]
                candidate = (length + 1, kept + keep, j)
                if candidate[:2] > choice[:2]:
                    choice = candidate
        best.append(choice)
    if not best:
        return set()
    end = max(range(len(best)), key=lambda i: best[i][:2])
    stay: set[str] = set()
    while end != -1:
        stay.add(common[end])
        end = best[end][2]
    return {r for r in common if r not in stay}


def _runs(rows: Iterable[str], order: Sequence[str]) -> list[list[str]]:
    """Group rows into runs that sit next to each other in ``order``."""
    wanted = set(rows)
    runs: list[list[str]] = []
    for row in order:
        if row in wanted:
            if runs and order.index(runs[-1][-1]) == order.index(row) - 1:
                runs[-1].append(row)
            else:
                runs.append([row])
    return runs
