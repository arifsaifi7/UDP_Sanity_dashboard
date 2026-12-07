"""Send one alert through the same mailer.py path the automation uses."""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mailer


def main():
    payload = json.load(sys.stdin)
    result = mailer.send_alert(
        workflow_name=payload.get("workflow_name") or "UDP Sanity",
        subject=payload.get("subject") or "",
        to=payload.get("to") or "",
        cc=payload.get("cc") or "",
        bcc=payload.get("bcc") or "",
        from_addr=payload.get("from_addr") or "",
        style=payload.get("style") or "table",
        headers=payload.get("headers") or [],
        data=payload.get("data") or [],
        run_ts=payload.get("run_ts") or "",
        attach_csv=bool(payload.get("attach_csv", True)),
        body_template=payload.get("body_template") or "",
        summary_columns=payload.get("summary_columns") or [],
        summary_table_position=payload.get("summary_table_position") or "after_body",
        alert_table_html=payload.get("alert_table_html") or "",
    )
    json.dump(result, sys.stdout)


if __name__ == "__main__":
    main()
