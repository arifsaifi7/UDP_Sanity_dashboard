"""Settings for teams_webhook_alerts.

Everything is read from environment variables (default prefix ``TWA_``) so the
webhook URL never lives in source control. Use ``Config.from_env(prefix="MYDASH_ALERT_")``
if your dashboard already has its own naming convention.
"""

from __future__ import annotations

import dataclasses
import os
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, List, Mapping, Optional, Tuple

DEFAULT_PREFIX = "TWA_"


def _csv(value: Optional[str]) -> Tuple[str, ...]:
    return tuple(part.strip() for part in (value or "").split(",") if part.strip())


def _bool(value: Optional[str], default: bool) -> bool:
    if value is None or not str(value).strip():
        return default
    return str(value).strip().lower() in ("1", "true", "yes", "on")


def _int(value: Optional[str], default: int, low: int) -> int:
    try:
        return max(low, int(str(value).strip()))
    except (TypeError, ValueError):
        return default


def load_env_file(path: str, environ: Optional[Any] = None, override: bool = False) -> int:
    """Load ``KEY=value`` or ``export KEY=value`` lines into the environment.

    Returns how many variables were set. Lines starting with ``#`` are skipped and
    surrounding single or double quotes are removed. Existing variables win unless
    ``override`` is true.
    """
    target = os.environ if environ is None else environ
    count = 0
    try:
        text = Path(path).read_text(encoding="utf-8")
    except OSError:
        return 0
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        if "=" not in line:
            continue
        key, value = line.split("=", 1)
        key, value = key.strip(), value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        if not key or (key in target and not override):
            continue
        target[key] = value
        count += 1
    return count


@dataclass(frozen=True)
class Config:
    """All behaviour switches. Build with ``Config.from_env()`` or pass values directly."""

    webhook_url: str = ""            # Teams Workflows "HTTP POST URL". Blank = alerts are off.
    proxy: str = ""                  # Optional outbound proxy. Direct is always tried after it.
    timeout: int = 25                # Seconds per delivery attempt.
    state_dir: str = ""              # Where alerts.json and alert_audit.jsonl live.
    app_name: str = "Dashboard"      # Shown in the card title, e.g. "Billing Dashboard".
    dashboard_url: str = ""          # Adds an "Open dashboard" button when set (http/https).
    footer: str = ""                 # Small grey line under the card title.
    notify_severities: Tuple[str, ...] = ("critical",)   # Which severities post a card.
    renotify_on_worse: bool = True   # Post again if severity rises or the count doubles.
    send_resolved: bool = True       # Post a green "RESOLVED" block when an alert clears.
    clear_passes: int = 3            # Clean passes in a row before an alert counts as resolved.
    max_items_per_card: int = 15     # Extra items collapse into "and N more".
    ignore: Tuple[str, ...] = ()     # Alerts whose id or title contains any token are dropped.
    quiet_window: str = ""           # Server-local "HH:MM-HH:MM", overnight allowed. Blank = off.
    quiet_match: Tuple[str, ...] = ()  # Only alerts matching these tokens are held in the window.
    watch_seconds: int = 300         # Interval for the optional background watcher. 0 = off.

    @property
    def state_path(self) -> Path:
        """Folder for state files. Falls back to the temp dir when the folder is not writable."""
        raw = (self.state_dir or "").strip()
        path = Path(raw) if raw else Path.cwd() / "alert_state"
        try:
            path.mkdir(parents=True, exist_ok=True)
        except OSError:
            path = Path(tempfile.gettempdir()) / "teams_webhook_alerts_state"
            path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def configured(self) -> bool:
        return bool(self.webhook_url.strip())

    def proxies(self) -> List[str]:
        """Proxy first, then direct. An empty string means a direct connection."""
        proxy = (self.proxy or "").strip()
        return [proxy, ""] if proxy else [""]

    def with_changes(self, **changes: Any) -> "Config":
        return dataclasses.replace(self, **changes)

    @classmethod
    def from_env(
        cls,
        prefix: str = DEFAULT_PREFIX,
        environ: Optional[Mapping[str, str]] = None,
        **overrides: Any,
    ) -> "Config":
        env = os.environ if environ is None else environ

        def get(name: str, default: str = "") -> str:
            value = env.get(prefix + name)
            return (default if value is None else value).strip()

        proxy = get("PROXY") or env.get("HTTPS_PROXY", "") or env.get("https_proxy", "")
        base = cls(
            webhook_url=get("WEBHOOK_URL"),
            proxy=proxy.strip(),
            timeout=_int(get("TIMEOUT"), 25, 1),
            state_dir=get("STATE_DIR"),
            app_name=get("APP_NAME", "Dashboard") or "Dashboard",
            dashboard_url=get("DASHBOARD_URL"),
            footer=get("FOOTER"),
            notify_severities=tuple(s.lower() for s in _csv(get("NOTIFY_SEVERITIES"))) or ("critical",),
            renotify_on_worse=_bool(get("RENOTIFY_ON_WORSE"), True),
            send_resolved=_bool(get("SEND_RESOLVED"), True),
            clear_passes=_int(get("CLEAR_PASSES"), 3, 1),
            max_items_per_card=_int(get("MAX_ITEMS_PER_CARD"), 15, 1),
            ignore=_csv(get("IGNORE")),
            quiet_window=get("QUIET_WINDOW"),
            quiet_match=_csv(get("QUIET_MATCH")),
            watch_seconds=_int(get("WATCH_SECONDS"), 300, 0),
        )
        return dataclasses.replace(base, **overrides) if overrides else base
