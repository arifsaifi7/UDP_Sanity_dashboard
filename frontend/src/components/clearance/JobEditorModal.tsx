import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import {
  Plus,
  Save,
  Trash2,
  Info,
  Terminal,
  Equal,
  Wand2,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Copy as CopyIcon,
  Database,
} from 'lucide-react';
import api from '../../lib/api';
import Modal from '../Modal';
import CronBuilder from './CronBuilder';
import CurlImporter, { type CurlImport } from './CurlImporter';
import EndpointUrlEditor from './EndpointUrlEditor';
import type {
  ClearanceJob,
  ClearanceSqlStep,
  DbConnection,
  EndpointRoute,
  HealBranch,
  HealRules,
} from '../../lib/types';

export default function JobEditorModal({
  initial,
  sectionLabel = 'Reco and Healing',
  onClose,
  onSaved,
}: {
  initial: Partial<ClearanceJob>;
  sectionLabel?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<Partial<ClearanceJob>>(initial);
  const [connections, setConnections] = useState<DbConnection[]>([]);
  const [saving, setSaving] = useState(false);
  const [curlOpen, setCurlOpen] = useState(false);

  useEffect(() => {
    api
      .get<DbConnection[]>('/connections')
      .then((r) => setConnections(r.data))
      .catch(() => {});
  }, []);

  const set = (patch: Partial<ClearanceJob>) => setForm({ ...form, ...patch });

  const applyCurl = (imp: CurlImport) => {
    // Merge headers: incoming wins, but keep any existing keys not in imp
    const existingHeaders =
      form.headers && typeof form.headers === 'object' ? form.headers : {};
    const mergedHeaders = { ...existingHeaders, ...imp.headers };
    set({
      http_method: imp.method || form.http_method || 'POST',
      endpoint_url: imp.url,
      headers: mergedHeaders,
      request_body_template: imp.body || form.request_body_template || '',
    });
  };

  const save = async () => {
    const healBranches = form.section === 'heal' ? form.heal_rules?.branches || [] : [];
    const elseSkips = healBranches.length > 0 && form.heal_rules?.else_action === 'skip';
    if (healBranches.length) {
      for (const branch of healBranches) {
        const name = branch.label?.trim() || 'If';
        if (!branch.conditions?.some((item) => item.sql && item.sql.trim())) {
          toast.error(`${name} needs at least one SELECT`);
          return;
        }
        if (!branch.skip_http && !(branch.endpoint_url || '').trim()) {
          toast.error(`${name} needs an HTTPS address, or tick Skip this HTTP call`);
          return;
        }
      }
    }
    if (!form.name || !form.connection_id || !form.select_query || (!form.skip_http && !elseSkips && !form.endpoint_url)) {
      toast.error(
        form.skip_http || elseSkips
          ? 'Fill Name, Connection, and Select query'
          : 'Fill Name, Connection, Select query, Endpoint URL'
      );
      return;
    }
    setSaving(true);
    try {
      if (form.id) {
        await api.put(`/clearance-jobs/${form.id}`, form);
      } else {
        await api.post('/clearance-jobs', form);
      }
      toast.success('Saved');
      onSaved();
    } catch (e: any) {
      toast.error(e.response?.data?.error || e.message);
    } finally {
      setSaving(false);
    }
  };

  const loadTemplate = (kind: 'unbar-status2' | 'unbar-21-6') => {
    if (kind === 'unbar-status2') {
      set({
        name: 'BLACK_PARTIAL_UNBARRINF_STATUS_2',
        description:
          'Sets status=6, re-pushes to Camunda, then marks status=2 on success',
        target_system: 'BLACK_PARTIAL_UNBARRINF_STATUS_2',
        select_query: `SELECT dunning_profile_id,
       dunning_status_id,
       billable_account_id,
       policy_id,
       bar_wf_process_inst_id,
       bar_task_inst_id,
       unbar_wf_process_inst_id,
       unbar_task_inst_id,
       unbar_count,
       bar_count
  FROM BLACK_PARTIAL_UNBARRINF_STATUS_2
 WHERE dunning_profile_id NOT IN (
       SELECT dunning_profile_id
         FROM TMP_BLACK_PARTIAL_UNBARRINF_STATUS_2
        WHERE REPUSH = 'S'
 )`,
        required_field: 'UNBAR_WF_PROCESS_INST_ID',
        endpoint_url:
          'http://blackunbarring-udp-prod.india.airtel.itm/action/createOrder',
        http_method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        request_body_template: JSON.stringify(
          {
            camundaDunningRequest: {
              dunningProfileId: '${DUNNING_PROFILE_ID}',
              customerId: '${BILLABLE_ACCOUNT_ID}',
              processInstanceId: '${UNBAR_WF_PROCESS_INST_ID}',
              taskInstanceId: '1234',
              policyId: '${POLICY_ID}',
              dunningEventType: 'UNBARRING',
              profileLob: 'BLACK',
              bulkRequest: false,
              reco: false,
              ptp: false,
            },
          },
          null,
          2
        ),
        before_count_query: `SELECT COUNT(*) FROM BLACK_PARTIAL_UNBARRINF_STATUS_2
 WHERE dunning_profile_id NOT IN (
       SELECT dunning_profile_id
         FROM TMP_BLACK_PARTIAL_UNBARRINF_STATUS_2
        WHERE REPUSH = 'S'
 )`,
        after_count_query: `SELECT COUNT(*) FROM TMP_BLACK_PARTIAL_UNBARRINF_STATUS_2
 WHERE TRGT_SYS = 'BLACK_PARTIAL_UNBARRINF_STATUS_2'
   AND REPUSH = 'S'`,
        pre_sql: [
          {
            description: 'Mark profile as processing (status=6)',
            sql: `UPDATE UDP_USER.DUNNING_profile_details@udp_prod
   SET dunning_status_id = 6, end_date = NULL
 WHERE dunning_profile_id = :dpid`,
            binds: { dpid: 'DUNNING_PROFILE_ID' },
          },
          {
            description: 'Mark service as processing (status=6)',
            sql: `UPDATE UDP_USER.service_details@udp_prod
   SET dunning_status_id = 6
 WHERE dunning_profile_id = :dpid`,
            binds: { dpid: 'DUNNING_PROFILE_ID' },
          },
        ],
        post_success_sql: [
          {
            description: 'Mark profile as done (status=2)',
            sql: `UPDATE UDP_USER.DUNNING_profile_details@udp_prod
   SET dunning_status_id = 2, end_date = SYSDATE
 WHERE dunning_profile_id = :dpid`,
            binds: { dpid: 'DUNNING_PROFILE_ID' },
          },
          {
            description: 'Mark service as done (status=2)',
            sql: `UPDATE UDP_USER.service_details@udp_prod
   SET dunning_status_id = 2
 WHERE dunning_profile_id = :dpid`,
            binds: { dpid: 'DUNNING_PROFILE_ID' },
          },
          {
            description: 'Insert into TMP tracker',
            sql: `INSERT INTO TMP_BLACK_PARTIAL_UNBARRINF_STATUS_2
    (dunning_profile_id, dunning_status_id, billable_account_id, policy_id,
     bar_wf_process_inst_id, bar_task_inst_id, unbar_wf_process_inst_id,
     unbar_task_inst_id, unbar_count, bar_count, REPUSH_TIME, TRGT_SYS)
 VALUES (:1, :2, :3, :4, :5, :6, :7, :8, :9, :10, SYSDATE, 'BLACK_PARTIAL_UNBARRINF_STATUS_2')`,
            binds: [
              'DUNNING_PROFILE_ID',
              'DUNNING_STATUS_ID',
              'BILLABLE_ACCOUNT_ID',
              'POLICY_ID',
              'BAR_WF_PROCESS_INST_ID',
              'BAR_TASK_INST_ID',
              'UNBAR_WF_PROCESS_INST_ID',
              'UNBAR_TASK_INST_ID',
              'UNBAR_COUNT',
              'BAR_COUNT',
            ],
          },
          {
            description: 'Mark REPUSH=S in TMP',
            sql: `UPDATE TMP_BLACK_PARTIAL_UNBARRINF_STATUS_2
   SET REPUSH = 'S',
       REPUSH_TIME = SYSDATE,
       TRGT_SYS = 'BLACK_PARTIAL_UNBARRINF_STATUS_2'
 WHERE dunning_profile_id = :dpid`,
            binds: { dpid: 'DUNNING_PROFILE_ID' },
          },
        ],
      });
    } else {
      set({
        name: 'BLACK_PARTIAL_UNBARRING_21_6',
        description: 'Re-pushes barring/unbarring orders through Camunda',
        target_system: 'BLACK_PARTIAL_UNBARRING_21_6',
        select_query: `SELECT dunning_profile_id,
       dunning_status_id,
       billable_account_id,
       policy_id,
       bar_wf_process_inst_id,
       bar_task_inst_id,
       unbar_wf_process_inst_id,
       unbar_task_inst_id,
       unbar_count,
       bar_count
  FROM BLACK_PARTIAL_UNBARRING_21_6
 WHERE dunning_profile_id NOT IN (
       SELECT dunning_profile_id
         FROM TMP_BLACK_PARTIAL_UNBARRINF_STATUS_2
        WHERE REPUSH = 'S'
 )`,
        required_field: 'BAR_WF_PROCESS_INST_ID',
        endpoint_url:
          'http://blackunbarring-udp-prod.india.airtel.itm/action/createOrder',
        http_method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        request_body_template: JSON.stringify(
          {
            camundaDunningRequest: {
              dunningProfileId: '${DUNNING_PROFILE_ID}',
              customerId: '${BILLABLE_ACCOUNT_ID}',
              processInstanceId: '${BAR_WF_PROCESS_INST_ID}',
              taskInstanceId: '1234',
              policyId: '${POLICY_ID}',
              dunningEventType: 'UNBARRING',
              profileLob: 'BLACK',
              bulkRequest: false,
              reco: false,
              ptp: false,
            },
          },
          null,
          2
        ),
        before_count_query: `SELECT COUNT(*) FROM BLACK_PARTIAL_UNBARRING_21_6
 WHERE dunning_profile_id NOT IN (
       SELECT dunning_profile_id
         FROM TMP_BLACK_PARTIAL_UNBARRINF_STATUS_2
        WHERE REPUSH = 'S'
 )`,
        after_count_query: `SELECT COUNT(*) FROM TMP_BLACK_PARTIAL_UNBARRINF_STATUS_2
 WHERE TRGT_SYS = 'BLACK_PARTIAL_UNBARRING_21_6'
   AND REPUSH = 'S'`,
        pre_sql: [
          {
            description: 'Insert into TMP tracker before push',
            sql: `INSERT INTO TMP_BLACK_PARTIAL_UNBARRINF_STATUS_2
    (dunning_profile_id, dunning_status_id, billable_account_id, policy_id,
     bar_wf_process_inst_id, bar_task_inst_id, unbar_wf_process_inst_id,
     unbar_task_inst_id, unbar_count, bar_count, REPUSH_TIME, TRGT_SYS)
 VALUES (:1, :2, :3, :4, :5, :6, :7, :8, :9, :10, SYSDATE, 'BLACK_PARTIAL_UNBARRING_21_6')`,
            binds: [
              'DUNNING_PROFILE_ID',
              'DUNNING_STATUS_ID',
              'BILLABLE_ACCOUNT_ID',
              'POLICY_ID',
              'BAR_WF_PROCESS_INST_ID',
              'BAR_TASK_INST_ID',
              'UNBAR_WF_PROCESS_INST_ID',
              'UNBAR_TASK_INST_ID',
              'UNBAR_COUNT',
              'BAR_COUNT',
            ],
          },
        ],
        post_success_sql: [
          {
            description: 'Mark REPUSH=S in TMP',
            sql: `UPDATE TMP_BLACK_PARTIAL_UNBARRINF_STATUS_2
   SET REPUSH = 'S',
       REPUSH_TIME = SYSDATE,
       TRGT_SYS = 'BLACK_PARTIAL_UNBARRING_21_6'
 WHERE dunning_profile_id = :dpid`,
            binds: { dpid: 'DUNNING_PROFILE_ID' },
          },
        ],
      });
    }
    toast.success('Template loaded — review then Save');
  };

  const healBranches = form.section === 'heal' ? form.heal_rules?.branches || [] : [];
  const elseIsSkip = healBranches.length > 0 && form.heal_rules?.else_action === 'skip';
  const elsePrefix = healBranches.length > 0 ? 'Else — ' : '';

  return (
    <Modal
      open
      onClose={onClose}
      title={form.id ? `Edit Job — ${form.name}` : `New ${sectionLabel} Job`}
      width="max-w-6xl"
    >
      <div className="space-y-4">
        {!form.id && (
          <div className="rounded-md border border-brand-primary/20 bg-brand-primary/5 p-3">
            <div className="text-xs font-semibold text-slate-700 mb-1">
              Quick start — load a template based on the Python scripts:
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                className="btn-secondary"
                onClick={() => loadTemplate('unbar-status2')}
              >
                BLACK_PARTIAL_UNBARRINF_STATUS_2
              </button>
              <button
                className="btn-secondary"
                onClick={() => loadTemplate('unbar-21-6')}
              >
                BLACK_PARTIAL_UNBARRING_21_6
              </button>
            </div>
          </div>
        )}

        {/* ── Basics ─────────────────────────────────────────────────── */}
        <Section title="Basics">
          <div className="grid grid-cols-12 gap-3">
            <div className="col-span-6">
              <label className="label">Job name *</label>
              <input
                className="input"
                value={form.name || ''}
                onChange={(e) => set({ name: e.target.value })}
                placeholder="e.g. BLACK_PARTIAL_UNBARRING_21_6"
              />
            </div>
            <div className="col-span-6">
              <label className="label">Target system (TRGT_SYS) *</label>
              <input
                className="input"
                value={form.target_system || ''}
                onChange={(e) => set({ target_system: e.target.value })}
                placeholder="Same string that goes into TRGT_SYS column"
              />
            </div>
            <div className="col-span-6">
              <label className="label">Oracle connection *</label>
              <select
                className="input"
                value={form.connection_id || ''}
                onChange={(e) => set({ connection_id: e.target.value })}
              >
                <option value="">— pick a connection —</option>
                {connections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} — {c.host}:{c.port}/{c.service_name}
                  </option>
                ))}
              </select>
            </div>
            <div className="col-span-6">
              <label className="label">Description</label>
              <input
                className="input"
                value={form.description || ''}
                onChange={(e) => set({ description: e.target.value })}
                placeholder="Optional — shown on the job list"
              />
            </div>
          </div>
        </Section>

        {/* ── SELECT query ───────────────────────────────────────────── */}
        <Section title="Select query">
          <div className="text-[11px] text-slate-500 mb-1">
            Every row returned becomes one clearance iteration. Column names
            (uppercase) can be referenced later with{' '}
            <code>{'${COLUMN_NAME}'}</code> placeholders. To run one account or
            DPD, put a named placeholder in the query, such as{' '}
            <code>SERVICE_ID IN (:account)</code> or <code>DPD = :dpd</code>. An
            input for that name appears on the job.
          </div>
          <textarea
            className="input font-mono text-xs h-40"
            value={form.select_query || ''}
            onChange={(e) => set({ select_query: e.target.value })}
            placeholder="SELECT ... FROM ... WHERE ..."
          />
          <div className="grid grid-cols-12 gap-3 mt-3">
            <div className="col-span-6">
              <label className="label">Required field (skip if null)</label>
              <input
                className="input"
                value={form.required_field || ''}
                onChange={(e) => set({ required_field: e.target.value })}
                placeholder="e.g. UNBAR_WF_PROCESS_INST_ID"
              />
            </div>
            <div className="col-span-3">
              <label className="label">Max rows per run</label>
              <input
                className="input"
                type="number"
                min={1}
                value={form.max_rows ?? 100}
                onChange={(e) =>
                  set({ max_rows: parseInt(e.target.value || '0') || 100 })
                }
              />
            </div>
          </div>
        </Section>

        {form.section === 'heal' ? (
          <HealRulesEditor
            value={form.heal_rules || { branches: [], else_action: 'default' }}
            selectQuery={form.select_query || ''}
            onChange={(heal_rules) => set({ heal_rules })}
            onChangeSelectQuery={(select_query) => set({ select_query })}
          />
        ) : null}

        {/* ── Order counts (before / after) — not used on Heal SOP ──── */}
        {form.section === 'heal' ? null : (
        <Section title="Order counts (before / after run)">
          <div className="text-[11px] text-slate-500 mb-2">
            Powers the two click-buttons in the Order Clearance list. Each
            query must return a single number (e.g.{' '}
            <code>SELECT COUNT(*) FROM …</code>).
          </div>
          <div className="grid grid-cols-12 gap-3">
            <div className="col-span-6">
              <div className="flex items-center justify-between mb-0.5">
                <label className="label !mb-0">
                  Before — pending orders
                </label>
                <button
                  className="text-[10px] text-brand-primary hover:underline"
                  type="button"
                  onClick={() =>
                    set({
                      before_count_query:
                        form.select_query &&
                        `SELECT COUNT(*) FROM (\n${form.select_query
                          .trim()
                          .replace(/;+\s*$/, '')}\n)`,
                    })
                  }
                >
                  Auto-derive from SELECT
                </button>
              </div>
              <textarea
                className="input font-mono text-xs h-28"
                value={form.before_count_query || ''}
                onChange={(e) => set({ before_count_query: e.target.value })}
                placeholder={
                  'Leave blank to auto-wrap SELECT COUNT(*) FROM ( <your select_query> )'
                }
              />
            </div>
            <div className="col-span-6">
              <label className="label">After — cleared orders</label>
              <textarea
                className="input font-mono text-xs h-28"
                value={form.after_count_query || ''}
                onChange={(e) => set({ after_count_query: e.target.value })}
                placeholder={
                  "SELECT COUNT(*) FROM TMP_TABLE WHERE TRGT_SYS = 'YOUR_TARGET' AND REPUSH = 'S'"
                }
              />
            </div>
          </div>
        </Section>
        )}

        {healBranches.length > 0 && (
          <div className="text-xs text-slate-600 px-1">
            {elseIsSkip
              ? 'Else is set to skip the order, so the HTTP call and SQL steps below are not used.'
              : 'Else — the HTTP call and SQL steps below run when no if above matches.'}
          </div>
        )}

        <div className={`space-y-4 ${elseIsSkip ? 'opacity-60' : ''}`}>
        {/* ── HTTP endpoint ──────────────────────────────────────────── */}
        <Section
          title={`${elsePrefix}HTTP endpoint (one call per row)`}
          right={
            form.skip_http ? null : (
            <button
              type="button"
              className="text-[11px] flex items-center gap-1 text-brand-primary hover:underline"
              onClick={() => setCurlOpen((v) => !v)}
            >
              <Terminal size={12} />
              {curlOpen ? 'Hide cURL import' : 'Import from cURL'}
            </button>
            )
          }
        >
          <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-800 mb-1">
            <input
              type="checkbox"
              checked={!!form.skip_http}
              onChange={(e) => set({ skip_http: e.target.checked })}
            />
            Skip this HTTP call
          </label>
          <p className="text-[11px] text-slate-500 mb-3">
            Tick this when the flow only needs the SQL steps. Each row runs the pre-flight SQL,
            then the post-success SQL. No request is sent.
          </p>
          <CurlImporter
            open={curlOpen && !form.skip_http}
            onClose={() => setCurlOpen(false)}
            onApply={applyCurl}
          />
          <div className={`grid grid-cols-12 gap-3 ${form.skip_http ? 'opacity-50 pointer-events-none' : ''}`}>
            <div className="col-span-2">
              <label className="label">Method</label>
              <select
                className="input"
                value={form.http_method || 'POST'}
                onChange={(e) => set({ http_method: e.target.value })}
              >
                <option>POST</option>
                <option>PUT</option>
                <option>PATCH</option>
                <option>GET</option>
                <option>DELETE</option>
              </select>
            </div>
            <div className="col-span-10">
              <EndpointUrlEditor
                value={form.endpoint_url || ''}
                onChange={(url) => set({ endpoint_url: url })}
              />
            </div>
            <div className="col-span-12">
              <EndpointRoutesEditor
                selectQuery={form.select_query || ''}
                defaultUrl={form.endpoint_url || ''}
                routeColumn={form.route_column || ''}
                routes={(form.endpoint_routes as EndpointRoute[]) || []}
                onChangeColumn={(c) => set({ route_column: c })}
                onChangeRoutes={(r) =>
                  set({ endpoint_routes: r.length ? r : null })
                }
                onChangeSelectQuery={(sql) => set({ select_query: sql })}
              />
            </div>
            <div className="col-span-12">
              <label className="label">Headers (JSON)</label>
              <textarea
                className="input font-mono text-xs h-20"
                value={
                  form.headers && typeof form.headers === 'object'
                    ? JSON.stringify(form.headers, null, 2)
                    : (form.headers as any) || ''
                }
                onChange={(e) => {
                  try {
                    set({ headers: JSON.parse(e.target.value || '{}') });
                  } catch {
                    set({ headers: e.target.value as any });
                  }
                }}
              />
            </div>
            <div className="col-span-12">
              <label className="label flex items-center gap-2">
                Request body (JSON template)
                <span className="text-[10px] text-slate-400 flex items-center gap-1">
                  <Info size={11} /> use{' '}
                  <code className="bg-slate-100 rounded px-1">
                    {'${COLUMN_NAME}'}
                  </code>{' '}
                  placeholders — column names from the SELECT above.
                </span>
              </label>
              <textarea
                className="input font-mono text-xs h-56"
                value={form.request_body_template || ''}
                onChange={(e) =>
                  set({ request_body_template: e.target.value })
                }
                placeholder={
                  '{\n  "customerId": "${BILLABLE_ACCOUNT_ID}",\n  "processInstanceId": "${UNBAR_WF_PROCESS_INST_ID}"\n}'
                }
              />
            </div>
          </div>
        </Section>

        {/* ── Pre-SQL & Post-Success SQL ─────────────────────────────── */}
        <SqlStepsEditor
          title={`${elsePrefix}Pre-flight SQL steps`}
          hint="Run before the HTTP call, per row, then commit so the service can see the change. For WHERE dunning_profile_id = :1, map :1 to DUNNING_PROFILE_ID."
          value={form.pre_sql || []}
          onChange={(v) => set({ pre_sql: v })}
        />
        <SqlStepsEditor
          title={`${elsePrefix}Post-success SQL steps`}
          hint={
            form.skip_http
              ? 'Runs after the pre-flight SQL. This job does not call the HTTP endpoint.'
              : "Run only when the HTTP response is 2xx. Great for status='done' updates and TMP tracker inserts."
          }
          value={form.post_success_sql || []}
          onChange={(v) => set({ post_success_sql: v })}
        />
        </div>

        {/* ── Schedule ───────────────────────────────────────────────── */}
        <Section title="Schedule">
          <div className="grid grid-cols-12 gap-3 items-end">
            <div className="col-span-4">
              <label className="label">Trigger</label>
              <select
                className="input"
                value={form.schedule_type || 'manual'}
                onChange={(e) =>
                  set({ schedule_type: e.target.value as any })
                }
              >
                <option value="manual">Manual only</option>
                <option value="interval">Every N minutes</option>
                <option value="cron">Cron (min · hour · day · month · weekday)</option>
              </select>
            </div>
            {form.schedule_type === 'interval' && (
              <div className="col-span-4">
                <label className="label">Interval (minutes)</label>
                <input
                  className="input"
                  type="number"
                  min={1}
                  value={form.schedule_interval_minutes ?? 15}
                  onChange={(e) =>
                    set({
                      schedule_interval_minutes:
                        parseInt(e.target.value || '0') || 15,
                    })
                  }
                />
              </div>
            )}
            <div className="col-span-4 flex items-center gap-2 pb-2">
              <input
                id="enabled"
                type="checkbox"
                checked={form.enabled !== false}
                onChange={(e) => set({ enabled: e.target.checked })}
              />
              <label htmlFor="enabled" className="text-sm text-slate-700">
                Enabled
              </label>
            </div>
          </div>
          {form.schedule_type === 'cron' && (
            <div className="mt-3">
              <CronBuilder
                value={form.schedule_cron || '*/15 * * * *'}
                onChange={(v) => set({ schedule_cron: v })}
              />
            </div>
          )}
        </Section>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
          <button className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" onClick={save} disabled={saving}>
            <Save size={14} /> {saving ? 'Saving…' : 'Save Job'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ─── small sub-components ────────────────────────────────────────────────

/** Extracts column names from a SQL SELECT list.
 *  Handles simple cases: `SELECT col1, col2, t.col3 AS alias FROM ...`.
 *  Returns UPPERCASE names (matching Oracle's convention). */
function detectSelectColumns(sql: string): string[] {
  if (!sql) return [];
  const m = sql.match(/select\s+([\s\S]+?)\s+from\s+/i);
  if (!m) return [];
  const list = m[1];
  // Cheap: split on commas at depth 0 (ignore commas inside parens like COUNT(a,b))
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const c of list) {
    if (c === '(') depth++;
    else if (c === ')') depth--;
    if (c === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else cur += c;
  }
  if (cur.trim()) parts.push(cur);
  return parts
    .map((p) => {
      const t = p.trim();
      // Handle "col AS alias" / "col alias"
      const asMatch = t.match(/\s+as\s+([A-Za-z_][A-Za-z0-9_]*)\s*$/i);
      if (asMatch) return asMatch[1];
      // Handle "table.col"
      const dotMatch = t.match(/([A-Za-z_][A-Za-z0-9_]*)\s*$/);
      if (dotMatch) return dotMatch[1];
      return t;
    })
    .map((s) => s.toUpperCase())
    .filter((s) => s && s !== '*');
}

/** Inject a column into the SELECT list right before FROM if it isn't there.
 *  Best-effort — leaves the rest of the query untouched. Case-insensitive. */
function patchSelectToInclude(sql: string, col: string): string {
  if (!sql || !col) return sql;
  if (detectSelectColumns(sql).includes(col.toUpperCase())) return sql;
  const m = sql.match(/(select\s+)([\s\S]+?)(\s+from\s+)/i);
  if (!m) return sql;
  const [full, kw, list, fromKw] = m;
  const patched = `${kw}${list.trimEnd()}, ${col}${fromKw}`;
  return sql.replace(full, patched);
}

function EndpointRoutesEditor({
  selectQuery,
  defaultUrl,
  routeColumn,
  routes,
  onChangeColumn,
  onChangeRoutes,
  onChangeSelectQuery,
}: {
  selectQuery: string;
  defaultUrl: string;
  routeColumn: string;
  routes: EndpointRoute[];
  onChangeColumn: (c: string) => void;
  onChangeRoutes: (r: EndpointRoute[]) => void;
  onChangeSelectQuery: (sql: string) => void;
}) {
  const [open, setOpen] = useState(routes.length > 0);
  const cols = detectSelectColumns(selectQuery);
  const hasCol = cols.includes((routeColumn || '').toUpperCase());
  const hasRoutes = routes.length > 0;

  const addRoute = () => {
    onChangeRoutes([...(routes || []), { value: '', url: '', label: '' }]);
  };
  const removeRoute = (i: number) => {
    const next = routes.slice();
    next.splice(i, 1);
    onChangeRoutes(next);
  };
  const updateRoute = (i: number, patch: Partial<EndpointRoute>) => {
    const next = routes.slice();
    next[i] = { ...next[i], ...patch };
    onChangeRoutes(next);
  };
  const seedLobPreset = () => {
    // Auto-patch SELECT to include LOB_ID if missing.
    if (!detectSelectColumns(selectQuery).includes('LOB_ID')) {
      const patched = patchSelectToInclude(selectQuery, 'LOB_ID');
      if (patched !== selectQuery) onChangeSelectQuery(patched);
    }
    onChangeColumn('LOB_ID');
    onChangeRoutes([
      { value: '1', label: 'Black', url: defaultUrl || '' },
      { value: '3', label: 'Telemedia', url: '' },
      { value: '4', label: 'Mobility', url: '' },
    ]);
    setOpen(true);
  };
  const addColumnToSelect = () => {
    if (!routeColumn) return;
    const patched = patchSelectToInclude(selectQuery, routeColumn);
    if (patched !== selectQuery) onChangeSelectQuery(patched);
  };

  return (
    <div className="rounded-md border border-dashed border-brand-primary/40 bg-brand-primary/5 p-2 mt-2">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className="flex items-center gap-2 text-xs font-semibold text-brand-primary hover:underline"
          onClick={() => setOpen((v) => !v)}
        >
          <ChevronDown
            size={12}
            className={open ? '' : '-rotate-90 transition-transform'}
          />
          Route by column value (one job → many LOB / tenant endpoints)
          {routes.length > 0 && (
            <span className="text-[10px] bg-brand-primary text-white rounded-full px-2 py-0.5">
              {routes.length} route{routes.length > 1 ? 's' : ''} on{' '}
              {routeColumn || '?'}
            </span>
          )}
        </button>
        {!open && routes.length === 0 && (
          <button
            type="button"
            className="text-[10px] text-slate-500 hover:text-brand-primary underline"
            onClick={seedLobPreset}
          >
            Quick-add LOB preset (1=Black, 3=Telemedia, 4=Mobility)
          </button>
        )}
      </div>

      {open && (
        <div className="mt-2 space-y-2">
          <div className="text-[11px] text-slate-600 leading-relaxed">
            For every row returned by the SELECT, look up the value in the
            chosen column and hit the matching URL below. If no route matches,
            the <b>default endpoint URL above</b> is used.{' '}
            <span className="text-amber-700">
              Make sure the column is included in your SELECT list
              (e.g. add <code className="font-mono bg-slate-100 px-1">LOB_ID</code>).
            </span>
          </div>

          {/* Red banner: routing column set, but not in SELECT list */}
          {hasRoutes && routeColumn && !hasCol && cols.length > 0 && (
            <div className="rounded-md border-2 border-red-400 bg-red-50 p-2.5 text-[11px] text-red-800 leading-relaxed flex items-start gap-2">
              <span className="text-sm">⚠</span>
              <div className="flex-1">
                <b>Routing column "{routeColumn}" is NOT in your SELECT list.</b>{' '}
                Every row will fall back to the default URL — none of your
                routes below will match. Your SELECT currently returns:{' '}
                <code className="font-mono bg-white px-1 rounded border border-red-200">
                  {cols.join(', ')}
                </code>
                .
                <div className="mt-1.5 flex gap-2">
                  <button
                    type="button"
                    className="text-white bg-red-600 hover:bg-red-700 rounded px-2 py-0.5 text-[10px] font-semibold"
                    onClick={addColumnToSelect}
                  >
                    ➕ Add "{routeColumn}" to my SELECT
                  </button>
                  <button
                    type="button"
                    className="text-red-700 hover:underline text-[10px]"
                    onClick={() => onChangeColumn('')}
                  >
                    or clear routing column
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Red banner: routing column probably wrong — route values don't look like column values */}
          {hasRoutes && routeColumn && hasCol && routes.every((r) => r.value && !isNaN(Number(r.value)) && Number(r.value) < 100) &&
            /BILLABLE|ACCOUNT|CUSTOMER|ORDER|WF|PROCESS|INSTANCE/i.test(routeColumn) && (
            <div className="rounded-md border-2 border-red-400 bg-red-50 p-2.5 text-[11px] text-red-800 leading-relaxed">
              <b>⚠ Possible mis-configuration:</b> your route values are small
              numbers ({routes.map((r) => r.value).filter(Boolean).join(', ')})
              but "{routeColumn}" usually holds large IDs. Are you sure the
              routing column shouldn't be{' '}
              <code className="font-mono bg-white px-1 rounded">LOB_ID</code>{' '}
              (or similar) instead?
            </div>
          )}

          <div className="grid grid-cols-12 gap-2 items-end">
            <div className="col-span-4">
              <label className="label !text-[10px]">Routing column</label>
              {cols.length > 0 ? (
                <select
                  className="input !py-1 !text-xs"
                  value={routeColumn || ''}
                  onChange={(e) => onChangeColumn(e.target.value)}
                >
                  <option value="">— none —</option>
                  {cols.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                  {routeColumn && !hasCol && (
                    <option value={routeColumn}>
                      {routeColumn}  (not in SELECT!)
                    </option>
                  )}
                </select>
              ) : (
                <input
                  className="input !py-1 !text-xs font-mono"
                  placeholder="e.g. LOB_ID"
                  value={routeColumn || ''}
                  onChange={(e) => onChangeColumn(e.target.value)}
                />
              )}
              {routeColumn && !hasCol && cols.length > 0 && (
                <div className="text-[10px] text-amber-700 mt-1">
                  ⚠ "{routeColumn}" is not in your SELECT list — add it or
                  routing will always fall back to the default URL.
                </div>
              )}
            </div>
            <div className="col-span-8 flex gap-2 justify-end">
              <button
                type="button"
                className="btn-ghost !py-1 !text-[11px]"
                onClick={seedLobPreset}
                title="Populate with the 3-LOB template"
              >
                LOB preset (1 / 3 / 4)
              </button>
              <button
                type="button"
                className="btn-primary !py-1 !text-[11px]"
                onClick={addRoute}
              >
                <Plus size={11} /> Add route
              </button>
            </div>
          </div>

          {routes.length === 0 ? (
            <div className="text-center py-4 border border-dashed border-slate-300 rounded-md text-[11px] text-slate-500">
              No routes yet — every row will use the default URL above.
              <br />
              Click <b>Add route</b> or <b>LOB preset</b> to configure per-value
              endpoints.
            </div>
          ) : (
            <div className="rounded border border-slate-200 bg-white overflow-hidden">
              <table className="w-full text-xs">
                <thead className="bg-slate-100 text-slate-600">
                  <tr>
                    <th className="text-left px-2 py-1 w-24">
                      {routeColumn || 'Value'} =
                    </th>
                    <th className="text-left px-2 py-1 w-28">
                      Label (optional)
                    </th>
                    <th className="text-left px-2 py-1">Endpoint URL</th>
                    <th className="w-8"></th>
                  </tr>
                </thead>
                <tbody>
                  {routes.map((r, i) => (
                    <tr key={i} className="border-t border-slate-100">
                      <td className="px-2 py-1">
                        <input
                          className="input !py-1 !text-xs font-mono"
                          placeholder="e.g. 1"
                          value={r.value ?? ''}
                          onChange={(e) =>
                            updateRoute(i, { value: e.target.value })
                          }
                        />
                      </td>
                      <td className="px-2 py-1">
                        <input
                          className="input !py-1 !text-xs"
                          placeholder="e.g. Black"
                          value={r.label ?? ''}
                          onChange={(e) =>
                            updateRoute(i, { label: e.target.value })
                          }
                        />
                      </td>
                      <td className="px-2 py-1">
                        <input
                          className="input !py-1 !text-xs font-mono"
                          placeholder="http://host/api/v1/workflow/test"
                          value={r.url ?? ''}
                          onChange={(e) =>
                            updateRoute(i, { url: e.target.value })
                          }
                        />
                      </td>
                      <td className="px-1 py-1 text-center">
                        <button
                          type="button"
                          className="text-slate-400 hover:text-red-600"
                          title="Delete route"
                          onClick={() => removeRoute(i)}
                        >
                          <Trash2 size={12} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const STATUS_23_PROFILE = `SELECT 1
  FROM UDP_USER.DUNNING_profile_details@udp_prod
 WHERE dunning_profile_id = :dpid
   AND dunning_status_id = 23`;

const STATUS_23_SERVICE = `SELECT 1
  FROM UDP_USER.service_details@udp_prod
 WHERE dunning_profile_id = :dpid
   AND dunning_status_id = 23`;

function blankBranch(): HealBranch {
  return {
    label: '',
    match: 'all',
    conditions: [{ sql: '', description: '', binds: { dpid: 'DUNNING_PROFILE_ID' } }],
    pre_sql: [],
    skip_http: false,
    http_method: 'POST',
    endpoint_url: '',
    headers: { 'Content-Type': 'application/json' },
    request_body_template: '',
    post_success_sql: [],
  };
}

const SERVICE_ID_SQL =
  'select SERVICE_ID from UDP_USER.service_details where DUNNING_PROFILE_ID=:DPD';
const SERVICE_ID_BINDS: Record<string, string> = { DPD: 'DUNNING_PROFILE_ID' };

function serviceActionBranch(): HealBranch {
  return {
    ...blankBranch(),
    label: 'Service validation needs action',
    match: 'all',
    skip_http: true,
    conditions: [
      {
        description: 'FAIL, GAP, or REVIEW in RECO4_SVC_VALID',
        sql: `SELECT valid_result, ops_remarks
  FROM RECO4_SVC_VALID
 WHERE service_id_in IN (
         SELECT SERVICE_ID
           FROM UDP_USER.service_details
          WHERE DUNNING_PROFILE_ID = :DPD
       )
   AND valid_result IN ('FAIL', 'GAP', 'REVIEW')`,
        binds: { ...SERVICE_ID_BINDS },
      },
    ],
  };
}

function status23Branch(): HealBranch {
  return {
    ...blankBranch(),
    label: 'Status 23 in both tables',
    match: 'all',
    conditions: [
      {
        description: 'Profile status is 23',
        sql: STATUS_23_PROFILE,
        binds: { dpid: 'DUNNING_PROFILE_ID' },
      },
      {
        description: 'Service status is 23',
        sql: STATUS_23_SERVICE,
        binds: { dpid: 'DUNNING_PROFILE_ID' },
      },
    ],
  };
}

function HealRulesEditor({
  value,
  selectQuery,
  onChange,
  onChangeSelectQuery,
}: {
  value: HealRules;
  selectQuery: string;
  onChange: (next: HealRules) => void;
  onChangeSelectQuery: (sql: string) => void;
}) {
  const branches = value.branches || [];
  const serviceOn = !!value.service_check?.enabled;
  const serviceSql = value.service_check?.sql?.trim() || SERVICE_ID_SQL;
  const serviceBinds = value.service_check?.binds || SERVICE_ID_BINDS;
  const serviceCheck = (patch: Partial<NonNullable<HealRules['service_check']>> = {}) => ({
    enabled: true,
    sql: serviceSql,
    binds: serviceBinds,
    ...patch,
  });

  const write = (next: HealBranch[]) => onChange({ ...value, branches: next });
  const update = (index: number, patch: Partial<HealBranch>) => {
    const next = branches.slice();
    next[index] = { ...next[index], ...patch };
    write(next);
  };
  const move = (index: number, dir: -1 | 1) => {
    const target = index + dir;
    if (target < 0 || target >= branches.length) return;
    const next = branches.slice();
    [next[index], next[target]] = [next[target], next[index]];
    write(next);
  };

  return (
    <Section
      title="Validation (if / else)"
      right={
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="btn-secondary !py-1 !text-xs"
            onClick={() => {
              onChange({
                ...value,
                service_check: serviceCheck(),
                branches: [...branches, serviceActionBranch()],
              });
            }}
          >
            Service needs action
          </button>
          <button type="button" className="btn-secondary !py-1 !text-xs" onClick={() => write([...branches, status23Branch()])}>
            Status 23 in two tables
          </button>
          <button type="button" className="btn-primary !py-1 !text-xs" onClick={() => write([...branches, blankBranch()])}>
            <Plus size={12} /> Add if
          </button>
        </div>
      }
    >
      <p className="text-[11px] text-slate-500 mb-3">
        The service query runs first. Each SERVICE_ID it returns is written to RECO4_SVC_VALID, and the if queries then read that table.
        A query matches when it returns a row.
        <code className="mx-1">COUNT(*)</code>
        matches when the number is above zero. The first matching if runs its own pre-flight SQL, then the HTTPS call, then the post-success SQL.
      </p>
      <div className="rounded-md border border-sky-200 bg-white p-3 mb-3 space-y-2">
        <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-800">
          <input
            type="checkbox"
            checked={serviceOn}
            onChange={(event) =>
              onChange({
                ...value,
                service_check: serviceCheck({ enabled: event.target.checked }),
              })
            }
          />
          Load service validation before the if checks
        </label>
        <p className="text-[11px] text-slate-500">
          For each order this query fetches SERVICE_ID. <code>:DPD</code> is the dunning profile on that order.
          Each id is passed to RECO4_SVC_VALID_PROC, which stores the profile, account, CU, tags, BDER, Siebel, overdue,
          workflow, and VALID_RESULT. Compile RECO4_SVC_VALID.sql once on this connection. A request body can use{' '}
          <code className="bg-slate-100 rounded px-1">{'${VALID_RESULT}'}</code> or{' '}
          <code className="bg-slate-100 rounded px-1">{'${OPS_REMARKS}'}</code>.
        </p>
        <div className={serviceOn ? '' : 'opacity-50 pointer-events-none'}>
          <label className="label">Service ID query</label>
          <textarea
            className="input font-mono text-xs h-20"
            value={serviceSql}
            spellCheck={false}
            onChange={(event) => onChange({ ...value, service_check: serviceCheck({ sql: event.target.value }) })}
          />
          <div className="mt-2">
            <BindsEditor
              sql={serviceSql}
              binds={serviceBinds}
              onChange={(binds) => onChange({ ...value, service_check: serviceCheck({ binds }) })}
            />
          </div>
        </div>
      </div>
      {branches.length === 0 ? (
        <div className="text-center py-6 border-2 border-dashed border-slate-200 rounded-md text-slate-500 text-xs">
          No if yet. Every order uses the pre-flight SQL, HTTPS call, and post-success SQL below.
        </div>
      ) : (
        <div className="space-y-3">
          {branches.map((branch, index) => {
            const conditions = branch.conditions || [];
            return (
              <div key={index} className="rounded-md border border-amber-200 bg-white p-3 space-y-3">
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-bold text-white bg-amber-600 rounded px-2 py-0.5 shrink-0">
                    {index === 0 ? 'IF' : 'ELSE IF'}
                  </span>
                  <input
                    className="input !py-1 !text-xs flex-1"
                    placeholder="Name, for example Status 23 in both tables"
                    value={branch.label || ''}
                    onChange={(event) => update(index, { label: event.target.value })}
                  />
                  <select
                    className="input !py-1 !text-xs !w-52"
                    value={branch.match === 'any' ? 'any' : 'all'}
                    onChange={(event) => update(index, { match: event.target.value === 'any' ? 'any' : 'all' })}
                  >
                    <option value="all">All queries must match</option>
                    <option value="any">Any query is enough</option>
                  </select>
                  <button className="btn-ghost !px-1.5 !py-1" title="Move up" disabled={index === 0} onClick={() => move(index, -1)}>
                    <ArrowUp size={12} />
                  </button>
                  <button
                    className="btn-ghost !px-1.5 !py-1"
                    title="Move down"
                    disabled={index === branches.length - 1}
                    onClick={() => move(index, 1)}
                  >
                    <ArrowDown size={12} />
                  </button>
                  <button className="btn-danger !px-2 !py-1" title="Remove this if" onClick={() => write(branches.filter((_, i) => i !== index))}>
                    <Trash2 size={12} />
                  </button>
                </div>

                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-700">When these queries match</div>
                  {conditions.map((condition, conditionIndex) => (
                    <div key={conditionIndex} className="rounded border border-slate-200 p-2 space-y-2">
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] font-bold text-slate-600 bg-slate-100 rounded px-2 py-0.5">
                          Query {conditionIndex + 1}
                        </span>
                        <input
                          className="input !py-1 !text-xs flex-1"
                          placeholder="What this check is for"
                          value={condition.description || ''}
                          onChange={(event) => {
                            const next = conditions.slice();
                            next[conditionIndex] = { ...condition, description: event.target.value };
                            update(index, { conditions: next });
                          }}
                        />
                        <button
                          className="btn-ghost !px-1.5 !py-1"
                          title="Remove query"
                          onClick={() => update(index, { conditions: conditions.filter((_, i) => i !== conditionIndex) })}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                      <textarea
                        className="input font-mono text-xs h-24"
                        placeholder={'SELECT 1 FROM <table>\n WHERE dunning_profile_id = :dpid\n   AND dunning_status_id = 23'}
                        value={condition.sql}
                        onChange={(event) => {
                          const next = conditions.slice();
                          next[conditionIndex] = { ...condition, sql: event.target.value };
                          update(index, { conditions: next });
                        }}
                      />
                      <BindsEditor
                        sql={condition.sql}
                        binds={condition.binds || {}}
                        onChange={(binds) => {
                          const next = conditions.slice();
                          next[conditionIndex] = { ...condition, binds };
                          update(index, { conditions: next });
                        }}
                      />
                    </div>
                  ))}
                  <button
                    type="button"
                    className="text-[11px] text-brand-primary hover:underline"
                    onClick={() =>
                      update(index, {
                        conditions: [...conditions, { sql: '', description: '', binds: { dpid: 'DUNNING_PROFILE_ID' } }],
                      })
                    }
                  >
                    Add another query to this if
                  </button>
                </div>

                <SqlStepsEditor
                  title="Then — pre-flight SQL"
                  hint="Runs only when this if matches, before the HTTPS call."
                  value={branch.pre_sql || []}
                  onChange={(pre_sql) => update(index, { pre_sql })}
                />

                <BranchHttpPanel
                  branch={branch}
                  selectQuery={selectQuery}
                  onChange={(patch) => update(index, patch)}
                  onChangeSelectQuery={onChangeSelectQuery}
                />

                <SqlStepsEditor
                  title="Then — post-success SQL"
                  hint={
                    branch.skip_http
                      ? 'Runs after the pre-flight SQL. This if does not call HTTPS.'
                      : 'Runs only when this if matched and the HTTPS response is 2xx.'
                  }
                  value={branch.post_success_sql || []}
                  onChange={(post_success_sql) => update(index, { post_success_sql })}
                />
              </div>
            );
          })}

          <div className="rounded-md border border-slate-300 bg-slate-50 p-3">
            <div className="text-[10px] font-bold text-white bg-slate-600 rounded px-2 py-0.5 inline-block mb-2">ELSE</div>
            <div className="space-y-1 text-sm text-slate-700">
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  checked={value.else_action !== 'skip'}
                  onChange={() => onChange({ ...value, else_action: 'default' })}
                />
                Run the pre-flight SQL, HTTPS call, and post-success SQL below
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  checked={value.else_action === 'skip'}
                  onChange={() => onChange({ ...value, else_action: 'skip' })}
                />
                Skip this order
              </label>
            </div>
          </div>
        </div>
      )}
    </Section>
  );
}

function BranchHttpPanel({
  branch,
  selectQuery,
  onChange,
  onChangeSelectQuery,
}: {
  branch: HealBranch;
  selectQuery: string;
  onChange: (patch: Partial<HealBranch>) => void;
  onChangeSelectQuery: (sql: string) => void;
}) {
  const [curlOpen, setCurlOpen] = useState(false);
  const applyCurl = (imp: CurlImport) => {
    const existing = branch.headers && typeof branch.headers === 'object' ? branch.headers : {};
    onChange({
      http_method: imp.method || branch.http_method || 'POST',
      endpoint_url: imp.url,
      headers: { ...existing, ...imp.headers },
      request_body_template: imp.body || branch.request_body_template || '',
    });
    setCurlOpen(false);
  };

  return (
    <div className="rounded-lg border border-slate-200 p-3 bg-slate-50/40">
      <div className="flex items-center justify-between mb-2 gap-2">
        <div className="text-sm font-semibold text-slate-800">Then — HTTPS call</div>
        {branch.skip_http ? null : (
          <button
            type="button"
            className="text-[11px] flex items-center gap-1 text-brand-primary hover:underline"
            onClick={() => setCurlOpen((open) => !open)}
          >
            <Terminal size={12} />
            {curlOpen ? 'Hide cURL import' : 'Import from cURL'}
          </button>
        )}
      </div>
      <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-800 mb-1">
        <input
          type="checkbox"
          checked={!!branch.skip_http}
          onChange={(event) => onChange({ skip_http: event.target.checked })}
        />
        Skip this HTTP call
      </label>
      <p className="text-[11px] text-slate-500 mb-3">
        Tick this when this if only needs the SQL steps. No request is sent.
      </p>
      <CurlImporter open={curlOpen && !branch.skip_http} onClose={() => setCurlOpen(false)} onApply={applyCurl} />
      <div className={`grid grid-cols-12 gap-3 ${branch.skip_http ? 'opacity-50 pointer-events-none' : ''}`}>
        <div className="col-span-2">
          <label className="label">Method</label>
          <select
            className="input"
            value={branch.http_method || 'POST'}
            onChange={(event) => onChange({ http_method: event.target.value })}
          >
            <option>POST</option>
            <option>PUT</option>
            <option>PATCH</option>
            <option>GET</option>
            <option>DELETE</option>
          </select>
        </div>
        <div className="col-span-10">
          <EndpointUrlEditor value={branch.endpoint_url || ''} onChange={(endpoint_url) => onChange({ endpoint_url })} />
        </div>
        <div className="col-span-12">
          <EndpointRoutesEditor
            selectQuery={selectQuery}
            defaultUrl={branch.endpoint_url || ''}
            routeColumn={branch.route_column || ''}
            routes={(branch.endpoint_routes as EndpointRoute[]) || []}
            onChangeColumn={(route_column) => onChange({ route_column })}
            onChangeRoutes={(routes) => onChange({ endpoint_routes: routes.length ? routes : null })}
            onChangeSelectQuery={onChangeSelectQuery}
          />
        </div>
        <div className="col-span-12">
          <label className="label">Headers (JSON)</label>
          <textarea
            className="input font-mono text-xs h-20"
            value={
              branch.headers && typeof branch.headers === 'object'
                ? JSON.stringify(branch.headers, null, 2)
                : (branch.headers as unknown as string) || ''
            }
            onChange={(event) => {
              try {
                onChange({ headers: JSON.parse(event.target.value || '{}') });
              } catch {
                onChange({ headers: event.target.value as unknown as Record<string, string> });
              }
            }}
          />
        </div>
        <div className="col-span-12">
          <label className="label flex items-center gap-2">
            Request body (JSON template)
            <span className="text-[10px] text-slate-400 flex items-center gap-1">
              <Info size={11} /> use{' '}
              <code className="bg-slate-100 rounded px-1">{'${COLUMN_NAME}'}</code> placeholders — column names from the
              SELECT above.
            </span>
          </label>
          <textarea
            className="input font-mono text-xs h-56"
            value={branch.request_body_template || ''}
            onChange={(event) => onChange({ request_body_template: event.target.value })}
            placeholder={'{\n  "customerId": "${BILLABLE_ACCOUNT_ID}",\n  "processInstanceId": "${UNBAR_WF_PROCESS_INST_ID}"\n}'}
          />
        </div>
      </div>
    </div>
  );
}

function Section({
  title,
  children,
  right,
}: {
  title: string;
  children: React.ReactNode;
  right?: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-slate-200 p-3 bg-slate-50/40">
      <div className="flex items-center justify-between mb-2">
        <div className="text-sm font-semibold text-slate-800">{title}</div>
        {right}
      </div>
      {children}
    </div>
  );
}

// ─── SQL step templates ─────────────────────────────────────────────────

type StepTemplate = {
  id: string;
  label: string;
  description: string;
  build: () => ClearanceSqlStep;
};

const STEP_TEMPLATES: StepTemplate[] = [
  {
    id: 'blank',
    label: 'Blank step',
    description: 'Empty step — write any SQL',
    build: () => ({ sql: '', binds: {}, description: '' }),
  },
  {
    id: 'update',
    label: 'UPDATE another table',
    description: 'Boilerplate UPDATE with :BILLABLE_ACCOUNT_ID bind',
    build: () => ({
      description: 'Update <TABLE_NAME>',
      sql: `UPDATE <TABLE_NAME>
   SET <COL> = <NEW_VALUE>
 WHERE BILLABLE_ACCOUNT_ID = :BILLABLE_ACCOUNT_ID`,
      binds: { BILLABLE_ACCOUNT_ID: 'BILLABLE_ACCOUNT_ID' },
    }),
  },
  {
    id: 'insert',
    label: 'INSERT into another table',
    description: 'Boilerplate INSERT with common columns',
    build: () => ({
      description: 'Insert into <TABLE_NAME>',
      sql: `INSERT INTO <TABLE_NAME>
    (BILLABLE_ACCOUNT_ID, TRGT_SYS, INSERT_DATE)
 VALUES (:BILLABLE_ACCOUNT_ID, '<YOUR_TARGET_SYS>', SYSDATE)`,
      binds: { BILLABLE_ACCOUNT_ID: 'BILLABLE_ACCOUNT_ID' },
    }),
  },
  {
    id: 'tmp-mark',
    label: 'Mark TMP tracker REPUSH=S',
    description: 'Mark row as processed in the TMP tracker table',
    build: () => ({
      description: 'Mark REPUSH=S in TMP tracker',
      sql: `UPDATE <TMP_TABLE>
   SET REPUSH = 'S',
       REPUSH_TIME = SYSDATE,
       TRGT_SYS = '<YOUR_TARGET_SYS>'
 WHERE BILLABLE_ACCOUNT_ID = :BILLABLE_ACCOUNT_ID`,
      binds: { BILLABLE_ACCOUNT_ID: 'BILLABLE_ACCOUNT_ID' },
    }),
  },
  {
    id: 'status-transition',
    label: 'Two-step status transition',
    description: 'UPDATE profile + service tables with the same status',
    build: () => ({
      description: 'Set profile status',
      sql: `UPDATE <PROFILE_TABLE>
   SET STATUS_ID = <STATUS>, END_DATE = SYSDATE
 WHERE DUNNING_PROFILE_ID = :DUNNING_PROFILE_ID`,
      binds: { DUNNING_PROFILE_ID: 'DUNNING_PROFILE_ID' },
    }),
  },
];

function SqlStepsEditor({
  title,
  hint,
  value,
  onChange,
}: {
  title: string;
  hint: string;
  value: ClearanceSqlStep[];
  onChange: (v: ClearanceSqlStep[]) => void;
}) {
  const [templateOpen, setTemplateOpen] = useState(false);

  const add = (tpl: StepTemplate = STEP_TEMPLATES[0]) => {
    onChange([...value, tpl.build()]);
    setTemplateOpen(false);
  };
  const update = (i: number, patch: Partial<ClearanceSqlStep>) => {
    const next = value.slice();
    next[i] = { ...next[i], ...patch };
    onChange(next);
  };
  const remove = (i: number) => {
    const next = value.slice();
    next.splice(i, 1);
    onChange(next);
  };
  const duplicate = (i: number) => {
    const next = value.slice();
    // Deep-clone the step so edits to the copy don't affect the original
    const clone: ClearanceSqlStep = {
      sql: value[i].sql,
      description: value[i].description
        ? `${value[i].description} (copy)`
        : '(copy)',
      binds: Array.isArray(value[i].binds)
        ? [...(value[i].binds as string[])]
        : { ...((value[i].binds as Record<string, string>) || {}) },
    };
    next.splice(i + 1, 0, clone);
    onChange(next);
  };
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= value.length) return;
    const next = value.slice();
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };

  return (
    <div className="rounded-lg border border-slate-200 p-3 bg-slate-50/40">
      <div className="flex items-center justify-between mb-1 gap-2">
        <div className="flex items-center gap-2">
          <Database size={14} className="text-brand-primary" />
          <div className="text-sm font-semibold text-slate-800">{title}</div>
          {value.length > 0 && (
            <span className="text-[11px] bg-slate-200 text-slate-700 rounded-full px-2 py-0.5 font-semibold">
              {value.length} step{value.length > 1 ? 's' : ''}
            </span>
          )}
        </div>
        <div className="relative">
          <button
            className="btn-primary !py-1.5"
            onClick={() => setTemplateOpen((v) => !v)}
          >
            <Plus size={12} /> Add step
            <ChevronDown size={12} />
          </button>
          {templateOpen && (
            <>
              {/* click-outside catcher */}
              <div
                className="fixed inset-0 z-30"
                onClick={() => setTemplateOpen(false)}
              />
              <div className="absolute right-0 mt-1 w-72 bg-white rounded-lg shadow-2xl border border-slate-200 z-40 py-1 animate-floatUp">
                <div className="px-3 py-1.5 text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-100">
                  Add a step from template
                </div>
                {STEP_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    className="w-full text-left px-3 py-1.5 hover:bg-slate-50 flex items-start gap-2"
                    onClick={() => add(tpl)}
                  >
                    <Plus size={11} className="text-brand-primary mt-1" />
                    <div>
                      <div className="text-xs font-semibold text-slate-800">
                        {tpl.label}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {tpl.description}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
      <div className="text-[11px] text-slate-500 mb-2">
        {hint} You can add <b>multiple steps</b> — each runs in order per row
        (e.g. UPDATE table A → INSERT into table B → UPDATE tracker C).{' '}
        <span className="text-brand-primary font-semibold">
          Tip: inside one step you can also chain multiple statements
          separated by <code className="font-mono bg-slate-100 px-1 rounded">;</code>{' '}
          — they share the same binds and commit together.
        </span>
      </div>

      {value.length === 0 ? (
        <div
          role="button"
          onClick={() => add()}
          className="text-center py-6 border-2 border-dashed border-slate-200 rounded-md text-slate-500 text-xs hover:border-brand-primary/50 hover:text-brand-primary cursor-pointer transition"
        >
          <Plus size={14} className="inline-block mb-1" />
          <div>No steps yet — click to add your first UPDATE / INSERT</div>
        </div>
      ) : (
        <div className="space-y-2">
          {value.map((step, i) => (
            <div
              key={i}
              className="rounded-md border border-slate-200 bg-white p-2 space-y-2"
            >
              <div className="flex items-center gap-2">
                <span
                  className="text-[10px] font-bold text-white bg-brand-primary rounded px-2 py-0.5 shrink-0"
                  title={`Step ${i + 1} of ${value.length}`}
                >
                  #{i + 1}
                </span>
                <input
                  className="input !py-1 !text-xs flex-1"
                  placeholder="Description (optional, e.g. 'Update tracker table')"
                  value={step.description || ''}
                  onChange={(e) => update(i, { description: e.target.value })}
                />
                {/* Row actions */}
                <button
                  className="btn-ghost !px-1.5 !py-1"
                  title="Move up"
                  onClick={() => move(i, -1)}
                  disabled={i === 0}
                >
                  <ArrowUp size={12} />
                </button>
                <button
                  className="btn-ghost !px-1.5 !py-1"
                  title="Move down"
                  onClick={() => move(i, 1)}
                  disabled={i === value.length - 1}
                >
                  <ArrowDown size={12} />
                </button>
                <button
                  className="btn-ghost !px-1.5 !py-1"
                  title="Duplicate this step"
                  onClick={() => duplicate(i)}
                >
                  <CopyIcon size={12} />
                </button>
                <button
                  className="btn-danger !px-2 !py-1"
                  title="Delete this step"
                  onClick={() => remove(i)}
                >
                  <Trash2 size={12} />
                </button>
              </div>
              <textarea
                className="input font-mono text-xs h-32"
                placeholder={
                  'SQL — one or more statements separated by ;\n' +
                  'e.g.\n' +
                  "  UPDATE table_a SET status='DONE' WHERE id=:dpid;\n" +
                  "  UPDATE table_b SET note='ok'    WHERE id=:dpid;\n" +
                  '  INSERT INTO tracker(id, ts) VALUES (:dpid, SYSDATE);'
                }
                value={step.sql}
                onChange={(e) => update(i, { sql: e.target.value })}
              />
              <StatementCounter sql={step.sql} />
              <BindsEditor
                sql={step.sql}
                binds={step.binds || {}}
                onChange={(b) => update(i, { binds: b })}
              />
            </div>
          ))}
          {/* Footer add button */}
          <button
            className="w-full py-1.5 border border-dashed border-slate-300 rounded-md text-[11px] text-slate-500 hover:border-brand-primary/50 hover:text-brand-primary flex items-center justify-center gap-1"
            onClick={() => add()}
          >
            <Plus size={12} /> Add another step
          </button>
        </div>
      )}
    </div>
  );
}

/** Count how many statements are in a SQL string.
 * Mirrors the backend splitter (handles strings/comments/PL-SQL). */
function countStatements(sql: string): number {
  if (!sql || !sql.trim()) return 0;
  const trimmed = sql.trim();
  if (/^(BEGIN|DECLARE)\b/i.test(trimmed)) return 1;
  let count = 0;
  let cur = '';
  let inSingle = false,
    inLineCmt = false,
    inBlockCmt = false;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    const n = sql[i + 1];
    if (inLineCmt) {
      cur += c;
      if (c === '\n') inLineCmt = false;
      continue;
    }
    if (inBlockCmt) {
      cur += c;
      if (c === '*' && n === '/') {
        cur += n;
        i++;
        inBlockCmt = false;
      }
      continue;
    }
    if (inSingle) {
      cur += c;
      if (c === "'") {
        if (n === "'") {
          cur += n;
          i++;
        } else inSingle = false;
      }
      continue;
    }
    if (c === "'") {
      inSingle = true;
      cur += c;
      continue;
    }
    if (c === '-' && n === '-') {
      inLineCmt = true;
      cur += c;
      continue;
    }
    if (c === '/' && n === '*') {
      inBlockCmt = true;
      cur += c;
      continue;
    }
    if (c === ';') {
      if (cur.trim()) count++;
      cur = '';
      continue;
    }
    cur += c;
  }
  if (cur.trim()) count++;
  return count;
}

function StatementCounter({ sql }: { sql: string }) {
  const n = countStatements(sql);
  if (n <= 1) return null;
  return (
    <div className="flex items-center gap-2 -mt-1">
      <span className="text-[10px] font-bold text-white bg-emerald-600 rounded-full px-2 py-0.5">
        {n} statements
      </span>
      <span className="text-[11px] text-slate-500">
        will run in order per row, sharing the same binds — all commit together
        or all roll back.
      </span>
    </div>
  );
}

/** Extract every :name / :1 placeholder from a SQL string. Skips literal
 * `:name` occurrences inside single-quoted strings. */
function extractSqlBinds(sql: string): {
  named: string[];
  positional: number[];
} {
  const namedSet = new Set<string>();
  const posSet = new Set<number>();
  if (!sql) return { named: [], positional: [] };
  // Strip single-quoted string literals so we don't pick up ':foo' inside 'text'
  const cleaned = sql.replace(/'([^']|'')*'/g, "''");
  const re = /:([A-Za-z_][A-Za-z0-9_]*|\d+)/g;
  let m;
  while ((m = re.exec(cleaned))) {
    const tok = m[1];
    if (/^\d+$/.test(tok)) posSet.add(parseInt(tok, 10));
    else namedSet.add(tok);
  }
  // Preserve first-seen order for named binds
  const ordered: string[] = [];
  const seen = new Set<string>();
  const reOrd = /:([A-Za-z_][A-Za-z0-9_]*)/g;
  let m2;
  while ((m2 = reOrd.exec(cleaned))) {
    if (!seen.has(m2[1])) {
      seen.add(m2[1]);
      ordered.push(m2[1]);
    }
  }
  return {
    named: ordered.filter((n) => namedSet.has(n)),
    positional: Array.from(posSet).sort((a, b) => a - b),
  };
}

function BindsEditor({
  sql,
  binds,
  onChange,
}: {
  sql?: string;
  binds: Record<string, string> | string[];
  onChange: (b: Record<string, string> | string[]) => void;
}) {
  const isArray = Array.isArray(binds);
  const [mode, setMode] = useState<'named' | 'positional'>(
    isArray ? 'positional' : 'named'
  );

  const switchMode = (m: 'named' | 'positional') => {
    setMode(m);
    onChange(m === 'named' ? {} : []);
  };

  const detectFromSql = () => {
    const detected = extractSqlBinds(sql || '');
    if (mode === 'named') {
      if (!detected.named.length) {
        toast('No :name binds detected in the SQL', { icon: 'ℹ️' });
        return;
      }
      // Merge: preserve any existing mappings, add missing binds with
      // column-name = bind-name (uppercase) as the sensible default.
      const existing = (binds as Record<string, string>) || {};
      const next: Record<string, string> = { ...existing };
      let added = 0;
      for (const name of detected.named) {
        if (!(name in next)) {
          next[name] = name; // default: column name = bind name
          added++;
        }
      }
      onChange(next);
      toast.success(
        added === 0
          ? 'All detected binds already present'
          : `Added ${added} bind${added > 1 ? 's' : ''}`
      );
    } else {
      if (!detected.positional.length) {
        toast('No :1/:2 positional binds detected in the SQL', { icon: 'ℹ️' });
        return;
      }
      const max = Math.max(...detected.positional);
      const existing = (binds as string[]) || [];
      const next = existing.slice();
      while (next.length < max) next.push('');
      onChange(next);
      toast.success(`Ready for ${max} positional bind(s) — fill columns below`);
    }
  };

  return (
    <div className="rounded border border-slate-100 p-2 bg-slate-50">
      <div className="flex items-center justify-between mb-1 gap-2 flex-wrap">
        <div className="text-[11px] font-semibold text-slate-600">
          Binds — map placeholders to column names from your SELECT
        </div>
        <div className="flex items-center gap-1 text-[11px]">
          <button
            type="button"
            title="Scan the SQL above and auto-populate every :name / :1, :2 placeholder"
            className="px-2 py-0.5 rounded bg-brand-primary/10 border border-brand-primary/40 text-brand-primary hover:brightness-105 flex items-center gap-1"
            onClick={detectFromSql}
          >
            <Wand2 size={11} /> Auto-detect from SQL
          </button>
          <button
            className={`px-2 py-0.5 rounded ${
              mode === 'named'
                ? 'bg-slate-800 text-white'
                : 'bg-white border border-slate-200 text-slate-700'
            }`}
            onClick={() => switchMode('named')}
          >
            Named (:name)
          </button>
          <button
            className={`px-2 py-0.5 rounded ${
              mode === 'positional'
                ? 'bg-slate-800 text-white'
                : 'bg-white border border-slate-200 text-slate-700'
            }`}
            onClick={() => switchMode('positional')}
          >
            Positional (:1, :2)
          </button>
        </div>
      </div>
      {mode === 'named' ? (
        <NamedBinds
          value={(binds as Record<string, string>) || {}}
          onChange={onChange}
        />
      ) : (
        <PositionalBinds
          value={(binds as string[]) || []}
          onChange={onChange}
        />
      )}
    </div>
  );
}

function NamedBinds({
  value,
  onChange,
}: {
  value: Record<string, string>;
  onChange: (v: Record<string, string>) => void;
}) {
  const entries = Object.entries(value);
  const add = () => onChange({ ...value, '': '' });
  const remove = (k: string) => {
    const next = { ...value };
    delete next[k];
    onChange(next);
  };
  const update = (oldKey: string, newKey: string, newVal: string) => {
    const next: Record<string, string> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === oldKey) next[newKey] = newVal;
      else next[k] = v;
    }
    if (!(newKey in next)) next[newKey] = newVal;
    onChange(next);
  };
  return (
    <div className="space-y-1">
      {entries.map(([k, v], i) => {
        const usesFallback = k.trim() && !v.trim();
        return (
          <div key={i}>
            <div className="flex items-center gap-1">
              <span className="text-slate-500 text-xs w-6 text-right">:</span>
              <input
                className="input !py-1 !text-xs w-40"
                placeholder="bind name (e.g. dpid)"
                value={k}
                onChange={(e) => update(k, e.target.value, v)}
              />
              <span className="text-slate-400 text-xs">←</span>
              <input
                className={`input !py-1 !text-xs flex-1 ${
                  usesFallback ? '!bg-amber-50 !border-amber-200' : ''
                }`}
                placeholder={
                  usesFallback
                    ? `defaults to "${k}" — leave blank if that's what you want`
                    : 'COLUMN_NAME from SELECT'
                }
                value={v}
                onChange={(e) => update(k, k, e.target.value)}
              />
              <button
                type="button"
                className="btn-ghost !px-2 !py-1"
                title="Copy bind name to column name"
                onClick={() => update(k, k, k)}
                disabled={!k.trim() || v === k}
              >
                <Equal size={11} className={v === k && !!k ? 'text-emerald-600' : 'text-slate-400'} />
              </button>
              <button
                className="btn-danger !px-2 !py-1"
                onClick={() => remove(k)}
              >
                <Trash2 size={11} />
              </button>
            </div>
            {usesFallback && (
              <div className="text-[10px] text-amber-700 ml-14 mt-0.5">
                ℹ️ Column not set — will use the bind name{' '}
                <code className="bg-white border border-amber-200 rounded px-1">
                  {k}
                </code>{' '}
                as the column at runtime.
              </div>
            )}
          </div>
        );
      })}
      <button
        className="btn-secondary !px-2 !py-0.5 !text-[11px]"
        onClick={add}
      >
        <Plus size={11} /> Add bind
      </button>
    </div>
  );
}

function PositionalBinds({
  value,
  onChange,
}: {
  value: string[];
  onChange: (v: string[]) => void;
}) {
  const add = () => onChange([...value, '']);
  const remove = (i: number) => {
    const next = value.slice();
    next.splice(i, 1);
    onChange(next);
  };
  const update = (i: number, v: string) => {
    const next = value.slice();
    next[i] = v;
    onChange(next);
  };
  return (
    <div className="space-y-1">
      {value.map((v, i) => (
        <div key={i} className="flex items-center gap-1">
          <span className="text-slate-500 text-xs w-8">:{i + 1}</span>
          <span className="text-slate-400 text-xs">←</span>
          <input
            className="input !py-1 !text-xs flex-1"
            placeholder="COLUMN_NAME"
            value={v}
            onChange={(e) => update(i, e.target.value)}
          />
          <button
            className="btn-danger !px-2 !py-1"
            onClick={() => remove(i)}
          >
            <Trash2 size={11} />
          </button>
        </div>
      ))}
      <button
        className="btn-secondary !px-2 !py-0.5 !text-[11px]"
        onClick={add}
      >
        <Plus size={11} /> Add position
      </button>
    </div>
  );
}
