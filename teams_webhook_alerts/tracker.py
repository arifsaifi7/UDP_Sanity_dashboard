"""Alert lifecycle: which problems are new, worse, or cleared.

State is one JSON file (``alerts.json``) written atomically, so a restart never
re-sends an alert that was already posted.

Lifecycle of one issue id:

    absent --(critical/warning seen)--> open, not posted
    open, not posted --(severity is in notify_severities)--> posted      => "new" card
    posted --(severity rises, or count doubles)--> posted again          => "worse" card
    open --(missing for clear_passes passes in a row)--> resolved        => "resolved" block

``sync()`` only *decides*. Nothing is marked posted until ``commit()`` runs, which
the notifier does after Teams accepted the card. If delivery fails, the same
alerts are offered again on the next pass.
"""

from __future__ import annotations

import json
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Dict, Iterable, List, Optional

from .audit import AuditLog
from .config import Config
from .issues import normalize_issue
from .quiet import in_quiet_window, matches_any

_RANK = {"warning": 1, "critical": 2}
_PRUNE_AFTER = 7 * 86400


@dataclass
class SyncResult:
    to_notify: List[Dict[str, Any]] = field(default_factory=list)   # new or worse, with a "why"
    resolved: List[Dict[str, Any]] = field(default_factory=list)    # posted before, now cleared
    pending_pop: List[str] = field(default_factory=list)            # ids to delete on commit
    open_count: int = 0
    held_count: int = 0


def _clock(epoch: float) -> str:
    if not epoch or epoch <= 0:
        return ""
    return datetime.fromtimestamp(epoch).strftime("%Y-%m-%d %H:%M:%S")


class AlertTracker:
    def __init__(self, config: Config, audit: Optional[AuditLog] = None) -> None:
        self.config = config
        self.state_file = config.state_path / "alerts.json"
        self.audit = audit or AuditLog(config.state_path / "alert_audit.jsonl")
        self._lock = threading.RLock()

    # ---- storage ---------------------------------------------------------
    def _load(self) -> Dict[str, Any]:
        try:
            data = json.loads(self.state_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {"alerts": {}}
        if not isinstance(data, dict):
            return {"alerts": {}}
        if not isinstance(data.get("alerts"), dict):
            data["alerts"] = {}
        return data

    def _save(self, data: Dict[str, Any]) -> None:
        tmp = self.state_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
        tmp.replace(self.state_file)

    # ---- rules -----------------------------------------------------------
    def _ignored(self, issue_id: str, title: str) -> bool:
        return matches_any(self.config.ignore, issue_id, title)

    def _held(self, when: float, issue_id: str, title: str) -> bool:
        cfg = self.config
        return bool(cfg.quiet_match) and in_quiet_window(cfg.quiet_window, when) and matches_any(cfg.quiet_match, issue_id, title)

    @staticmethod
    def _worse(row: Dict[str, Any], issue: Dict[str, Any]) -> str:
        """Why an alert that was already posted goes out again ('' = it does not)."""
        if not row.get("posted"):
            return ""
        before = _RANK.get(str(row.get("posted_severity") or row.get("severity") or ""), 0)
        if _RANK.get(issue["severity"], 0) > before:
            return "Severity went up to " + issue["severity"].upper()
        was = int(row.get("posted_count") or 0)
        if was > 0 and issue["count"] >= was * 2:
            return f"Impact doubled since the last post ({was:,} to {issue['count']:,})"
        return ""

    @staticmethod
    def _remember(row: Dict[str, Any], issue: Dict[str, Any], when: float, prev_count: Optional[int]) -> None:
        trend = ""
        if prev_count is not None:
            delta = issue["count"] - prev_count
            trend = f"Increasing by {delta:,}" if delta > 0 else (f"Decreasing by {abs(delta):,}" if delta < 0 else "Unchanged")
        row.update({
            "id": issue["id"], "title": issue["title"], "severity": issue["severity"],
            "count": issue["count"], "reason": issue["reason"], "action": issue["action"],
            "system": issue["system"], "trend": trend, "last_epoch": when, "clear_passes": 0,
        })
        if not row.get("first_epoch"):
            row["first_epoch"] = when
            row["first_detected"] = _clock(when)

    @staticmethod
    def _muted(row: Dict[str, Any], when: float) -> bool:
        return float(row.get("muted_until") or 0) > when

    # ---- the pass --------------------------------------------------------
    def sync(
        self,
        issues: Iterable[Dict[str, Any]],
        failed_systems: Iterable[str] = (),
        now: Optional[float] = None,
    ) -> SyncResult:
        """Compare this refresh with stored state and return what should be posted.

        ``failed_systems`` lists systems that did not answer this time. Their open
        alerts stay open instead of counting a clean pass.
        """
        cfg = self.config
        when = time.time() if now is None else float(now)
        failed = {str(s).strip().lower() for s in (failed_systems or ()) if str(s).strip()}
        current: Dict[str, Dict[str, Any]] = {}
        for raw in issues or ():
            issue = normalize_issue(raw)
            if issue is not None:
                current[issue["id"]] = issue

        result = SyncResult()
        with self._lock:
            data = self._load()
            alerts: Dict[str, Dict[str, Any]] = data["alerts"]

            for iid, issue in current.items():
                if self._ignored(iid, issue["title"]):
                    alerts.pop(iid, None)
                    continue
                existing = alerts.get(iid)
                is_new = existing is None
                row = existing if existing is not None else {}
                prev_count = None if is_new else int(row.get("count") or 0)
                fresh = not row.get("posted")
                worse = self._worse(row, issue)
                self._remember(row, issue, when, prev_count)
                alerts[iid] = row
                if is_new:
                    self.audit.append("raised", issue_id=iid, title=issue["title"], severity=issue["severity"],
                                      system=issue["system"], count=issue["count"], actor="system")
                if self._held(when, iid, issue["title"]):
                    row["held"] = True
                    result.held_count += 1
                    continue
                row["held"] = False
                if self._muted(row, when) or issue["severity"] not in cfg.notify_severities:
                    continue
                if fresh:
                    why = "new"
                elif worse and cfg.renotify_on_worse and not row.get("acknowledged_by"):
                    why = worse
                else:
                    continue
                item = dict(row)
                item["why"] = why
                result.to_notify.append(item)

            for iid, row in list(alerts.items()):
                if iid in current:
                    continue
                title = str(row.get("title") or "")
                if self._ignored(iid, title):
                    alerts.pop(iid, None)
                    continue
                if self._held(when, iid, title):
                    continue
                if str(row.get("system") or "").strip().lower() in failed:
                    continue  # source did not answer: keep the alert open
                row["clear_passes"] = int(row.get("clear_passes") or 0) + 1
                if row["clear_passes"] >= cfg.clear_passes:
                    if row.get("posted") and cfg.send_resolved:
                        result.resolved.append(dict(row))
                    result.pending_pop.append(iid)

            # Forget rows that were already closed long ago and never posted.
            for iid, row in list(alerts.items()):
                if iid not in current and iid not in result.pending_pop and when - float(row.get("last_epoch") or when) > _PRUNE_AFTER:
                    alerts.pop(iid, None)

            data["last_check_epoch"] = when
            data["failed_sources"] = sorted(failed)
            self._save(data)
            result.open_count = len([i for i in alerts if i not in result.pending_pop])
        return result

    def commit(self, result: SyncResult, now: Optional[float] = None, posted: bool = True) -> None:
        """Record that the card went out (``posted``) and delete cleared rows."""
        when = time.time() if now is None else float(now)
        with self._lock:
            data = self._load()
            alerts = data["alerts"]
            for iid in result.pending_pop:
                row = alerts.pop(iid, None)
                if row and row.get("posted"):
                    self.audit.append("resolved", issue_id=iid, title=row.get("title"), severity=row.get("severity"),
                                      system=row.get("system"), actor="system")
            if posted:
                for item in result.to_notify:
                    row = alerts.get(item["id"])
                    if row is not None:
                        row["posted"] = True
                        row["posted_count"] = item.get("count") or 0
                        row["posted_severity"] = item.get("severity") or ""
                if result.to_notify or result.resolved:
                    data["last_post_epoch"] = when
                data["last_error"] = ""
            self._save(data)

    def record_error(self, message: str) -> None:
        with self._lock:
            data = self._load()
            data["last_error"] = str(message)[:300]
            self._save(data)

    # ---- operator actions ------------------------------------------------
    def mute(self, issue_id: str, minutes: int, actor: str = "") -> bool:
        """Do not post for this issue for ``minutes`` minutes."""
        with self._lock:
            data = self._load()
            row = data["alerts"].get(issue_id)
            if row is None:
                return False
            row["muted_until"] = time.time() + max(1, int(minutes)) * 60
            self._save(data)
        self.audit.append("muted", issue_id=issue_id, minutes=minutes, actor=actor or "operator")
        return True

    def acknowledge(self, issue_id: str, actor: str = "") -> bool:
        """Mark as acknowledged: no more "worse" re-posts. A resolved block still goes out."""
        with self._lock:
            data = self._load()
            row = data["alerts"].get(issue_id)
            if row is None:
                return False
            row["acknowledged_by"] = actor or "operator"
            self._save(data)
        self.audit.append("acknowledged", issue_id=issue_id, actor=actor or "operator")
        return True

    def snapshot(self) -> Dict[str, Any]:
        with self._lock:
            return self._load()
