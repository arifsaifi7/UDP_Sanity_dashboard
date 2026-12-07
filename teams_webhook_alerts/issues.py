"""The one input shape this package needs: a list of issue dicts.

Your dashboard decides what is wrong. This package decides what to post.

An issue is a dict with these keys (only ``id`` and ``severity`` are required, and
``id`` can be built with :func:`make_issue_id`):

    id        stable text that identifies the same problem on every refresh
    severity  "critical" or "warning" (anything else is ignored: healthy, no_data ...)
    title     short line shown in the card, e.g. "Orders stuck in PENDING"
    count     how many records are affected (used for trend and "impact doubled")
    reason    one sentence on what was found
    action    recommended next step for the on-call
    system    which system or line of business it belongs to (also used by
              ``failed_systems`` so an unreachable source keeps its alerts open)
"""

from __future__ import annotations

import hashlib
from typing import Any, Dict, Optional

SEVERITIES = ("critical", "warning")


def make_issue_id(*parts: Any) -> str:
    """Stable 16-char id from any parts, e.g. ``make_issue_id("btfly", "orders", "pending")``."""
    raw = "|".join(str(p) for p in parts).lower().encode("utf-8", "replace")
    return hashlib.sha1(raw).hexdigest()[:16]


def _text(value: Any, limit: int) -> str:
    return ("" if value is None else str(value)).strip()[:limit]


def _count(value: Any) -> int:
    try:
        return max(0, int(float(value or 0)))
    except (TypeError, ValueError):
        return 0


def normalize_issue(raw: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Return a clean issue dict, or ``None`` when it is not a critical or warning problem."""
    if not isinstance(raw, dict):
        return None
    severity = _text(raw.get("severity"), 20).lower()
    if severity not in SEVERITIES:
        return None
    title = _text(raw.get("title") or raw.get("name") or raw.get("query"), 220)
    system = _text(raw.get("system") or raw.get("application") or raw.get("label"), 100)
    issue_id = _text(raw.get("id"), 120) or make_issue_id(system, title)
    if not issue_id:
        return None
    return {
        "id": issue_id,
        "title": title or issue_id,
        "severity": severity,
        "count": _count(raw.get("count")),
        "reason": _text(raw.get("reason"), 400),
        "action": _text(raw.get("action") or raw.get("recommended_action"), 500),
        "system": system,
    }
