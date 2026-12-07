"""teams_webhook_alerts: post dashboard alerts to a Microsoft Teams chat or channel.

Standard library only. Python 3.8 or newer.

    from teams_webhook_alerts import TeamsAlerts, make_issue_id

    alerts = TeamsAlerts.from_env()          # reads TWA_WEBHOOK_URL and friends
    alerts.process([
        {"id": make_issue_id("orders", "stuck"), "severity": "critical",
         "title": "Orders stuck in PENDING", "count": 42, "system": "Billing",
         "reason": "42 orders older than 30 min", "action": "Run the heal job"},
    ])

See README.md for the full guide.
"""

from .cards import build_alert_card, build_card, build_test_card, item_block
from .config import DEFAULT_PREFIX, Config, load_env_file
from .delivery import DeliveryError, redact_url, send
from .issues import make_issue_id, normalize_issue
from .notifier import TeamsAlerts
from .tracker import AlertTracker, SyncResult

__version__ = "1.0.0"

__all__ = [
    "AlertTracker", "Config", "DEFAULT_PREFIX", "DeliveryError", "SyncResult", "TeamsAlerts",
    "build_alert_card", "build_card", "build_test_card", "item_block",
    "load_env_file", "make_issue_id", "normalize_issue", "redact_url", "send",
]
