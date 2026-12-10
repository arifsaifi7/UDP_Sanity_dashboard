import { useEffect, useState } from 'react';
import api from '../lib/api';

interface FleetDb {
  alias: string;
  host?: string;
  group?: string;
  role?: string;
  reachable?: boolean;
  cpu_pct?: number | null;
  mem_pct?: number | null;
  disk_pct?: number | null;
  stats_running?: boolean;
  stats_complete_clean?: boolean;
  stats_managed_total?: number;
  flagged_total?: number;
  rman_status?: string;
  rman_running?: boolean;
  lock_count?: number;
  gate?: string;
  age_seconds?: number;
}

interface Fleet {
  error?: string;
  generated_at?: string;
  counts?: { total: number; go: number; warn: number; nogo: number; down: number };
  databases?: FleetDb[];
}

interface DbDetail {
  error?: string;
  alias?: string;
  host?: string;
  service?: string;
  role?: string;
  gate?: string;
  reachable?: boolean;
  cpu_pct?: number | null;
  mem_pct?: number | null;
  disk_pct?: number | null;
  blocking_sessions?: Array<Record<string, unknown>>;
  schema_stats?: Array<{ schema: string; managed_total: number; flagged_count: number; status?: string; warning?: boolean; flagged?: Array<{ table_owner?: string; table_name?: string; hours_since_analyzed?: number; last_analyzed?: string }> }>;
  rman_detail?: { running?: boolean; status?: string; pct_complete?: number; session_key?: number; input_type?: string; start_time?: string; end_time?: string; output_gb?: number };
  tablespace_status?: Array<{ name: string; pct_used: number; status?: string }>;
  tablespace_issues?: Array<{ name: string; pct_used: number }>;
  tablespace_monitoring_enabled?: boolean;
  plan_watch_issues?: Array<{ module?: string; sql_id?: string; elapsed_seconds?: number; baseline_plan_hash?: string; current_plan_hash?: string }>;
  plan_watch_changed?: Array<{ module?: string; sql_id?: string; elapsed_seconds?: number; baseline_plan_hash?: string; current_plan_hash?: string }>;
  long_running_queries?: Array<Record<string, unknown>>;
  long_running_issues?: Array<Record<string, unknown>>;
  top_sql?: Array<Record<string, unknown>>;
  mock_server_load?: { cpu_pct?: number | null; mem_pct?: number | null; disk_pct?: number | null; load1?: number | null };
  local_server_load?: { cpu_pct?: number | null; mem_pct?: number | null; disk_pct?: number | null; load1?: number | null };
}

function gateClass(gate?: string) {
  if (gate === 'GO') return 'bg-emerald-100 text-emerald-800';
  if (gate === 'WARN') return 'bg-amber-100 text-amber-900';
  if (gate === 'NO-GO') return 'bg-rose-100 text-rose-800';
  return 'bg-slate-200 text-slate-700';
}

function statsText(row: FleetDb) {
  if (!row.reachable) return 'Unknown';
  if (row.stats_running) return 'Running';
  if (!row.stats_managed_total) return 'No data';
  if ((row.flagged_total || 0) > 0) return 'Stale';
  if (row.stats_complete_clean) return 'Complete';
  return 'Checking';
}

function rmanText(row: FleetDb) {
  if (!row.reachable) return '—';
  if (row.rman_status === 'RUNNING' || row.rman_running) return 'Running';
  if (row.rman_status === 'FAILED') return 'Failed';
  return 'Idle';
}

function cell(value: unknown) {
  if (value == null || value === '') return '—';
  return String(value);
}

function pct(value: unknown) {
  if (value == null || value === '') return '—';
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  return `${Math.round(number)}%`;
}

function ageText(seconds?: number) {
  if (seconds == null) return '—';
  if (seconds < 90) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${minutes}m`;
  return `${Math.round(minutes / 60)}h`;
}

function MiniTable({ columns, rows }: { columns: Array<{ key: string; label: string }>; rows: Array<Record<string, unknown>> }) {
  if (!rows.length) return <div className="text-xs text-slate-500">None this cycle.</div>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead>
          <tr className="text-slate-500">
            {columns.map((column) => <th key={column.key} className="px-2 py-1 font-semibold">{column.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index} className="border-t border-slate-100">
              {columns.map((column) => <td key={column.key} className="px-2 py-1 align-top text-slate-800">{cell(row[column.key])}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function DbHealth({ refreshKey }: { refreshKey: number }) {
  const [fleet, setFleet] = useState<Fleet | null>(null);
  const [alias, setAlias] = useState('');
  const [detail, setDetail] = useState<DbDetail | null>(null);
  const [detailError, setDetailError] = useState('');

  useEffect(() => {
    let stop = false;
    const load = () => {
      api.get<Fleet>('/db-health').then((response) => {
        if (!stop) setFleet(response.data || null);
      }).catch((error: any) => {
        if (!stop) setFleet({ error: error?.response?.data?.error || 'DB health is unavailable', databases: [] });
      });
    };
    load();
    const timer = window.setInterval(load, 60000);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [refreshKey]);

  useEffect(() => {
    if (!alias) {
      setDetail(null);
      return;
    }
    let stop = false;
    setDetailError('');
    api.get<DbDetail>(`/db-health/${encodeURIComponent(alias)}`).then((response) => {
      if (!stop) setDetail(response.data || null);
    }).catch((error: any) => {
      if (!stop) {
        setDetail(null);
        setDetailError(error?.response?.data?.error || 'Could not read this database');
      }
    });
    return () => { stop = true; };
  }, [alias, refreshKey]);

  const counts = fleet?.counts;
  const healthPct = counts?.total ? Math.round(((counts.go || 0) * 100) / counts.total) : null;
  const databases = fleet?.databases || [];
  const hostLoad = detail?.mock_server_load;
  const localLoad = detail?.local_server_load;
  const monitorHref = `${window.location.protocol}//${window.location.hostname}:4041/`;
  const locks = detail?.blocking_sessions?.length || 0;
  const staleSchemas = (detail?.schema_stats || []).filter((schema) => schema.warning || (schema.flagged_count || 0) > 0).length;
  const tablespaceIssues = detail?.tablespace_issues?.length || 0;
  const planIssues = detail?.plan_watch_issues?.length || 0;
  const longIssues = detail?.long_running_issues?.length || 0;

  return (
    <div className="space-y-4">
      <div className="card p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="text-base font-bold text-slate-900">DB Health</div>
            <div className="text-xs text-slate-500">
              Oracle fleet from the monitor on this server
              {fleet?.generated_at ? ` · last sweep ${new Date(fleet.generated_at).toLocaleTimeString()}` : ''}. Select a database for the full check.
            </div>
          </div>
          <a href={monitorHref} target="_blank" rel="noopener noreferrer" className="text-xs font-bold text-sky-800">Open the monitor</a>
        </div>
        {fleet?.error ? <div className="mt-2 text-sm text-rose-700">{fleet.error}</div> : null}
        <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-5">
          <div className="rounded-lg border border-slate-200 px-3 py-2"><div className="text-[11px] font-bold text-slate-500">Fleet healthy</div><div className="text-lg font-bold">{healthPct == null ? '—' : `${healthPct}%`}</div></div>
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2"><div className="text-[11px] font-bold text-emerald-800">GO</div><div className="text-lg font-bold">{counts?.go ?? '—'}</div></div>
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2"><div className="text-[11px] font-bold text-amber-900">WARN</div><div className="text-lg font-bold">{counts?.warn ?? '—'}</div></div>
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2"><div className="text-[11px] font-bold text-rose-800">NO-GO</div><div className="text-lg font-bold">{counts?.nogo ?? '—'}</div></div>
          <div className="rounded-lg border border-slate-200 px-3 py-2"><div className="text-[11px] font-bold text-slate-500">Unreachable</div><div className="text-lg font-bold">{counts?.down ?? '—'}</div></div>
        </div>
      </div>

      <div className="card overflow-x-auto p-3">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="text-slate-500">
              {['Database', 'CPU', 'Memory', 'Disk', 'Stats', 'RMAN', 'Locks', 'Gate', 'Age'].map((label) => <th key={label} className="px-2 py-1 font-semibold">{label}</th>)}
            </tr>
          </thead>
          <tbody>
            {databases.map((row) => (
              <tr key={row.alias} className={`cursor-pointer border-t border-slate-100 ${alias === row.alias ? 'bg-sky-50' : 'hover:bg-slate-50'}`} onClick={() => setAlias((current) => (current === row.alias ? '' : row.alias))}>
                <td className="px-2 py-2"><div className="font-bold text-slate-900">{row.alias}</div><div className="text-slate-500">{[row.host, row.role || row.group].filter(Boolean).join(' · ')}</div></td>
                <td className="px-2 py-2">{pct(row.cpu_pct)}</td>
                <td className="px-2 py-2">{pct(row.mem_pct)}</td>
                <td className="px-2 py-2">{pct(row.disk_pct)}</td>
                <td className="px-2 py-2">{statsText(row)}</td>
                <td className="px-2 py-2">{rmanText(row)}</td>
                <td className="px-2 py-2">{row.lock_count ?? 0}</td>
                <td className="px-2 py-2"><span className={`rounded-full px-2 py-0.5 font-bold ${gateClass(row.gate)}`}>{row.gate || '—'}</span></td>
                <td className="px-2 py-2">{ageText(row.age_seconds)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!databases.length && !fleet?.error ? <div className="px-2 py-4 text-xs text-slate-500">Waiting for the fleet sweep.</div> : null}
      </div>

      {alias ? (
        <div className="card space-y-4 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-bold text-slate-900">{detail?.alias || alias}</div>
              <div className="text-xs text-slate-500">{[detail?.host, detail?.service, detail?.role].filter(Boolean).join(' · ') || 'Loading the database detail'}</div>
            </div>
            {detail?.gate ? <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${gateClass(detail.gate)}`}>{detail.gate}</span> : null}
          </div>
          {detailError ? <div className="text-sm text-rose-700">{detailError}</div> : null}
          {detail ? (
            <>
              <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
                <div className="rounded-lg border border-slate-200 px-3 py-2"><div className="text-[11px] text-slate-500">Locks</div><div className="font-bold">{locks ? `${locks} blocking` : 'None'}</div></div>
                <div className="rounded-lg border border-slate-200 px-3 py-2"><div className="text-[11px] text-slate-500">Stats</div><div className="font-bold">{staleSchemas ? `${staleSchemas} stale` : 'Clean'}</div></div>
                <div className="rounded-lg border border-slate-200 px-3 py-2"><div className="text-[11px] text-slate-500">Backup</div><div className="font-bold">{detail.rman_detail?.status || 'Idle'}</div></div>
                <div className="rounded-lg border border-slate-200 px-3 py-2"><div className="text-[11px] text-slate-500">Tablespace</div><div className="font-bold">{detail.tablespace_monitoring_enabled === false ? 'Off' : tablespaceIssues ? `${tablespaceIssues} critical` : 'OK'}</div></div>
                <div className="rounded-lg border border-slate-200 px-3 py-2"><div className="text-[11px] text-slate-500">Execution plan</div><div className="font-bold">{planIssues ? `${planIssues} changed` : 'OK'}</div></div>
                <div className="rounded-lg border border-slate-200 px-3 py-2"><div className="text-[11px] text-slate-500">Long queries</div><div className="font-bold">{longIssues ? `${longIssues} critical` : 'OK'}</div></div>
              </div>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                <div className="rounded-lg border border-slate-200 px-3 py-2 text-xs">
                  <div className="font-bold text-slate-800">Database host</div>
                  <div className="text-slate-600">CPU {pct(hostLoad?.cpu_pct)} · Memory {pct(hostLoad?.mem_pct)} · Disk {pct(hostLoad?.disk_pct)} · Load {hostLoad?.load1 ?? '—'}</div>
                </div>
                <div className="rounded-lg border border-slate-200 px-3 py-2 text-xs">
                  <div className="font-bold text-slate-800">Monitor server</div>
                  <div className="text-slate-600">CPU {pct(localLoad?.cpu_pct)} · Memory {pct(localLoad?.mem_pct)} · Disk {pct(localLoad?.disk_pct)} · Load {localLoad?.load1 ?? '—'}</div>
                </div>
              </div>
              <section>
                <div className="mb-1 text-xs font-bold text-slate-800">Blocking sessions</div>
                <MiniTable
                  columns={[
                    { key: 'blocking_sid', label: 'Blocker' },
                    { key: 'blocked_sid', label: 'Blocked' },
                    { key: 'username', label: 'User' },
                    { key: 'machine', label: 'Machine' },
                    { key: 'program', label: 'Program' },
                    { key: 'sql_id', label: 'SQL_ID' },
                    { key: 'event', label: 'Event' },
                    { key: 'wait_class', label: 'Wait class' },
                    { key: 'seconds_in_wait', label: 'Seconds' },
                    { key: 'blocking_status', label: 'Status' },
                  ]}
                  rows={(detail.blocking_sessions || []).map((row) => ({
                    ...row,
                    blocking_sid: `${row.blocking_sid},${row.blocking_serial}`,
                    blocked_sid: `${row.blocked_sid},${row.blocked_serial}`,
                  }))}
                />
              </section>
              <section>
                <div className="mb-1 text-xs font-bold text-slate-800">Stats</div>
                {(detail.schema_stats || []).length === 0 ? <div className="text-xs text-slate-500">No schema stats.</div> : (
                  <div className="grid gap-2 md:grid-cols-2">
                    {(detail.schema_stats || []).map((schema) => (
                      <div key={schema.schema} className="rounded-lg border border-slate-200 px-3 py-2 text-xs">
                        <div className="font-bold">{schema.schema} · {schema.status || (schema.warning ? 'Stale' : 'Clean')}</div>
                        <div className="text-slate-500">Managed {schema.managed_total} · not refreshed {schema.flagged_count}</div>
                        {(schema.flagged || []).slice(0, 6).map((table) => (
                          <div key={`${table.table_owner}.${table.table_name}`} className="truncate text-slate-700">{table.table_owner}.{table.table_name} · {table.last_analyzed ? `${table.hours_since_analyzed}h` : 'never'}</div>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
              </section>
              <section>
                <div className="mb-1 text-xs font-bold text-slate-800">RMAN</div>
                {!detail.rman_detail?.running && detail.rman_detail?.status !== 'FAILED' ? <div className="text-xs text-slate-500">No RMAN backup currently running.</div> : (
                  <MiniTable
                    columns={[
                      { key: 'session_key', label: 'Session' },
                      { key: 'input_type', label: 'Input type' },
                      { key: 'status', label: 'Status' },
                      { key: 'start_time', label: 'Start' },
                      { key: 'end_time', label: 'End' },
                      { key: 'output_gb', label: 'Output GB' },
                      { key: 'pct_complete', label: '% complete' },
                    ]}
                    rows={[detail.rman_detail as unknown as Record<string, unknown>]}
                  />
                )}
              </section>
              <section>
                <div className="mb-1 text-xs font-bold text-slate-800">Tablespace</div>
                {detail.tablespace_monitoring_enabled === false ? <div className="text-xs text-slate-500">Tablespace monitoring is switched off on the monitor.</div> : (
                  <MiniTable columns={[{ key: 'name', label: 'Name' }, { key: 'pct_used', label: 'Used %' }, { key: 'status', label: 'Status' }]} rows={(detail.tablespace_status || []) as unknown as Array<Record<string, unknown>>} />
                )}
              </section>
              <section>
                <div className="mb-1 text-xs font-bold text-slate-800">Execution plan changes</div>
                <MiniTable
                  columns={[
                    { key: 'module', label: 'Module' },
                    { key: 'sql_id', label: 'SQL_ID' },
                    { key: 'baseline_plan_hash', label: 'Baseline plan' },
                    { key: 'current_plan_hash', label: 'Current plan' },
                    { key: 'elapsed_seconds', label: 'Seconds' },
                  ]}
                  rows={((detail.plan_watch_issues?.length ? detail.plan_watch_issues : detail.plan_watch_changed) || []) as unknown as Array<Record<string, unknown>>}
                />
              </section>
              <section>
                <div className="mb-1 text-xs font-bold text-slate-800">Long running queries</div>
                <MiniTable columns={[{ key: 'sid', label: 'SID' }, { key: 'serial', label: 'SER#' }, { key: 'username', label: 'User' }, { key: 'machine', label: 'Machine' }, { key: 'program', label: 'Program' }, { key: 'sql_id', label: 'SQL_ID' }, { key: 'seconds_running', label: 'Seconds' }, { key: 'status', label: 'Status' }, { key: 'sql_text', label: 'SQL' }]} rows={detail.long_running_queries || []} />
              </section>
              <section>
                <div className="mb-1 text-xs font-bold text-slate-800">Top SQL</div>
                <MiniTable columns={[{ key: 'sid', label: 'SID' }, { key: 'serial', label: 'SER#' }, { key: 'username', label: 'User' }, { key: 'sql_id', label: 'SQL_ID' }, { key: 'plan_hash_value', label: 'Plan#' }, { key: 'cpu_time', label: 'CPU s' }, { key: 'elapsed_time', label: 'Elapsed s' }, { key: 'buffer_gets', label: 'Buffer gets' }, { key: 'disk_reads', label: 'Disk reads' }, { key: 'executions', label: 'Exec' }, { key: 'sql_text', label: 'SQL' }]} rows={detail.top_sql || []} />
              </section>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
