import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Activity, Copy, Database, Download, ExternalLink, Filter, History, PlusCircle, RefreshCcw, Search, Settings2 } from 'lucide-react';
import toast from 'react-hot-toast';
import api, { requestError } from '../lib/api';
import LoadNotice from '../components/LoadNotice';
import type { Scenario } from '../lib/types';
import Widget from '../components/Widget';
import SanityBoard from '../components/SanityBoard';
import CategoryVisibility, { bandColor, tallyBands, worstBand } from '../components/CategoryVisibility';
import OpsOverview from '../components/OpsOverview';
import ViewTabs from '../components/ViewTabs';
import { displayValue } from '../lib/istTime';
import { useConnections } from '../context/ConnectionContext';
import { useAuth } from '../context/AuthContext';
import { canChange } from '../lib/access';

const LOOKUP_SECTIONS = [
  {
    id: 'order',
    label: 'Order status',
    placeholder: 'Paste the value, then Search',
    fields: [
      { id: 'ORDR_NMBR', label: 'Order number' },
      { id: 'SRVC_ID', label: 'Service ID' },
      { id: 'PRNT_ACC_NMBR', label: 'Parent account' },
    ],
  },
  {
    id: 'udp',
    label: 'UDP order trigger',
    placeholder: 'Paste the value, then Search',
    fields: [
      { id: 'DPD', label: 'DPD' },
      { id: 'BILLABLE_ID', label: 'Billable ID' },
      { id: 'SERVICE_ID', label: 'Service ID' },
    ],
  },
  {
    id: 'fx',
    label: 'Siebel / FX status',
    placeholder: 'Paste billable IDs or Service IDs',
    fields: [
      { id: 'BILLABLE_ID', label: 'billable ID' },
      { id: 'SERVICE_ID', label: 'Service ID' },
    ],
  },
] as const;

type LookupSectionId = (typeof LOOKUP_SECTIONS)[number]['id'];

interface LookupQuery {
  id: string;
  name: string;
  enabled?: boolean;
  section?: LookupSectionId | string;
}

interface LookupResult {
  name: string;
  field: string;
  value: string;
  columns: string[];
  rows: Record<string, unknown>[];
  truncated?: boolean;
  error?: string;
  loading?: boolean;
}

function plainLookupColumn(name: string) {
  const text = String(name || '').trim().toUpperCase();
  return /(?:^|_)(?:ID|IDS|NMBR|KEY)(?:_|$)/.test(text) || /(?:^|_)(?:NUM|NBR|NO|NUMBER)$/.test(text);
}

function lookupCell(value: unknown, column: string) {
  if (value == null || value === '') return '';
  if (plainLookupColumn(column)) return String(value);
  if (typeof value === 'number') return value.toLocaleString();
  return displayValue(value);
}

function lookupCsvCell(value: string) {
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

async function copyLookupText(text: string) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    /* the portal is served over http */
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', 'true');
  area.style.position = 'fixed';
  area.style.left = '-9999px';
  document.body.appendChild(area);
  area.select();
  document.execCommand('copy');
  document.body.removeChild(area);
}

function downloadLookupCsv(name: string, columns: string[], rows: Record<string, unknown>[]) {
  const lines = [columns.map(lookupCsvCell).join(',')];
  rows.forEach((row) => lines.push(columns.map((column) => lookupCsvCell(lookupCell(row[column], column))).join(',')));
  const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

export default function Dashboard() {
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [category, setCategory] = useState<string>('');
  const [categoryOrder, setCategoryOrder] = useState<Record<string, number>>({});
  const [nonce, setNonce] = useState(0);
  const [checkQuery, setCheckQuery] = useState('');
  const [refreshedAt, setRefreshedAt] = useState<Date | null>(null);
  const [quickLinks, setQuickLinks] = useState<Array<{ id: string; label: string; url: string; color?: string }>>([]);
  const [lookupQueries, setLookupQueries] = useState<LookupQuery[]>([]);
  const [lookupActions, setLookupActions] = useState<{ udp: Record<string, string>; fx: string }>({
    udp: {},
    fx: '',
  });
  const [lookupScope, setLookupScope] = useState<'all' | LookupSectionId>('all');
  const [lookupField, setLookupField] = useState<Record<LookupSectionId, string>>({
    order: 'ORDR_NMBR',
    udp: 'DPD',
    fx: 'BILLABLE_ID',
  });
  const [lookupValue, setLookupValue] = useState<Record<LookupSectionId, string>>({
    order: '',
    udp: '',
    fx: '',
  });
  const [orderQueryId, setOrderQueryId] = useState('order-detail');
  const [lookupOpen, setLookupOpen] = useState(false);
  const [lookupBusy, setLookupBusy] = useState('');
  const [lookupPanes, setLookupPanes] = useState<Record<string, LookupResult>>({});
  const [lookupFilter, setLookupFilter] = useState<Record<string, string>>({});
  const lookupInputRef = useRef<HTMLInputElement>(null);
  const { active, connections } = useConnections();
  const { user } = useAuth();
  const canScenarios = canChange(user, 'scenarios');
  const canSettings = canChange(user, 'settings');
  const canReco = canChange(user, 'reco');
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const lastFocusedRef = useRef<string | null>(null);

  const [refreshMs, setRefreshMs] = useState(() => {
    const saved = Number(localStorage.getItem('udp_ops_refresh_ms'));
    return [30000, 60000, 300000, 900000].includes(saved) ? saved : 60000;
  });

  const load = async () => {
    setLoading(true);
    setLoadError('');
    try {
      const r = await api.get<Scenario[]>('/scenarios', { params: { view: 'card' } });
      setScenarios(r.data.filter((s) => s.enabled));
    } catch (e: any) {
      setLoadError(requestError(e, 'Could not load the dashboard'));
    } finally {
      setLoading(false);
      setRefreshedAt(new Date());
    }
  };

  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    const timer = window.setInterval(() => {
      loadRef.current();
      setNonce((value) => value + 1);
    }, refreshMs);
    return () => window.clearInterval(timer);
  }, [refreshMs]);

  useEffect(() => {
    api
      .get<Record<string, number>>('/settings/category-order')
      .then((response) => setCategoryOrder(response.data && typeof response.data === 'object' ? response.data : {}))
      .catch(() => setCategoryOrder({}));
    load();
    api
      .get<Array<{ id: string; label: string; url: string; color?: string }>>('/settings/links')
      .then((r) => setQuickLinks(Array.isArray(r.data) ? r.data : []))
      .catch(() => setQuickLinks([]));
    api
      .get<{
        queries: LookupQuery[];
        udp?: { job_name?: string; jobs?: Record<string, { job_name?: string }> };
        fx?: { procedure_name?: string };
      }>('/order-lookup')
      .then((response) => {
        setLookupQueries((response.data.queries || []).filter((query) => query.enabled !== false && (query.section || 'order') === 'order'));
        const savedJobs = response.data.udp?.jobs;
        const legacy = savedJobs ? '' : response.data.udp?.job_name || '';
        setLookupActions({
          udp: {
            DPD: savedJobs?.DPD?.job_name || savedJobs?.DPO?.job_name || legacy,
            BILLABLE_ID: savedJobs?.BILLABLE_ID?.job_name || legacy,
            SERVICE_ID: savedJobs?.SERVICE_ID?.job_name || legacy,
          },
          fx: response.data.fx?.procedure_name || '',
        });
      })
      .catch(() => setLookupQueries([]));
  }, []);

  useEffect(() => {
    if (!lookupOpen) return;
    const timer = window.setTimeout(() => lookupInputRef.current?.focus(), 40);
    return () => window.clearTimeout(timer);
  }, [lookupOpen]);

  const queriesFor = (section: LookupSectionId, field = '') => {
    if (section === 'udp') {
      const name = lookupActions.udp[field] || '';
      return name ? [{ id: 'udp-action', name }] : [];
    }
    if (section === 'fx') return [{ id: 'fx-action', name: 'Siebel / FX status' }];
    return lookupQueries.filter((query) => (query.section || 'order') === 'order');
  };

  useEffect(() => {
    const orderQueries = lookupQueries.filter((query) => (query.section || 'order') === 'order');
    if (orderQueries.length && !orderQueries.some((query) => query.id === orderQueryId)) {
      setOrderQueryId(orderQueries[0].id);
    }
  }, [lookupQueries, orderQueryId]);

  const runOneLookup = async (query: LookupQuery, section: LookupSectionId, field: string, value: string) => {
    setLookupFilter((prev) => ({ ...prev, [query.id]: '' }));
    setLookupPanes((prev) => ({
      ...prev,
      [query.id]: {
        name: query.name,
        field,
        value,
        columns: [],
        rows: [],
        loading: true,
      },
    }));
    try {
      const response = await api.post<LookupResult>(
        '/order-lookup/run',
        { id: query.id, section, field, value },
        { timeout: section === 'order' ? 25000 : 120000 }
      );
      setLookupPanes((prev) => ({ ...prev, [query.id]: { ...response.data, name: query.name, loading: false } }));
    } catch (err: any) {
      setLookupPanes((prev) => ({
        ...prev,
        [query.id]: {
          name: query.name,
          field,
          value,
          columns: [],
          rows: [],
          loading: false,
          error: err?.response?.data?.error || err.message || 'Lookup failed',
        },
      }));
    }
  };

  const runSection = async (section: LookupSectionId) => {
    const value = lookupValue[section].trim();
    let targets = queriesFor(section, lookupField[section]);
    if (section === 'order') {
      const picked = targets.find((query) => query.id === orderQueryId) || targets[0];
      targets = picked ? [picked] : [];
    }
    if (!value || targets.length === 0 || lookupBusy) return;
    setLookupBusy(section);
    try {
      await Promise.all(targets.map((query) => runOneLookup(query, section, lookupField[section], value)));
    } finally {
      setLookupBusy('');
    }
  };

  const categories = useMemo(() => {
    const names = Array.from(new Set(scenarios.map((s) => s.category || 'General')));
    const rank = (name: string) => {
      const index = Number(categoryOrder[name]);
      return Number.isFinite(index) && index > 0 ? index : 1000;
    };
    return names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  }, [scenarios, categoryOrder]);
  const sidebarCategories = categories.filter((name) => !isBillFeed(name));

  useEffect(() => {
    if (!sidebarCategories.length) return;
    if (category && category !== 'All' && (sidebarCategories.includes(category) || isBillFeed(category))) return;
    setCategory(sidebarCategories[0]);
  }, [sidebarCategories, category]);

  const filtered = useMemo(() => {
    const inCategory = category ? scenarios.filter((item) => item.category === category) : [];
    const needle = checkQuery.trim().toLowerCase();
    if (!needle) return inCategory;
    return inCategory.filter((item) => `${item.name} ${item.category || ''} ${item.lob || ''}`.toLowerCase().includes(needle));
  }, [scenarios, category, checkQuery]);

  const focusId = searchParams.get('focus');
  const focusCategory = searchParams.get('category');

  useEffect(() => {
    if (!focusId) return;
    if (focusCategory && focusCategory !== category) {
      setCategory(focusCategory);
    }
  }, [focusId, focusCategory, category]);

  useEffect(() => {
    if (focusId || !focusCategory || !isBillFeed(focusCategory)) return;
    const match = scenarios.find((item) => isBillFeed(item.category));
    if (match?.category) setCategory(match.category);
  }, [focusId, focusCategory, scenarios]);

  useEffect(() => {
    const onFocusScenario = (ev: Event) => {
      const detail = (ev as CustomEvent<{ scenarioId: string; category?: string }>).detail;
      if (!detail?.scenarioId) return;
      const next = new URLSearchParams();
      next.set('focus', detail.scenarioId);
      if (detail.category) next.set('category', detail.category);
      navigate(`/alert-states?${next.toString()}`);
    };
    window.addEventListener('udp-focus-scenario', onFocusScenario);
    return () => window.removeEventListener('udp-focus-scenario', onFocusScenario);
  }, []);

  useEffect(() => {
    if (!focusId && !focusCategory) return;
    const next = new URLSearchParams();
    if (focusCategory) next.set('category', focusCategory);
    if (focusId) next.set('focus', focusId);
    navigate(`/alert-states?${next.toString()}`, { replace: true });
  }, [focusId, focusCategory, navigate]);

  return (
    <div className="flex flex-col h-full min-h-[420px] gap-3">
      <div className="shrink-0 flex items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-sm text-slate-500">
            <Activity size={14} /> Live Sanity View
          </div>
          <ViewTabs />
        </div>
        <div className="flex-1 flex items-center justify-center gap-2 min-w-0 flex-wrap">
          {quickLinks.filter((link) => !/ocp/i.test(link.label || '')).map((link, i) => (
            <a
              key={link.id}
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              title={link.url}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-semibold text-white shadow-sm max-w-[200px]"
              style={{ background: link.color || LINK_TAB_COLORS[i % LINK_TAB_COLORS.length] }}
            >
              <ExternalLink size={14} className="shrink-0" />
              <span className="truncate">{link.label}</span>
            </a>
          ))}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button className="btn-secondary" onClick={() => navigate('/alert-history')}>
            <History size={14} /> Alert History
          </button>
          <button
            className="btn-secondary"
            onClick={() => {
              load();
              setNonce((n) => n + 1);
            }}
          >
            <RefreshCcw size={14} /> Refresh
          </button>
          {canScenarios ? (
            <button className="btn-secondary" onClick={() => navigate('/settings/scenarios')}>
              <Settings2 size={14} /> Manage
            </button>
          ) : null}
          {canScenarios ? (
            <button className="btn-primary" onClick={() => navigate('/settings/scenarios?new=1')}>
              <PlusCircle size={14} /> New Widget
            </button>
          ) : null}
        </div>
      </div>

      {!lookupOpen ? (
        <OpsOverview
          scenarios={scenarios}
          refreshKey={nonce}
          loading={loading}
          refreshedAt={refreshedAt}
          connectionName={active?.name || null}
          checkQuery={checkQuery}
          onCheckQuery={setCheckQuery}
          onRefresh={() => {
            load();
            setNonce((value) => value + 1);
          }}
          canSettings={canSettings}
          canReco={canReco}
          showCheckFilter={false}
          refreshMs={refreshMs}
          onRefreshMs={setRefreshMs}
          connectionId={active?.id}
        />
      ) : null}

    </div>
  );
}

const STATUS_ORDER = ['Unbarring', 'Barring', 'Resumption', 'Disconnection', 'Suspension'];
const LOB_ORDER = ['BLACK', 'Mobility', 'Telemedia'];

const GRAPH_TYPES = ['line', 'bar', 'area', 'pie', 'rank', 'share'];

function statusLobOf(s: Scenario): { status: string; lob: string } | null {
  if (s.chart_type !== 'kpi' && s.chart_type !== 'gauge') return null;
  const status = (s.status_row || '').trim();
  const lob = (s.lob || '').trim();
  if (!status || !lob) return null;
  return { status, lob };
}

function plainName(value: string | null | undefined) {
  return (value || '')
    .replace(/^\s*graph\s*:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function inferLob(name: string) {
  const n = name.toLowerCase();
  if (n.includes('black')) return 'BLACK';
  if (n.includes('telemedia')) return 'Telemedia';
  if (n.includes('mobility')) return 'Mobility';
  return '';
}

function orderOf(list: string[], value: string) {
  const i = list.findIndex((x) => x.toLowerCase() === value.toLowerCase());
  return i === -1 ? list.length : i;
}

function matrixPlacement(scenarios: Scenario[]) {
  const placed = scenarios
    .map((scenario) => {
      const slot = statusLobOf(scenario);
      return slot ? { scenario, ...slot } : null;
    })
    .filter((item): item is { scenario: Scenario; status: string; lob: string } => !!item);

  scenarios
    .filter((scenario) => GRAPH_TYPES.includes(scenario.chart_type))
    .forEach((graph) => {
      const names = [plainName(graph.name), plainName(graph.status_row)].filter(Boolean);
      const graphLob = (graph.lob || inferLob(graph.name || '')).trim().toLowerCase();
      const kpi = placed.find((item) => {
        if (item.scenario.chart_type !== 'kpi' && item.scenario.chart_type !== 'gauge') return false;
        const kpiName = plainName(item.scenario.name);
        if (!kpiName || !names.includes(kpiName)) return false;
        return !graphLob || item.lob.toLowerCase() === graphLob;
      });
      if (!kpi) return;
      placed.push({ scenario: graph, status: kpi.status, lob: kpi.lob });
    });
  return placed;
}

export function StatusLobMatrix({
  scenarios,
  nonce,
  connectionId,
}: {
  scenarios: Scenario[];
  nonce: number;
  connectionId?: string | null;
}) {
  const placed = matrixPlacement(scenarios);
  if (!placed.length) return null;

  const statuses = Array.from(new Set(placed.map((p) => p.status))).sort(
    (a, b) => orderOf(STATUS_ORDER, a) - orderOf(STATUS_ORDER, b) || a.localeCompare(b)
  );
  const lobs = Array.from(new Set(placed.map((p) => p.lob))).sort(
    (a, b) => orderOf(LOB_ORDER, a) - orderOf(LOB_ORDER, b) || a.localeCompare(b)
  );

  return (
    <div
      className="grid w-full gap-2 items-stretch"
      style={{ gridTemplateColumns: `minmax(0, 0.5fr) repeat(${lobs.length}, minmax(0, 1fr))` }}
    >
      <div />
      {lobs.map((lob) => (
        <div key={lob} className="text-center text-xs font-semibold uppercase tracking-wide text-slate-500 px-1">
          {lob}
        </div>
      ))}
      {statuses.map((status) => (
        <div key={status} className="contents">
          <div className="flex h-full min-h-0 items-center justify-center rounded-lg bg-white border border-slate-200 px-2 py-2 text-center text-sm font-semibold leading-tight text-slate-700 break-words">
            {status}
          </div>
          {lobs.map((lob) => {
            const hits = placed.filter(
              (p) => p.status.toLowerCase() === status.toLowerCase() && p.lob.toLowerCase() === lob.toLowerCase()
            );
            if (!hits.length) {
              return (
                <div
                  key={`${status}-${lob}`}
                  className="h-full rounded-xl border border-dashed border-slate-200 text-[11px] text-slate-300 flex items-center justify-center min-h-[40px]"
                >
                  No query
                </div>
              );
            }
            const ordered = [...hits].sort((a, b) => {
              const rank = (type: string) => (type === 'kpi' || type === 'gauge' ? 0 : 1);
              return rank(a.scenario.chart_type) - rank(b.scenario.chart_type);
            });
            return (
              <div key={`${status}-${lob}`} className="flex flex-col gap-3 min-w-0">
                {ordered.map((hit) => (
                  <div
                    id={`scenario-widget-${hit.scenario.id}`}
                    key={`${hit.scenario.id}-${nonce}`}
                    className="scroll-mt-4 min-w-0"
                  >
                    <Widget scenario={hit.scenario} connectionId={connectionId} />
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

const LINK_TAB_COLORS = ['#e60023', '#ff6f00', '#0f766e', '#2563eb', '#7c3aed', '#db2777', '#15803d', '#b45309'];

function isBillFeed(category?: string) {
  return /bill[\s_-]*feed/i.test(category || '');
}

function widthClass(w: number) {
  if (w <= 3) return 'md:col-span-1';
  if (w <= 4) return 'md:col-span-4';
  if (w <= 6) return 'md:col-span-6';
  if (w <= 8) return 'md:col-span-8';
  if (w <= 9) return 'md:col-span-9';
  return 'md:col-span-12';
}

