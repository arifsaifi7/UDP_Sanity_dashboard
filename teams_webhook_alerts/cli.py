"""Command line: prove the webhook works before wiring it into a dashboard.

    python -m teams_webhook_alerts test                # post a green test card
    python -m teams_webhook_alerts test --dry-run      # print the payload, send nothing
    python -m teams_webhook_alerts status              # open alerts, last error, settings
    python -m teams_webhook_alerts --env-file my.env test
"""

from __future__ import annotations

import argparse
import json
import sys
from typing import List, Optional

from . import cards
from .config import DEFAULT_PREFIX, Config, load_env_file
from .notifier import TeamsAlerts


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="teams_webhook_alerts", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--env-file", help="Load KEY=value / 'export KEY=value' lines first")
    parser.add_argument("--prefix", default=DEFAULT_PREFIX, help=f"Environment prefix (default {DEFAULT_PREFIX})")
    sub = parser.add_subparsers(dest="command", required=True)
    test = sub.add_parser("test", help="Post a test card to the webhook")
    test.add_argument("--dry-run", action="store_true", help="Print the JSON payload instead of sending it")
    sub.add_parser("status", help="Show settings and open alerts")
    args = parser.parse_args(argv)

    if args.env_file:
        loaded = load_env_file(args.env_file)
        print(f"loaded {loaded} variable(s) from {args.env_file}")
    config = Config.from_env(args.prefix)
    alerts = TeamsAlerts(config)

    if args.command == "test":
        if args.dry_run:
            print(json.dumps(cards.build_test_card(config, "cli"), indent=2))
            return 0
        if not config.configured:
            print(f"{args.prefix}WEBHOOK_URL is not set. Nothing was sent.", file=sys.stderr)
            return 2
        result = alerts.send_test("cli")
        print("sent: check the Teams chat" if result["ok"] else f"FAILED: {result['error']}")
        return 0 if result["ok"] else 1

    print(json.dumps(alerts.status(), indent=2, default=str))
    return 0
