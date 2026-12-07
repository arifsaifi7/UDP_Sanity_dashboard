const { db, uid } = require('../db/store');

const SETTINGS_KEY = 'order_lookup';

const SECTIONS = {
  order: {
    id: 'order',
    label: 'Order status',
    fields: {
      ORDR_NMBR: { label: 'Order number', predicate: 'a.ORDR_NMBR = :lookup_value' },
      SRVC_ID: { label: 'Service ID', predicate: 'e.SRVC_ID = :lookup_value' },
      PRNT_ACC_NMBR: { label: 'Parent account', predicate: 'A.PRNT_ACC_NMBR = :lookup_value' },
    },
  },
  udp: {
    id: 'udp',
    label: 'UDP order trigger',
    fields: {
      DPD: { label: 'DPD', predicate: 'DPD = :lookup_value' },
      BILLABLE_ID: { label: 'Billable ID', predicate: 'BILLABLE_ID = :lookup_value' },
      SERVICE_ID: { label: 'Service ID', predicate: 'SERVICE_ID = :lookup_value' },
    },
  },
  fx: {
    id: 'fx',
    label: 'Siebel / FX status',
    fields: {
      BILLABLE_ID: { label: 'billable ID', predicate: 'BILLABLE_ID = :lookup_value' },
      SERVICE_ID: { label: 'Service ID', predicate: 'SERVICE_ID = :lookup_value' },
    },
  },
};

const LOOKUP_FIELDS = Object.fromEntries(
  Object.values(SECTIONS.order.fields).map((field) => [field.label, field.predicate])
);
Object.assign(
  LOOKUP_FIELDS,
  Object.fromEntries(Object.entries(SECTIONS.order.fields).map(([id, field]) => [id, field.predicate]))
);

const ORDER_DETAIL_SQL = `SELECT a.CUST_TYPE, b.CRCL_NAME, h.SORC_NAME, a.ORDR_NMBR, d.ORDR_TYPE, f.SUB_ORDR_TYPE, A.PRNT_ACC_NMBR, e.SRVC_ID, c.ORDR_STAT, g.SUB_ORDR_STAT, a.CRTN_DATE, e.LAST_UPDT_DATE
FROM omus01s2.ORDERS@ATOMRPT a, omus01s2.CIRCLE_CONFIG@ATOMRPT b, omus01s2.Order_status_mtdt@ATOMRPT c, omus01s2.ORDER_TYPE_MTDT@ATOMRPT d, omus01s2.SUBORDERS@ATOMRPT e, omus01s2.SUBORDER_type_mtdt@ATOMRPT f, OMUS01S2.SUBORDER_STATUS_MTDT@ATOMRPT g, omus01s2.SOURCE_CONFIG@ATOMRPT h
WHERE a.CRCL_CODE = b.CRCL_CODE
  AND a.ORDR_NMBR = e.ORDR_NMBR
  AND a.ORDR_STAT_ID = c.ORDR_STAT_ID
  AND a.ORDR_TYPE_ID = d.ORDR_TYPE_ID
  AND e.sub_ordr_type_id = f.sub_ordr_type_id
  AND e.SUB_ORDR_STAT_ID = g.SUB_ORDR_STAT_ID
  AND h.SORC_ID = a.SORC_ID
  AND {{LOOKUP}}
ORDER BY e.LAST_UPDT_DATE DESC`;

const OPEN_TASKS_SQL = `SELECT TSK.TASK_ID, TSK.ORDR_NMBR, D.ORDR_TYPE, SSM.SUB_ORDR_TYPE, TSK.TASK_STAT_ID, TSM.TASK_STAT, TSK.INTF_ID, TSK.TASK_GRUP, TSK.STRT_TMST, TSK.END_TMST, TSK.PRTY_ID,
       (SELECT T.TASK_RESP_STAT FROM OMUS01S2.TASK_RESPONSE_STATUS@ATOMRPT T
         WHERE T.TASK_RESP_ID = (SELECT MAX(J.TASK_RESP_ID) FROM OMUS01S2.TASK_RESPONSE_STATUS@ATOMRPT J
                                  WHERE J.TASK_ID = TSK.TASK_ID AND J.ORDR_NMBR = TSK.ORDR_NMBR)) AS RESPONSES,
       (SELECT T.FAULT_DESC FROM OMUS01S2.TASK_RESPONSE_STATUS@ATOMRPT T
         WHERE T.TASK_RESP_ID = (SELECT MAX(J.TASK_RESP_ID) FROM OMUS01S2.TASK_RESPONSE_STATUS@ATOMRPT J
                                  WHERE J.TASK_ID = TSK.TASK_ID AND J.ORDR_NMBR = TSK.ORDR_NMBR)) AS RESP_DESC
FROM OMUS01S2.TASKS@ATOMRPT TSK, OMUS01S2.ORDER_TYPE_MTDT@ATOMRPT D, OMUS01S2.SUBORDER_TYPE_MTDT@ATOMRPT SSM, OMUS01S2.TASK_STATUS_MTDT@ATOMRPT TSM
WHERE TSK.ORDR_TYPE_ID = D.ORDR_TYPE_ID
  AND TSK.SUB_ORDR_TYPE_ID = SSM.SUB_ORDR_TYPE_ID
  AND TSK.TASK_STAT_ID = TSM.TASK_STAT_ID
  AND TSK.TASK_STAT_ID IN (2, 4)
  AND TSK.ORDR_NMBR IN (
    SELECT a.ORDR_NMBR
    FROM omus01s2.ORDERS@ATOMRPT a, omus01s2.SUBORDERS@ATOMRPT e
    WHERE a.ORDR_NMBR = e.ORDR_NMBR
      AND A.ORDR_STAT_ID NOT IN (3, 1)
      AND {{LOOKUP}}
  )`;

function defaultQueries() {
  return [
    { id: 'order-detail', name: 'Order detail', sql: ORDER_DETAIL_SQL, enabled: true, section: 'order' },
    { id: 'open-tasks', name: 'Open tasks', sql: OPEN_TASKS_SQL, enabled: true, section: 'order' },
  ];
}

function assertReadQuery(sql) {
  const text = String(sql || '').trim().replace(/;+\s*$/, '');
  if (!text) {
    const error = new Error('SQL is required');
    error.status = 400;
    throw error;
  }
  if (text.includes(';')) {
    const error = new Error('Use a single SELECT. Do not chain statements.');
    error.status = 400;
    throw error;
  }
  if (!/^(select|with)\b/i.test(text)) {
    const error = new Error('Only a SELECT query is allowed for Order Lookup.');
    error.status = 400;
    throw error;
  }
  if (/\b(insert|update|delete|merge|drop|alter|truncate|grant|revoke|create|begin|declare|call|execute)\b/i.test(text)) {
    const error = new Error('Only a SELECT query is allowed for Order Lookup.');
    error.status = 400;
    throw error;
  }
  return text;
}

function cleanQueries(input) {
  if (!Array.isArray(input)) return defaultQueries();
  const cleaned = input
    .map((item) => {
      const source = item && typeof item === 'object' ? item : {};
      const name = String(source.name || '').trim().slice(0, 60);
      const sql = String(source.sql || '').trim();
      if (!name || !sql) return null;
      if (!/\{\{\s*LOOKUP\s*\}\}/i.test(sql)) {
        const error = new Error(`"${name}" needs {{LOOKUP}} where the pasted value filter goes.`);
        error.status = 400;
        throw error;
      }
      assertReadQuery(sql.replace(/\{\{\s*LOOKUP\s*\}\}/gi, '1 = 1'));
      const section = SECTIONS[String(source.section || 'order').trim()] ? String(source.section || 'order').trim() : 'order';
      return {
        id: String(source.id || uid()).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || uid(),
        name,
        sql: sql.replace(/;+\s*$/, ''),
        enabled: source.enabled === false ? false : true,
        section,
      };
    })
    .filter(Boolean)
    .slice(0, 12);
  return cleaned;
}

function cleanId(value) {
  return String(value || '').trim().slice(0, 40);
}

function jobIdFrom(value) {
  if (value && typeof value === 'object') return cleanId(value.job_id);
  return cleanId(value);
}

function udpJobMap(udp) {
  const savedJobs = udp && udp.jobs && typeof udp.jobs === 'object' ? udp.jobs : null;
  const legacy = jobIdFrom(udp && udp.job_id);
  if (!savedJobs) {
    return { DPD: legacy, BILLABLE_ID: legacy, SERVICE_ID: legacy };
  }
  return {
    DPD: jobIdFrom(savedJobs.DPD) || jobIdFrom(savedJobs.DPO),
    BILLABLE_ID: jobIdFrom(savedJobs.BILLABLE_ID),
    SERVICE_ID: jobIdFrom(savedJobs.SERVICE_ID),
  };
}

function readConfig() {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(SETTINGS_KEY);
  const empty = { queries: defaultQueries(), udp: { jobs: { DPD: '', BILLABLE_ID: '', SERVICE_ID: '' } }, fx: { procedure_id: '' } };
  if (!row || !row.value) return empty;
  try {
    const parsed = JSON.parse(row.value);
    const queries = cleanQueries(parsed && parsed.queries).filter((item) => (item.section || 'order') === 'order');
    return {
      queries,
      udp: { jobs: udpJobMap(parsed && parsed.udp) },
      fx: { procedure_id: cleanId(parsed && parsed.fx && parsed.fx.procedure_id) },
    };
  } catch (err) {
    if (err.status) throw err;
    return empty;
  }
}

function saveConfig(input) {
  const source = input && typeof input === 'object' ? input : {};
  const queries = cleanQueries(source.queries).map((item) => ({ ...item, section: 'order' }));
  const next = {
    queries,
    udp: { jobs: udpJobMap(source.udp) },
    fx: { procedure_id: cleanId(source.fx && source.fx.procedure_id) },
  };
  for (const [field, jobId] of Object.entries(next.udp.jobs)) {
    if (!jobId) continue;
    const job = db.prepare("SELECT id FROM clearance_jobs WHERE id = ? AND COALESCE(section, 'reco') = 'automation'").get(jobId);
    if (!job) {
      const label = SECTIONS.udp.fields[field] ? SECTIONS.udp.fields[field].label : field;
      const error = new Error(`Choose an Automation SOP for ${label}.`);
      error.status = 400;
      throw error;
    }
  }
  if (next.fx.procedure_id) {
    const proc = db.prepare('SELECT id FROM repush_procedures WHERE id = ?').get(next.fx.procedure_id);
    if (!proc) {
      const error = new Error('Choose a stored procedure for Siebel / FX status.');
      error.status = 400;
      throw error;
    }
  }
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(SETTINGS_KEY, JSON.stringify(next));
  return presentConfig(next);
}

function namedJob(jobId) {
  if (!jobId) return { job_id: '', job_name: '' };
  const job = db.prepare('SELECT id, name FROM clearance_jobs WHERE id = ?').get(jobId);
  return job ? { job_id: job.id, job_name: job.name } : { job_id: '', job_name: '' };
}

function presentConfig(config) {
  const jobs = {
    DPD: namedJob(config.udp.jobs.DPD),
    BILLABLE_ID: namedJob(config.udp.jobs.BILLABLE_ID),
    SERVICE_ID: namedJob(config.udp.jobs.SERVICE_ID),
  };
  const proc = config.fx.procedure_id
    ? db.prepare('SELECT id, name, enabled FROM repush_procedures WHERE id = ?').get(config.fx.procedure_id)
    : null;
  return {
    queries: config.queries,
    udp: { job_id: jobs.DPD.job_id, job_name: jobs.DPD.job_name, jobs },
    fx: {
      procedure_id: proc ? proc.id : '',
      procedure_name: proc ? proc.name : '',
      enabled: proc ? proc.enabled !== 0 : false,
    },
  };
}

function queryById(id) {
  return readConfig().queries.find((item) => item.id === id && item.enabled !== false) || null;
}

function sectionOf(id) {
  return SECTIONS[id] || SECTIONS.order;
}

function publicSections() {
  return Object.values(SECTIONS).map((section) => ({
    id: section.id,
    label: section.label,
    fields: Object.entries(section.fields).map(([id, field]) => ({
      id,
      label: field.label,
      column: field.predicate.split('=')[0].trim(),
    })),
  }));
}

function applyLookup(sql, field, sectionId) {
  const section = sectionOf(sectionId);
  const spec = section.fields[field];
  if (!spec) {
    const error = new Error(`Choose a ${section.label} field.`);
    error.status = 400;
    throw error;
  }
  if (!/\{\{\s*LOOKUP\s*\}\}/i.test(sql)) {
    const error = new Error('This query has no {{LOOKUP}} placeholder.');
    error.status = 400;
    throw error;
  }
  return assertReadQuery(sql.replace(/\{\{\s*LOOKUP\s*\}\}/gi, spec.predicate));
}

module.exports = {
  SECTIONS,
  LOOKUP_FIELDS,
  publicSections,
  readConfig,
  saveConfig,
  presentConfig,
  queryById,
  applyLookup,
};
