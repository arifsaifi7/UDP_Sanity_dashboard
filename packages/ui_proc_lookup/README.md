# UI-proc lookup (reuse in another portal)

Standalone copy of Account Lookup Bot **full** mode.
Connects as **O2A** on `sky_new` / `O2APPCDB` and calls:

- table: `O2A.HOMES_RECO_TD2PD_UI`
- proc: `O2A.RECO4_BLACK_TD2PD_UI_PROC`

Does **not** touch production `HOMES_RECO_TD2PD` or `RECO5_BLACK_TD2PD_PROC`.

## Copy into the other portal

Copy this folder:

```
packages/ui_proc_lookup/
  __init__.py
  lookup.py
  README.md
```

Needs `cx_Oracle` and the host `dbconfig.json` (same file this bot uses).

```python
from ui_proc_lookup import lookup_by_account

row = lookup_by_account("20042974930")
print(row.get("BDER_ACTION"), row.get("OPS_REMARKS"), row.get("CU_NAME"))
```

Black id (`101010…`) inserts `ACCOUNT_ID=NULL`, `HOMES_ID=<id>`.
Any other digit id inserts the same value in both columns.

## Env (optional)

| Env | Default |
|-----|---------|
| `DBCONFIG_PATH` | `/home/brp_user/auto_scripts/dbconfig.json` |
| `LOOKUP_UI_DB` | `sky_new` |
| `LOOKUP_UI_TABLE` | `HOMES_RECO_TD2PD_UI` |
| `LOOKUP_UI_PROC` | `RECO4_BLACK_TD2PD_UI_PROC` |
| `LOOKUP_UI_LOCK` | `ACCOUNT_LOOKUP_UI` |
| `LOOKUP_UI_LOCK_WAIT` | `120` |

## Shared sandbox warning

This table is **one row at a time** (truncate then insert). If the other portal
uses the **same** table as this bot / UDP_FRONTEND:

- keep lock name `ACCOUNT_LOOKUP_UI`
- do not run Excel UDP_FRONTEND `/api/run` at the same time

Safer: give the other portal its **own** `_UI` table + `_UI` proc clone, and a
**different** `LOOKUP_UI_LOCK` name.

## Logic (any language)

```
normalise id
if id starts with 101010:
    ACCOUNT_ID = NULL, HOMES_ID = id
else:
    ACCOUNT_ID = id, HOMES_ID = id

DBMS_LOCK.ALLOCATE_UNIQUE('ACCOUNT_LOOKUP_UI')
DBMS_LOCK.REQUEST(handle, X_MODE=6, wait, release_on_commit=0)

TRUNCATE TABLE HOMES_RECO_TD2PD_UI;
INSERT INTO HOMES_RECO_TD2PD_UI (ACCOUNT_ID, HOMES_ID) VALUES (:acc, :homes);
COMMIT;
CALL RECO4_BLACK_TD2PD_UI_PROC;
COMMIT;
SELECT * FROM HOMES_RECO_TD2PD_UI;

DBMS_LOCK.RELEASE(handle)
```

## Call this bot instead of embedding Oracle

If the other portal can reach the lookup host:

```http
POST http://<host>:5051/api/lookup?mode=full
Content-Type: application/json

{"account_id": "20042974930"}
```

Login session may be required (`LOOKUP_UI_AUTH=1`).
Default Lookup button on this dashboard uses **fast SQL**, not the proc;
`mode=full` is required for the procedure path.
