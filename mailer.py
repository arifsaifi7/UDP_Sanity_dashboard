"""
Email builder and sender for alert workflows.

Supports multiple email styles (HTML table, summary banner, CSV-only)
and plugs into the corporate t_mailO.py helper used by every DNC_BOT
sanity script. Falls back to direct SMTP when t_mailO.py isn't available
(e.g. local dev on Windows).
"""
import csv
import html as html_lib
import io
import logging
import os
import smtplib
import socket
import subprocess
import tempfile
import zipfile
from collections import Counter
from email.mime.application import MIMEApplication
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from typing import Any, Dict, List, Optional, Sequence

logger = logging.getLogger("alert_workflow.mailer")

MAIL_SCRIPT_PATH = os.environ.get(
    "MAIL_SCRIPT_PATH",
    "/home/brp_user/auto_scripts/utils",
)

SMTP_HOST = os.environ.get("ALERT_SMTP_HOST", "localhost")
SMTP_PORT = int(os.environ.get("ALERT_SMTP_PORT", "25"))

# ── HTML email templates ────────────────────────────────────────────────

_STYLE_BLOCK = """
<style>
  body { font-family: Segoe UI, Tahoma, sans-serif; font-size: 14px; color: #222; }
  .banner { padding: 12px 18px; border-radius: 6px; font-size: 16px;
            font-weight: bold; display: inline-block; margin-bottom: 14px; }
  .banner-green  { background: #d4edda; color: #155724; }
  .banner-red    { background: #f8d7da; color: #721c24; }
  .banner-yellow { background: #fff3cd; color: #856404; }
  table.data-table { border-collapse: collapse; width: 100%; margin-top: 8px; }
  table.summary-table { border-collapse: collapse; width: auto; margin-top: 8px;
                        table-layout: auto; border: 1px solid #333; }
  table.summary-table th,
  table.summary-table td { white-space: nowrap; border: 1px solid #333; }
  th { background: #0d4f8b; color: #fff; padding: 6px 10px; text-align: left;
       font-size: 13px; }
  td { padding: 5px 10px; border-bottom: 1px solid #e0e0e0; font-size: 13px; }
  tr:nth-child(even) { background: #f7f9fc; }
  .footer { margin-top: 18px; color: #888; font-size: 12px; }
</style>
"""


_SUMMARY_TABLE_SENTINEL = "@@ALERT_WF_SUMMARY_TABLE@@"


def _render_body_template(
    template: str,
    workflow_name: str,
    row_count: int,
    run_ts: str,
    summary_table_token: str = "",
) -> str:
    """Render a user-supplied plain-text body template into safe HTML.

    Supports {name}, {count}, {timestamp}, {summary_table}.
    Newlines become <br>. Unknown placeholders are left as-is.
    """
    class _Safe(dict):
        def __missing__(self, key: str) -> str:
            return "{" + key + "}"

    mapping = _Safe(name=workflow_name, count=row_count, timestamp=run_ts)
    if summary_table_token:
        mapping["summary_table"] = summary_table_token
    try:
        text = template.format_map(mapping)
    except Exception:
        text = template
    return html_lib.escape(text).replace("\n", "<br>\n")


def _normalize_summary_columns(summary_columns: Optional[Sequence[str]]) -> List[str]:
    if not summary_columns:
        return []
    out: List[str] = []
    seen = set()
    for raw in summary_columns:
        name = (raw or "").strip()
        if not name:
            continue
        key = name.upper()
        if key in seen:
            continue
        seen.add(key)
        out.append(name)
    return out


def build_column_summary_html(
    headers: List[str],
    data: List[List[Any]],
    summary_columns: Sequence[str],
) -> str:
    """Build Excel-style pivot count tables for the requested columns.

    Example (column OPS_REMARKS):
        Row Labels                    | Count of OPS_REMARKS
        Already Suspended             | 24
        Work Flow is sitting on ...   | 33
        Grand Total                   | 109
    """
    cols = _normalize_summary_columns(summary_columns)
    if not cols:
        return ""

    header_map = {str(h).upper(): i for i, h in enumerate(headers)}
    parts: List[str] = []

    for col in cols:
        idx = header_map.get(col.upper())
        if idx is None:
            safe = html_lib.escape(col)
            parts.append(
                f'<p style="color:#721c24;"><b>Summary column not found in query '
                f'result:</b> {safe}</p>'
            )
            continue

        counter: Counter = Counter()
        for row in data:
            if idx >= len(row):
                val = ""
            else:
                raw = row[idx]
                val = "" if raw is None else str(raw).strip()
            if not val:
                val = "(blank)"
            counter[val] += 1

        # Sort by count desc, then label asc (stable readable pivot)
        items = sorted(counter.items(), key=lambda kv: (-kv[1], kv[0].lower()))
        total = sum(counter.values())
        safe_col = html_lib.escape(col)

        rows_html = ""
        for i, (label, cnt) in enumerate(items):
            bg = "background:#f7f9fc;" if i % 2 else "background:#fff;"
            rows_html += (
                f'<tr>'
                f'<td style="white-space:nowrap;padding:5px 10px;font-size:13px;'
                f'border:1px solid #333;{bg}">'
                f"{html_lib.escape(label)}</td>"
                f'<td style="text-align:right;white-space:nowrap;padding:5px 10px;'
                f'font-size:13px;border:1px solid #333;{bg}">{cnt}</td></tr>'
            )
        rows_html += (
            f'<tr style="font-weight:bold;">'
            f'<td style="white-space:nowrap;padding:5px 10px;font-size:13px;'
            f'border:1px solid #333;background:#eef3f8;">'
            f"Grand Total</td>"
            f'<td style="text-align:right;white-space:nowrap;padding:5px 10px;'
            f'font-size:13px;border:1px solid #333;background:#eef3f8;">'
            f"{total}</td></tr>"
        )

        # Compact auto-width table with full cell borders (Outlook-friendly inline CSS)
        parts.append(
            f'<h3 style="margin:16px 0 8px;font-size:15px;color:#0d4f8b;">'
            f"Summary — {safe_col}</h3>"
            f'<table class="summary-table" cellpadding="0" cellspacing="0" border="1" '
            f'style="border-collapse:collapse;width:auto;table-layout:auto;'
            f'margin-top:8px;border:1px solid #333;">'
            f'<tr>'
            f'<th style="background:#0d4f8b;color:#fff;padding:6px 10px;'
            f'text-align:left;font-size:13px;white-space:nowrap;'
            f'border:1px solid #333;">Row Labels</th>'
            f'<th style="background:#0d4f8b;color:#fff;padding:6px 10px;'
            f'text-align:left;font-size:13px;white-space:nowrap;'
            f'border:1px solid #333;">'
            f"Count of {safe_col}</th>"
            f"</tr>"
            f"{rows_html}</table>"
        )

    return "".join(parts)


def _row_count_banner(row_count: int, style: str) -> str:
    if row_count == 0:
        cls, txt = "banner-green", "All clear &mdash; 0 rows."
    elif style == "csv_only":
        cls, txt = "banner-yellow", f"{row_count} row(s) — see attached CSV."
    else:
        cls, txt = "banner-red", f"{row_count} row(s) found."
    return f'<div class="banner {cls}">{txt}</div>'


def _data_table_html(
    headers: List[str],
    data: List[List[Any]],
    max_rows: int = 500,
) -> str:
    th = "".join(f"<th>{html_lib.escape(str(h))}</th>" for h in headers)
    tbody = ""
    for row in data[:max_rows]:
        cells = "".join(
            f"<td>{html_lib.escape('' if v is None else str(v))}</td>" for v in row
        )
        tbody += f"<tr>{cells}</tr>"
    if len(data) > max_rows:
        tbody += (
            f'<tr><td colspan="{len(headers)}" style="text-align:center;'
            f'color:#888;">… {len(data) - max_rows} more rows in the '
            f'attached CSV</td></tr>'
        )
    return f'<table class="data-table" style="border-collapse:collapse;width:100%;margin-top:8px;"><tr>{th}</tr>{tbody}</table>'


def build_table_html(
    headers: List[str],
    data: List[List[Any]],
    workflow_name: str,
    run_ts: str,
    max_rows: int = 500,
) -> str:
    """Full data table in the email body (capped at max_rows)."""
    row_count = len(data)
    banner = _row_count_banner(row_count, "table")
    return (
        f"{_STYLE_BLOCK}"
        f"<p>Hi Team,</p>"
        f"<p><b>{html_lib.escape(workflow_name)}</b> alert for "
        f"<b>{html_lib.escape(run_ts)}</b>.</p>"
        f"{banner}<br>"
        f"{_data_table_html(headers, data, max_rows)}"
    )


def build_summary_html(
    headers: List[str],
    data: List[List[Any]],
    workflow_name: str,
    run_ts: str,
) -> str:
    """Compact summary: just row count + column list. Data in CSV attachment."""
    row_count = len(data)
    banner = _row_count_banner(row_count, "summary")
    cols = ", ".join(html_lib.escape(str(h)) for h in headers) if headers else "(no columns)"
    return (
        f"{_STYLE_BLOCK}"
        f"<p>Hi Team,</p>"
        f"<p><b>{html_lib.escape(workflow_name)}</b> alert for "
        f"<b>{html_lib.escape(run_ts)}</b>.</p>"
        f"{banner}<br>"
        f"<p><b>Columns:</b> {cols}</p>"
        f"<p>Full row-level data is attached as a CSV.</p>"
    )


def build_csv_only_html(
    workflow_name: str,
    run_ts: str,
    row_count: int,
) -> str:
    """Minimal body — just a note that the CSV is attached."""
    return (
        f"{_STYLE_BLOCK}"
        f"<p>Hi Team,</p>"
        f"<p><b>{html_lib.escape(workflow_name)}</b> report for "
        f"<b>{html_lib.escape(run_ts)}</b>.</p>"
        f"{_row_count_banner(row_count, 'csv_only')}"
    )


def build_html(
    style: str,
    headers: List[str],
    data: List[List[Any]],
    workflow_name: str,
    run_ts: str,
    body_template: str = "",
    summary_columns: Optional[Sequence[str]] = None,
    summary_table_position: str = "after_body",
    alert_table_html: str = "",
) -> str:
    """Build the email HTML body.

    summary_table_position:
      after_body    — intro, then pivot, then style content (default)
      before_body   — pivot, then intro, then style content
      before_footer — intro, style content, then pivot
      marker        — insert at {summary_table} inside the email body
    """
    row_count = len(data)
    custom = (body_template or "").strip()
    pivot = build_column_summary_html(headers, data, summary_columns or [])
    position = (summary_table_position or "after_body").strip().lower()
    if position not in ("after_body", "before_body", "before_footer", "marker"):
        position = "after_body"
    if custom and "{summary_table}" in custom:
        position = "marker"

    pivot_for_slots = pivot
    if custom:
        token = _SUMMARY_TABLE_SENTINEL if (pivot and position == "marker") else ""
        intro_inner = _render_body_template(
            custom, workflow_name, row_count, run_ts,
            summary_table_token=token,
        )
        if pivot and position == "marker":
            if _SUMMARY_TABLE_SENTINEL in intro_inner:
                intro_inner = intro_inner.replace(_SUMMARY_TABLE_SENTINEL, pivot)
            elif "{summary_table}" in intro_inner:
                intro_inner = intro_inner.replace("{summary_table}", pivot)
            else:
                intro_inner = intro_inner + pivot
            pivot_for_slots = ""
        # Use <div> so an inlined summary <table> is valid HTML
        intro = f'<div class="email-body">{intro_inner}</div>'
    else:
        intro = (
            f"<p>Hi Team,</p>"
            f"<p><b>{html_lib.escape(workflow_name)}</b> "
            f"{'alert' if style != 'csv_only' else 'report'} for "
            f"<b>{html_lib.escape(run_ts)}</b>.</p>"
        )
        if position == "marker":
            position = "after_body"

    middle = ""
    if alert_table_html:
        middle = alert_table_html
    elif style == "table":
        middle = (
            f"{_row_count_banner(row_count, style)}<br>"
            f"{_data_table_html(headers, data)}"
        )
    elif style == "summary":
        cols = (
            ", ".join(html_lib.escape(str(h)) for h in headers)
            if headers else "(no columns)"
        )
        middle = (
            f"{_row_count_banner(row_count, style)}<br>"
            f"<p><b>Columns:</b> {cols}</p>"
            f"<p>Full row-level data is attached as a CSV.</p>"
        )
    else:
        # csv_only: skip the yellow row-count banner when a summary pivot
        # is already shown (Grand Total covers the same info).
        if not pivot:
            middle = _row_count_banner(row_count, "csv_only")
        else:
            middle = ""

    before = after_intro = after_middle = ""
    if pivot_for_slots:
        if position == "before_body":
            before = pivot_for_slots
        elif position == "before_footer":
            after_middle = pivot_for_slots
        else:
            after_intro = pivot_for_slots

    return (
        f"{_STYLE_BLOCK}"
        f"{before}"
        f"{intro}"
        f"{after_intro}"
        f"{middle}"
        f"{after_middle}"
    )


# ── CSV attachment ──────────────────────────────────────────────────────

def _make_csv_zip(
    headers: List[str],
    data: List[List[Any]],
    base_name: str,
) -> Optional[str]:
    """Write a temporary CSV, zip it, return the .zip path."""
    if not data:
        return None
    tmp_dir = tempfile.mkdtemp(prefix="alert_wf_")
    csv_path = os.path.join(tmp_dir, f"{base_name}.csv")
    zip_path = os.path.join(tmp_dir, f"{base_name}.csv.zip")

    with open(csv_path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(headers)
        w.writerows(data)

    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        zf.write(csv_path, arcname=f"{base_name}.csv")

    return zip_path


# ── Send via t_mailO.py (production Linux box) ─────────────────────────

def _run_tmail(args):
    """Run t_mailO.py with python3, same as the BRP automation."""
    last_error = "python3 was not found"
    for bin_name in ("python3", "python"):
        try:
            proc = subprocess.run(
                [bin_name] + args,
                check=False,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                universal_newlines=True,
            )
        except OSError as exc:
            last_error = str(exc)
            continue
        if proc.returncode == 0:
            return True, ""
        detail = (proc.stderr or proc.stdout or "exit %s" % proc.returncode).strip()
        if "SyntaxError" in detail or "not found" in detail.lower():
            last_error = detail
            continue
        return False, detail[:300]
    return False, last_error[:300]


def _send_via_tmailo(
    subject: str,
    to: str,
    cc: str,
    bcc: str,
    from_addr: str,
    body_html: str,
    attachment_path: Optional[str],
):
    mailer = os.path.join(MAIL_SCRIPT_PATH, "t_mailO.py")
    if not os.path.isfile(mailer):
        return False, (
            "t_mailO.py was not found at %s. "
            "That script is on the BRP host N1VL-PA-SRE01. "
            "This server has no mail service on localhost port 25."
        ) % mailer

    args = [
        mailer,
        "-s", subject,
        "-t", to,
        "-c", cc or "",
        "-e", bcc or "",
        "-f", from_addr,
        "-b", body_html,
    ]
    if attachment_path:
        args += ["-a", attachment_path]

    logger.info("Invoking t_mailO.py with python3")
    ok, detail = _run_tmail(args)
    if ok:
        return True, ""
    if attachment_path:
        logger.info("Retrying t_mailO.py without attachment")
        ok, detail = _run_tmail(args[:-2])
        if ok:
            return True, ""
    return False, "t_mailO.py failed: %s" % detail


# ── Fallback: direct SMTP ──────────────────────────────────────────────

def _send_via_smtp(
    subject: str,
    to: str,
    cc: str,
    bcc: str,
    from_addr: str,
    body_html: str,
    attachment_path: Optional[str],
) -> None:
    msg = MIMEMultipart()
    msg["Subject"] = subject
    msg["From"] = from_addr
    msg["To"] = to
    if cc:
        msg["Cc"] = cc
    msg.attach(MIMEText(body_html, "html", "utf-8"))

    if attachment_path and os.path.isfile(attachment_path):
        with open(attachment_path, "rb") as f:
            part = MIMEApplication(f.read(), Name=os.path.basename(attachment_path))
        part["Content-Disposition"] = (
            f'attachment; filename="{os.path.basename(attachment_path)}"'
        )
        msg.attach(part)

    recipients = [a.strip() for a in (to + "," + cc + "," + bcc).split(",") if a.strip()]
    with _open_smtp(SMTP_HOST, SMTP_PORT) as srv:
        srv.sendmail(from_addr, recipients, msg.as_string())
    logger.info("Sent via SMTP to %s", recipients)


def _open_smtp(host, port):
    """Connect over IPv4. This host rejects IPv6 with Errno 97."""
    port = int(port)
    try:
        infos = socket.getaddrinfo(host, port, socket.AF_INET, socket.SOCK_STREAM)
    except socket.error as exc:
        raise IOError("Could not resolve mail server %s:%s (%s)" % (host, port, exc))
    if not infos:
        raise IOError("No IPv4 address for mail server %s" % host)
    ipv4 = infos[0][4][0]
    client = smtplib.SMTP(timeout=30)
    try:
        client.connect(ipv4, port)
    except socket.error as exc:
        raise IOError("Could not reach mail server %s (%s:%s): %s" % (host, ipv4, port, exc))
    return client


# ── Public entry point ──────────────────────────────────────────────────

def send_alert(
    workflow_name: str,
    subject: str,
    to: str,
    cc: str,
    bcc: str,
    from_addr: str,
    style: str,
    headers: List[str],
    data: List[List[Any]],
    run_ts: str,
    attach_csv: bool = True,
    body_template: str = "",
    summary_columns: Optional[Sequence[str]] = None,
    summary_table_position: str = "after_body",
    alert_table_html: str = "",
) -> Dict[str, Any]:
    body_html = build_html(
        style, headers, data, workflow_name, run_ts,
        body_template=body_template,
        summary_columns=summary_columns,
        summary_table_position=summary_table_position,
        alert_table_html=alert_table_html,
    )

    zip_path = None
    if attach_csv and data:
        safe_name = workflow_name.replace(" ", "_").lower()
        zip_path = _make_csv_zip(headers, data, f"{safe_name}_{run_ts.replace(' ', '_')}")

    sent_via = "none"
    try:
        sent, reason = _send_via_tmailo(subject, to, cc, bcc, from_addr, body_html, zip_path)
        if sent:
            sent_via = "t_mailO"
        elif reason.startswith("t_mailO.py was not found") and str(SMTP_HOST) in ("localhost", "127.0.0.1"):
            return {"ok": False, "error": reason, "sent_via": "none"}
        else:
            _send_via_smtp(subject, to, cc, bcc, from_addr, body_html, zip_path)
            sent_via = "smtp"
    except Exception as e:
        logger.error("All send methods failed: %s", e)
        extra = ""
        if "reason" in locals() and reason:
            extra = reason + ". "
        return {"ok": False, "error": extra + str(e), "sent_via": sent_via}

    return {"ok": True, "sent_via": sent_via, "attachment": zip_path or ""}
