const oracledb = require('oracledb');
const { runSession, runQuery, formatIst } = require('./oracle');

const TABLE_NAME = 'HOMES_RECO_TD2PD_UI';
const PROC_NAME = 'RECO4_BLACK_TD2PD_UI_PROC';
const LOCK_NAME = 'ACCOUNT_LOOKUP_UI';
const BLACK_PREFIX = '101010';
const MAX_ID_LEN = 64;
const MAX_IDS = 100;
const LOCK_WAIT_SEC = 15;

let chain = Promise.resolve();
let cachedTarget = null;

function exclusive(task) {
  const run = chain.then(task, task);
  chain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function fail(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function normaliseId(raw) {
  let text = String(raw == null ? '' : raw).trim().replace(/,/g, '');
  if (text.endsWith('.0') && /^\d+\.0$/.test(text)) text = text.slice(0, -2);
  if (!text) throw fail('Enter a billable ID or Service ID.', 400);
  if (text.length > MAX_ID_LEN) throw fail(`An id is longer than ${MAX_ID_LEN} characters.`, 400);
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(text)) {
    throw fail('Each id can contain letters, digits, underscore, dot, or a hyphen.', 400);
  }
  return text;
}

function rankConnection(conn) {
  const user = String(conn && conn.username ? conn.username : '').toUpperCase();
  const blob = `${conn && conn.name ? conn.name : ''} ${conn && conn.service_name ? conn.service_name : ''}`.toLowerCase();
  if (user === 'O2A') return 4;
  if (/sky_new|o2appcdb/.test(blob)) return 3;
  if (/(^|[^a-z0-9])o2a([^a-z0-9]|$)/.test(blob)) return 2;
  if (conn && conn.is_active) return 1;
  return 0;
}

function safeOwner(owner) {
  const text = String(owner || '').toUpperCase();
  return /^[A-Z][A-Z0-9_$#]+$/.test(text) ? text : '';
}

async function resolveConnection(connections) {
  const rows = (Array.isArray(connections) ? connections : []).slice().sort((a, b) => rankConnection(b) - rankConnection(a));
  if (!rows.length) throw fail('Select a database first', 400);
  if (cachedTarget) {
    const hit = rows.find((conn) => conn.id && conn.id === cachedTarget.id);
    if (hit) return { conn: hit, owner: cachedTarget.owner };
  }
  const conn = rows[0];
  let owner = String(conn.username || '').toUpperCase() === 'O2A' ? '' : 'O2A';
  try {
    const found = await runQuery(
      conn,
      `SELECT owner FROM all_objects WHERE object_name = :name AND object_type = 'PROCEDURE' AND ROWNUM <= 5`,
      { name: PROC_NAME },
      { callTimeout: 8000, maxRows: 5 }
    );
    const owners = (found || []).map((row) => safeOwner(row.OWNER || row.owner)).filter(Boolean);
    const user = String(conn.username || '').toUpperCase();
    if (owners.length) owner = owners.includes(user) ? '' : owners.includes('O2A') ? 'O2A' : owners[0];
  } catch (_) {
    owner = String(conn.username || '').toUpperCase() === 'O2A' ? '' : 'O2A';
  }
  cachedTarget = { id: conn.id, owner };
  return { conn, owner };
}

function parseIds(raw) {
  const parts = String(raw || '')
    .split(/[\s,;/]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  const seen = new Set();
  const ids = [];
  for (const part of parts) {
    const id = normaliseId(part);
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  if (!ids.length) throw fail('Enter a billable ID or Service ID.', 400);
  if (ids.length > MAX_IDS) throw fail(`Paste at most ${MAX_IDS} ids at a time.`, 400);
  return ids;
}

function insertPair(id) {
  if (String(id).startsWith(BLACK_PREFIX)) return { acc: null, homes: String(id) };
  return { acc: String(id), homes: String(id) };
}

function pairFor(field, id, resolved) {
  const key = String(id);
  const dpd = resolved && resolved.dpd ? String(resolved.dpd) : null;
  if (resolved && resolved.homes) {
    const homes = String(resolved.homes);
    const typedBillable = homes === key && field !== 'SERVICE_ID' && !/[_A-Za-z]/.test(id);
    if (homes.startsWith(BLACK_PREFIX)) return { acc: null, homes, dpd, key };
    if (typedBillable) return { acc: homes, homes, dpd, key };
    return { acc: resolved.parent || homes, homes, dpd, key };
  }
  return { ...insertPair(id), dpd, key };
}

function cell(value) {
  if (value == null) return null;
  if (value instanceof Date) return formatIst(value);
  if (typeof value === 'object') return String(value);
  return value;
}

function resolveSql(column) {
  return `SELECT homes_id, parent_service_account, dunning_profile_id FROM (
    SELECT dp.billable_account_id AS homes_id,
           sd.parent_service_account,
           TO_CHAR(dp.dunning_profile_id) AS dunning_profile_id
      FROM udp_user.service_details@UDPRPT sd
      JOIN udp_user.dunning_profile_details@UDPRPT dp
        ON dp.dunning_profile_id = sd.dunning_profile_id
     WHERE ${column} = :id
     ORDER BY dp.start_date DESC
  ) WHERE ROWNUM = 1`;
}

const SERVICE_COLUMNS = [
  'sd.service_id',
  'sd.service_account_id',
  'sd.parent_service_account',
  'dp.billable_account_id',
];

async function resolveBillable(connection, id, field, serviceBatch) {
  const serviceFirst = field === 'SERVICE_ID' || serviceBatch || /[_A-Za-z]/.test(id);
  const order = serviceFirst
    ? SERVICE_COLUMNS
    : ['dp.billable_account_id', 'sd.service_id', 'sd.service_account_id', 'sd.parent_service_account'];
  for (const column of order) {
    const result = await connection.execute(resolveSql(column), { id }, { maxRows: 1 });
    const row = result.rows && result.rows[0];
    if (!row) continue;
    const homes = row.HOMES_ID != null ? row.HOMES_ID : row.homes_id;
    const parent = row.PARENT_SERVICE_ACCOUNT != null ? row.PARENT_SERVICE_ACCOUNT : row.parent_service_account;
    const dpd = row.DUNNING_PROFILE_ID != null ? row.DUNNING_PROFILE_ID : row.dunning_profile_id;
    if (homes == null || String(homes).trim() === '') continue;
    return {
      homes: String(homes).trim(),
      parent: parent == null || String(parent).trim() === '' ? null : String(parent).trim(),
      dpd: dpd == null || String(dpd).trim() === '' ? null : String(dpd).trim(),
    };
  }
  return null;
}

async function acquireLock(connection) {
  try {
    const result = await connection.execute(
      `BEGIN
         DBMS_LOCK.ALLOCATE_UNIQUE(:lock_name, :handle);
         :status := DBMS_LOCK.REQUEST(:handle, 6, :wait_sec, 0);
       END;`,
      {
        lock_name: LOCK_NAME,
        handle: { dir: oracledb.BIND_OUT, type: oracledb.STRING, maxSize: 200 },
        status: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER },
        wait_sec: LOCK_WAIT_SEC,
      }
    );
    const status = Number(result.outBinds && result.outBinds.status);
    if (status === 0) return result.outBinds.handle || null;
    if (Number.isNaN(status)) return null;
    throw fail('Siebel / FX status is locked by another lookup. Try again shortly.', 409);
  } catch (err) {
    if (err.status) throw err;
    return null;
  }
}

async function releaseLock(connection, handle) {
  if (!handle) return;
  try {
    await connection.execute(`BEGIN :status := DBMS_LOCK.RELEASE(:handle); END;`, {
      handle,
      status: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER },
    });
  } catch (_) {}
}

function enrichSql(table) {
  return `
DECLARE
  v_homes VARCHAR2(64) := :homes;
  v_acc   VARCHAR2(64) := :acc;
  v_rid   VARCHAR2(64) := :rid;
  v_dpd_key VARCHAR2(64) := :dpd;
  v_key   VARCHAR2(64) := :skey;
  v_one_svc VARCHAR2(64);
  v_stype VARCHAR2(32);
  v_fx    VARCHAR2(64);
  v_cu    VARCHAR2(128);
  v_mcu   VARCHAR2(128);
  v_dpd   VARCHAR2(64);
  v_status NUMBER;
  v_lob   VARCHAR2(64);
  v_upd   DATE;
  v_end   DATE;
  v_dep   NUMBER;
  v_ex1   DATE;
  v_ex2   DATE;
  v_day   NUMBER;
  v_od    NUMBER;
  v_pol   VARCHAR2(64);
  v_thr   VARCHAR2(4000);
  v_udp   VARCHAR2(4000);
  v_htag  VARCHAR2(4000);
  v_hms   VARCHAR2(4000);
  v_pub   DATE;
  v_resp  VARCHAR2(4000);
  v_period VARCHAR2(64);
  v_over  NUMBER;
  v_ppdd  DATE;
  v_bder  VARCHAR2(4000);
  v_bdate DATE;
  v_svc   VARCHAR2(64);
  v_imsi  VARCHAR2(64);
  v_dsl   VARCHAR2(64);
  v_voice VARCHAR2(64);
  v_parent VARCHAR2(64);
  v_siebel VARCHAR2(400);
  v_handler VARCHAR2(1000);
  v_due   DATE;
  v_proc  VARCHAR2(64);
  FUNCTION ok_link(p_name VARCHAR2) RETURN BOOLEAN IS
  BEGIN
    RETURN REGEXP_LIKE(p_name, '^M[A-Z0-9_]+$');
  END;
BEGIN
  IF v_acc IS NULL THEN
    BEGIN
      SELECT parent_service_account INTO v_acc FROM (
        SELECT sd.parent_service_account
          FROM udp_user.dunning_profile_details@UDPRPT dp
          JOIN udp_user.service_details@UDPRPT sd ON sd.dunning_profile_id = dp.dunning_profile_id
         WHERE dp.billable_account_id = v_homes
           AND sd.service_type IN ('DSL', 'MSISDN')
         ORDER BY dp.start_date DESC
      ) WHERE ROWNUM = 1;
      UPDATE ${table}
         SET account_id = v_acc, bf_event_id = v_homes
       WHERE rowid = CHARTOROWID(v_rid) AND account_id IS NULL;
    EXCEPTION WHEN OTHERS THEN IF SQLCODE IN (-2396, -2068, -3113, -3114, -3135) THEN RAISE; END IF;
    END;
  END IF;
  UPDATE ${table} SET bf_event_id = v_homes WHERE rowid = CHARTOROWID(v_rid) AND bf_event_id IS NULL;

  BEGIN
    IF v_dpd_key IS NOT NULL THEN
      SELECT TO_CHAR(dunning_profile_id), dunning_status_id, TO_CHAR(lob_id),
             last_updated_date, end_date, deposit, exclusion_end_date, exclusion_start_date,
             NVL(ROUND(EXTRACT(DAY FROM (exclusion_end_date - exclusion_start_date))), 0),
             overdue, TO_CHAR(policy_id)
        INTO v_dpd, v_status, v_lob, v_upd, v_end, v_dep, v_ex2, v_ex1, v_day, v_od, v_pol
        FROM udp_user.dunning_profile_details@UDPRPT a
       WHERE TO_CHAR(a.dunning_profile_id) = v_dpd_key
         AND ROWNUM = 1;
    ELSE
      SELECT TO_CHAR(dunning_profile_id), dunning_status_id, TO_CHAR(lob_id),
             last_updated_date, end_date, deposit, exclusion_end_date, exclusion_start_date,
             NVL(ROUND(EXTRACT(DAY FROM (exclusion_end_date - exclusion_start_date))), 0),
             overdue, TO_CHAR(policy_id)
        INTO v_dpd, v_status, v_lob, v_upd, v_end, v_dep, v_ex2, v_ex1, v_day, v_od, v_pol
        FROM (
          SELECT a.*
            FROM udp_user.dunning_profile_details@UDPRPT a
           WHERE a.billable_account_id = v_homes
           ORDER BY a.start_date DESC
        ) WHERE ROWNUM = 1;
    END IF;
    BEGIN
      SELECT TO_CHAR(value) INTO v_thr
        FROM udp_user.policy_rules@UDPRPT
       WHERE TO_CHAR(policy_id) = v_pol AND attribute_id = 122 AND ROWNUM = 1;
    EXCEPTION WHEN OTHERS THEN IF SQLCODE IN (-2396, -2068, -3113, -3114, -3135) THEN RAISE; END IF;
    END;
    UPDATE ${table}
       SET udp_dpd = v_dpd, dunning_status_id = v_status, lob_name = v_lob,
           udp_last_updated_date = v_upd, udp_end_date = v_end, deposit = v_dep,
           exclusion_end_date = v_ex2, exclusion_start_date = v_ex1, exclusion_day = v_day,
           udp_overdue = v_od, policy_id = v_pol, threshold_value = v_thr
     WHERE rowid = CHARTOROWID(v_rid);
  EXCEPTION WHEN OTHERS THEN IF SQLCODE IN (-2396, -2068, -3113, -3114, -3135) THEN RAISE; END IF;
  END;

  IF v_dpd IS NOT NULL THEN
    BEGIN
      SELECT MAX(CASE WHEN UPPER(service_type) = 'DSL' THEN service_id END),
             MAX(CASE WHEN UPPER(service_type) = 'VOICE' THEN service_id END),
             MAX(parent_service_account)
        INTO v_dsl, v_voice, v_parent
        FROM udp_user.service_details@UDPRPT
       WHERE dunning_profile_id = v_dpd
         AND UPPER(service_type) IN ('DSL', 'VOICE');
      UPDATE ${table}
         SET dsl = NVL(v_dsl, dsl),
             voice = NVL(v_voice, voice),
             parent_service_account = NVL(v_parent, parent_service_account)
       WHERE rowid = CHARTOROWID(v_rid);
    EXCEPTION WHEN OTHERS THEN IF SQLCODE IN (-2396, -2068, -3113, -3114, -3135) THEN RAISE; END IF;
    END;
  END IF;

  IF v_key IS NOT NULL THEN
    BEGIN
      SELECT service_id, UPPER(service_type), parent_service_account
        INTO v_one_svc, v_stype, v_parent
        FROM (
          SELECT service_id, service_type, parent_service_account
            FROM udp_user.service_details@UDPRPT
           WHERE service_id = v_key
              OR TO_CHAR(service_account_id) = v_key
           ORDER BY last_updated_date DESC NULLS LAST
        ) WHERE ROWNUM = 1;
      UPDATE ${table}
         SET dsl = CASE WHEN v_stype = 'DSL' THEN v_one_svc ELSE dsl END,
             voice = CASE WHEN v_stype IN ('VOICE', 'MSISDN') THEN v_one_svc ELSE voice END,
             parent_service_account = NVL(v_parent, parent_service_account)
       WHERE rowid = CHARTOROWID(v_rid);
    EXCEPTION WHEN OTHERS THEN IF SQLCODE IN (-2396, -2068, -3113, -3114, -3135) THEN RAISE; END IF;
    END;
  END IF;

  IF v_acc IS NOT NULL THEN
    BEGIN
      SELECT account_no, cu INTO v_fx, v_cu FROM (
        SELECT a.account_no, TRIM(b.dsquery) AS cu
          FROM external_id_acct_map@prdK6CAT a
          JOIN server_definition@prdK6CAT b ON a.server_id = b.server_id
         WHERE a.external_id = v_acc
           AND a.inactive_date IS NULL
           AND a.external_id_type = 1
      ) WHERE ROWNUM = 1;
      UPDATE ${table} SET fx_account_no = v_fx, cu_name = v_cu WHERE rowid = CHARTOROWID(v_rid);
    EXCEPTION WHEN OTHERS THEN IF SQLCODE IN (-2396, -2068, -3113, -3114, -3135) THEN RAISE; END IF;
    END;
  END IF;

  IF v_fx IS NOT NULL AND v_cu IS NOT NULL AND ok_link('M' || v_cu) THEN
    v_mcu := 'M' || v_cu;
    BEGIN
      EXECUTE IMMEDIATE
        'SELECT MAX(CASE WHEN c.param_id = 10217 THEN c.param_value END),
                MAX(CASE WHEN c.param_id = 1180 THEN c.param_value END),
                MAX(CASE WHEN c.param_id = 1183 THEN c.param_value END)
           FROM cmf_ext_data@' || v_mcu || ' c
           JOIN customer_id_acct_map@' || v_mcu || ' ciam ON c.account_no = ciam.account_no
          WHERE ciam.external_id_type = 1
            AND c.param_id IN (1180, 10217, 1183)
            AND c.account_no = :' || 'p_acc'
        INTO v_udp, v_htag, v_hms USING v_fx;
      UPDATE ${table}
         SET udp_mig_tag = v_udp, homes_tag = v_htag, hms_tag_dlt = v_hms
       WHERE rowid = CHARTOROWID(v_rid);
    EXCEPTION WHEN OTHERS THEN IF SQLCODE IN (-2396, -2068, -3113, -3114, -3135) THEN RAISE; END IF;
    END;
    BEGIN
      EXECUTE IMMEDIATE
        'SELECT publish_date, resp FROM (
           SELECT a.publish_date, a.resp
             FROM bh_dunning_profile@' || v_mcu || ' a
            WHERE a.account_no = :' || 'p_acc' || ' AND a.action = ''PROFILE_CREATE''
            ORDER BY a.publish_date DESC
         ) WHERE ROWNUM = 1'
        INTO v_pub, v_resp USING v_fx;
      UPDATE ${table} SET bdp_publish_date = v_pub, bdp_resp = v_resp WHERE rowid = CHARTOROWID(v_rid);
    EXCEPTION WHEN OTHERS THEN IF SQLCODE IN (-2396, -2068, -3113, -3114, -3135) THEN RAISE; END IF;
    END;
    IF v_cu LIKE '%DK6%' THEN
      BEGIN
        EXECUTE IMMEDIATE
          'SELECT TO_CHAR(MAX(bill_period)) FROM cmf@' || v_mcu || ' WHERE account_no = :' || 'p_acc'
          INTO v_period USING v_fx;
        UPDATE ${table} SET bill_period = v_period WHERE rowid = CHARTOROWID(v_rid);
      EXCEPTION WHEN OTHERS THEN IF SQLCODE IN (-2396, -2068, -3113, -3114, -3135) THEN RAISE; END IF;
      END;
      BEGIN
        EXECUTE IMMEDIATE
          'SELECT NVL(SUM(balance_due), 0) / 100 FROM cmf_balance@' || v_mcu || '
            WHERE account_no = :' || 'p_acc' || ' AND (ppdd_date < SYSDATE OR ppdd_date IS NULL)'
          INTO v_over USING v_fx;
        UPDATE ${table} SET overdue_fx = v_over WHERE rowid = CHARTOROWID(v_rid);
      EXCEPTION WHEN OTHERS THEN IF SQLCODE IN (-2396, -2068, -3113, -3114, -3135) THEN RAISE; END IF;
      END;
      BEGIN
        EXECUTE IMMEDIATE
          'SELECT MAX(ppdd_date) FROM cmf_balance@' || v_mcu || '
            WHERE account_no = :' || 'p_acc' || ' AND ppdd_date < SYSDATE'
          INTO v_ppdd USING v_fx;
        UPDATE ${table} SET ppdd_date = v_ppdd WHERE rowid = CHARTOROWID(v_rid);
      EXCEPTION WHEN OTHERS THEN IF SQLCODE IN (-2396, -2068, -3113, -3114, -3135) THEN RAISE; END IF;
      END;
      BEGIN
        EXECUTE IMMEDIATE
          'SELECT action_bder, publish_date, service_external_id, imsi FROM (
             SELECT a.requested_action || ''-'' || TRIM(a.recommended_by) AS action_bder,
                    a.publish_date, a.service_external_id, a.imsi
               FROM bh_dunning_exposure_recommend@' || v_mcu || ' a
              WHERE a.account_no = :' || 'p_acc' || '
                AND a.event_status IN (3, 10, 2)
                AND a.publish_date > SYSDATE - 180
              ORDER BY a.publish_date DESC, a.requested_action DESC
           ) WHERE ROWNUM = 1'
          INTO v_bder, v_bdate, v_svc, v_imsi USING v_fx;
        UPDATE ${table}
           SET bder_action = v_bder, publish_date = v_bdate
         WHERE rowid = CHARTOROWID(v_rid);
      EXCEPTION WHEN OTHERS THEN IF SQLCODE IN (-2396, -2068, -3113, -3114, -3135) THEN RAISE; END IF;
      END;
      IF v_svc IS NOT NULL OR v_imsi IS NOT NULL THEN
        BEGIN
          SELECT CASE
                   WHEN NVL(hb_svc, 'NA') || ' _ ' || NVL(hb_imsi, 'NA') != 'NA _ NA'
                   THEN NVL(hb_svc, 'NA') || ' _ ' || NVL(hb_imsi, 'NA')
                   ELSE NVL(mob_svc, 'NA') || ' _ ' || NVL(mob_imsi, 'NA')
                 END
            INTO v_siebel
            FROM (
              SELECT (SELECT status_cd FROM siebel.s_asset@hbsiebel WHERE serial_num = v_svc AND ROWNUM = 1) hb_svc,
                     (SELECT status_cd FROM siebel.s_asset@hbsiebel WHERE serial_num = v_imsi AND ROWNUM = 1) hb_imsi,
                     (SELECT status_cd FROM siebel.s_asset@siebel WHERE serial_num = v_svc AND ROWNUM = 1) mob_svc,
                     (SELECT status_cd FROM siebel.s_asset@siebel WHERE serial_num = v_imsi AND ROWNUM = 1) mob_imsi
                FROM dual
            );
          IF v_siebel IS NOT NULL AND v_siebel != 'NA _ NA' THEN
            UPDATE ${table} SET status_seibel = v_siebel WHERE rowid = CHARTOROWID(v_rid);
          END IF;
        EXCEPTION WHEN OTHERS THEN IF SQLCODE IN (-2396, -2068, -3113, -3114, -3135) THEN RAISE; END IF;
        END;
      END IF;
    END IF;
  END IF;

  BEGIN
    SELECT handler_cfg_, duedate_, proc_inst_id_ INTO v_handler, v_due, v_proc FROM (
      SELECT a.handler_cfg_, a.duedate_, b.proc_inst_id_
        FROM udp_user.act_ru_job@udprpt a
        JOIN udp_user.act_hi_procinst@udprpt b ON a.process_instance_id_ = b.proc_inst_id_
       WHERE b.business_key_ = v_homes
    ) WHERE ROWNUM = 1;
    UPDATE ${table}
       SET handler_cfg_ = v_handler, duedate_ = v_due, proc_inst_id_ = v_proc
     WHERE rowid = CHARTOROWID(v_rid);
  EXCEPTION
    WHEN NO_DATA_FOUND THEN
    BEGIN
      SELECT handler_cfg_, duedate_, proc_inst_id_ INTO v_handler, v_due, v_proc FROM (
        SELECT a.handler_cfg_, a.duedate_, b.proc_inst_id_
          FROM udp_teluser.act_ru_job@udprpt a
          JOIN udp_teluser.act_hi_procinst@udprpt b ON a.process_instance_id_ = b.proc_inst_id_
         WHERE b.business_key_ = v_homes
      ) WHERE ROWNUM = 1;
      UPDATE ${table}
         SET handler_cfg_ = v_handler, duedate_ = v_due, proc_inst_id_ = v_proc
       WHERE rowid = CHARTOROWID(v_rid);
    EXCEPTION WHEN OTHERS THEN IF SQLCODE IN (-2396, -2068, -3113, -3114, -3135) THEN RAISE; END IF;
    END;
    WHEN OTHERS THEN IF SQLCODE IN (-2396, -2068, -3113, -3114, -3135) THEN RAISE; END IF;
  END;

  UPDATE ${table}
     SET ops_remarks = CASE
           WHEN bder_action LIKE 'TD-COL%' AND TO_CHAR(homes_tag) = '2' THEN 'Already Suspended through Collection and Unbundled from Homes'
           WHEN bder_action LIKE 'TD-UDP%' OR bder_action LIKE 'TD-COL%' THEN 'Already Suspended'
           WHEN bder_action LIKE 'TD-BARSAFE%' OR bder_action LIKE 'TD-QUERY%' THEN 'Already Suspended through Safecustody'
           WHEN bder_action LIKE 'OGB-REMOVE%' AND udp_overdue <= 0 THEN 'Payment received and Unbarred'
           WHEN bder_action LIKE 'TD-REMOVE%' AND udp_overdue <= 0 THEN 'Payment received and RESUMED'
           WHEN bder_action LIKE 'TD-REMOVE%' AND status_seibel LIKE 'Suspended%' THEN 'Suspended at Sieble but Mismatch in Bder'
           WHEN TO_CHAR(homes_tag) = '2' AND bder_action LIKE 'TD-UDP%' THEN 'Unbundled from Homes , So Disconnection/RESUMPTION to be taken through LOB'
           WHEN TO_CHAR(homes_tag) = '1' AND bder_action LIKE 'TD-UDP%' THEN 'Bundled under Homes , So take Disconnection/RESUMPTION through Black ID'
           WHEN TO_CHAR(homes_tag) = '2' AND bder_action LIKE 'OGB-UDP%' THEN 'Unbundled from Homes , So Suspension/Unbarring to be taken through LOB'
           WHEN bder_action LIKE 'PD%' THEN 'Already disconnected'
           WHEN bder_action LIKE 'OGB-REMOVE-OCB%' THEN 'Already Unbarred through OCB'
           WHEN bder_action LIKE 'TD-REMOVE-OCB%' OR bder_action LIKE 'TD-REMOVE-BMF%' THEN 'Already RESUMED through OCB'
           WHEN bder_action LIKE 'TD-SADMIN%' THEN 'Voluntary Suspended through SADMIN'
           WHEN bder_action LIKE 'TD-FMS%' THEN 'Suspended through FMS'
           WHEN bder_action LIKE 'TD-A%' THEN 'Suspended through OLMID'
           WHEN bder_action LIKE 'TD-COM%' THEN 'Suspended through COM'
           WHEN bder_action LIKE 'PD-SADMIN%' THEN 'Voluntary Diconnected through SADMIN'
           WHEN bder_action LIKE 'OGB-UDP%' THEN 'Already Barred'
           WHEN bder_action LIKE 'TD-REMOVE-UDP%' THEN 'Already RESUMED'
           WHEN bder_action LIKE 'OGB-REMOVE-UDP%' THEN 'Already UNBARRED'
           WHEN bder_action LIKE 'TD-REMOVE-COL%' THEN 'Already RESUMED through COL'
           WHEN bder_action LIKE 'OGB-REMOVE-COL%' THEN 'Already UNBARRED through COL'
           WHEN bder_action LIKE 'OGB-REMOVE-ADJ%' THEN 'Already UNBARRED through ADJ'
           WHEN bder_action LIKE 'TD-REMOVE-ADJ%' THEN 'Already RESUMED through ADJ'
           WHEN TO_CHAR(homes_tag) = '1' THEN 'Black profile to be reopen'
           WHEN dunning_status_id NOT IN (2, 12) THEN 'Work FLow is sitting on ' || handler_cfg_
           WHEN dunning_status_id IS NULL THEN 'Validate the Profile'
           ELSE 'Validate the Profile' || handler_cfg_
         END
   WHERE rowid = CHARTOROWID(v_rid);
EXCEPTION
  WHEN OTHERS THEN IF SQLCODE IN (-2396, -2068, -3113, -3114, -3135) THEN RAISE; END IF;
END;`;
}

function staleConnection(err) {
  const message = String(err && err.message ? err.message : err);
  return /ORA-02396|ORA-02068|ORA-03113|ORA-03114|ORA-03135|NJS-500|NJS-003|DPI-1010/.test(message);
}

async function refreshRemoteLinks(connection) {
  try {
    await connection.execute(
      `BEGIN
         FOR r IN (SELECT db_link FROM v$dblink) LOOP
           BEGIN
             EXECUTE IMMEDIATE 'ALTER SESSION CLOSE DATABASE LINK ' || r.db_link;
           EXCEPTION
             WHEN OTHERS THEN NULL;
           END;
         END LOOP;
       END;`
    );
    return;
  } catch (_) {}
  for (const link of ['UDPRPT', 'PRDK6CAT', 'HBSIEBEL', 'SIEBEL']) {
    try {
      await connection.execute(`ALTER SESSION CLOSE DATABASE LINK ${link}`);
    } catch (_) {}
  }
}

async function lookupRows(conn, rawValue, options = {}) {
  const ids = parseIds(rawValue);
  const field = String(options.field || '').toUpperCase();
  const owner = safeOwner(options.owner);
  const timeout = Math.max(60000, Number(options.callTimeout) || 180000);
  const table = owner ? `${owner}.${TABLE_NAME}` : TABLE_NAME;
  if (!/^([A-Z][A-Z0-9_$#]+\.)?[A-Z][A-Z0-9_$#]+$/.test(table)) {
    throw fail('The UI table name is not valid.', 500);
  }
  const pairs = [];
  const once = () =>
    runSession(
      conn,
      async (connection) => {
        let handle = null;
        try {
          await refreshRemoteLinks(connection);
          handle = await acquireLock(connection);
          try {
            await connection.execute(`TRUNCATE TABLE ${table}`);
          } catch (err) {
            const message = String(err && err.message ? err.message : err);
            if (!/ORA-01031|ORA-00942/.test(message)) throw err;
            await connection.execute(`DELETE FROM ${table}`);
            await connection.commit();
          }
          const serviceBatch = field === 'SERVICE_ID' || ids.some((id) => /[_A-Za-z]/.test(id));
          for (const id of ids) {
            const resolved = await resolveBillable(connection, id, field, serviceBatch);
            const pair = pairFor(field, id, resolved);
            const inserted = await connection.execute(
              `INSERT INTO ${table} (ACCOUNT_ID, HOMES_ID) VALUES (:acc, :homes) RETURNING ROWID INTO :rid`,
              {
                acc: pair.acc,
                homes: pair.homes,
                rid: { dir: oracledb.BIND_OUT, type: oracledb.STRING, maxSize: 64 },
              }
            );
            const ridBind = inserted.outBinds && (inserted.outBinds.rid || inserted.outBinds.RID);
            const rid = Array.isArray(ridBind) ? ridBind[0] : ridBind;
            pairs.push({ ...pair, rid: rid == null ? null : String(rid) });
          }
          await connection.commit();
          for (const pair of pairs) {
            if (!pair.rid) continue;
            await connection.execute(enrichSql(table), {
              homes: pair.homes,
              acc: pair.acc,
              dpd: pair.dpd,
              rid: pair.rid,
              skey: pair.key,
            });
          }
          await connection.commit();
          const result = await connection.execute(`SELECT * FROM ${table}`, {}, { maxRows: 500 });
          const rows = (result.rows || []).map((row) => {
            const out = {};
            for (const key of Object.keys(row)) out[key] = cell(row[key]);
            return out;
          });
          return {
            ids,
            columns: rows.length ? Object.keys(rows[0]) : [],
            rows,
          };
        } finally {
          await releaseLock(connection, handle);
        }
      },
      { callTimeout: timeout }
    );
  return exclusive(async () => {
    try {
      return await once();
    } catch (err) {
      if (!staleConnection(err)) throw err;
      pairs.length = 0;
      return await once();
    }
  });
}

module.exports = { lookupRows, parseIds, resolveConnection, TABLE_NAME, PROC_NAME };
