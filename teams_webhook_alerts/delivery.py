"""POST a payload to the Teams Workflows webhook.

Rules, all taken from the production watcher this package was extracted from:

* Try the configured proxy first, then a direct connection.
* HTTP 2xx is success. Teams Workflows normally answers ``202 Accepted``.
* A 4xx answer (except 407, proxy auth) will not get better by retrying, so stop.
* 5xx, timeouts and connection errors fall through to the next route.
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from typing import Any, Callable, Dict, Optional
from urllib.parse import urlparse

from .config import Config

Poster = Callable[[Dict[str, Any]], None]


class DeliveryError(RuntimeError):
    pass


def redact_url(url: str) -> str:
    """Show only scheme and host. The path and query carry the secret signature."""
    parsed = urlparse(url or "")
    if not parsed.scheme or not parsed.netloc:
        return ""
    return f"{parsed.scheme}://{parsed.netloc}/\u2026"


def send(payload: Dict[str, Any], config: Config, poster: Optional[Poster] = None) -> None:
    """Deliver ``payload``. ``poster`` replaces the network call (tests, dry runs)."""
    if poster is not None:
        poster(payload)
        return
    url = config.webhook_url.strip()
    if not url:
        raise DeliveryError("Webhook URL is not set. Set TWA_WEBHOOK_URL (or your own prefix) and restart.")
    data = json.dumps(payload).encode("utf-8")
    last = ""
    for proxy in config.proxies():
        request = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"}, method="POST")
        handler = urllib.request.ProxyHandler({"http": proxy, "https": proxy} if proxy else {})
        try:
            with urllib.request.build_opener(handler).open(request, timeout=config.timeout) as response:
                code = getattr(response, "status", 200) or 200
                if code < 300:
                    return
                last = f"Teams webhook returned {code}"
        except urllib.error.HTTPError as exc:
            exc.close()
            last = f"Teams webhook returned {exc.code}"
            if 400 <= exc.code < 500 and exc.code != 407:
                break
        except (urllib.error.URLError, OSError) as exc:
            last = f"Teams webhook unreachable{' via proxy' if proxy else ''}: {getattr(exc, 'reason', exc)}"
    raise DeliveryError(last or "Teams webhook failed")
