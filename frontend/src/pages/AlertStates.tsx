import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Activity, Copy, Database, Download, ExternalLink, Filter, History, PlusCircle, RefreshCcw, Search, Settings2 } from 'lucide-react';
import toast from 'react-hot-toast';
import api, { requestError } from '../lib/api';
import LoadNotice from '../components/LoadNotice';
import type { Scenario } from '../lib/types';
import Widget from '../components/Widget';
import CategoryVisibility, { bandColor, tallyBands, worstBand } from '../components/CategoryVisibility';
import SanityFlow from '../components/SanityFlow';
import DbHealth from '../components/DbHealth';
import ViewTabs from '../components/ViewTabs';
import { displayValue } from '../lib/istTime';
import { useConnections } from '../context/ConnectionContext';
import { useAuth } from '../context/AuthContext';
import { canChange } from '../lib/access';

const DB_HEALTH = 'DB Health';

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

export default function AlertStates() {
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [category, setCategory] = useState<string>('');
  const [categoryOrder, setCategoryOrder] = useState<Record<string, number>>({});
  const [checkQuery, setCheckQuery] = useState('');
  const [refreshedAt, setRefreshedAt] = useState<Date | null>(null);
  const [dbRefresh, setDbRefresh] = useState(0);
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
  const loadedRef = useRef(false);
  const scrollRef = useRef<HTMLElement | null>(null);
  const loadRef = useRef<(silent?: boolean) => Promise<void>>(async () => {});

  const load = async (silent = false) => {
    const quiet = silent && loadedRef.current;
    const scroller = scrollRef.current;
    const top = scroller?.scrollTop ?? 0;
    if (!quiet) {
      setLoading(true);
      setLoadError('');
    }
    try {
      const r = await api.get<Scenario[]>('/scenarios', { params: { view: 'card' } });
      setScenarios(r.data.filter((s) => s.enabled));
      loadedRef.current = true;
      if (quiet) setLoadError('');
    } catch (e: any) {
      if (!quiet) setLoadError(requestError(e, 'Could not load the dashboard'));
    } finally {
      if (!quiet) setLoading(false);
      setRefreshedAt(new Date());
      if (quiet && scroller && top > 0) {
        const restore = () => {
          if (top > 8 && scroller.scrollTop < 8) scroller.scrollTop = top;
        };
        restore();
        requestAnimationFrame(() => {
          restore();
          requestAnimationFrame(restore);
        });
      }
    }
  };
  loadRef.current = load;

  useEffect(() => {
    const timer = window.setInterval(() => {
      loadRef.current(true);
    }, 60000);
    return () => window.clearInterval(timer);
  }, []);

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
    if (category && category !== 'All' && (category === DB_HEALTH || sidebarCategories.includes(category) || isBillFeed(category))) return;
    setCategory(sidebarCategories[0]);
  }, [sidebarCategories, category]);

  const filtered = useMemo(() => {
    const inCategory = category ? scenarios.filter((item) => item.category === category) : [];
    const ordered = isBillFeed(category)
      ? [...inCategory].sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0) || a.name.localeCompare(b.name))
      : inCategory;
    const needle = checkQuery.trim().toLowerCase();
    if (!needle) return ordered;
    return ordered.filter((item) => `${item.name} ${item.category || ''} ${item.lob || ''}`.toLowerCase().includes(needle));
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
    if (!focusCategory || isBillFeed(focusCategory)) return;
    if ((focusCategory !== DB_HEALTH && !sidebarCategories.includes(focusCategory)) || focusCategory === category) return;
    setCategory(focusCategory);
  }, [focusCategory, sidebarCategories, category]);

  useEffect(() => {
    if (focusId || !focusCategory || !isBillFeed(focusCategory)) return;
    const match = scenarios.find((item) => isBillFeed(item.category));
    if (match?.category) setCategory(match.category);
  }, [focusId, focusCategory, scenarios]);

  useEffect(() => {
    const onFocusScenario = (ev: Event) => {
      const detail = (ev as CustomEvent<{ scenarioId: string; category?: string }>).detail;
      if (!detail?.scenarioId) return;
      if (detail.category) setCategory(detail.category);
      window.setTimeout(() => {
        const el = document.getElementById(`scenario-widget-${detail.scenarioId}`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          el.classList.add('scenario-widget-focus');
          window.setTimeout(() => el.classList.remove('scenario-widget-focus'), 4500);
        }
      }, 200);
    };
    window.addEventListener('udp-focus-scenario', onFocusScenario);
    return () => window.removeEventListener('udp-focus-scenario', onFocusScenario);
  }, []);

  useEffect(() => {
    if (!focusId || loading) return;
    if (lastFocusedRef.current === focusId && !searchParams.get('focus')) return;

    const scenario = scenarios.find((s) => s.id === focusId);
    if (scenario && category && scenario.category !== category) return;

    const timer = window.setTimeout(() => {
      const el = document.getElementById(`scenario-widget-${focusId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('scenario-widget-focus');
        window.setTimeout(() => el.classList.remove('scenario-widget-focus'), 4500);
        lastFocusedRef.current = focusId;
      }
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete('focus');
          next.delete('category');
          return next;
        },
        { replace: true }
      );
    }, 150);

    return () => window.clearTimeout(timer);
  }, [focusId, focusCategory, loading, scenarios, category, filtered, searchParams, setSearchParams]);

  return (
    <div className="flex flex-col h-full min-h-[420px] gap-3">
      <div className="shrink-0 flex items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-sm text-slate-500">
            <Activity size={14} /> Live Sanity View
          </div>
          <ViewTabs />
          <div className="mt-1 text-xs font-semibold text-slate-500">
            {lookupOpen ? 'Order Lookup' : category === DB_HEALTH ? 'DB Health' : isBillFeed(category) ? 'Bill Feed' : 'Check health and categories'}
          </div>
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
          {category === DB_HEALTH ? null : (
          <input
            value={checkQuery}
            onChange={(event) => setCheckQuery(event.target.value)}
            placeholder="Filter checks"
            className="w-40 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
          />
          )}
          <button className="btn-secondary" onClick={() => navigate('/alert-history')}>
            <History size={14} /> Alert History
          </button>
          <button
            className="btn-secondary"
            onClick={() => {
              load(true);
              setDbRefresh((value) => value + 1);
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

      <div className="flex flex-1 min-h-0 gap-4">
      <aside className="w-72 shrink-0 min-h-0 overflow-y-auto pretty-scroll pr-1 flex flex-col">
        <div className="flex items-center gap-2 text-[11px] uppercase tracking-wide text-slate-400 mb-2">
          <Filter size={12} /> Categories
        </div>
        <div className="flex flex-col gap-0.5">
          {sidebarCategories.map((c) => {
            const members = scenarios.filter((item) => (item.category || 'General') === c);
            const counts = tallyBands(members);
            const band = worstBand(counts);
            const selected = category === c;
            return (
              <button
                key={c}
                onClick={() => {
                  setLookupOpen(false);
                  setCategory(c);
                  setSearchParams(
                    (prev) => {
                      const next = new URLSearchParams(prev);
                      next.delete('category');
                      return next;
                    },
                    { replace: true }
                  );
                }}
                title={`${counts.critical} critical, ${counts.warning} warning, ${counts.healthy} healthy, ${counts.ungraded} not graded`}
                className={`flex w-full items-center gap-2 rounded-lg border px-2.5 py-1 text-left text-[15px] font-bold transition ${
                  selected
                    ? 'border-transparent text-white shadow-sm'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                }`}
                style={selected ? { background: 'var(--brand-primary)', borderColor: 'var(--brand-primary)' } : undefined}
              >
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ background: bandColor(band), boxShadow: selected ? '0 0 0 2px rgba(255,255,255,0.85)' : undefined }}
                />
                <span className="min-w-0 flex-1 truncate">{c}</span>
                <span className={`shrink-0 text-[11px] ${selected ? 'text-white/80' : 'text-slate-400'}`}>{members.length}</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => {
              setLookupOpen(false);
              setCategory(DB_HEALTH);
            }}
            className={`flex w-full items-center gap-2 rounded-lg border px-2.5 py-1 text-left text-[15px] font-bold transition ${
              category === DB_HEALTH
                ? 'border-transparent text-white shadow-sm'
                : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
            }`}
            style={category === DB_HEALTH ? { background: 'var(--brand-primary)', borderColor: 'var(--brand-primary)' } : undefined}
          >
            <span className="h-2 w-2 shrink-0 rounded-full bg-sky-500" />
            <span className="min-w-0 flex-1 truncate">DB Health</span>
          </button>
        </div>
        <div className="mt-auto pt-4">
          <button
            type="button"
            onClick={() => setLookupOpen(true)}
            className={`w-full rounded-xl border p-3 text-left transition shadow-sm ${
              lookupOpen
                ? 'border-brand-primary bg-white ring-2 ring-brand-primary/20'
                : 'border-slate-200 bg-white hover:border-brand-primary/50 hover:shadow-card'
            }`}
          >
            <span className="flex items-center gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-brand-purple-700 to-brand-primary text-white shadow-sm">
                <Search size={16} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-slate-900">Order Lookup</span>
                <span className="block truncate text-[11px] text-slate-500">
                  {lookupValue.order.trim() || lookupValue.udp.trim() || lookupValue.fx.trim() || 'Order, UDP trigger, or FX status'}
                </span>
              </span>
            </span>
          </button>
        </div>
      </aside>

      <section ref={scrollRef} style={{ overflowAnchor: 'none' }} className={`flex-1 min-w-0 min-h-0 pr-1 ${lookupOpen ? 'flex flex-col overflow-hidden' : 'overflow-y-auto pretty-scroll'}`}>
        {!active && category !== DB_HEALTH && (
          <div className="card p-4 mb-4 flex shrink-0 items-center gap-3">
            <Database className="text-amber-500" />
            <div className="text-sm">
              <div className="font-semibold text-slate-800">No active DB connection</div>
              <div className="text-slate-500">
                {connections.length === 0
                  ? 'Add an Oracle connection under Settings → Oracle DB, then set it Active.'
                  : 'Select an active connection from the header or Settings → Oracle DB.'}
              </div>
            </div>
            {canSettings ? (
            <button className="btn-primary ml-auto" onClick={() => navigate('/settings/oracle')}>
              Configure
            </button>
            ) : null}
          </div>
        )}

        {category === DB_HEALTH && !lookupOpen ? (
          <DbHealth refreshKey={dbRefresh} />
        ) : lookupOpen ? (
          <div className="flex flex-1 min-h-0 flex-col gap-3 animate-floatUp">
            <div className="shrink-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-card">
              <div className="h-1 bg-gradient-to-r from-brand-purple-700 via-brand-primary to-brand-accent" />
              <div className="flex flex-wrap items-start gap-3 p-3">
                {LOOKUP_SECTIONS.filter((section) => lookupScope === 'all' || lookupScope === section.id).map((section, sectionIndex) => {
                  const sectionQueries = queriesFor(section.id, lookupField[section.id]);
                  const busy = lookupBusy === section.id;
                  return (
                    <div key={section.id} className={`min-w-[16rem] flex-1 ${sectionIndex ? 'border-l border-slate-100 pl-3' : ''}`}>
                      <div className="label">{section.label}</div>
                      <div className="flex w-fit rounded-lg bg-slate-100 p-0.5">
                        {section.fields.map((field) => (
                          <button
                            key={field.id}
                            type="button"
                            onClick={() => setLookupField((current) => ({ ...current, [section.id]: field.id }))}
                            className={`rounded-md px-2.5 py-1.5 text-xs font-semibold transition ${
                              lookupField[section.id] === field.id
                                ? 'bg-white text-brand-primary shadow-sm'
                                : 'text-slate-500 hover:text-slate-800'
                            }`}
                          >
                            {field.label}
                          </button>
                        ))}
                      </div>
                      <div className="mt-2 flex items-center gap-2">
                        <input
                          ref={section.id === 'order' ? lookupInputRef : undefined}
                          className="input h-10 min-w-0 flex-1 font-mono"
                          value={lookupValue[section.id]}
                          placeholder={section.placeholder}
                          onChange={(event) =>
                            setLookupValue((current) => ({ ...current, [section.id]: event.target.value }))
                          }
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') runSection(section.id);
                          }}
                        />
                        <button
                          type="button"
                          className="btn-primary h-10 shrink-0"
                          disabled={!lookupValue[section.id].trim() || (section.id !== 'fx' && sectionQueries.length === 0) || !!lookupBusy}
                          onClick={() => runSection(section.id)}
                        >
                          <Search size={14} className={busy ? 'animate-pulse' : ''} />
                          {busy
                            ? section.id === 'udp' ? 'Submitting…' : 'Searching…'
                            : section.id === 'udp' ? 'Submit' : 'Search'}
                        </button>
                      </div>
                      {section.id === 'order' && sectionQueries.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-3 text-xs">
                          {sectionQueries.map((query, index) => (
                            <label key={query.id} className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                              <input
                                type="radio"
                                name="order-lookup-query"
                                checked={orderQueryId === query.id}
                                onChange={() => setOrderQueryId(query.id)}
                              />
                              <span className={index % 2 === 0 ? 'text-brand-purple-700' : 'text-brand-primary'}>{query.name}</span>
                            </label>
                          ))}
                        </div>
                      )}
                      {section.id !== 'order' && sectionQueries.length > 0 && (
                        <p className="mt-1 text-[11px] text-slate-500" title={sectionQueries[0].name}>
                          {section.id === 'udp'
                            ? `SOP: ${sectionQueries[0].name}`
                            : 'Fills HOMES_RECO_TD2PD_UI for this id with the same columns as RECO4_BLACK_TD2PD_UI_PROC.'}
                        </p>
                      )}
                      {sectionQueries.length === 0 && (
                        <p className="mt-1 text-[11px] text-slate-500">
                          {section.id === 'udp'
                            ? 'Assign an Automation SOP for this selection under Settings → Order Lookup.'
                            : 'Add a query under Settings → Order Lookup.'}
                        </p>
                      )}
                    </div>
                  );
                })}
                <div className="ml-auto w-[7.5rem] shrink-0">
                  <div className="label">Show</div>
                  <select
                    className="input h-10 bg-brand-primary font-semibold text-white"
                    value={lookupScope}
                    onChange={(event) => setLookupScope(event.target.value as 'all' | LookupSectionId)}
                  >
                    <option className="bg-white text-slate-900" value="all">All</option>
                    {LOOKUP_SECTIONS.map((section) => (
                      <option className="bg-white text-slate-900" key={section.id} value={section.id}>{section.label}</option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {Object.keys(lookupPanes).length === 0 ? (
              <div className="card flex flex-1 items-center justify-center p-8 text-center">
                <div>
                  <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-rose-50 text-brand-primary">
                    <Search size={18} />
                  </div>
                  <div className="font-semibold text-slate-800">Pick a lookup, paste a value, then search</div>
                  <div className="mt-1 text-sm text-slate-500">
                    Order status, UDP order trigger, and Siebel / FX status each take their own value.
                  </div>
                </div>
              </div>
            ) : (
              <div className={`grid min-h-0 flex-1 gap-3 ${Object.keys(lookupPanes).length > 1 ? 'grid-rows-2' : 'grid-rows-1'}`}>
                {Object.entries(lookupPanes).map(([id, pane], index) => {
                  const query = { id, name: pane?.name || id };
                  const filterText = (lookupFilter[id] || '').trim().toLowerCase();
                  const shownRows = pane && filterText
                    ? pane.rows.filter((row) =>
                        pane.columns.some((column) => lookupCell(row[column], column).toLowerCase().includes(filterText))
                      )
                    : pane?.rows || [];
                  const copyShown = () => {
                    if (!pane || !shownRows.length) return;
                    const lines = [
                      pane.columns.join('\t'),
                      ...shownRows.map((row) => pane.columns.map((column) => lookupCell(row[column], column)).join('\t')),
                    ];
                    void copyLookupText(lines.join('\n')).then(() =>
                      toast.success(shownRows.length === 1 ? 'Copied 1 row' : `Copied ${shownRows.length} rows`)
                    );
                  };
                  const downloadShown = () => {
                    if (!pane || !shownRows.length) return;
                    const slug = query.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'lookup';
                    downloadLookupCsv(`${slug}.csv`, pane.columns, shownRows);
                  };
                  return (
                    <div key={query.id} className="card flex min-h-0 flex-col overflow-hidden">
                      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-100 px-3 py-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className={`h-8 w-1 rounded-full ${index % 2 === 0 ? 'bg-brand-purple-700' : 'bg-brand-primary'}`}
                          />
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold text-slate-900">{query.name}</div>
                            <div className="truncate text-[11px] text-slate-500">
                              {pane?.loading
                                ? 'Running…'
                                : pane?.error
                                  ? pane.field
                                  : pane
                                    ? `${
                                        filterText
                                          ? `${shownRows.length.toLocaleString()} of ${pane.rows.length.toLocaleString()}`
                                          : pane.rows.length.toLocaleString()
                                      } row${(filterText ? shownRows.length : pane.rows.length) === 1 ? '' : 's'}${
                                        pane.truncated ? ' · first 1,000' : ''
                                      }`
                                    : 'Waiting'}
                            </div>
                          </div>
                        </div>
                        {pane && !pane.loading && !pane.error && pane.rows.length > 0 && (
                          <div className="flex shrink-0 items-center gap-2">
                            <div className="relative">
                              <Search size={13} className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" />
                              <input
                                className="input h-8 w-40 pl-7 text-xs"
                                value={lookupFilter[id] || ''}
                                placeholder="Search"
                                onChange={(event) => setLookupFilter((prev) => ({ ...prev, [id]: event.target.value }))}
                              />
                            </div>
                            <button type="button" className="btn-secondary h-8 px-2.5 text-xs" disabled={!shownRows.length} onClick={copyShown}>
                              <Copy size={13} /> Copy
                            </button>
                            <button type="button" className="btn-primary h-8 px-2.5 text-xs" disabled={!shownRows.length} onClick={downloadShown}>
                              <Download size={13} /> Download
                            </button>
                          </div>
                        )}
                      </div>
                      {!pane || pane.loading ? (
                        <div className="flex flex-1 items-center justify-center text-sm text-slate-400">Running {query.name}…</div>
                      ) : pane.error ? (
                        <div className="flex-1 overflow-auto p-4 text-sm text-red-600">{pane.error}</div>
                      ) : pane.rows.length === 0 ? (
                        <div className="flex flex-1 items-center justify-center text-sm text-slate-500">No rows for this value.</div>
                      ) : shownRows.length === 0 ? (
                        <div className="flex flex-1 items-center justify-center text-sm text-slate-500">No rows match this search.</div>
                      ) : (
                        <div className="min-h-0 flex-1 overflow-auto pretty-scroll">
                          <table className="w-max text-[11px] border-collapse text-slate-900">
                            <thead className="sticky top-0 z-10 bg-slate-50">
                              <tr>
                                {pane.columns.map((column) => (
                                  <th
                                    key={column}
                                    className="whitespace-nowrap border-b border-slate-200 px-2 py-1.5 text-left text-[10px] font-semibold uppercase tracking-wide text-slate-500"
                                  >
                                    {column}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {shownRows.map((row, rowIndex) => (
                                <tr key={rowIndex} className={rowIndex === 0 ? 'bg-rose-50/70' : rowIndex % 2 ? 'bg-slate-50/80' : ''}>
                                  {pane.columns.map((column) => (
                                    <td
                                      key={column}
                                      className={`whitespace-nowrap px-2 py-1 font-medium text-slate-950 ${
                                        plainLookupColumn(column) ? 'font-mono' : ''
                                      }`}
                                    >
                                      {lookupCell(row[column], column)}
                                    </td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : loading || loadError ? (
          <LoadNotice loading={loading} error={loadError} onRetry={load} />
        ) : filtered.length === 0 ? (
          <div className="card p-10 text-center">
            <div className="text-slate-700 font-semibold">No widgets yet</div>
            <div className="text-sm text-slate-500 mt-1">
              {canScenarios
                ? 'Head to Settings → Query Scenarios to add your first status.'
                : 'An admin has not added widgets yet.'}
            </div>
            {canScenarios ? (
            <button className="btn-primary mt-4" onClick={() => navigate('/settings/scenarios?new=1')}>
              <PlusCircle size={14} /> Add Widget
            </button>
            ) : null}
          </div>
        ) : (
          <div className="space-y-4">
            {category.trim().toLowerCase() === 'sanity' ? (
              <div className="space-y-4">
                <SanityFlow />
                <CategoryVisibility category={category} scenarios={filtered} connectionId={active?.id} />
              </div>
            ) : categoryPresentation(category) ? (
              <div className={categoryPresentation(category) === 'chart' ? 'grid grid-cols-1 xl:grid-cols-2 gap-4' : 'space-y-4'}>
                {filtered.map((scenario) => (
                  <div id={`scenario-widget-${scenario.id}`} key={scenario.id} className="scroll-mt-4 min-w-0 min-h-[280px]">
                    <Widget scenario={scenario} connectionId={active?.id} stretch presentation={categoryPresentation(category) || undefined} />
                  </div>
                ))}
              </div>
            ) : isBillFeed(category) ? (
              <div className="space-y-4">
                <CategoryVisibility category={category} scenarios={filtered} connectionId={active?.id} />
                {filtered.map((scenario) => (
                  <div id={`scenario-widget-${scenario.id}`} key={scenario.id} className="scroll-mt-4 min-w-0">
                    <Widget scenario={scenario} connectionId={active?.id} />
                  </div>
                ))}
              </div>
            ) : (
              <CategoryVisibility category={category} scenarios={filtered} connectionId={active?.id} />
            )}
          </div>
        )}
      </section>
      </div>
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

function categoryPresentation(category?: string): 'chart' | 'table' | 'both' | null {
  const name = (category || '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (/^trend$/i.test(name)) return 'chart';
  if (/^cfi$/i.test(name)) return 'both';
  if (/^table size$/i.test(name)) return 'table';
  if (/^automation flow$/i.test(name)) return 'table';
  if (/^through\s*put$/i.test(name)) return 'table';
  return null;
}

function widthClass(w: number) {
  if (w <= 3) return 'md:col-span-1';
  if (w <= 4) return 'md:col-span-4';
  if (w <= 6) return 'md:col-span-6';
  if (w <= 8) return 'md:col-span-8';
  if (w <= 9) return 'md:col-span-9';
  return 'md:col-span-12';
}

