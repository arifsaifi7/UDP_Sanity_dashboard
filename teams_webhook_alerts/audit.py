"""Append-only JSONL audit trail: raised, resolved, notification_sent."""

from __future__ import annotations

import json
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List


class AuditLog:
    def __init__(self, path: Path) -> None:
        self.path = Path(path)
        self._lock = threading.Lock()

    def append(self, action: str, **fields: Any) -> None:
        row: Dict[str, Any] = {
            "ts": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "epoch": time.time(),
            "action": action,
        }
        row.update(fields)
        with self._lock:
            try:
                with self.path.open("a", encoding="utf-8") as fh:
                    fh.write(json.dumps(row, ensure_ascii=False, default=str) + "\n")
            except OSError:
                pass  # An audit write must never break alerting.

    def read(self, limit: int = 100) -> List[Dict[str, Any]]:
        rows: List[Dict[str, Any]] = []
        if not self.path.is_file():
            return rows
        try:
            with self.path.open("r", encoding="utf-8") as fh:
                for line in fh:
                    try:
                        value = json.loads(line)
                    except ValueError:
                        continue
                    if isinstance(value, dict):
                        rows.append(value)
        except OSError:
            return []
        return rows[-max(1, limit):]

    def trim(self, max_bytes: int = 4_000_000, keep: int = 4000) -> None:
        """Keep the file small: when it passes ``max_bytes`` keep only the newest ``keep`` rows."""
        try:
            if not self.path.is_file() or self.path.stat().st_size <= max_bytes:
                return
            rows = self.read(limit=keep)
            tmp = self.path.with_suffix(".tmp")
            with self._lock:
                tmp.write_text("".join(json.dumps(r, ensure_ascii=False, default=str) + "\n" for r in rows), encoding="utf-8")
                tmp.replace(self.path)
        except OSError:
            pass
