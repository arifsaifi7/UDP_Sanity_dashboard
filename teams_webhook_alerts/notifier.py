"""The one class a dashboard talks to: ``TeamsAlerts``.

    alerts = TeamsAlerts.from_env()
    alerts.process(issues)                      # after every refresh, or
    alerts.process_async(issues)                # same, without slowing the request, or
    alerts.start_watcher(collect_fn)            # let a background thread do it on a timer
"""

from __future__ import annotations

import threading
import time
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Tuple, Union

from . import cards, delivery
from .audit import AuditLog
from .config import DEFAULT_PREFIX, Config
from .tracker import AlertTracker

CollectResult = Union[Sequence[Dict[str, Any]], Tuple[Sequence[Dict[str, Any]], Iterable[str]]]


class TeamsAlerts:
    def __init__(self, config: Optional[Config] = None, poster: Optional[delivery.Poster] = None) -> None:
        self.config = config or Config.from_env()
        self._poster = poster
        self.audit = AuditLog(self.config.state_path / "alert_audit.jsonl")
        self.tracker = AlertTracker(self.config, self.audit)
        self._pass_lock = threading.Lock()
        self._stop = threading.Event()
        self._watcher: Optional[threading.Thread] = None

    @classmethod
    def from_env(cls, prefix: str = DEFAULT_PREFIX, poster: Optional[delivery.Poster] = None, **overrides: Any) -> "TeamsAlerts":
        return cls(Config.from_env(prefix, **overrides), poster=poster)

    # ---- one pass --------------------------------------------------------
    def process(
        self,
        issues: Iterable[Dict[str, Any]],
        failed_systems: Iterable[str] = (),
        now: Optional[float] = None,
    ) -> Dict[str, Any]:
        """Compare ``issues`` with stored state and post at most ONE card. Blocks until done."""
        with self._pass_lock:
            return self._process_locked(issues, failed_systems, now)

    def process_async(self, issues: Iterable[Dict[str, Any]], failed_systems: Iterable[str] = ()) -> threading.Thread:
        """Run ``process`` on a background thread. If a pass is already running this one is skipped."""
        snapshot = list(issues or ())
        failed = list(failed_systems or ())

        def worker() -> None:
            if not self._pass_lock.acquire(blocking=False):
                return
            try:
                self._process_locked(snapshot, failed, None)
            except Exception as exc:  # noqa: BLE001 - alerting must never raise into the dashboard
                self.tracker.record_error(f"unexpected: {exc}")
            finally:
                self._pass_lock.release()

        thread = threading.Thread(target=worker, name="teams-alerts", daemon=True)
        thread.start()
        return thread

    def _process_locked(self, issues: Iterable[Dict[str, Any]], failed_systems: Iterable[str], now: Optional[float]) -> Dict[str, Any]:
        cfg = self.config
        if self._poster is None and not cfg.configured:
            return {"ok": True, "posted": False, "skipped": "webhook not configured"}
        when = time.time() if now is None else float(now)
        result = self.tracker.sync(issues, failed_systems, when)
        summary = {"appeared": len(result.to_notify), "resolved": len(result.resolved),
                   "open": result.open_count, "held": result.held_count}
        if not result.to_notify and not result.resolved:
            self.tracker.commit(result, when, posted=False)
            return {"ok": True, "posted": False, **summary}
        payload = cards.build_alert_card(result.to_notify, result.resolved, cfg)
        try:
            delivery.send(payload, cfg, self._poster)
        except Exception as exc:  # noqa: BLE001
            message = str(exc)[:300]
            self.tracker.record_error(message)
            self.audit.append("notification_sent", channel="teams", result="failed", error=message,
                              issue_count=len(result.to_notify), actor="system")
            return {"ok": False, "posted": False, "error": message, **summary}
        self.tracker.commit(result, when, posted=True)
        self.audit.append("notification_sent", channel="teams", result="success",
                          issue_count=len(result.to_notify), resolved_count=len(result.resolved), actor="system")
        self.audit.trim()
        return {"ok": True, "posted": True, **summary}

    # ---- helpers for a dashboard UI -------------------------------------
    def send_test(self, actor: str = "") -> Dict[str, Any]:
        """Post a harmless green card so you can prove the webhook works."""
        try:
            delivery.send(cards.build_test_card(self.config, actor), self.config, self._poster)
        except Exception as exc:  # noqa: BLE001
            self.audit.append("notification_sent", channel="teams", result="failed", error=str(exc)[:300], actor=actor or "operator", test=True)
            return {"ok": False, "error": str(exc)[:300]}
        self.audit.append("notification_sent", channel="teams", result="success", actor=actor or "operator", test=True)
        return {"ok": True}

    def status(self) -> Dict[str, Any]:
        data = self.tracker.snapshot()
        alerts: Dict[str, Dict[str, Any]] = data.get("alerts", {})
        open_rows = sorted(
            ({"id": k, "title": r.get("title"), "severity": r.get("severity"), "system": r.get("system"),
              "count": r.get("count"), "posted": bool(r.get("posted")), "held": bool(r.get("held")),
              "first_detected": r.get("first_detected")} for k, r in alerts.items()),
            key=lambda r: (str(r["severity"]) != "critical", str(r["system"] or ""), str(r["title"] or "")),
        )
        return {
            "configured": self.config.configured,
            "webhook": delivery.redact_url(self.config.webhook_url),
            "open": open_rows,
            "last_check_epoch": data.get("last_check_epoch"),
            "last_post_epoch": data.get("last_post_epoch"),
            "last_error": data.get("last_error", ""),
            "failed_sources": data.get("failed_sources", []),
            "quiet_window": self.config.quiet_window,
            "quiet_match": list(self.config.quiet_match),
            "notify_severities": list(self.config.notify_severities),
            "clear_passes": self.config.clear_passes,
        }

    def audit_rows(self, limit: int = 100) -> List[Dict[str, Any]]:
        return self.audit.read(limit)

    # ---- optional background watcher ------------------------------------
    def start_watcher(self, collect: Callable[[], CollectResult], interval: Optional[int] = None) -> bool:
        """Call ``collect()`` every ``interval`` seconds and process the result.

        ``collect`` returns a list of issues, or ``(issues, failed_systems)``. Returns
        False when alerts are off, the interval is 0, or a watcher is already running.
        """
        seconds = self.config.watch_seconds if interval is None else int(interval)
        if seconds <= 0 or (self._poster is None and not self.config.configured):
            return False
        if self._watcher is not None and self._watcher.is_alive():
            return False
        self._stop.clear()

        def loop() -> None:
            while not self._stop.is_set():
                try:
                    out = collect()
                    if isinstance(out, tuple) and len(out) == 2:
                        issues, failed = out
                    else:
                        issues, failed = out, ()
                    self.process(issues, failed)
                except Exception as exc:  # noqa: BLE001
                    self.tracker.record_error(f"watcher: {exc}")
                self._stop.wait(seconds)

        self._watcher = threading.Thread(target=loop, name="teams-alerts-watch", daemon=True)
        self._watcher.start()
        return True

    def stop_watcher(self) -> None:
        self._stop.set()
        if self._watcher is not None:
            self._watcher.join(timeout=5)
            self._watcher = None
