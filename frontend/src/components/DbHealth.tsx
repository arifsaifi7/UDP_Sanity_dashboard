import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import api from '../lib/api';

type Severity = 'Healthy' | 'Warning' | 'Critical' | 'Unknown' | 'Not graded';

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
}

interface Fleet {
  error?: string;
  generated_at?: string;
  counts?: { total: number; go: number; warn: number; nogo: number; down: number };
  databases?: FleetDb[];
}

interface SchemaStat {
  schema: string;
  managed_total: number;
  flagged_count: number;
  status?: string;
  warning?: boolean;
  flagged?: Array<{ table_owner?: string; table_name?: string; hours_since_analyzed?: number; last_analyzed?: string }>;
}

interface DbDetail {
  alias?: string;
  host?: string;
  service?: string;
  role?: string;
  gate?: string;
  reachable?: boolean;
  blocking_sessions?: Array<Record<string, unknown>>;
  schema_stats?: SchemaStat[];
  rman_detail?: { running?: boolean; status?: string; pct_complete?: number; session_key?: number; input_type?: string; start_time?: string; end_time?: string; output_gb?: number };
  tablespace_status?: Array<{ name: string; pct_used: number; status?: string }>;
  tablespace_issues?: Array<{ name: string; pct_used: number }>;
  tablespace_monitoring_enabled?: boolean;
  plan_watch_issues?: Array<Record<string, unknown>>;
  plan_watch_changed?: Array<Record<string, unknown>>;
  long_running_queries?: Array<Record<string, unknown>>;
  long_running_issues?: Array<Record<string, unknown>>;
  top_sql?: Array<Record<string, unknown>>;
  mock_server_load?: { cpu_pct?: number | null; mem_pct?: number | null; disk_pct?: number | null; load1?: number | null };
  local_server_load?: { cpu_pct?: number | null; mem_pct?: number | null; disk_pct?: number | null; load1?: number | null };
}

interface Line {
  database: string;
  status: Severity;
  cells: Record<string, string>;
}

interface HealthCheck {
  id: string;
  title: string;
  description: string;
  rule: string;
  unit: string;
  kind: 'exceptions' | 'inventory' | 'info';
  severity: Severity;
  rows: Line[];
  pending?: boolean;
}

const SEVERITY_CLASS: Record<Severity, string> = {
  Healthy: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200',
  Warning: 'bg-amber-50 text-amber-800 ring-1 ring-amber-200',
  Critical: 'bg-rose-50 text-rose-700 ring-1 ring-rose-200',
  Unknown: 'bg-slate-100 text-slate-600 ring-1 ring-slate-200',
  'Not graded': 'bg-slate-100 text-slate-500 ring-1 ring-slate-200',
};

const SEGMENT: Record<Severity, string> = {
  Healthy: 'bg-emerald-500',
  Warning: 'bg-amber-500',
  Critical: 'bg-rose-500',
  Unknown: 'bg-slate-300',
  'Not graded': 'bg-slate-400',
};

const EDGE: Record<Severity, string> = {
  Healthy: 'border-l-emerald-500',
  Warning: 'border-l-amber-500',
  Critical: 'border-l-rose-500',
  Unknown: 'border-l-slate-300',
  'Not graded': 'border-l-slate-300',
};

const STATUS_ORDER: Severity[] = ['Healthy', 'Warning', 'Critical', 'Unknown', 'Not graded'];

function text(value: unknown) {
  if (value == null || value === '') return '';
  return String(value);
}

function pct(value: unknown, digits = 0) {
  if (value == null || value === '') return '—';
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  return `${number.toFixed(digits)}%`;
}

function rollup(items: Severity[], fallback: Severity = 'Unknown'): Severity {
  if (!items.length) return fallback;
  if (items.some((item) => item === 'Critical')) return 'Critical';
  if (items.some((item) => item === 'Warning')) return 'Warning';
  if (items.some((item) => item === 'Healthy')) return 'Healthy';
  if (items.some((item) => item === 'Not graded')) return 'Not graded';
  return 'Unknown';
}

function countStatus(rows: Line[], status: Severity) {
  return rows.filter((row) => row.status === status).length;
}

function recordsText(check: HealthCheck) {
  const total = check.rows.length;
  const critical = countStatus(check.rows, 'Critical');
  const warning = countStatus(check.rows, 'Warning');
  const unknown = countStatus(check.rows, 'Unknown');
  const healthy = countStatus(check.rows, 'Healthy');
  if (check.pending) return 'Reading…';
  if (check.kind === 'info') {
    return total ? `${total} info of ${total} ${check.unit}` : '';
  }
  if (critical) return `${critical} critical of ${total} ${check.unit}`;
  if (warning) return `${warning} warning of ${total} ${check.unit}`;
  if (unknown) return healthy ? `${unknown} not collected of ${total} ${check.unit}` : `${unknown} not collected`;
  if (check.kind === 'inventory' && total) return `${total} of ${total} ${check.unit}`;
  return '';
}

function distributionText(check: HealthCheck) {
  if (check.pending) return 'Reading the database detail';
  if (recordsText(check)) return '';
  if (check.kind === 'info') return 'Nothing captured';
  if (check.rows.some((row) => row.status === 'Unknown') && !check.rows.some((row) => row.status === 'Healthy')) return 'Not collected';
  return 'Nothing flagged';
}

function monitorHref(path = '/') {
  return `${window.location.protocol}//${window.location.hostname}:4041${path}`;
}

function line(database: string, status: Severity, cells: Record<string, string>): Line {
  return { database, status, cells: { Database: database, ...cells, Status: status } };
}

function schemaLines(databases: FleetDb[], details: Record<string, DbDetail>): Line[] {
  const rows: Line[] = [];
  databases.forEach((db) => {
    const schemas = details[db.alias]?.schema_stats || [];
    if (!schemas.length) {
      const flagged = db.flagged_total || 0;
      const status: Severity = !db.reachable || !db.stats_managed_total
        ? 'Unknown'
        : flagged > 0 || db.stats_running
          ? 'Warning'
          : 'Healthy';
      rows.push(line(db.alias, status, {
        Name: db.alias,
        State: !db.reachable ? 'Not collected' : `${db.stats_managed_total || 0} managed · ${flagged} flagged`,
        Tables: db.stats_running ? 'Gather running' : '',
      }));
      return;
    }
    schemas.forEach((schema) => {
      const flagged = schema.flagged_count || 0;
      const status: Severity = !db.reachable ? 'Unknown' : flagged > 0 || schema.warning ? 'Warning' : schema.managed_total ? 'Healthy' : 'Unknown';
      const tables = (schema.flagged || []).slice(0, 8).map((table) => {
        const hours = table.hours_since_analyzed == null ? 'never' : `${Number(table.hours_since_analyzed).toFixed(1)}h`;
        return `${table.table_name || table.table_owner || 'table'} (${hours})`;
      }).join(', ');
      rows.push(line(db.alias, status, {
        Name: schema.schema,
        State: `${schema.managed_total || 0} managed · ${flagged} flagged`,
        Tables: tables,
      }));
    });
  });
  return rows;
}

function blockingLines(databases: FleetDb[], details: Record<string, DbDetail>): Line[] {
  const rows: Line[] = [];
  databases.forEach((db) => {
    const sessions = details[db.alias]?.blocking_sessions;
    if (sessions) {
      sessions.forEach((session) => {
        rows.push(line(db.alias, 'Critical', {
          Blocker: `${text(session.blocking_sid)},${text(session.blocking_serial)}`,
          Blocked: `${text(session.blocked_sid)},${text(session.blocked_serial)}`,
          User: text(session.username),
          Machine: text(session.machine),
          SQL_ID: text(session.sql_id),
          Event: text(session.event),
          Seconds: text(session.seconds_in_wait),
        }));
      });
      return;
    }
    if ((db.lock_count || 0) > 0) {
      rows.push(line(db.alias, 'Critical', {
        Blocker: `${db.lock_count} blocking`,
        Blocked: '',
        User: '',
        Machine: '',
        SQL_ID: '',
        Event: '',
        Seconds: '',
      }));
    }
  });
  return rows;
}

function longLines(databases: FleetDb[], details: Record<string, DbDetail>, ready: boolean): Line[] {
  if (!ready) return [];
  const rows: Line[] = [];
  databases.forEach((db) => {
    (details[db.alias]?.long_running_queries || []).forEach((query) => {
      const status: Severity = query.status === 'CRITICAL' ? 'Critical' : 'Warning';
      rows.push(line(db.alias, status, {
        SID: text(query.sid),
        User: text(query.username),
        SQL_ID: text(query.sql_id),
        Seconds: text(query.seconds_running),
        SQL: text(query.sql_text),
      }));
    });
  });
  return rows;
}

function tablespaceLines(databases: FleetDb[], details: Record<string, DbDetail>, ready: boolean): Line[] {
  if (!ready) return [];
  const rows: Line[] = [];
  databases.forEach((db) => {
    const detail = details[db.alias];
    if (detail?.tablespace_monitoring_enabled === false) {
      rows.push(line(db.alias, 'Unknown', { Name: 'Monitoring off', 'Used %': '—', Tables: '' }));
      return;
    }
    (detail?.tablespace_status || []).forEach((space) => {
      const status: Severity = space.status === 'CRITICAL' ? 'Critical' : space.status === 'WARN' ? 'Warning' : 'Healthy';
      rows.push(line(db.alias, status, { Name: space.name, 'Used %': pct(space.pct_used, 1), Tables: space.status || 'OK' }));
    });
  });
  return rows;
}

function planLines(databases: FleetDb[], details: Record<string, DbDetail>, ready: boolean): Line[] {
  if (!ready) return [];
  const rows: Line[] = [];
  databases.forEach((db) => {
    const detail = details[db.alias];
    const plans = detail?.plan_watch_issues?.length ? detail.plan_watch_issues : detail?.plan_watch_changed || [];
    plans.forEach((plan) => {
      rows.push(line(db.alias, 'Warning', {
        Module: text(plan.module),
        SQL_ID: text(plan.sql_id),
        'Baseline plan': text(plan.baseline_plan_hash),
        'Current plan': text(plan.current_plan_hash),
        Seconds: text(plan.elapsed_seconds),
      }));
    });
  });
  return rows;
}

function rmanLines(databases: FleetDb[], details: Record<string, DbDetail>): Line[] {
  return databases.map((db) => {
    const detail = details[db.alias]?.rman_detail;
    const running = detail?.running || db.rman_running || db.rman_status === 'RUNNING';
    const failed = detail?.status === 'FAILED' || db.rman_status === 'FAILED';
    const status: Severity = !db.reachable ? 'Unknown' : failed ? 'Critical' : running ? 'Warning' : 'Healthy';
    return line(db.alias, status, {
      Name: detail?.input_type || db.rman_status || 'IDLE',
      State: detail?.running ? `${detail.pct_complete ?? 0}% complete` : (detail?.status || (db.reachable ? 'IDLE' : 'Not collected')),
      Tables: [detail?.start_time, detail?.end_time].filter(Boolean).join(' → '),
    });
  });
}

function topSqlLines(databases: FleetDb[], details: Record<string, DbDetail>, ready: boolean): Line[] {
  if (!ready) return [];
  const rows: Line[] = [];
  databases.forEach((db) => {
    (details[db.alias]?.top_sql || []).forEach((sql) => {
      rows.push(line(db.alias, 'Not graded', {
        SID: text(sql.sid),
        User: text(sql.username),
        SQL_ID: text(sql.sql_id),
        'CPU s': text(sql.cpu_time),
        'Elapsed s': text(sql.elapsed_time),
        SQL: text(sql.sql_text),
      }));
    });
  });
  return rows;
}

function buildChecks(databases: FleetDb[], details: Record<string, DbDetail>, ready: boolean): HealthCheck[] {
  const schema = schemaLines(databases, details);
  const blocking = blockingLines(databases, details);
  const longRunning = longLines(databases, details, ready);
  const tablespace = tablespaceLines(databases, details, ready);
  const plans = planLines(databases, details, ready);
  const rman = rmanLines(databases, details);
  const topSql = topSqlLines(databases, details, ready);
  return [
    {
      id: 'schema',
      title: 'DB Schema Stats',
      description: 'Optimizer statistics freshness and running gather-stats jobs',
      rule: 'Healthy when schema stats are fresh. Warning when stale or a gather is running. Unknown when not collected.',
      unit: 'schemas',
      kind: 'inventory',
      severity: rollup(schema.map((row) => row.status)),
      rows: schema,
    },
    {
      id: 'blocking',
      title: 'DB Blocking Sessions',
      description: 'Active lock waiters and blocking session chains across monitored Oracle DBs',
      rule: 'Healthy when no session is blocked. Critical when a blocking session is present.',
      unit: 'sessions',
      kind: 'exceptions',
      severity: blocking.length ? 'Critical' : 'Healthy',
      rows: blocking,
    },
    {
      id: 'long-running',
      title: 'DB Long-Running Queries',
      description: 'Active SQL executions exceeding the warning or critical elapsed-time thresholds',
      rule: 'Healthy when nothing is over the threshold. Warning when slow. Critical when past the critical threshold.',
      unit: 'queries',
      kind: 'exceptions',
      severity: ready ? rollup(longRunning.map((row) => row.status), 'Healthy') : 'Unknown',
      rows: longRunning,
      pending: !ready,
    },
    {
      id: 'tablespace',
      title: 'DB Tablespace Usage',
      description: 'Tablespaces approaching capacity thresholds across monitored Oracle DBs',
      rule: 'Healthy under the warning level. Warning when nearly full. Critical at the monitor critical level.',
      unit: 'tablespaces',
      kind: 'inventory',
      severity: ready ? rollup(tablespace.map((row) => row.status)) : 'Unknown',
      rows: tablespace,
      pending: !ready,
    },
    {
      id: 'plans',
      title: 'DB SQL Plan Changes',
      description: 'Watched SQL_IDs with execution plan hash changes or regressions',
      rule: 'Healthy when watched SQL keeps its plan. Warning when the plan hash changed.',
      unit: 'plans',
      kind: 'exceptions',
      severity: ready ? (plans.length ? 'Warning' : 'Healthy') : 'Unknown',
      rows: plans,
      pending: !ready,
    },
    {
      id: 'rman',
      title: 'DB RMAN Backups',
      description: 'Running and recent RMAN backup jobs across monitored Oracle DBs',
      rule: 'Healthy when idle. Warning when a backup is running. Critical when a backup failed.',
      unit: 'databases',
      kind: 'exceptions',
      severity: rollup(rman.map((row) => row.status), 'Healthy'),
      rows: rman,
    },
    {
      id: 'top-sql',
      title: 'DB Top SQL Sessions',
      description: 'Active top SQL sessions currently consuming DB time',
      rule: 'Informational. This check is not graded.',
      unit: 'sessions',
      kind: 'info',
      severity: 'Not graded',
      rows: topSql,
      pending: !ready,
    },
  ];
}

function downloadCsv(filename: string, columns: string[], rows: string[][]) {
  const escape = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const textBody = [columns.map(escape).join(','), ...rows.map((row) => row.map(escape).join(','))].join('\n');
  const url = URL.createObjectURL(new Blob([textBody], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function ShareBar({ rows }: { rows: Line[] }) {
  const total = rows.length || 1;
  const segments = STATUS_ORDER
    .map((status) => ({ status, count: countStatus(rows, status) }))
    .filter((segment) => segment.count > 0);
  return (
    <div className="flex h-2.5 overflow-hidden rounded-full bg-slate-100" title={segments.map((segment) => `${segment.status} ${segment.count}`).join(' · ')}>
      {segments.map((segment) => (
        <div key={segment.status} className={SEGMENT[segment.status]} style={{ width: `${(segment.count / total) * 100}%` }} />
      ))}
    </div>
  );
}

function SeverityPill({ severity }: { severity: Severity }) {
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold ${SEVERITY_CLASS[severity]}`}>{severity}</span>;
}

function ExportButtons({ filename, columns, rows }: { filename: string; columns: string[]; rows: string[][] }) {
  const copy = () => {
    const body = [columns.join('\t'), ...rows.map((row) => row.join('\t'))].join('\n');
    navigator.clipboard?.writeText(body).catch(() => {});
  };
  return (
    <div className="flex items-center gap-1">
      <button type="button" className="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-bold text-slate-600" onClick={() => downloadCsv(filename, columns, rows)}>CSV</button>
      <button type="button" className="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-bold text-slate-600" onClick={copy}>Copy</button>
    </div>
  );
}

function columnKeys(rows: Line[]) {
  const keys: string[] = [];
  rows.forEach((row) => {
    Object.keys(row.cells).forEach((key) => {
      if (!keys.includes(key)) keys.push(key);
    });
  });
  return keys;
}

export default function DbHealth({ refreshKey }: { refreshKey: number }) {
  const [fleet, setFleet] = useState<Fleet | null>(null);
  const [details, setDetails] = useState<Record<string, DbDetail>>({});
  const [ready, setReady] = useState(false);
  const [view, setView] = useState<'list' | 'check' | 'database'>('list');
  const [checkId, setCheckId] = useState('schema');
  const [alias, setAlias] = useState('');
  const [query, setQuery] = useState('');
  const [band, setBand] = useState<'all' | Severity>('all');
  const loadId = useRef(0);

  useEffect(() => {
    let stop = false;
    const load = async () => {
      const id = ++loadId.current;
      try {
        const response = await api.get<Fleet>('/db-health');
        if (stop || id !== loadId.current) return;
        const next = response.data || { databases: [] };
        setFleet(next);
        const aliases = (next.databases || []).map((db) => db.alias).filter(Boolean);
        const pairs = await Promise.all(aliases.map(async (name) => {
          try {
            const row = await api.get<DbDetail>(`/db-health/${encodeURIComponent(name)}`);
            return [name, row.data] as const;
          } catch {
            return [name, null] as const;
          }
        }));
        if (stop || id !== loadId.current) return;
        const map: Record<string, DbDetail> = {};
        pairs.forEach(([name, detail]) => {
          if (detail) map[name] = detail;
        });
        setDetails(map);
        setReady(true);
      } catch (error: any) {
        if (stop || id !== loadId.current) return;
        setFleet({ error: error?.response?.data?.error || 'DB health is unavailable', databases: [] });
        setReady(true);
      }
    };
    load();
    const timer = window.setInterval(load, 60000);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [refreshKey]);

  const databases = fleet?.databases || [];
  const checks = useMemo(() => buildChecks(databases, details, ready), [databases, details, ready]);
  const matched = checks.filter((check) => `${check.title} ${check.description}`.toLowerCase().includes(query.trim().toLowerCase()));
  const visible = band === 'all' ? matched : matched.filter((check) => check.severity === band);
  const current = checks.find((check) => check.id === checkId) || checks[0];
  const selected = databases.find((db) => db.alias === alias);
  const detail = alias ? details[alias] : undefined;

  const openDatabase = (name: string) => {
    setAlias(name);
    setQuery('');
    setView('database');
  };

  if (view === 'database' && alias) {
    return (
      <DatabaseCockpit
        alias={alias}
        fleetRow={selected}
        detail={detail}
        backLabel={current ? current.title : 'DB Health'}
        onBack={() => {
          setQuery('');
          setView(current ? 'check' : 'list');
        }}
      />
    );
  }

  if (view === 'check' && current) {
    return (
      <CheckDrill
        check={current}
        query={query}
        onQuery={setQuery}
        onBack={() => {
          setQuery('');
          setView('list');
        }}
        onOpen={openDatabase}
      />
    );
  }

  const counts = fleet?.counts;
  const tally = {
    Healthy: checks.filter((check) => check.severity === 'Healthy').length,
    Warning: checks.filter((check) => check.severity === 'Warning').length,
    Critical: checks.filter((check) => check.severity === 'Critical').length,
    Unknown: checks.filter((check) => check.severity === 'Unknown').length,
    'Not graded': checks.filter((check) => check.severity === 'Not graded').length,
  };
  const graded = tally.Healthy + tally.Warning + tally.Critical;
  const healthPct = graded ? Math.round((tally.Healthy / graded) * 100) : null;
  const highest: Severity = tally.Critical ? 'Critical' : tally.Warning ? 'Warning' : tally.Healthy ? 'Healthy' : 'Unknown';
  const attention = checks.filter((check) => check.severity === 'Critical' || check.severity === 'Warning');
  const listColumns = ['Check', 'Severity', 'Records'];
  const listRows = visible.map((check) => [check.title, check.severity, recordsText(check) || distributionText(check)]);
  const bandColor: Record<Severity, string> = {
    Healthy: '#059669',
    Warning: '#d97706',
    Critical: '#e11d48',
    Unknown: '#94a3b8',
    'Not graded': '#64748b',
  };

  return (
    <div className="space-y-3 pb-4">
      <div className="card px-4 py-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Executive summary</div>
            <div className="text-sm font-semibold text-slate-900">DB Health</div>
            <div className="text-xs text-slate-500">
              {healthPct == null ? 'No graded check yet' : `${healthPct}% of graded checks are healthy`}
              {' · '}
              Highest <span className={`rounded-full px-1.5 py-0.5 text-[11px] font-semibold ${SEVERITY_CLASS[highest]}`}>{highest}</span>
            </div>
          </div>
          <div className="flex h-2.5 min-w-[180px] flex-1 overflow-hidden rounded-full bg-slate-100">
            {(['Healthy', 'Warning', 'Critical', 'Unknown', 'Not graded'] as Severity[]).map((name) => (
              tally[name] ? <div key={name} style={{ width: `${(tally[name] / Math.max(checks.length, 1)) * 100}%`, background: bandColor[name] }} title={`${name} ${tally[name]}`} /> : null
            ))}
          </div>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
          {[
            { label: 'Checks', value: String(checks.length), hint: `${graded} graded` },
            { label: 'Healthy', value: String(tally.Healthy), hint: 'Within threshold' },
            { label: 'Warning', value: String(tally.Warning), hint: 'Near the critical line' },
            { label: 'Critical', value: String(tally.Critical), hint: 'Needs review' },
            { label: 'Databases', value: String(counts?.total ?? databases.length), hint: counts ? `${counts.go} GO · ${counts.warn} WARN` : 'Waiting for the sweep' },
            { label: 'Unknown', value: String(tally.Unknown + tally['Not graded']), hint: 'Waiting for a result' },
          ].map((item) => (
            <div key={item.label} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{item.label}</div>
              <div className="text-xl font-bold leading-tight text-slate-900">{item.value}</div>
              <div className="truncate text-[11px] text-slate-500">{item.hint}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="card px-4 py-3">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Health classification</div>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" className={`rounded-full border px-3 py-1 text-xs font-semibold ${band === 'all' ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-600'}`} onClick={() => setBand('all')}>All {checks.length}</button>
          {(['Critical', 'Warning', 'Healthy', 'Unknown'] as Severity[]).map((name) => (
            <button key={name} type="button" className={`rounded-full border px-3 py-1 text-xs font-semibold ${band === name ? 'border-slate-900 bg-slate-900 text-white' : SEVERITY_CLASS[name]}`} onClick={() => setBand(name)}>{name} {tally[name]}</button>
          ))}
        </div>
      </div>

      <div className="grid gap-3 xl:grid-cols-3">
        <div className="card px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Attention</div>
          <div className="mt-1 text-xs text-slate-500">Warning and critical checks from the latest database sweep.</div>
          <div className="mt-2 space-y-2">
            {attention.length === 0 ? <div className="text-sm text-slate-500">No warning or critical check.</div> : attention.map((check) => (
              <button key={check.id} type="button" className="w-full rounded-lg border border-slate-100 px-2.5 py-2 text-left" onClick={() => { setCheckId(check.id); setView('check'); }}>
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 truncate text-sm font-medium text-slate-900">{check.title}</div>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${SEVERITY_CLASS[check.severity]}`}>{check.severity === 'Critical' ? 'Review' : 'Watch'}</span>
                </div>
                <div className="mt-1 text-[11px] text-slate-500">{recordsText(check) || check.description}</div>
              </button>
            ))}
          </div>
        </div>
        <div className="card px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Check mix</div>
          <div className="mt-2 space-y-2">
            {(['Healthy', 'Warning', 'Critical', 'Unknown'] as Severity[]).map((name) => (
              <div key={name}>
                <div className="flex items-center justify-between text-[11px] text-slate-600">
                  <span>{name}</span>
                  <span className="font-semibold text-slate-900">{tally[name]}</span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100">
                  <div className="h-full rounded-full" style={{ width: `${(tally[name] / Math.max(checks.length, 1)) * 100}%`, background: bandColor[name] }} />
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="card px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Fleet sweep</div>
          <div className="mt-1 text-xs text-slate-500">{fleet?.generated_at ? `Last sweep ${new Date(fleet.generated_at).toLocaleTimeString()}` : 'Waiting for the fleet sweep.'}</div>
          <div className="mt-2 space-y-1.5 text-xs text-slate-600">
            <div className="flex items-center justify-between"><span>GO</span><span className="font-semibold text-slate-900">{counts?.go ?? '—'}</span></div>
            <div className="flex items-center justify-between"><span>WARN</span><span className="font-semibold text-slate-900">{counts?.warn ?? '—'}</span></div>
            <div className="flex items-center justify-between"><span>NO-GO</span><span className="font-semibold text-slate-900">{counts?.nogo ?? '—'}</span></div>
            <div className="flex items-center justify-between"><span>Unreachable</span><span className="font-semibold text-slate-900">{counts?.down ?? '—'}</span></div>
          </div>
          <a href={monitorHref()} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-[11px] font-bold text-sky-800">Open the monitor</a>
        </div>
      </div>

      {fleet?.error ? <div className="card px-4 py-2 text-sm text-rose-700">{fleet.error}</div> : null}
      <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
        <div className="text-sm font-bold text-slate-900">Checks <span className="text-xs font-semibold text-slate-400">{visible.length}</span></div>
        <div className="flex items-center gap-2">
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Filter checks..." className="w-56 rounded-lg border border-slate-200 px-3 py-1.5 text-xs" />
          <ExportButtons filename="db-health-checks.csv" columns={listColumns} rows={listRows} />
        </div>
      </div>
      <div className="hidden grid-cols-[minmax(0,1.4fr)_7rem_minmax(8rem,1fr)_9rem_1rem] gap-3 px-4 pb-1 text-[10px] font-bold uppercase tracking-wide text-slate-400 md:grid">
        <div>Check</div>
        <div>Severity</div>
        <div>Health distribution</div>
        <div className="text-right">Records</div>
        <div />
      </div>
      <div className="divide-y divide-slate-100">
        {visible.map((check) => {
          const records = recordsText(check);
          const clear = distributionText(check);
          return (
            <button
              key={check.id}
              type="button"
              onClick={() => {
                setCheckId(check.id);
                setQuery('');
                setView('check');
              }}
              className={`grid w-full items-center gap-3 border-l-4 px-4 py-3 text-left hover:bg-slate-50 md:grid-cols-[minmax(0,1.4fr)_7rem_minmax(8rem,1fr)_9rem_1rem] ${EDGE[check.severity]}`}
            >
              <span>
                <span className="block text-sm font-bold text-slate-900">{check.title}</span>
                <span className="block text-[11px] text-slate-500">{check.description}</span>
              </span>
              <SeverityPill severity={check.severity} />
              <span className="text-xs text-slate-400">{clear || <ShareBar rows={check.rows} />}</span>
              <span className="text-right text-xs font-semibold text-slate-700">{records}</span>
              <ChevronRight size={14} className="justify-self-end text-slate-400" />
            </button>
          );
        })}
        {!visible.length ? <div className="px-4 py-6 text-xs text-slate-500">No checks match this filter.</div> : null}
      </div>
      <div className="px-4 py-2 text-[11px] text-slate-400">Each bar is that status’s share of the check. Source: Oracle DB Monitor.</div>
      </div>
    </div>
  );
}

function CheckDrill({
  check,
  query,
  onQuery,
  onBack,
  onOpen,
}: {
  check: HealthCheck;
  query: string;
  onQuery: (value: string) => void;
  onBack: () => void;
  onOpen: (alias: string) => void;
}) {
  const columns = columnKeys(check.rows);
  const needle = query.trim().toLowerCase();
  const rows = check.rows.filter((row) => !needle || Object.values(row.cells).join(' ').toLowerCase().includes(needle));
  const groups = new Map<string, Line[]>();
  check.rows.forEach((row) => {
    const list = groups.get(row.database) || [];
    list.push(row);
    groups.set(row.database, list);
  });
  const bad = check.rows.filter((row) => row.status === 'Warning' || row.status === 'Critical').length;
  const banner = check.pending
    ? 'Reading the database detail from the monitor.'
    : bad
      ? `${bad} issue(s) of ${check.rows.length} ${check.unit}`
      : check.rows.length
        ? `${check.rows.length} ${check.unit}`
        : 'Nothing flagged';

  return (
    <div className="space-y-3">
      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
          <div>
            <button type="button" onClick={onBack} className="text-[11px] font-bold text-sky-800">DB Health</button>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <div className="text-base font-bold text-slate-900">{check.title}</div>
              <SeverityPill severity={check.severity} />
            </div>
            <div className="text-xs text-slate-500">{check.description}</div>
          </div>
          <ExportButtons filename={`${check.id}.csv`} columns={columns} rows={rows.map((row) => columns.map((key) => row.cells[key] || ''))} />
        </div>
        <div className={`mx-4 mb-3 rounded-lg px-3 py-2 text-sm ${check.severity === 'Warning' ? 'bg-amber-50 text-amber-950' : check.severity === 'Critical' ? 'bg-rose-50 text-rose-950' : 'bg-slate-50 text-slate-700'}`}>
          {banner}
        </div>
        <div className="grid gap-1 px-4 pb-4 text-xs text-slate-600 md:grid-cols-2">
          <div>Source: Oracle DB Monitor</div>
          <div>Unit: {check.unit}</div>
          <div className="md:col-span-2">Severity rule: {check.rule}</div>
          <div className="md:col-span-2">Summary: {banner}</div>
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="px-4 py-2 text-[10px] font-bold uppercase tracking-wide text-slate-400">Breakdown</div>
        <div className="divide-y divide-slate-100">
          {[...groups.entries()].map(([database, group]) => (
            <button key={database} type="button" onClick={() => onOpen(database)} className="grid w-full grid-cols-[minmax(0,10rem)_minmax(6rem,1fr)_auto] items-center gap-3 px-4 py-2 text-left hover:bg-slate-50">
              <span className="text-sm font-bold text-slate-900">{database}</span>
              <ShareBar rows={group} />
              <span className="text-xs text-slate-600">{group.length} {check.unit}</span>
            </button>
          ))}
          {!groups.size ? <div className="px-4 py-4 text-xs text-slate-500">{distributionText(check)}</div> : null}
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <input value={query} onChange={(event) => onQuery(event.target.value)} placeholder="Filter this list..." className="w-56 rounded-lg border border-slate-200 px-3 py-1.5 text-xs" />
          <span className="text-[11px] text-slate-400">{rows.length} rows</span>
        </div>
        {rows.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-[10px] uppercase tracking-wide text-slate-400">
                  {columns.map((column) => <th key={column} className="px-3 py-2 font-bold">{column}</th>)}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => (
                  <tr key={`${row.database}-${index}`} className="border-t border-slate-100">
                    {columns.map((column) => (
                      <td key={column} className="max-w-xs truncate px-3 py-2 align-top text-slate-800" title={row.cells[column] || ''}>
                        {column === 'Database' ? (
                          <button type="button" className="font-bold text-sky-800" onClick={() => onOpen(row.database)}>{row.database}</button>
                        ) : column === 'Status' ? (
                          <SeverityPill severity={row.status} />
                        ) : (
                          row.cells[column] || '—'
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="px-4 py-6 text-xs text-slate-500">{distributionText(check)}</div>
        )}
      </div>
    </div>
  );
}

function DatabaseCockpit({
  alias,
  fleetRow,
  detail,
  backLabel,
  onBack,
}: {
  alias: string;
  fleetRow?: FleetDb;
  detail?: DbDetail;
  backLabel: string;
  onBack: () => void;
}) {
  const load = detail?.mock_server_load?.cpu_pct != null || detail?.mock_server_load?.mem_pct != null
    ? detail?.mock_server_load
    : { cpu_pct: fleetRow?.cpu_pct, mem_pct: fleetRow?.mem_pct, disk_pct: fleetRow?.disk_pct, load1: null };
  const schemas = detail?.schema_stats || [];
  const flagged = schemas.reduce((sum, schema) => sum + (schema.flagged_count || 0), 0) || fleetRow?.flagged_total || 0;
  const locks = detail?.blocking_sessions?.length ?? fleetRow?.lock_count ?? 0;
  const rman = detail?.rman_detail;
  const spaces = detail?.tablespace_status || [];
  const plans = detail?.plan_watch_issues || [];
  const longQueries = detail?.long_running_queries || [];
  const longIssues = detail?.long_running_issues || [];
  const gate = detail?.gate || fleetRow?.gate || '—';
  const gateTone = (kind: 'ok' | 'warn' | 'bad') => (
    kind === 'bad' ? 'border-rose-300 text-rose-700' : kind === 'warn' ? 'border-amber-300 text-amber-800' : 'border-emerald-300 text-emerald-700'
  );

  return (
    <div className="space-y-3">
      <div className="card px-4 py-3">
        <button type="button" onClick={onBack} className="text-[11px] font-bold text-sky-800">{backLabel}</button>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-lg font-bold text-slate-900">{detail?.alias || alias}</div>
            <div className="text-xs text-slate-500">{[detail?.host || fleetRow?.host, detail?.service, detail?.role || fleetRow?.role].filter(Boolean).join(' · ') || 'Database detail'}</div>
          </div>
          <div className="flex items-center gap-3">
            <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${gate === 'GO' ? SEVERITY_CLASS.Healthy : gate === 'WARN' ? SEVERITY_CLASS.Warning : gate === 'NO-GO' || gate === 'DOWN' ? SEVERITY_CLASS.Critical : SEVERITY_CLASS.Unknown}`}>{gate}</span>
            <a href={monitorHref(`/db/${encodeURIComponent(alias)}`)} target="_blank" rel="noopener noreferrer" className="text-[11px] font-bold text-sky-800">Open full page</a>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
        <Kpi label="CPU" value={pct(load?.cpu_pct)} sub={load?.load1 == null ? 'load' : `load1 ${load.load1}`} />
        <Kpi label="Memory" value={pct(load?.mem_pct)} sub="host memory" />
        <Kpi label="Disk" value={pct(load?.disk_pct)} sub="primary volume" />
        <Kpi label="Blocking sessions" value={String(locks)} sub={locks ? 'action required' : 'none'} />
        <Kpi label="Stats not refreshed" value={String(flagged)} sub={flagged ? 'stale tables' : 'all current'} />
        <Kpi label="RMAN" value={rman?.running ? `${rman.pct_complete ?? 0}%` : (rman?.status || fleetRow?.rman_status || 'IDLE')} sub="backup" />
      </div>

      <div className="card p-4">
        <div className="mb-2 text-sm font-bold text-slate-900">Database health gate</div>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
          <Gate label="Locks" value={locks ? `${locks} blocking` : 'None'} className={gateTone(locks ? 'bad' : 'ok')} />
          <Gate label="Stats" value={flagged ? `${flagged} stale` : 'Clean'} className={gateTone(flagged ? 'warn' : 'ok')} />
          <Gate label="Backup" value={rman?.status || fleetRow?.rman_status || 'IDLE'} className={gateTone(rman?.status === 'FAILED' ? 'bad' : rman?.running ? 'warn' : 'ok')} />
          <Gate label="Tablespace" value={detail?.tablespace_monitoring_enabled === false ? 'Off' : (detail?.tablespace_issues?.length ? `${detail.tablespace_issues.length} critical` : 'OK')} className={gateTone(detail?.tablespace_issues?.length ? 'bad' : 'ok')} />
          <Gate label="Execution plan" value={plans.length ? `${plans.length} changed` : 'OK'} className={gateTone(plans.length ? 'warn' : 'ok')} />
          <Gate label="Long queries" value={longIssues.length ? `${longIssues.length} critical` : longQueries.length ? `${longQueries.length} slow` : 'None'} className={gateTone(longIssues.length ? 'bad' : longQueries.length ? 'warn' : 'ok')} />
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div className="card p-4">
          <div className="mb-2 text-sm font-bold text-slate-900">Schema stats status</div>
          {schemas.length === 0 ? <div className="text-xs text-slate-500">No schema stats collected this cycle.</div> : schemas.map((schema) => (
            <div key={schema.schema} className="mb-3 rounded-lg border border-slate-200 p-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="font-bold text-slate-900">{schema.schema}</div>
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${schema.warning || schema.flagged_count ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-700'}`}>{schema.warning || schema.flagged_count ? 'ISSUES' : 'OK'}</span>
              </div>
              <div className="mt-1 text-slate-500">Managed tables {schema.managed_total}</div>
              <div className="text-slate-500">Stats not refreshed {schema.flagged_count}</div>
              <div className="mt-2 flex flex-wrap gap-1">
                {(schema.flagged || []).slice(0, 12).map((table) => (
                  <span key={`${table.table_owner}.${table.table_name}`} className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
                    {table.table_name} ({table.hours_since_analyzed == null ? 'never' : `${Number(table.hours_since_analyzed).toFixed(1)}h`})
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="space-y-3">
          <div className="card p-4 text-xs">
            <div className="mb-1 text-sm font-bold text-slate-900">RMAN backup status</div>
            <div className="text-slate-600">
              {rman?.running
                ? `Running ${rman.pct_complete ?? 0}% · ${rman.input_type || ''} · ${rman.status || ''}`
                : `No RMAN backup currently running (status: ${rman?.status || fleetRow?.rman_status || 'IDLE'}).`}
            </div>
          </div>
          <div className="card p-4 text-xs">
            <div className="mb-1 text-sm font-bold text-slate-900">Execution plan change (BIP/BIF)</div>
            {plans.length === 0 ? <div className="text-slate-600">No BIP/BIF SQL plan regressions in the lookback window.</div> : plans.map((plan, index) => (
              <div key={index} className="text-slate-700">{text(plan.module)} · {text(plan.sql_id)} · {text(plan.baseline_plan_hash)} → {text(plan.current_plan_hash)} · {text(plan.elapsed_seconds)}s</div>
            ))}
          </div>
        </div>
      </div>

      <div className="card p-4">
        <div className="mb-2 flex items-center justify-between">
          <div className="text-sm font-bold text-slate-900">Tablespace usage</div>
          <div className="text-[11px] text-slate-400">{spaces.length ? `${spaces.length} tablespaces monitored` : ''}</div>
        </div>
        {detail?.tablespace_monitoring_enabled === false ? <div className="text-xs text-slate-500">Tablespace monitoring is switched off on the monitor.</div> : (
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-7">
            {spaces.map((space) => {
              const used = Number(space.pct_used) || 0;
              const bar = space.status === 'CRITICAL' ? 'bg-rose-500' : space.status === 'WARN' ? 'bg-amber-500' : 'bg-emerald-500';
              return (
                <div key={space.name} className="rounded-lg border border-slate-200 px-2 py-2">
                  <div className="flex items-center justify-between gap-1 text-[11px] font-bold text-slate-800">
                    <span className="truncate">{space.name}</span>
                    <span className={space.status === 'CRITICAL' ? 'text-rose-700' : space.status === 'WARN' ? 'text-amber-700' : 'text-emerald-700'}>{space.status || 'OK'}</span>
                  </div>
                  <div className="text-[10px] text-slate-400">Used</div>
                  <div className="text-sm font-bold text-slate-900">{pct(space.pct_used, 1)}</div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100">
                    <div className={`h-full ${bar}`} style={{ width: `${Math.max(0, Math.min(100, used))}%` }} />
                  </div>
                </div>
              );
            })}
            {!spaces.length ? <div className="text-xs text-slate-500">No tablespace rows this cycle.</div> : null}
          </div>
        )}
      </div>

      <SimpleSection title="Blocking sessions" empty="No blocking sessions found." columns={['Blocker', 'Blocked', 'User', 'Machine', 'Program', 'SQL_ID', 'Event', 'Seconds']} rows={(detail?.blocking_sessions || []).map((row) => ({
        Blocker: `${text(row.blocking_sid)},${text(row.blocking_serial)}`,
        Blocked: `${text(row.blocked_sid)},${text(row.blocked_serial)}`,
        User: text(row.username),
        Machine: text(row.machine),
        Program: text(row.program),
        SQL_ID: text(row.sql_id),
        Event: text(row.event),
        Seconds: text(row.seconds_in_wait),
      }))} />

      <SimpleSection title="Long running queries" empty="No long running queries this cycle." columns={['SID', 'User', 'Machine', 'SQL_ID', 'Seconds', 'Status', 'SQL']} rows={longQueries.map((row) => ({
        SID: text(row.sid),
        User: text(row.username),
        Machine: text(row.machine),
        SQL_ID: text(row.sql_id),
        Seconds: text(row.seconds_running),
        Status: text(row.status),
        SQL: text(row.sql_text),
      }))} />

      <SimpleSection title={`Top SQL sessions${detail?.top_sql?.length ? ` · ${detail.top_sql.length} active` : ''}`} empty="No active SQL captured this cycle." columns={['SID', 'SER#', 'User', 'SQL_ID', 'Plan#', 'CPU s', 'Elapsed s', 'Buffer gets', 'Disk reads', 'Exec', 'SQL']} rows={(detail?.top_sql || []).map((row) => ({
        SID: text(row.sid),
        'SER#': text(row.serial),
        User: text(row.username),
        SQL_ID: text(row.sql_id),
        'Plan#': text(row.plan_hash_value),
        'CPU s': text(row.cpu_time),
        'Elapsed s': text(row.elapsed_time),
        'Buffer gets': text(row.buffer_gets),
        'Disk reads': text(row.disk_reads),
        Exec: text(row.executions),
        SQL: text(row.sql_text),
      }))} />
    </div>
  );
}

function Kpi({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="card px-3 py-2">
      <div className="text-[10px] font-bold uppercase tracking-wide text-slate-400">{label}</div>
      <div className="text-lg font-bold text-slate-900">{value}</div>
      <div className="text-[11px] text-slate-500">{sub}</div>
    </div>
  );
}

function Gate({ label, value, className }: { label: string; value: string; className: string }) {
  return (
    <div className={`rounded-lg border px-3 py-2 ${className}`}>
      <div className="text-[10px] font-bold uppercase tracking-wide">{label}</div>
      <div className="text-sm font-bold text-slate-900">{value}</div>
    </div>
  );
}

function SimpleSection({ title, empty, columns, rows }: { title: string; empty: string; columns: string[]; rows: Array<Record<string, string>> }) {
  return (
    <div className="card overflow-hidden">
      <div className="px-4 py-3 text-sm font-bold text-slate-900">{title}</div>
      {rows.length === 0 ? <div className="px-4 pb-4 text-xs text-slate-500">{empty}</div> : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="text-[10px] uppercase tracking-wide text-slate-400">
                {columns.map((column) => <th key={column} className="px-3 py-2 font-bold">{column}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={index} className="border-t border-slate-100">
                  {columns.map((column) => (
                    <td key={column} className="max-w-xs truncate px-3 py-2 align-top text-slate-800" title={row[column] || ''}>{row[column] || '—'}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
