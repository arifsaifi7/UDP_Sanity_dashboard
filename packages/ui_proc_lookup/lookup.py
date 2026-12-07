"""
Drop-in helper for another dashboard: enrich one account via the UI sandbox proc.

Never uses HOMES_RECO_TD2PD or RECO5_BLACK_TD2PD_PROC.

Flow:
    1. Normalise the id (black 101010… vs homes / other digits).
    2. Exclusive DBMS_LOCK (survives commits inside the proc).
    3. TRUNCATE HOMES_RECO_TD2PD_UI
    4. INSERT one row (ACCOUNT_ID, HOMES_ID)
    5. CALL RECO4_BLACK_TD2PD_UI_PROC
    6. SELECT the enriched row

If another portal shares this same table, it MUST use the same lock name
(ACCOUNT_LOOKUP_UI) or the two apps will truncate each other mid-run.

Copy this folder into the other project, or add this repo to PYTHONPATH:

    from packages.ui_proc_lookup import lookup_by_account
    row = lookup_by_account("20042974930")
"""
from __future__ import annotations

import json
import logging
import os
import re
import threading
from typing import Any, Dict, List, Optional, Tuple

import cx_Oracle

logger = logging.getLogger("ui_proc_lookup")

UI_TABLE = os.environ.get("LOOKUP_UI_TABLE", "HOMES_RECO_TD2PD_UI")
UI_PROC = os.environ.get("LOOKUP_UI_PROC", "RECO4_BLACK_TD2PD_UI_PROC")
LOCK_NAME = os.environ.get("LOOKUP_UI_LOCK", "ACCOUNT_LOOKUP_UI")
DBCONFIG_PATH = os.environ.get(
    "DBCONFIG_PATH",
    "/home/brp_user/auto_scripts/dbconfig.json",
)
TARGET_DB = os.environ.get("LOOKUP_UI_DB", "sky_new")
LOCK_WAIT_SEC = int(os.environ.get("LOOKUP_UI_LOCK_WAIT", "120"))
BLACK_PREFIX = "101010"
MAX_ID_LEN = 32

RESULT_COLUMNS: List[str] = [
    "ACCOUNT_ID",
    "HOMES_ID",
    "FX_ACCOUNT_NO",
    "CU_NAME",
    "UDP_MIG_TAG",
    "HOMES_TAG",
    "HMS_TAG_DLT",
    "BDP_PUBLISH_DATE",
    "BDP_RESP",
    "BILL_PERIOD",
    "OVERDUE_FX",
    "PPDD_DATE",
    "PUBLISH_DATE",
    "BDER_ACTION",
    "STATUS_SEIBEL",
    "UDP_DPD",
    "DUNNING_STATUS_ID",
    "LOB_NAME",
    "UDP_LAST_UPDATED_DATE",
    "UDP_END_DATE",
    "DEPOSIT",
    "EXCLUSION_END_DATE",
    "EXCLUSION_START_DATE",
    "EXCLUSION_DAY",
    "UDP_OVERDUE",
    "POLICY_ID",
    "THRESHOLD_VALUE",
    "DSL",
    "VOICE",
    "PARENT_SERVICE_ACCOUNT",
    "HANDLER_CFG_",
    "DUEDATE_",
    "PROC_INST_ID_",
    "BF_EVENT_ID",
    "OPS_REMARKS",
]

_process_lock = threading.Lock()


def load_db_config(
    db_name: str = TARGET_DB, path: str = DBCONFIG_PATH
) -> Tuple[str, int, str, str, str]:
    if not os.path.isfile(path):
        raise RuntimeError(f"dbconfig.json not found at {path}")
    with open(path, "r", encoding="utf-8") as fh:
        cfg = json.load(fh)
    if db_name not in cfg:
        raise RuntimeError(
            f"Database key '{db_name}' not found in {path}. "
            f"Available: {list(cfg.keys())}"
        )
    db = cfg[db_name]
    return (
        db["host"],
        int(db["port"]),
        db["service_name"],
        db["username"],
        db["password"],
    )


def open_connection(
    db_name: str = TARGET_DB, path: str = DBCONFIG_PATH
) -> cx_Oracle.Connection:
    host, port, service, user, pwd = load_db_config(db_name, path)
    dsn = cx_Oracle.makedsn(host, port, service_name=service)
    return cx_Oracle.connect(user, pwd, dsn)


def normalise_account_id(raw: Any) -> str:
    if raw is None:
        raise ValueError("Account number is required.")
    s = str(raw).strip().replace(",", "")
    if s.endswith(".0") and s[:-2].isdigit():
        s = s[:-2]
    if not s:
        raise ValueError("Account number is required.")
    if s.startswith("1-"):
        return s
    if not s.isdigit():
        raise ValueError(
            "Account number must be digits only "
            "(or black 101010… / mobility 1-…)."
        )
    if len(s) > MAX_ID_LEN:
        raise ValueError(f"Account number too long (max {MAX_ID_LEN}).")
    return s


def is_black_id(account_id: str) -> bool:
    return str(account_id).startswith(BLACK_PREFIX)


def to_insert_pair(account_id: str) -> Tuple[Optional[str], str]:
    """(ACCOUNT_ID, HOMES_ID) for the UI table insert."""
    if is_black_id(account_id):
        return None, account_id
    return account_id, account_id


def _serialise(val: Any) -> Any:
    if val is None:
        return None
    if hasattr(val, "isoformat"):
        try:
            return val.isoformat(sep=" ", timespec="seconds")
        except TypeError:
            return val.isoformat()
    if isinstance(val, (int, float, str, bool)):
        return val
    return str(val)


def _acquire_db_lock(
    conn: cx_Oracle.Connection, wait_sec: int
) -> Tuple[int, Optional[str]]:
    """Exclusive lock. 0 = held, -1 = DBMS_LOCK missing (process lock only)."""
    cur = conn.cursor()
    try:
        handle = cur.var(cx_Oracle.STRING)
        cur.callproc("DBMS_LOCK.ALLOCATE_UNIQUE", [LOCK_NAME, handle])
        token = handle.getvalue()
        status = cur.callfunc(
            "DBMS_LOCK.REQUEST",
            cx_Oracle.NUMBER,
            [token, 6, wait_sec, 0],
        )
        return int(status), token
    except Exception as exc:
        logger.warning("DBMS_LOCK unavailable — process lock only: %s", exc)
        return -1, None
    finally:
        cur.close()


def _release_db_lock(conn: cx_Oracle.Connection, handle: Optional[str]) -> None:
    if not handle:
        return
    cur = conn.cursor()
    try:
        cur.callfunc("DBMS_LOCK.RELEASE", cx_Oracle.NUMBER, [handle])
    except Exception:
        logger.exception("DBMS_LOCK.RELEASE failed (non-fatal)")
    finally:
        cur.close()


def lookup_by_account(
    account_id: Any,
    *,
    conn: Optional[cx_Oracle.Connection] = None,
    db_name: str = TARGET_DB,
    dbconfig_path: str = DBCONFIG_PATH,
    wait_sec: int = LOCK_WAIT_SEC,
) -> Dict[str, Any]:
    """
    Run the UI proc for one account and return the enriched row as a dict.

    Keys are upper-case column names from HOMES_RECO_TD2PD_UI.
    Raises RuntimeError if the sandbox is busy.
    """
    aid = normalise_account_id(account_id)
    acc, homes = to_insert_pair(aid)

    if not _process_lock.acquire(blocking=True, timeout=wait_sec):
        raise RuntimeError(
            "Lookup busy (another request is running). Try again shortly."
        )

    own_conn = conn is None
    lock_handle: Optional[str] = None
    try:
        if conn is None:
            conn = open_connection(db_name, dbconfig_path)
        lock_status, maybe_handle = _acquire_db_lock(conn, wait_sec)
        if lock_status == 0:
            lock_handle = maybe_handle
        elif lock_status != -1:
            raise RuntimeError(
                "UI sandbox is locked (another lookup in progress). "
                f"DBMS_LOCK status={lock_status}. Try again shortly."
            )

        cur = conn.cursor()
        try:
            cur.execute(f"TRUNCATE TABLE {UI_TABLE}")
            cur.execute(
                f"INSERT INTO {UI_TABLE} (ACCOUNT_ID, HOMES_ID) VALUES (:1, :2)",
                (acc, homes),
            )
            conn.commit()
            cur.callproc(UI_PROC)
            conn.commit()
            try:
                cur.execute(
                    f"SELECT {', '.join(RESULT_COLUMNS)} FROM {UI_TABLE}"
                )
                col_names = list(RESULT_COLUMNS)
            except cx_Oracle.DatabaseError:
                cur.execute(f"SELECT * FROM {UI_TABLE}")
                col_names = [d[0] for d in (cur.description or [])]
            raw = cur.fetchone()
        finally:
            cur.close()

        if not raw:
            return {"ACCOUNT_ID": aid, "HOMES_ID": homes}

        return {
            str(col).upper(): _serialise(val)
            for col, val in zip(col_names, list(raw))
        }
    finally:
        if conn is not None:
            try:
                _release_db_lock(conn, lock_handle)
            except Exception:
                pass
            if own_conn:
                try:
                    conn.close()
                except Exception:
                    pass
        _process_lock.release()
