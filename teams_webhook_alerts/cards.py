"""Build the Teams payload: one Adaptive Card inside a ``message`` envelope.

This is the shape the Teams Workflows trigger "Send webhook alerts to a chat"
(and "Post to a chat when a webhook request is received") accepts.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List

from .config import Config

_CARD_SCHEMA = "http://adaptivecards.io/schemas/adaptive-card.json"


def _clock(epoch: float) -> str:
    return datetime.fromtimestamp(epoch).strftime("%Y-%m-%d %H:%M:%S") if epoch and epoch > 0 else ""


def _facts(item: Dict[str, Any], resolved: bool) -> List[Dict[str, str]]:
    facts: List[Dict[str, str]] = []
    if item.get("system"):
        facts.append({"title": "System", "value": str(item["system"])})
    if item.get("first_detected"):
        facts.append({"title": "First detected", "value": str(item["first_detected"])})
    if resolved:
        facts.append({"title": "Resolved at", "value": _clock(datetime.now().timestamp())})
        return facts
    facts.append({"title": "Impact", "value": f"{int(item.get('count') or 0):,}"})
    if item.get("trend"):
        facts.append({"title": "Trend", "value": str(item["trend"])})
    if item.get("reason"):
        facts.append({"title": "Detail", "value": str(item["reason"])[:300]})
    if item.get("action"):
        facts.append({"title": "Recommended action", "value": str(item["action"])[:300]})
    why = str(item.get("why") or "")
    if why and why != "new":
        facts.append({"title": "Why again", "value": why})
    return facts


def item_block(item: Dict[str, Any], resolved: bool = False) -> Dict[str, Any]:
    severity = str(item.get("severity") or "warning")
    head = "RESOLVED" if resolved else severity.upper()
    color = "Good" if resolved else ("Attention" if severity == "critical" else "Warning")
    return {
        "type": "Container",
        "separator": True,
        "spacing": "Medium",
        "items": [
            {"type": "TextBlock", "text": f"{head} \u00b7 {item.get('title') or item.get('id') or 'Alert'}",
             "weight": "Bolder", "wrap": True, "color": color},
            {"type": "FactSet", "facts": _facts(item, resolved)},
        ],
    }


def build_card(title: str, color: str, blocks: List[Dict[str, Any]], config: Config, note: str = "") -> Dict[str, Any]:
    body: List[Dict[str, Any]] = [
        {"type": "TextBlock", "text": title, "weight": "Bolder", "size": "Medium", "wrap": True, "color": color}
    ]
    footer = note or config.footer
    if footer:
        body.append({"type": "TextBlock", "text": footer, "wrap": True, "isSubtle": True, "spacing": "None"})
    shown = blocks[: max(1, config.max_items_per_card)]
    body.extend(shown)
    if len(blocks) > len(shown):
        body.append({"type": "TextBlock", "text": f"and {len(blocks) - len(shown)} more on the dashboard",
                     "wrap": True, "isSubtle": True})
    content: Dict[str, Any] = {
        "$schema": _CARD_SCHEMA,
        "type": "AdaptiveCard",
        "version": "1.4",
        "msteams": {"width": "Full"},
        "body": body,
    }
    link = (config.dashboard_url or "").strip()
    if link.lower().startswith(("http://", "https://")):
        content["actions"] = [{"type": "Action.OpenUrl", "title": "Open dashboard", "url": link}]
    return {
        "type": "message",
        "attachments": [{
            "contentType": "application/vnd.microsoft.card.adaptive",
            "contentUrl": None,
            "content": content,
        }],
    }


def build_alert_card(to_notify: List[Dict[str, Any]], resolved: List[Dict[str, Any]], config: Config) -> Dict[str, Any]:
    """One card for everything that changed in a pass: new/worse alerts plus resolved ones."""
    blocks = [item_block(i) for i in to_notify] + [item_block(i, resolved=True) for i in resolved]
    name = config.app_name
    if to_notify:
        crit = any(str(i.get("severity")) == "critical" for i in to_notify)
        color = "Attention" if crit else "Warning"
        title = f"{name} alert \u00b7 {len(to_notify)} open" + (f" \u00b7 {len(resolved)} resolved" if resolved else "")
    else:
        color, title = "Good", f"{name} resolved \u00b7 {len(resolved)}"
    return build_card(title, color, blocks, config)


def build_test_card(config: Config, actor: str = "") -> Dict[str, Any]:
    stamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    block = {
        "type": "Container",
        "items": [
            {"type": "TextBlock", "text": "Test alert. Nothing is wrong.", "weight": "Bolder", "wrap": True, "color": "Good"},
            {"type": "FactSet", "facts": [
                {"title": "Sent at", "value": stamp},
                {"title": "Sent by", "value": actor or "system"},
            ]},
        ],
    }
    return build_card(f"{config.app_name} \u00b7 webhook test", "Good", [block], config)
