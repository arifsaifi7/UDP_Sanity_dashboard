import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Columns3, Copy, Download, ListTodo, Mail, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { resolveAlertEmail } from '../config/alertRecordEmail';
import api, { requestError } from '../lib/api';
import { displayValue, formatIst } from '../lib/istTime';
import { openOutlookDraft } from '../lib/outlookDraft';
import { useConnections } from '../context/ConnectionContext';
import { useAuth } from '../context/AuthContext';
import { canChange } from '../lib/access';

interface PendencyJob {
  id: string;
  name: string;
  section: 'heal';
  maxRows: number;
  enabled: boolean;
}

interface PendencyReport {
  id: string;
  name: string;
  sql: string;
  buttonLabel: string;
  jobId: string;
  scopeToRow: boolean;
  rowActions: Record<string, string>;
  enabled?: boolean;
  refreshSeconds?: number;
}

interface DetailQueryConfig {
  name: string;
  sql: string;
  enabled: boolean;
  refreshSeconds: number;
}

interface ColumnPreset {
  id: string;
  label: string;
  columns: string[];
}

interface PendencyConfig {
  reports: PendencyReport[];
  jobs: PendencyJob[];
  detail?: DetailQueryConfig;
  presets?: ColumnPreset[];
}

interface QueryResult {
  reportId: string;
  columns: string[];
  rows: Record<string, unknown>[];
  fetchedAt?: string;
  connectionName?: string;
}

interface DetailResult {
  reportId: string;
  table: string;
  column: string;
  value: string | null;
  columns: string[];
  rows: Record<string, unknown>[];
  truncated?: boolean;
  limit?: number;
  page?: number;
  pageSize?: number;
  fetchedAt?: string;
  connectionName?: string;
}

function pendencyCacheKey(id: string) {
  return `udp_pendency_${id}`;
}

const CACHE_TTL_MS = 30000;
const SUMMARY_PAGE_SIZE = 100;
const DETAIL_PAGE_SIZE = 100;

function cacheIsFresh(fetchedAt?: string) {
  const at = Date.parse(fetchedAt || '');
  return Number.isFinite(at) && Date.now() - at < CACHE_TTL_MS;
}

function readPendencyCache(id: string): QueryResult | null {
  try {
    const raw = sessionStorage.getItem(pendencyCacheKey(id));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as QueryResult;
    if (!parsed || parsed.reportId !== id || !Array.isArray(parsed.rows)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writePendencyCache(result: QueryResult) {
  try {
    sessionStorage.setItem(pendencyCacheKey(result.reportId), JSON.stringify(result));
  } catch {
    /* the browser can refuse a full store */
  }
}

function isCountColumn(name: string) {
  const text = String(name || '').trim();
  return /^(cnt|count|count\(\*\))$/i.test(text) || /^count\s*\(/i.test(text);
}

function actionValues(row: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  Object.keys(row || {}).forEach((key) => {
    if (!/^[A-Za-z][A-Za-z0-9_$#]*$/.test(key) || isCountColumn(key)) return;
    const value = row[key];
    out[key.toUpperCase()] = value == null || value === '' ? null : value;
  });
  return out;
}

function rowKey(values: Record<string, unknown>) {
  return Object.keys(values)
    .sort()
    .map((key) => `${key}=${values[key] == null ? '' : String(values[key])}`)
    .join('|');
}

const UI_KEY = 'udp_pendency_ui';

const FALLBACK_PRESETS: ColumnPreset[] = [
  {
    id: 'SMART',
    label: 'SMART',
    columns: [
      'ACTION_NAME',
      'ORDER_NUMBER',
      'DUNNING_STATUS_ID_DPD',
      'DUNNING_PROFILE_ID',
      'REMARKS',
      'ERROR',
      'START_DATE',
    ],
  },
  {
    id: 'BDER',
    label: 'BDER',
    columns: [
      'ACTION_NAME',
      'ORDER_NUMBER',
      'LOB_NAME',
      'DUNNING_STATUS_ID',
      'DUNNING_STATUS_ID_DPD',
      'DUNNING_PROFILE_ID',
      'REMARKS',
      'ERROR',
      'START_DATE',
    ],
  },
  {
    id: 'SIEBEL',
    label: 'SIEBEL',
    columns: [
      'ACTION_NAME',
      'ORDER_NUMBER',
      'LOB_NAME',
      'STATUS',
      'DUNNING_PROFILE_ID',
      'REMARKS',
      'ERROR',
      'START_DATE',
      'TRIG_TYPE',
    ],
  },
  {
    id: 'FX',
    label: 'FX',
    columns: [
      'ACTION_NAME',
      'ORDER_NUMBER',
      'LOB_NAME',
      'POLICY_ID',
      'OVERDUE',
      'DUNNING_PROFILE_ID',
      'REMARKS',
      'ERROR',
      'START_DATE',
    ],
  },
  {
    id: 'ERROR',
    label: 'ERROR',
    columns: ['ORDER_NUMBER', 'DUNNING_PROFILE_ID', 'REMARKS', 'ERROR', 'START_DATE'],
  },
];

function isIdentifierColumn(name: string) {
  const text = String(name || '').trim().toUpperCase();
  if (!text || isCountColumn(text) || text === 'DPD' || text === 'OVERDUE') return false;
  if (/(?:^|_)(?:ID|IDS|KEY)(?:_|$)/.test(text)) return true;
  return /(?:^|_)(?:NUM|NBR|NO|NUMBER)$/.test(text);
}

function cellText(value: unknown, column?: string) {
  if (value == null || value === '') return '(null)';
  if (column && isIdentifierColumn(column)) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return Number.isInteger(value) ? String(value) : String(Math.trunc(value));
    }
    const text = displayValue(value).trim();
    if (/^-?\d{1,3}(,\d{3})+$/.test(text)) return text.replace(/,/g, '');
    return text;
  }
  if (typeof value === 'number') return value.toLocaleString();
  if (typeof value === 'object' && !(value instanceof Date)) return JSON.stringify(value);
  return displayValue(value);
}

function readUi() {
  const empty = {
    summaryFilters: {} as Record<string, string>,
    preset: 'ALL',
    visibleColumns: null as string[] | null,
    owner: 'ALL',
  };
  try {
    const parsed = JSON.parse(localStorage.getItem(UI_KEY) || '');
    let preset = String(parsed?.preset || '').trim().toUpperCase();
    if (!preset) {
      const system = String(parsed?.system || 'ALL').trim().toUpperCase();
      preset = ['SMART', 'BDER', 'SIEBEL', 'FX', 'ERROR'].includes(system) ? system : 'ALL';
    }
    if (preset !== 'ALL' && preset !== 'CUSTOM' && !/^[A-Z0-9_]{1,20}$/.test(preset)) preset = 'ALL';
    const visibleColumns = Array.isArray(parsed?.visibleColumns)
      ? parsed.visibleColumns.map(String).filter(Boolean)
      : null;
    const owner = String(parsed?.owner || 'ALL').trim() || 'ALL';
    return {
      summaryFilters:
        parsed?.summaryFilters && typeof parsed.summaryFilters === 'object' ? parsed.summaryFilters : {},
      preset,
      visibleColumns,
      owner,
    };
  } catch {
    return empty;
  }
}

function presetList(config: PendencyConfig | null) {
  const list = config?.presets;
  return Array.isArray(list) && list.length ? list : FALLBACK_PRESETS;
}

function columnKey(names: string[]) {
  return names.map((name) => name.toUpperCase()).sort().join('|');
}

function wantedColumns(preset: string, visible: string[] | null, presets: ColumnPreset[], all: string[]) {
  if (visible) return visible;
  if (preset === 'ALL') return all;
  const found = presets.find((item) => item.id.toUpperCase() === preset.toUpperCase());
  return found ? found.columns : [];
}

function shownColumns(all: string[], preset: string, visible: string[] | null, presets: ColumnPreset[]) {
  if (preset === 'ALL' && !visible) return all;
  const wanted = new Set(wantedColumns(preset, visible, presets, all).map((name) => name.toUpperCase()));
  return all.filter((column) => wanted.has(column.toUpperCase()));
}

function ownerColumnName(columns: string[]) {
  return columns.find((column) => /^owner$/i.test(column)) || '';
}

function ownerLabel(value: unknown) {
  if (value == null || String(value).trim() === '') return '(null)';
  return String(value).trim();
}

function ownerChoices(rows: Record<string, unknown>[], column: string) {
  const seen = new Set<string>();
  rows.forEach((row) => seen.add(ownerLabel(row[column])));
  return [...seen].sort((a, b) => {
    if (a === '(null)') return 1;
    if (b === '(null)') return -1;
    return a.localeCompare(b);
  });
}

function rowsForOwner(rows: Record<string, unknown>[], column: string, owner: string) {
  if (!column || owner === 'ALL') return rows;
  return rows.filter((row) => ownerLabel(row[column]) === owner);
}

function remarkKey(value: unknown) {
  return value == null || value === '' ? '(null)' : String(value);
}

function csvCell(value: unknown) {
  const text = value == null || value === '' ? '' : displayValue(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function downloadCsv(name: string, columns: string[], rows: Record<string, unknown>[]) {
  const lines = [columns.map(csvCell).join(',')];
  rows.forEach((row) => lines.push(columns.map((column) => csvCell(row[column])).join(',')));
  const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function fileSlug(value: string) {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  return slug || 'remark';
}

function DetailToolbar({
  columns,
  presets,
  preset,
  visibleColumns,
  columnsOpen,
  saving,
  onPreset,
  onToggleColumn,
  onColumnsOpen,
  onSavePresets,
}: {
  columns: string[];
  presets: ColumnPreset[];
  preset: string;
  visibleColumns: string[] | null;
  columnsOpen: boolean;
  saving: boolean;
  onPreset: (preset: string) => void;
  onToggleColumn: (column: string) => void;
  onColumnsOpen: (open: boolean) => void;
  onSavePresets: (presets: ColumnPreset[]) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<ColumnPreset[]>([]);
  const [editIndex, setEditIndex] = useState(0);
  const [newName, setNewName] = useState('');
  const wanted = new Set(wantedColumns(preset, visibleColumns, presets, columns).map((name) => name.toUpperCase()));
  const buttons = [{ id: 'ALL', label: 'ALL' }, ...presets.map((item) => ({ id: item.id, label: item.label || item.id }))];
  const current = draft[editIndex];
  const currentColumns = new Set((current?.columns || []).map((name) => name.toUpperCase()));

  const startEdit = () => {
    const next = presets.map((item) => ({ ...item, columns: item.columns.slice() }));
    const selected = next.findIndex((item) => item.id.toUpperCase() === preset.toUpperCase());
    setDraft(next);
    setEditIndex(selected >= 0 ? selected : 0);
    setNewName('');
    setEditing(true);
  };

  const toggleDraftColumn = (column: string) => {
    setDraft((rows) =>
      rows.map((item, index) => {
        if (index !== editIndex) return item;
        const has = item.columns.some((name) => name.toUpperCase() === column.toUpperCase());
        return {
          ...item,
          columns: has
            ? item.columns.filter((name) => name.toUpperCase() !== column.toUpperCase())
            : [...item.columns, column],
        };
      })
    );
  };

  const useScreenColumns = () => {
    const shown = shownColumns(columns, preset, visibleColumns, presets);
    setDraft((rows) => rows.map((item, index) => (index === editIndex ? { ...item, columns: shown.slice() } : item)));
  };

  const addView = () => {
    const label = newName.trim();
    if (!label) {
      toast.error('Type a name for the new view');
      return;
    }
    const shown = shownColumns(columns, preset, visibleColumns, presets);
    setEditIndex(draft.length);
    setDraft((rows) => [...rows, { id: '', label, columns: shown.length ? shown : columns.slice() }]);
    setNewName('');
  };

  const saveViews = async () => {
    if (draft.some((item) => !item.label.trim() || item.columns.length === 0)) {
      toast.error('Each view needs a name and at least one column');
      return;
    }
    try {
      await onSavePresets(draft);
      setEditing(false);
    } catch {
      /* parent shows the error */
    }
  };

  return (
    <div className="relative border-b border-slate-200">
      <div className="flex flex-wrap items-center gap-1 px-3 py-2">
        {buttons.map((item) => {
          const selected = preset.toUpperCase() === item.id.toUpperCase();
          return (
            <button
              key={item.id}
              type="button"
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border ${
                selected
                  ? 'bg-rose-600 text-white border-rose-600'
                  : 'bg-white text-slate-700 border-slate-200 hover:border-rose-300'
              }`}
              onClick={() => onPreset(item.id)}
            >
              {item.label}
            </button>
          );
        })}
        <span className="text-[11px] text-slate-400 ml-1">Column view</span>
        <button type="button" className="btn-ghost text-[11px] ml-auto" onClick={() => (editing ? setEditing(false) : startEdit())}>
          {editing ? 'Close editor' : 'Edit views'}
        </button>
        {columnsOpen && (
          <div className="absolute right-3 top-11 z-20 w-64 max-h-72 overflow-auto rounded-lg border border-slate-200 bg-white shadow-lg p-2">
            <div className="text-[11px] font-semibold text-slate-500 mb-1">Show columns</div>
            {columns.map((column) => (
              <label key={column} className="flex items-center gap-2 text-xs text-slate-800 py-0.5">
                <input type="checkbox" checked={wanted.has(column.toUpperCase())} onChange={() => onToggleColumn(column)} />
                {column}
              </label>
            ))}
            <button className="btn-ghost text-xs mt-1" onClick={() => onColumnsOpen(false)}>
              Done
            </button>
          </div>
        )}
      </div>
      {editing && (
        <div className="px-3 pb-3 space-y-2">
          <div className="text-[11px] text-slate-500">
            Rename a view, tick the columns it should show, or add a view from the columns on screen. ALL always shows
            every column. Save stores this for the next visit.
          </div>
          <div className="flex flex-wrap gap-1">
            {draft.map((item, index) => (
              <button
                key={`${item.id}-${index}`}
                type="button"
                className={`px-2 py-0.5 rounded text-[11px] border ${
                  index === editIndex ? 'bg-slate-800 text-white border-slate-800' : 'bg-white text-slate-700 border-slate-200'
                }`}
                onClick={() => setEditIndex(index)}
              >
                {item.label || 'Untitled'}
              </button>
            ))}
          </div>
          {current && (
            <div className="flex flex-wrap items-center gap-2">
              <input
                className="input h-8 w-40 text-xs"
                value={current.label}
                onChange={(event) =>
                  setDraft((rows) => rows.map((item, index) => (index === editIndex ? { ...item, label: event.target.value } : item)))
                }
              />
              <button type="button" className="btn-secondary text-xs" onClick={useScreenColumns}>
                Use columns on screen
              </button>
              <button
                type="button"
                className="btn-ghost text-xs"
                onClick={() => {
                  setDraft((rows) => rows.filter((_, index) => index !== editIndex));
                  setEditIndex(0);
                }}
              >
                <Trash2 size={12} /> Remove
              </button>
            </div>
          )}
          <div className="flex flex-wrap gap-x-3 gap-y-1 max-h-28 overflow-auto">
            {columns.map((column) => (
              <label key={column} className="flex items-center gap-1.5 text-[11px] text-slate-800">
                <input type="checkbox" checked={currentColumns.has(column.toUpperCase())} onChange={() => toggleDraftColumn(column)} />
                {column}
              </label>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              className="input h-8 w-40 text-xs"
              placeholder="New view name"
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') addView();
              }}
            />
            <button type="button" className="btn-secondary text-xs" onClick={addView}>
              <Plus size={12} /> Add view
            </button>
            <button type="button" className="btn-primary text-xs" onClick={saveViews} disabled={saving}>
              {saving ? 'Saving…' : 'Save views'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function DetailTable({
  columns,
  rows,
  presets,
  preset,
  visibleColumns,
  ownerFilter,
}: {
  columns: string[];
  rows: Record<string, unknown>[];
  presets: ColumnPreset[];
  preset: string;
  visibleColumns: string[] | null;
  ownerFilter: string;
}) {
  const shown = shownColumns(columns, preset, visibleColumns, presets);
  const ownerColumn = ownerColumnName(columns);
  const visibleRows = rowsForOwner(rows, ownerColumn, ownerFilter);
  if (!shown.length) {
    const label = preset === 'ALL' || preset === 'CUSTOM' ? 'selected' : preset;
    return (
      <div className="p-6 text-sm text-slate-600">
        None of the {label} columns are in this result. Open Columns to choose.
      </div>
    );
  }
  if (!visibleRows.length) {
    return <div className="p-6 text-sm text-slate-600">No orders for {ownerFilter}.</div>;
  }
  return (
    <table className="w-max text-[11px] border-collapse text-slate-900">
      <thead className="sticky top-0 bg-slate-100 text-slate-900">
        <tr>
          {shown.map((column) => (
            <th key={column} className="font-bold px-1.5 py-1 whitespace-nowrap text-left">
              {column}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {visibleRows.map((row, index) => (
          <tr key={index} className="border-t border-slate-200">
            {shown.map((column) => (
              <td
                key={column}
                className={`px-1.5 py-0.5 whitespace-nowrap font-medium text-slate-950 ${
                  isIdentifierColumn(column) ? 'tabular-nums' : ''
                }`}
              >
                {cellText(row[column], column)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function UdpPendency() {
  const { active } = useConnections();
  const { user } = useAuth();
  const admin = canChange(user, 'pendency');
  const [config, setConfig] = useState<PendencyConfig | null>(null);
  const [reportId, setReportId] = useState('');
  const [result, setResult] = useState<QueryResult | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [runningKey, setRunningKey] = useState('');
  const savedUi = useRef(readUi());
  const [filters, setFilters] = useState<Record<string, string>>(savedUi.current.summaryFilters);
  const [preset, setPreset] = useState(savedUi.current.preset);
  const [visibleColumns, setVisibleColumns] = useState<string[] | null>(savedUi.current.visibleColumns);
  const [ownerFilter, setOwnerFilter] = useState(savedUi.current.owner);
  const [savingViews, setSavingViews] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const detailValueRef = useRef<unknown>(undefined);
  const resultRef = useRef<QueryResult | null>(null);
  const [detail, setDetail] = useState<DetailResult | null>(null);
  const [detailError, setDetailError] = useState('');
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailKey, setDetailKey] = useState('');
  const [detailPage, setDetailPage] = useState(1);
  const [summaryPage, setSummaryPage] = useState(1);
  const [downloading, setDownloading] = useState(false);
  const detailRef = useRef<HTMLDivElement>(null);
  const summaryFlight = useRef(new Map<string, Promise<void>>());
  const detailFlight = useRef(new Map<string, Promise<void>>());
  const summaryGen = useRef(0);
  const detailGen = useRef(0);

  const enabledReports = useMemo(
    () => (config?.reports || []).filter((item) => item.enabled !== false),
    [config]
  );
  const report = useMemo(
    () => enabledReports.find((item) => item.id === reportId) || enabledReports[0] || null,
    [enabledReports, reportId]
  );

  const loadConfig = async () => {
    const response = await api.get<PendencyConfig>('/pendency');
    setConfig(response.data);
    setReportId((current) => {
      const enabled = (response.data.reports || []).filter((item) => item.enabled !== false);
      return enabled.some((item) => item.id === current) ? current : enabled[0]?.id || '';
    });
    return response.data;
  };

  const loadRows = async (id: string, silent = false, force = false) => {
    if (!id) {
      resultRef.current = null;
      setResult(null);
      setLoading(false);
      return;
    }
    const cached = readPendencyCache(id);
    if (cached) {
      resultRef.current = cached;
      setResult(cached);
      setError('');
    }
    if (!force && cached && cacheIsFresh(cached.fetchedAt)) {
      setLoading(false);
      return;
    }
    if (!force) {
      const pending = summaryFlight.current.get(id);
      if (pending) return pending;
    }
    const gen = ++summaryGen.current;
    if (!silent) setLoading(force || !cached);
    if (!silent) {
      setDetail(null);
      setDetailError('');
      setDetailKey('');
      setDetailPage(1);
      setDetailLoading(false);
      detailValueRef.current = undefined;
    }
    let task: Promise<void> = Promise.resolve();
    task = (async () => {
      try {
        const response = await api.post<QueryResult>('/pendency/query', { reportId: id, refresh: force }, { timeout: 50000 });
        if (gen !== summaryGen.current) return;
        resultRef.current = response.data;
        setResult(response.data);
        writePendencyCache(response.data);
        setError('');
      } catch (err: any) {
        if (gen !== summaryGen.current) return;
        const message = requestError(err, 'Could not read pendency');
        if (resultRef.current && resultRef.current.reportId === id) {
          setError('');
          if (!silent) toast.error(message);
        } else {
          resultRef.current = null;
          setResult(null);
          setError(message);
        }
      } finally {
        if (gen === summaryGen.current) setLoading(false);
        if (summaryFlight.current.get(id) === task) summaryFlight.current.delete(id);
      }
    })();
    summaryFlight.current.set(id, task);
    return task;
  };

  useEffect(() => {
    let cancelled = false;
    loadConfig()
      .then((data) => {
        if (cancelled) return;
        const id = data.reports.find((item) => item.enabled !== false)?.id || '';
        setReportId(id);
        return loadRows(id);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err?.response?.data?.error || 'Could not load UDP Pendency');
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [active?.id]);

  const jobsById = useMemo(() => {
    const map = new Map<string, PendencyJob>();
    (config?.jobs || []).forEach((job) => map.set(job.id, job));
    return map;
  }, [config]);

  const resolvedJobId = (row: Record<string, unknown>) => {
    if (!report) return '';
    const key = rowKey(actionValues(row));
    const picked = (key && report.rowActions?.[key]) || report.jobId || '';
    return jobsById.has(picked) ? picked : '';
  };

  const assignJob = async (row: Record<string, unknown>, jobId: string) => {
    if (!report) return;
    try {
      const response = await api.put<PendencyConfig>('/pendency/action', {
        reportId: report.id,
        values: row,
        jobId,
      });
      setConfig(response.data);
      toast.success(jobId ? 'Action saved for this row' : 'This row uses the default action');
    } catch (err: any) {
      toast.error(err?.response?.data?.error || 'Could not save the action');
    }
  };

  const runRow = async (row: Record<string, unknown>) => {
    if (!report) return;
    const jobId = resolvedJobId(row);
    const job = jobsById.get(jobId);
    if (!job) {
      toast.error('Choose a healing job for this row first');
      return;
    }
    const values = actionValues(row);
    const detail = Object.keys(values)
      .map((key) => `${key} = ${values[key] == null ? '(null)' : String(values[key])}`)
      .join('\n');
    const scopeNote = report.scopeToRow
      ? `Only orders matching this row are sent. The healing query must include those columns. At most ${job.maxRows} orders are sent in one run.`
      : 'This runs the healing job as it is configured, not only this row.';
    const ok = window.confirm(`Run "${job.name}"?\n\n${detail}\n\n${scopeNote}`);
    if (!ok) return;
    const key = rowKey(values);
    setRunningKey(key);
    try {
      const response = await api.post<{ section: string; jobName: string }>('/pendency/act', {
        reportId: report.id,
        values: row,
      });
      const where = '/settings/heal-sop';
      toast.success(
        (t) => (
          <span>
            {response.data.jobName} started.{' '}
            <Link className="underline" to={where} onClick={() => toast.dismiss(t.id)}>
              Open the job
            </Link>
          </span>
        ),
        { duration: 6000 }
      );
    } catch (err: any) {
      toast.error(err?.response?.data?.error || 'Could not start the healing');
    } finally {
      setRunningKey('');
    }
  };

  const columns = result?.columns || [];
  const remarkColumn = columns.find((column) => column.toUpperCase() === 'REMARKS') || '';

  const openRemark = async (value: unknown, refresh = false, page = 1, owner = ownerFilter, toggle = false) => {
    if (!report || !remarkColumn) return;
    const key = remarkKey(value);
    if (toggle && detailKey === key && (detail || detailError)) {
      setDetail(null);
      setDetailError('');
      setDetailKey('');
      setDetailPage(1);
      detailValueRef.current = undefined;
      return;
    }
    const flightKey = `${report.id}\n${key}\n${owner}\n${page}`;
    if (!refresh) {
      const pending = detailFlight.current.get(flightKey);
      if (pending) return pending;
    }
    const gen = ++detailGen.current;
    detailValueRef.current = value;
    setDetailKey(key);
    setDetailPage(page);
    if (!refresh && page === 1) setDetail(null);
    setDetailLoading(true);
    setDetailError('');
    let task: Promise<void> = Promise.resolve();
    task = (async () => {
      try {
        const response = await api.post<DetailResult>(
          '/pendency/detail',
          {
            reportId: report.id,
            column: remarkColumn,
            value: value == null || value === '' ? null : value,
            owner: owner === 'ALL' ? null : owner,
            page,
            refresh,
          },
          { timeout: 30000 }
        );
        if (gen !== detailGen.current) return;
        setDetail(response.data);
        setDetailPage(response.data.page || page);
      } catch (err: any) {
        if (gen !== detailGen.current) return;
        setDetail(null);
        setDetailError(requestError(err, 'Could not load the orders'));
      } finally {
        if (gen === detailGen.current) setDetailLoading(false);
        if (detailFlight.current.get(flightKey) === task) detailFlight.current.delete(flightKey);
      }
    })();
    detailFlight.current.set(flightKey, task);
    return task;
  };

  const detailColumns = () => shownColumns(detail?.columns || [], preset, visibleColumns, columnPresets);

  const copyDetail = async () => {
    const columns = detailColumns();
    const rows = detail?.rows || [];
    if (!columns.length || !rows.length) return;
    const text = [columns.join('\t'), ...rows.map((row) => columns.map((column) => displayValue(row[column])).join('\t'))].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Copied');
    } catch {
      toast.error('Could not copy');
    }
  };

  const emailDetail = () => {
    const columns = detail?.columns || [];
    const rows = detail?.rows || [];
    if (!columns.length || !rows.length) return;
    const count = (remarkTotal != null ? remarkTotal : rows.length).toLocaleString('en-IN');
    const message = resolveAlertEmail('UDP Pendency', {
      category: 'UDP Pendency',
      check: report?.name || 'UDP Pendency',
      alertType: detailKey || 'Remark',
      severity: remarkTotal && remarkTotal > 0 ? 'Warning' : 'Not graded',
      count,
      errorDetails: detailKey ? `REMARKS = ${detailKey}` : 'No remark text',
      timestamp: formatIst(new Date()),
      scope: `${rows.length.toLocaleString('en-IN')} order row(s) are attached.`,
      filter: ownerFilter === 'ALL' ? 'None' : `Owner: ${ownerFilter}`,
    });
    const fileName = message.csvFileName.toLowerCase().endsWith('.csv') ? message.csvFileName : `${message.csvFileName}.csv`;
    const lines = [columns.map((column) => csvCell(column)).join(',')];
    rows.forEach((row) => lines.push(columns.map((column) => csvCell(row[column])).join(',')));
    openOutlookDraft({
      to: message.to,
      cc: message.cc,
      subject: message.subject,
      html: message.bodyHtml,
      attachment: message.attachCsv ? { fileName, content: `\uFEFF${lines.join('\r\n')}` } : undefined,
    });
    toast.success('Outlook draft is ready. Open it, review the message, then send.');
  };

  const downloadRemark = async () => {
    if (!report || !remarkColumn || detailValueRef.current === undefined || downloading) return;
    setDownloading(true);
    try {
      const response = await api.post<DetailResult>(
        '/pendency/detail',
        {
          reportId: report.id,
          column: remarkColumn,
          value: detailValueRef.current == null || detailValueRef.current === '' ? null : detailValueRef.current,
          owner: ownerFilter === 'ALL' ? null : ownerFilter,
          all: true,
        },
        { timeout: 70000 }
      );
      downloadCsv(`udp-pendency-${fileSlug(detailKey)}.csv`, response.data.columns, response.data.rows);
    } catch (err: any) {
      toast.error(requestError(err, 'Could not download the orders'));
    } finally {
      setDownloading(false);
    }
  };

  useEffect(() => {
    if ((detail || detailError || detailLoading) && detailRef.current) {
      detailRef.current.scrollIntoView({ block: 'nearest' });
    }
  }, [detail, detailError, detailLoading]);

  useEffect(() => {
    localStorage.setItem(
      UI_KEY,
      JSON.stringify({ summaryFilters: filters, preset, visibleColumns, owner: ownerFilter })
    );
  }, [filters, preset, visibleColumns, ownerFilter]);

  useEffect(() => {
    setSummaryPage(1);
  }, [report?.id, filters]);

  useEffect(() => {
    const seconds = Number(report?.refreshSeconds) || 0;
    if (!report || seconds <= 0) return;
    const timer = window.setInterval(() => loadRows(report.id, true), seconds * 1000);
    return () => window.clearInterval(timer);
  }, [report?.id, report?.refreshSeconds, active?.id]);

  useEffect(() => {
    const seconds = Number(config?.detail?.refreshSeconds) || 0;
    if (!detailKey || seconds <= 0 || config?.detail?.enabled === false) return;
    const timer = window.setInterval(() => {
      if (detailValueRef.current !== undefined) openRemark(detailValueRef.current, true);
    }, seconds * 1000);
    return () => window.clearInterval(timer);
  }, [detailKey, config?.detail?.refreshSeconds, config?.detail?.enabled, report?.id]);

  const actionLabel = (row: Record<string, unknown>) => {
    const jobId = resolvedJobId(row);
    if (!jobId) return 'Choose action';
    return jobsById.get(jobId)?.name || 'Choose action';
  };

  const columnPresets = presetList(config);

  const choosePreset = (id: string) => {
    if (id === 'ALL') {
      setPreset('ALL');
      setVisibleColumns(null);
      return;
    }
    const found = columnPresets.find((item) => item.id.toUpperCase() === id.toUpperCase());
    setPreset(found?.id || id);
    setVisibleColumns(found ? found.columns.slice() : []);
  };

  const savePresets = async (next: ColumnPreset[]) => {
    if (!config) return;
    setSavingViews(true);
    try {
      const response = await api.put<PendencyConfig>('/pendency', {
        reports: config.reports,
        detail: config.detail,
        presets: next.map((item) => ({ id: item.id, label: item.label.trim(), columns: item.columns })),
      });
      const saved = response.data.presets?.length ? response.data.presets : next;
      setConfig({ ...response.data, jobs: response.data.jobs || config.jobs });
      if (preset !== 'ALL' && preset !== 'CUSTOM') {
        const found = saved.find((item) => item.id.toUpperCase() === preset.toUpperCase());
        setVisibleColumns(found ? found.columns.slice() : null);
        if (!found) setPreset('ALL');
      }
      toast.success('Column views saved');
    } catch (err: any) {
      toast.error(err?.response?.data?.error || 'Could not save the column views');
      throw err;
    } finally {
      setSavingViews(false);
    }
  };

  const toggleColumn = (column: string) => {
    const all = detail?.columns || [];
    const wanted = wantedColumns(preset, visibleColumns, columnPresets, all);
    const has = wanted.some((name) => name.toUpperCase() === column.toUpperCase());
    const next = has ? wanted.filter((name) => name.toUpperCase() !== column.toUpperCase()) : [...wanted, column];
    if (all.length && columnKey(next) === columnKey(all)) {
      setPreset('ALL');
      setVisibleColumns(null);
      return;
    }
    const match = columnPresets.find((item) => columnKey(item.columns) === columnKey(next));
    setPreset(match ? match.id : 'CUSTOM');
    setVisibleColumns(next);
  };

  const choices = (column: string) => {
    const values = new Set<string>();
    (result?.rows || []).forEach((row) => {
      values.add(column === 'action' ? actionLabel(row) : cellText(row[column], column));
    });
    return [...values].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  };

  const visibleRows = (result?.rows || []).filter((row) =>
    [...columns, 'action'].every((column) => {
      const wanted = filters[column];
      if (!wanted) return true;
      const actual = column === 'action' ? actionLabel(row) : cellText(row[column], column);
      return actual === wanted;
    })
  );

  const filtering = Object.values(filters).some(Boolean);
  const summaryPages = Math.max(1, Math.ceil(visibleRows.length / SUMMARY_PAGE_SIZE));
  const summarySafePage = Math.min(summaryPage, summaryPages);
  const summaryStart = (summarySafePage - 1) * SUMMARY_PAGE_SIZE;
  const summaryRows = visibleRows.slice(summaryStart, summaryStart + SUMMARY_PAGE_SIZE);
  const summaryOwnerColumn = ownerColumnName(columns);
  const remarkOwners =
    detailKey && remarkColumn && summaryOwnerColumn
      ? ownerChoices(
          (result?.rows || []).filter((row) => remarkKey(row[remarkColumn]) === detailKey),
          summaryOwnerColumn
        )
      : [];
  const detailOwnerColumn = ownerColumnName(detail?.columns || []);
  const detailOwners = remarkOwners.length
    ? remarkOwners
    : detailOwnerColumn
      ? ownerChoices(detail?.rows || [], detailOwnerColumn)
      : [];
  const countColumn = columns.find((column) => isCountColumn(column)) || '';
  let remarkTotal: number | null = null;
  if (detailKey && remarkColumn && countColumn) {
    let sum = 0;
    let seen = false;
    (result?.rows || []).forEach((row) => {
      if (remarkKey(row[remarkColumn]) !== detailKey) return;
      if (ownerFilter !== 'ALL' && summaryOwnerColumn && ownerLabel(row[summaryOwnerColumn]) !== ownerFilter) return;
      const amount = Number(String(row[countColumn] ?? '').replace(/,/g, ''));
      if (!Number.isFinite(amount)) return;
      seen = true;
      sum += amount;
    });
    if (seen) remarkTotal = sum;
  }
  const pageSize = detail?.pageSize || DETAIL_PAGE_SIZE;
  const page = detail?.page || detailPage;
  const shownFrom = detail && detail.rows.length ? (page - 1) * pageSize + 1 : 0;
  const shownTo = detail ? (page - 1) * pageSize + detail.rows.length : 0;
  const fullTotal = remarkTotal != null ? remarkTotal : (detail?.rows || []).length;
  const detailCount =
    remarkTotal != null
      ? `${fullTotal.toLocaleString()} order${fullTotal === 1 ? '' : 's'}${ownerFilter !== 'ALL' ? ` for ${ownerFilter}` : ''} · showing ${shownFrom.toLocaleString()}–${shownTo.toLocaleString()}`
      : `${fullTotal.toLocaleString()} order${fullTotal === 1 ? '' : 's'}${detail?.truncated ? ` · first ${(detail.limit || 20000).toLocaleString()} only` : ''}`;
  const detailHasNext = remarkTotal != null ? shownTo < remarkTotal : (detail?.rows.length || 0) >= pageSize;

  return (
    <div className="flex flex-col h-full min-h-0 gap-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm text-slate-500">
            <ListTodo size={14} /> Orders
          </div>
          <h1 className="text-2xl font-bold text-slate-800 leading-tight">UDP Pendency</h1>
          <div className="text-xs text-slate-500 mt-1">
            {result?.connectionName ? `${result.connectionName} · ` : ''}
            {loading && result
              ? 'Refreshing the counts. '
              : result?.fetchedAt
                ? `Updated ${new Date(result.fetchedAt).toLocaleString()}. `
                : 'Grouped counts from the active database. '}
            {filtering
              ? `${visibleRows.length} of ${(result?.rows || []).length} rows. `
              : `${(result?.rows || []).length ? `${(result?.rows || []).length} rows. ` : ''}`}
            Click a remark to list every matching order. ALL, SMART, BDER, SIEBEL, FX, and ERROR switch which columns are shown.
          </div>
        </div>
        <button className="btn-secondary shrink-0" onClick={() => report && loadRows(report.id, false, true)} disabled={loading}>
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh
        </button>
      </div>

      {enabledReports.length > 1 && (
        <div className="flex gap-1 overflow-x-auto">
          {enabledReports.map((item) => (
            <button
              key={item.id}
              className={`px-3 py-1.5 text-sm rounded-md border ${
                item.id === report?.id
                  ? 'bg-white border-slate-300 font-semibold text-slate-800'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
              onClick={() => {
                setReportId(item.id);
                loadRows(item.id);
              }}
            >
              {item.name}
            </button>
          ))}
        </div>
      )}

      <div
        className={`card p-0 overflow-auto pretty-scroll w-fit max-w-full ${
          detail || detailLoading || detailError ? 'max-h-[42%] shrink-0' : 'max-h-[calc(100vh-8.5rem)]'
        }`}
      >
        {loading && !result ? (
          <div className="p-8 text-sm text-slate-400 text-center">Loading pendency…</div>
        ) : error ? (
          <div className="p-8 text-sm text-red-600">{error}</div>
        ) : (
          <table className="w-max text-[11px] border-collapse text-slate-900">
              <thead className="sticky top-0 bg-slate-100 text-slate-900">
                <tr>
                  {[...(admin ? [...columns, 'action'] : columns)].map((column) => (
                    <th key={column} className="font-bold px-1.5 py-1 whitespace-nowrap text-left align-bottom">
                      <div className="uppercase tracking-wide">{column === 'action' ? 'Action' : column}</div>
                      <select
                        className="input mt-0.5 !h-5 !py-0 !px-1 !text-[10px] !w-28 font-medium normal-case text-slate-900"
                        value={filters[column] || ''}
                        onChange={(event) =>
                          setFilters((current) => ({ ...current, [column]: event.target.value }))
                        }
                      >
                        <option value="">All</option>
                        {choices(column).map((value) => (
                          <option key={value} value={value}>
                            {value}
                          </option>
                        ))}
                      </select>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(result?.rows || []).length === 0 ? (
                  <tr>
                    <td colSpan={Math.max(columns.length, 1) + (admin ? 1 : 0)} className="px-2 py-3 text-slate-700">
                      The query returned no rows.
                    </td>
                  </tr>
                ) : visibleRows.length === 0 ? (
                  <tr>
                    <td colSpan={Math.max(columns.length, 1) + (admin ? 1 : 0)} className="px-2 py-2 text-slate-700">
                      No rows match the filter.{' '}
                      <button className="underline font-semibold" onClick={() => setFilters({})}>
                        Clear
                      </button>
                    </td>
                  </tr>
                ) : (
                  summaryRows.map((row, index) => {
                    const chosen = resolvedJobId(row);
                    const override = report?.rowActions?.[rowKey(actionValues(row))] || '';
                    const busy = runningKey === rowKey(actionValues(row));
                    return (
                      <tr key={index} className="border-t border-slate-200">
                        {columns.map((column) => {
                          const value = row[column];
                          const count = isCountColumn(column);
                          return (
                            <td
                              key={column}
                              className={`px-1.5 py-0 whitespace-nowrap leading-none font-semibold text-slate-950 ${
                                count ? 'text-right tabular-nums text-amber-800' : ''
                              }`}
                            >
                              {column.toUpperCase() === 'REMARKS' ? (
                                <button
                                  type="button"
                                  className={`underline decoration-slate-300 hover:text-rose-700 ${
                                    detailKey === remarkKey(value) ? 'text-rose-700' : ''
                                  }`}
                                  onClick={() => openRemark(value, false, 1, ownerFilter, true)}
                                >
                                  {cellText(value, column)}
                                </button>
                              ) : (
                                cellText(value, column)
                              )}
                            </td>
                          );
                        })}
                        {admin ? <td className="px-1.5 py-0 whitespace-nowrap">
                          <div className="flex items-center gap-1">
                            <select
                              className="input !h-[18px] !py-0 !px-1 !text-[11px] !leading-none !w-32 font-semibold text-slate-950"
                              value={jobsById.has(override) ? override : ''}
                              onChange={(event) => assignJob(row, event.target.value)}
                            >
                              <option value="">
                                {report?.jobId && jobsById.has(report.jobId)
                                  ? `Default (${jobsById.get(report.jobId)?.name})`
                                  : 'Choose Heal SOP'}
                              </option>
                              {(config?.jobs || []).map((job) => (
                                <option key={job.id} value={job.id}>
                                  {job.name}
                                </option>
                              ))}
                            </select>
                            <button
                              className="btn-primary !h-[18px] !px-1.5 !py-0 !text-[11px] !leading-none shrink-0"
                              disabled={!chosen || busy}
                              onClick={() => runRow(row)}
                            >
                              {busy ? 'Starting…' : report?.buttonLabel || 'Heal'}
                            </button>
                          </div>
                        </td> : null}
                      </tr>
                    );
                  })
                )}
              </tbody>
          </table>
        )}
        {summaryPages > 1 && !error && (
          <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-2 py-1 text-[11px] text-slate-600">
            <button type="button" className="btn-ghost text-[11px]" disabled={summarySafePage <= 1} onClick={() => setSummaryPage(summarySafePage - 1)}>
              Previous
            </button>
            <span>
              {(summaryStart + 1).toLocaleString()}–{Math.min(summaryStart + SUMMARY_PAGE_SIZE, visibleRows.length).toLocaleString()} of {visibleRows.length.toLocaleString()}
            </span>
            <button
              type="button"
              className="btn-ghost text-[11px]"
              disabled={summarySafePage >= summaryPages}
              onClick={() => setSummaryPage(summarySafePage + 1)}
            >
              Next
            </button>
          </div>
        )}
      </div>

      {(detail || detailLoading || detailError) && (
        <div ref={detailRef} className="card p-0 flex flex-col flex-1 min-h-[16rem] overflow-hidden">
          <div className="flex items-center justify-between gap-3 px-3 py-2 border-b border-slate-200">
            <div className="min-w-0 shrink-0">
              <div className="text-sm font-semibold text-slate-900 truncate">
                {detail?.table ? `${detail.table} · ` : ''}REMARKS = {detailKey}
              </div>
              <div className="text-xs text-slate-500 mt-0.5">
                {detailLoading
                  ? 'Loading orders for this remark…'
                  : detailError
                    ? detailError
                    : `${detailCount}. Download includes every column.`}
              </div>
            </div>
            <div className="flex flex-1 flex-wrap items-center gap-1 min-w-[12rem]">
              {detailOwners.length > 0 && (
                <>
                  <span className="text-[11px] text-slate-400 mr-1">Owner</span>
                  {['ALL', ...detailOwners].map((owner) => {
                    const selected = ownerFilter === owner;
                    return (
                      <button
                        key={owner}
                        type="button"
                        className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border ${
                          selected
                            ? 'bg-slate-800 text-white border-slate-800'
                            : 'bg-white text-slate-700 border-slate-200 hover:border-slate-400'
                        }`}
                        onClick={() => {
                          setOwnerFilter(owner);
                          if (detailValueRef.current !== undefined) openRemark(detailValueRef.current, false, 1, owner);
                        }}
                      >
                        {owner}
                      </button>
                    );
                  })}
                </>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button type="button" className="btn-secondary" disabled={!detail?.rows?.length} onClick={copyDetail}>
                <Copy size={14} /> Copy
              </button>
              <button type="button" className="btn-secondary" disabled={!detail?.rows?.length} onClick={emailDetail}>
                <Mail size={14} /> Email
              </button>
              <button className="btn-secondary" disabled={downloading || (!detail && !detailKey)} onClick={downloadRemark}>
                <Download size={14} /> {downloading ? 'Preparing…' : 'Download CSV'}
              </button>
              <button
                className="btn-secondary"
                disabled={!detail}
                onClick={() => setColumnsOpen((open) => !open)}
              >
                <Columns3 size={14} /> Columns
              </button>
              <button
                className="btn-ghost"
                aria-label="Close orders"
                onClick={() => {
                  setDetail(null);
                  setDetailError('');
                  setDetailKey('');
                  detailValueRef.current = undefined;
                }}
              >
                <X size={14} />
              </button>
            </div>
          </div>
          <DetailToolbar
            columns={detail?.columns || []}
            presets={columnPresets}
            preset={preset}
            visibleColumns={visibleColumns}
            columnsOpen={columnsOpen}
            saving={savingViews}
            onPreset={choosePreset}
            onToggleColumn={toggleColumn}
            onColumnsOpen={setColumnsOpen}
            onSavePresets={savePresets}
          />
          <div className="flex-1 min-h-0 overflow-auto pretty-scroll">
            {detailLoading && !detail ? (
              <div className="p-6 text-sm text-slate-400">Loading orders…</div>
            ) : detailError ? (
              <div className="p-6 text-sm text-red-600">{detailError}</div>
            ) : (detail?.rows || []).length === 0 ? (
              <div className="p-6 text-sm text-slate-600">No orders for this remark.</div>
            ) : (
              <DetailTable
                columns={detail?.columns || []}
                rows={detail?.rows || []}
                presets={columnPresets}
                preset={preset}
                visibleColumns={visibleColumns}
                ownerFilter={ownerFilter}
              />
            )}
          </div>
          {detail && !detailError && (page > 1 || detailHasNext) && (
            <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-3 py-1 text-[11px] text-slate-600">
              <button type="button" className="btn-ghost text-[11px]" disabled={page <= 1 || detailLoading} onClick={() => openRemark(detailValueRef.current, false, page - 1)}>
                Previous
              </button>
              <span>
                {shownFrom.toLocaleString()}–{shownTo.toLocaleString()}
                {remarkTotal != null ? ` of ${remarkTotal.toLocaleString()}` : ''}
              </span>
              <button
                type="button"
                className="btn-ghost text-[11px]"
                disabled={!detailHasNext || detailLoading}
                onClick={() => openRemark(detailValueRef.current, false, page + 1)}
              >
                Next
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
