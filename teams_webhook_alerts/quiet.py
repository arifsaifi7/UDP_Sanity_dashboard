"""Quiet window: hold matching alerts during a server-local time range."""

from __future__ import annotations

import time
from typing import Iterable, Optional


def _minutes(clock: str) -> Optional[int]:
    parts = clock.strip().split(":")
    if len(parts) != 2:
        return None
    try:
        hour, minute = int(parts[0]), int(parts[1])
    except ValueError:
        return None
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        return None
    return hour * 60 + minute


def in_quiet_window(spec: str, when: float) -> bool:
    """True when ``when`` falls in ``spec`` ("HH:MM-HH:MM", server-local; overnight allowed).

    A blank or malformed spec, or start == end, means "no quiet window".
    """
    spec = (spec or "").replace("\u2013", "-").replace("\u2014", "-")
    if "-" not in spec:
        return False
    start_s, end_s = spec.split("-", 1)
    start, end = _minutes(start_s), _minutes(end_s)
    if start is None or end is None or start == end:
        return False
    local = time.localtime(when)
    now = local.tm_hour * 60 + local.tm_min
    if start < end:
        return start <= now < end
    return now >= start or now < end


def matches_any(tokens: Iterable[str], *texts: str) -> bool:
    """Case-insensitive "contains" test of any token against the joined texts."""
    blob = " ".join(texts).lower()
    return any(token.lower() in blob for token in tokens if token)
