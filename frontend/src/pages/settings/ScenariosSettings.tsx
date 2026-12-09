import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  BarChart3,
  Copy,
  Eye,
  Palette,
  Pencil,
  Plus,
  Play,
  Save,
  Trash2,
  Volume2,
  Bell,
  ChevronDown,
  Mail,
  MessageSquare,
} from 'lucide-react';
import api, { requestError } from '../../lib/api';
import LoadNotice from '../../components/LoadNotice';
import { displayValue } from '../../lib/istTime';
import { playAlertSound } from '../../lib/alertSound';
import type {
  AlertSoundPreset,
  BorderStyle,
  ChartType,
  ColumnThreshold,
  FilterOperator,
  Scenario,
  TableConfig,
  TableDensity,
  TableTheme,
  ThresholdOperator,
} from '../../lib/types';
import Modal from '../../components/Modal';
import Widget from '../../components/Widget';
import { useConnections } from '../../context/ConnectionContext';
import { cardsAcross, looseKpi, seatOf, widthForAcross } from '../../lib/kpiBoard';

const empty: Partial<Scenario> = {
  name: '',
  category: 'Trend',
  check_heading: '',
  status_row: '',
  lob: '',
  description: '',
  query: 'SELECT SYSDATE AS LABEL, 1 AS VALUE FROM DUAL',
  detail_query: '',
  chart_type: 'line',
  chart_layout: 'auto',
  value_field: 'VALUE',
  label_field: 'LABEL',
  refresh_seconds: 60,
  color: '#e60023',
  unit: '',
  threshold_direction: 'above',
  alert_popup_enabled: false,
  alert_popup_ignore_minutes: 60,
  alert_desktop_enabled: false,
  alert_desktop_cooldown_seconds: 60,
  alert_sound_enabled: false,
  alert_on_warning: false,
  alert_on_critical: false,
  email_on_warning: false,
  email_on_critical: true,
  webhook_on_warning: false,
  webhook_on_critical: false,
  webhook_subject: '{level}: {query}',
  webhook_body: [
    'Date: {timestamp}',
    'NOC Alert: {query}',
    'Severity: {level}',
    'Current value: {value}',
  ].join('\n'),
  email_subject: 'UDP Sanity {level}: {query}',
  email_body: [
    'Date: {timestamp}',
    'Severity: {severity}',
    'Current value: {value}',
  ].join('\n'),
  alert_sound_preset: 'alarm',
  alert_sound_cooldown_seconds: 60,
  alert_sound_volume: 0.5,
  width: 6,
  enabled: true,
};

const PREVIOUS_EMAIL_BODY = [
  'Query: {query}',
  'Level: {level}',
  'Current value: {value}{unit}',
  'Warning threshold: {warning}',
  'Critical threshold: {critical}',
  'Direction: {direction}',
  '{summary}',
  '{url}',
].join('\n');

function emailBodyForForm(saved?: string | null) {
  const body = String(saved || '').replace(/\r\n/g, '\n').trim();
  if (!body || body === PREVIOUS_EMAIL_BODY) return empty.email_body;
  if (/^Query:\s*\{query\}/i.test(body) && /Level:\s*\{level\}/i.test(body) && !/Severity:/i.test(body)) {
    return empty.email_body || '';
  }
  return saved || '';
}

const chartTypes: ChartType[] = ['line', 'bar', 'area', 'pie', 'rank', 'share', 'kpi', 'gauge', 'table'];
const chartTypeLabels: Record<ChartType, string> = {
  line: 'Line',
  bar: 'Bar',
  area: 'Area',
  pie: 'Donut',
  rank: 'Rank',
  share: 'Share',
  kpi: 'KPI',
  gauge: 'Gauge',
  table: 'Table',
};
const chartTypeHelp: Record<ChartType, string> = {
  bar: 'One bar for each name. When the query returns the same name on several rows, those numbers are added together.',
  line: 'A line across the date column when the query has one. Each name becomes its own line.',
  area: 'The same as a line, with the space under the line filled in.',
  pie: 'One slice for each name, the total in the center, and the count and percent beside the name.',
  rank: 'Names from largest to smallest, with the number at the end of each bar.',
  share: 'Each name as its share of the total. Useful when one number is much larger than the rest.',
  kpi: 'One number, from the first row of the number column.',
  gauge: 'One number shown against the critical threshold.',
  table: 'The query rows. A graph can sit beside the table from Table formatting.',
};

function graphNameLabel(type?: string | null) {
  if (type === 'line' || type === 'area') return 'Each line is';
  if (type === 'pie') return 'Each slice is';
  if (type === 'rank' || type === 'share') return 'Each name is';
  return 'Each bar is';
}

function graphNumberLabel(type?: string | null) {
  if (type === 'kpi' || type === 'gauge') return 'Number column';
  if (type === 'line' || type === 'area') return 'The number on the line';
  if (type === 'pie') return 'Slice size is';
  if (type === 'rank' || type === 'share') return 'The number is';
  return 'Bar height is';
}

function previewHasHourColumns(rows: any[] | null) {
  if (!rows?.length) return false;
  return Object.keys(rows[0]).filter((key) => /^H\d{1,2}$/i.test(key)).length >= 8;
}

function ColumnPick({
  columns,
  value,
  placeholder,
  onChange,
}: {
  columns: string[];
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}) {
  const matched = columns.find((column) => column.toUpperCase() === value.trim().toUpperCase());
  if (!columns.length) {
    return (
      <input className="input" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    );
  }
  const options = matched || !value ? columns : [value, ...columns];
  return (
    <select className="input" value={matched || value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose a column</option>
      {options.map((column) => (
        <option key={column} value={column}>
          {column}
        </option>
      ))}
    </select>
  );
}

function billFeedCategory(name: string) {
  return /bill[\s_-]*feed/i.test(name || '');
}

function billFeedPlacements(list: Scenario[], draft: Record<string, string>) {
  const ranked = list.map((scenario, index) => {
    const raw = draft[scenario.id];
    const parsed = raw != null && raw !== '' ? Math.round(Number(raw)) : index + 1;
    return {
      id: scenario.id,
      order: Number.isFinite(parsed) && parsed > 0 ? parsed : index + 1,
      index,
    };
  });
  ranked.sort((a, b) => a.order - b.order || a.index - b.index);
  return ranked.map((row, index) => ({ id: row.id, position: index + 1 }));
}

export default function ScenariosSettings() {
  const [items, setItems] = useState<Scenario[]>([]);
  const [categoryOrder, setCategoryOrder] = useState<Record<string, number>>({});
  const [orderDraft, setOrderDraft] = useState<Record<string, string>>({});
  const [queryOrderDraft, setQueryOrderDraft] = useState<Record<string, string>>({});
  const [orderBusy, setOrderBusy] = useState(false);
  const [openCat, setOpenCat] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [form, setForm] = useState<Partial<Scenario> | null>(null);
  const [preview, setPreview] = useState<Scenario | null>(null);
  const [previewRows, setPreviewRows] = useState<any[] | null>(null);
  const [graphPreviewRows, setGraphPreviewRows] = useState<any[] | null>(null);
  const [previewErr, setPreviewErr] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [graphRunning, setGraphRunning] = useState(false);
  const [params] = useSearchParams();
  const { active } = useConnections();

  const load = async (refresh = false) => {
    if (!refresh) {
      setLoading(true);
      setLoadError('');
    }
    try {
      const r = await api.get<Scenario[]>('/scenarios');
      setItems(r.data);
      if (refresh) setLoadError('');
    } catch (e: any) {
      const message = requestError(e, 'Could not load scenarios');
      if (refresh) toast.error(message);
      else setLoadError(message);
    } finally {
      if (!refresh) setLoading(false);
    }
  };
  useEffect(() => {
    load();
    api
      .get<Record<string, number>>('/settings/category-order')
      .then((response) => {
        const order = response.data && typeof response.data === 'object' ? response.data : {};
        setCategoryOrder(order);
        setOrderDraft(Object.fromEntries(Object.entries(order).map(([name, index]) => [name, String(index)])));
      })
      .catch(() => setCategoryOrder({}));
  }, []);

  useEffect(() => {
    if (params.get('new') === '1') setForm(empty);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = async () => {
    if (!form) return;
    if (!form.name || !form.query) {
      toast.error('Name and query are required');
      return;
    }
    try {
      const saving = looseKpi(form)
        ? { ...form, kpi_row: form.kpi_row || 1, kpi_slot: form.kpi_slot || 1 }
        : form;
      const peers = items.filter(
        (item) => item.id !== form.id && (item.category || '') === (form.category || '') && looseKpi(item)
      );
      const before = form.id ? seatOf(items.filter((item) => (item.category || '') === (form.category || '')), form.id) : null;
      if (saving.id) await api.put(`/scenarios/${saving.id}`, saving);
      else await api.post('/scenarios', saving);
      if (saving.id && looseKpi(saving) && saving.kpi_row && saving.kpi_slot && before) {
        const categoryItems = items.filter((item) => (item.category || '') === (saving.category || ''));
        const row = Number(saving.kpi_row);
        const slot = Number(saving.kpi_slot);
        const moved = before.row !== row || before.slot !== slot;
        for (const mate of peers) {
          const seat = seatOf(categoryItems, mate.id);
          if (!seat) continue;
          const takesOldSeat = moved && seat.row === row && seat.slot === slot;
          const next = takesOldSeat
            ? { kpi_row: before.row, kpi_slot: before.slot, width: widthForAcross(before.across) }
            : { kpi_row: seat.row, kpi_slot: seat.slot, width: seat.row === row ? saving.width : mate.width };
          if (
            Number(mate.kpi_row) === next.kpi_row &&
            Number(mate.kpi_slot) === next.kpi_slot &&
            mate.width === next.width
          ) {
            continue;
          }
          await api.put(`/scenarios/${mate.id}`, next);
        }
      }
      toast.success('Saved');
      setForm(null);
      await load(true);
    } catch (e: any) {
      toast.error(e?.response?.data?.error || 'Save failed');
    }
  };

  const del = async (id: string) => {
    if (!confirm('Delete this scenario?')) return;
    try {
      await api.delete(`/scenarios/${id}`);
      toast.success('Deleted');
      await load(true);
    } catch (e: any) {
      toast.error(e?.response?.data?.error || 'Could not delete the scenario');
    }
  };

  const duplicate = async (s: Scenario) => {
    const { id, created_at, updated_at, ...rest } = s;
    try {
      await api.post('/scenarios', { ...rest, name: `${s.name} (Copy)` });
      toast.success('Duplicated');
      await load(true);
    } catch (e: any) {
      toast.error(e?.response?.data?.error || 'Could not copy the scenario');
    }
  };

  const runPreview = async () => {
    if (!form?.query) return;
    setRunning(true);
    setPreviewErr(null);
    try {
      const r = await api.post(
        '/scenarios/run-adhoc',
        {
          query: form.query,
          connectionId: active?.id,
        },
        { timeout: 40000 }
      );
      setPreviewRows(r.data.rows || []);
      toast.success(`OK · ${r.data.rows?.length ?? 0} row(s)`);
    } catch (e: any) {
      setPreviewErr(e?.response?.data?.error || e.message || 'Query failed');
      setPreviewRows(null);
    } finally {
      setRunning(false);
    }
  };

  const runGraphPreview = async () => {
    if (!form?.graph_query) return;
    setGraphRunning(true);
    setPreviewErr(null);
    try {
      const r = await api.post(
        '/scenarios/run-adhoc',
        { query: form.graph_query, connectionId: active?.id },
        { timeout: 40000 }
      );
      setGraphPreviewRows(r.data.rows || []);
      toast.success(`Graph preview · ${r.data.rows?.length ?? 0} row(s)`);
    } catch (e: any) {
      setPreviewErr(e?.response?.data?.error || e.message || 'Graph query failed');
      setGraphPreviewRows(null);
    } finally {
      setGraphRunning(false);
    }
  };

  const grouped = useMemo(() => {
    const g: Record<string, Scenario[]> = {};
    items.forEach((s) => {
      const k = s.category || 'General';
      (g[k] = g[k] || []).push(s);
    });
    Object.values(g).forEach((list) => {
      list.sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0) || a.name.localeCompare(b.name));
    });
    return g;
  }, [items]);

  const categoryNames = useMemo(() => {
    const rank = (name: string) => {
      const index = Number(categoryOrder[name]);
      return Number.isFinite(index) && index > 0 ? index : 1000;
    };
    return Object.keys(grouped).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  }, [grouped, categoryOrder]);

  const saveCategoryOrder = async () => {
    const order: Record<string, number> = {};
    categoryNames.forEach((name, position) => {
      const index = Math.round(Number(orderDraft[name] ?? categoryOrder[name] ?? position + 1));
      order[name] = Number.isFinite(index) && index > 0 ? index : position + 1;
    });
    const queryItems = categoryNames.flatMap((name) =>
      billFeedCategory(name) ? billFeedPlacements(grouped[name] || [], queryOrderDraft) : []
    );
    setOrderBusy(true);
    try {
      const response = await api.put<Record<string, number>>('/settings/category-order', order);
      const saved = response.data && typeof response.data === 'object' ? response.data : order;
      setCategoryOrder(saved);
      setOrderDraft(Object.fromEntries(Object.entries(saved).map(([name, index]) => [name, String(index)])));
      if (queryItems.length) {
        await api.post('/scenarios/reorder', { items: queryItems });
        setItems((current) =>
          current.map((item) => {
            const hit = queryItems.find((row) => row.id === item.id);
            return hit ? { ...item, position: hit.position } : item;
          })
        );
        setQueryOrderDraft({});
      }
      toast.success('Order saved');
    } catch (e: any) {
      toast.error(e?.response?.data?.error || 'Could not save the order');
    } finally {
      setOrderBusy(false);
    }
  };

  const saveBillQueryOrder = async () => {
    const queryItems = categoryNames.flatMap((name) =>
      billFeedCategory(name) ? billFeedPlacements(grouped[name] || [], queryOrderDraft) : []
    );
    if (!queryItems.length || orderBusy) return;
    const changed = queryItems.some((row) => {
      const item = items.find((entry) => entry.id === row.id);
      return Number(item?.position) !== row.position;
    });
    if (!changed) {
      setQueryOrderDraft({});
      return;
    }
    setOrderBusy(true);
    try {
      await api.post('/scenarios/reorder', { items: queryItems });
      setItems((current) =>
        current.map((item) => {
          const hit = queryItems.find((row) => row.id === item.id);
          return hit ? { ...item, position: hit.position } : item;
        })
      );
      setQueryOrderDraft({});
      toast.success('Bill Feed order saved');
    } catch (e: any) {
      toast.error(e?.response?.data?.error || 'Could not save the Bill Feed order');
    } finally {
      setOrderBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="card p-5">
        <div className="flex items-center justify-between">
          <div>
            <div className="section-title flex items-center gap-2">
              <BarChart3 size={18} /> Query Scenarios
            </div>
            <div className="text-xs text-slate-500 mt-1">
              Each scenario is one widget on the dashboard. The number beside a category sets its place. Inside Bill Feed, type an order and the query moves; leaving the box saves it. Lower numbers appear first.
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button className="btn-secondary shrink-0" disabled={orderBusy || categoryNames.length === 0} onClick={saveCategoryOrder}>
              <Save size={14} /> {orderBusy ? 'Saving…' : 'Save order'}
            </button>
            <button className="btn-primary" onClick={() => setForm(empty)}>
              <Plus size={14} /> New Scenario
            </button>
          </div>
        </div>
      </div>

      {loading || loadError ? (
        <div className="card">
          <LoadNotice loading={loading} error={loadError} onRetry={load} />
        </div>
      ) : (
        <div
          className="card p-3 space-y-1.5"
          style={{ overflowAnchor: 'none' }}
          onMouseDown={(event) => {
            const target = event.target as HTMLElement;
            if (target.closest('button, a, label')) event.preventDefault();
          }}
        >
        <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-2 px-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
          <div className="text-center">Order</div>
          <div>Category</div>
        </div>
        {categoryNames.map((cat, position) => {
          const list = grouped[cat] || [];
          const open = openCat === cat;
          const billFeed = billFeedCategory(cat);
          const billRanks = new Map(list.map((scenario, index) => [scenario.id, index + 1]));
          const billOrder = (scenario: Scenario) => {
            const raw = queryOrderDraft[scenario.id];
            const parsed = raw != null && raw !== '' ? Math.round(Number(raw)) : billRanks.get(scenario.id) || 1;
            return Number.isFinite(parsed) && parsed > 0 ? parsed : billRanks.get(scenario.id) || 1;
          };
          const viewList = billFeed
            ? [...list].sort(
                (a, b) => billOrder(a) - billOrder(b) || (billRanks.get(a.id) || 0) - (billRanks.get(b.id) || 0)
              )
            : list;
          return (
          <div key={cat} className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-start gap-2">
            <input
              type="text"
              inputMode="numeric"
              className="input h-9 px-1 text-center text-slate-900"
              style={{ width: '4.5rem', minWidth: '4.5rem', maxWidth: '4.5rem' }}
              aria-label={`Order for ${cat}`}
              value={orderDraft[cat] ?? String(categoryOrder[cat] || position + 1)}
              onChange={(event) => {
                const digits = event.target.value.replace(/\D/g, '').slice(0, 3);
                setOrderDraft((current) => ({ ...current, [cat]: digits }));
              }}
            />
            <div className="min-w-0">
            <button
              type="button"
              onClick={() => setOpenCat(open ? null : cat)}
              className={`w-full min-w-0 px-3 py-2 text-sm rounded-lg border text-left transition flex items-center justify-between gap-2 ${
                open
                  ? 'bg-brand-primary text-white border-brand-primary shadow-sm'
                  : 'bg-white border-slate-200 text-slate-800 hover:border-slate-300'
              }`}
              style={open ? { background: 'var(--brand-primary)', borderColor: 'var(--brand-primary)' } : undefined}
            >
              <span className="min-w-0 flex-1 truncate font-medium text-inherit">{cat}</span>
              <span className="flex items-center gap-2 shrink-0">
                <span className={`text-[11px] ${open ? 'text-white/80' : 'text-slate-400'}`}>
                  {list.length}
                </span>
                <ChevronDown size={14} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
              </span>
            </button>
            {open && (
            <div className="mt-1 w-full overflow-x-auto border-l-2 border-slate-200 pl-2">
              <table className="data w-full">
                <thead>
                  <tr>
                    {billFeed ? <th className="w-16 text-center">Order</th> : null}
                    <th>Name</th>
                    <th>Chart</th>
                    <th>Refresh</th>
                    <th>Threshold</th>
                    <th>Enabled</th>
                    <th className="text-right pr-3">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {viewList.map((s) => (
                    <tr key={s.id}>
                      {billFeed ? (
                        <td className="w-16">
                          <input
                            type="text"
                            inputMode="numeric"
                            className="input h-8 px-1 text-center text-slate-900"
                            style={{ width: '3.25rem', minWidth: '3.25rem', maxWidth: '3.25rem' }}
                            aria-label={`Order for ${s.name}`}
                            value={queryOrderDraft[s.id] ?? String(billRanks.get(s.id) || 1)}
                            onChange={(event) => {
                              const digits = event.target.value.replace(/\D/g, '').slice(0, 3);
                              setQueryOrderDraft((current) => ({ ...current, [s.id]: digits }));
                            }}
                            onBlur={() => {
                              if (!orderBusy) void saveBillQueryOrder();
                            }}
                          />
                        </td>
                      ) : null}
                      <td>
                        <div className="flex items-center gap-2">
                          <span
                            className="inline-block w-2.5 h-2.5 rounded-full"
                            style={{ background: s.color || '#e60023' }}
                          />
                          <div>
                            <div className="font-semibold text-slate-800">{s.name}</div>
                            <div className="text-xs text-slate-500">{s.description}</div>
                          </div>
                        </div>
                      </td>
                      <td className="capitalize">{s.chart_type}</td>
                      <td>{s.refresh_seconds || 60}s</td>
                      <td className="text-xs">
                        {s.threshold_warning != null && (
                          <span className="text-amber-700">⚠ {s.threshold_warning}</span>
                        )}{' '}
                        {s.threshold_critical != null && (
                          <span className="text-red-700 ml-1">⨯ {s.threshold_critical}</span>
                        )}
                        <span className="ml-1 text-slate-400">
                          ({s.threshold_direction || 'above'})
                        </span>
                      </td>
                      <td>
                        <label className="inline-flex items-center cursor-pointer">
                          <input
                            type="checkbox"
                            className="sr-only peer"
                            checked={!!s.enabled}
                            onChange={async (e) => {
                              const enabled = e.target.checked;
                              setItems((current) =>
                                current.map((item) => (item.id === s.id ? { ...item, enabled } : item))
                              );
                              try {
                                await api.put(`/scenarios/${s.id}`, { enabled });
                              } catch (err: any) {
                                toast.error(err?.response?.data?.error || 'Could not update the scenario');
                                await load(true);
                              }
                            }}
                          />
                          <div className="w-9 h-5 bg-slate-200 rounded-full peer peer-checked:bg-emerald-500 relative transition">
                            <div className="absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full peer-checked:translate-x-4 transition-all shadow" />
                          </div>
                        </label>
                      </td>
                      <td className="text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            className="btn-secondary"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => setPreview(s)}
                          >
                            <Eye size={12} /> Preview
                          </button>
                          <button
                            className="btn-secondary"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                              const peers = items.filter((item) => (item.category || '') === (s.category || ''));
                              const seat = looseKpi(s) ? seatOf(peers, s.id) : null;
                              setForm({
                                ...s,
                                kpi_row: s.kpi_row || seat?.row || undefined,
                                kpi_slot: s.kpi_slot || seat?.slot || undefined,
                                email_subject: s.email_subject || empty.email_subject,
                                email_body: emailBodyForForm(s.email_body),
                                webhook_subject: s.webhook_subject || s.email_subject || empty.webhook_subject,
                                webhook_body: s.webhook_body
                                  ? emailBodyForForm(s.webhook_body)
                                  : emailBodyForForm(s.email_body),
                              });
                            }}
                          >
                            <Pencil size={12} /> Edit
                          </button>
                          <button className="btn-secondary" onClick={() => duplicate(s)}>
                            <Copy size={12} /> Copy
                          </button>
                          <button className="btn-danger" onClick={() => del(s.id)}>
                            <Trash2 size={12} /> Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            )}
            </div>
          </div>
          );
        })}
        </div>
      )}

      <Modal
        open={!!form}
        onClose={() => {
          setForm(null);
          setPreviewRows(null);
          setPreviewErr(null);
        }}
        title={form?.id ? 'Edit Scenario' : 'New Scenario'}
        width="max-w-5xl"
      >
        {form && (
          <div className="grid grid-cols-12 gap-3">
            <div className="col-span-8">
              <label className="label">Name</label>
              <input
                className="input"
                value={form.name || ''}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="e.g. Unbarring Trend"
              />
            </div>
            <div className="col-span-4">
              <label className="label">Category</label>
              <input
                className="input"
                value={form.category || ''}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                placeholder="Trend / Pendency / KPI"
              />
            </div>
            <div className="col-span-12">
              <label className="label">Heading</label>
              <input
                className="input"
                list="check-heading-options"
                value={form.check_heading || ''}
                onChange={(e) => setForm({ ...form, check_heading: e.target.value })}
                placeholder="Payment received order not created"
              />
              <div className="mt-1 text-[11px] text-slate-500">
                Checks with the same heading sit together. Type a new heading to start a section.
              </div>
              <datalist id="check-heading-options">
                <option value="Payment received order not created" />
                <option value="Provisioning in progress (PIP)" />
                <option value="RETRIABLE ERROR" />
                {Array.from(new Set(items.map((item) => (item.check_heading || '').trim()).filter(Boolean))).map((heading) => (
                  <option key={heading} value={heading} />
                ))}
              </datalist>
            </div>

            <div className="col-span-6">
              <label className="label">Status row</label>
              <input
                className="input"
                list="status-row-options"
                value={form.status_row || ''}
                onChange={(e) => setForm({ ...form, status_row: e.target.value })}
                placeholder="Unbarring / Barring / Resumption / Disconnection"
              />
              <datalist id="status-row-options">
                <option value="Unbarring" />
                <option value="Barring" />
                <option value="Resumption" />
                <option value="Disconnection" />
                <option value="Suspension" />
              </datalist>
            </div>
            <div className="col-span-6">
              <label className="label">LOB</label>
              <input
                className="input"
                list="lob-options"
                value={form.lob || ''}
                onChange={(e) => setForm({ ...form, lob: e.target.value })}
                placeholder="BLACK / Mobility / Telemedia"
              />
              <datalist id="lob-options">
                <option value="BLACK" />
                <option value="Mobility" />
                <option value="Telemedia" />
              </datalist>
              <div className="text-[10px] text-slate-400 mt-1">
                Fill both to lock this KPI in the status and LOB grid. Leave both empty when Graph is KPI, then set the row, the seat from the left, and how many cards share that row.
              </div>
            </div>

            <div className="col-span-12">
              <label className="label">Description</label>
              <input
                className="input"
                value={form.description || ''}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
              />
            </div>

            <div className="col-span-12">
              <label className="label flex items-center justify-between">
                Oracle Query{' '}
                <span className="text-[10px] text-slate-400">
                  {active ? `Preview against: ${active.name}` : 'No active DB'}
                </span>
              </label>
              <textarea
                className="input font-mono text-[12px] leading-relaxed"
                rows={6}
                value={form.query || ''}
                onChange={(e) => setForm({ ...form, query: e.target.value })}
                placeholder="SELECT label_col, value_col FROM …"
              />
              <div className="flex items-center gap-2 mt-2">
                <button className="btn-secondary" onClick={runPreview} disabled={running || !active}>
                  <Play size={12} /> {running ? 'Running…' : 'Run Preview'}
                </button>
                <span className="text-xs text-slate-400">
                  {previewErr ? (
                    <span className="text-red-600">{previewErr}</span>
                  ) : previewRows ? (
                    `${previewRows.length} row(s) returned`
                  ) : (
                    'Adjust the query to test'
                  )}
                </span>
              </div>
              {previewRows && previewRows.length > 0 && (
                <div className="mt-2 border border-slate-200 rounded-lg max-h-40 overflow-auto pretty-scroll">
                  <table className="data">
                    <thead>
                      <tr>
                        {Object.keys(previewRows[0]).map((k) => (
                          <th key={k}>{k}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {previewRows.slice(0, 25).map((r, i) => (
                        <tr key={i}>
                          {Object.keys(previewRows[0]).map((k) => (
                            <td key={k} className="whitespace-nowrap">
                              {r[k] == null ? '' : displayValue(r[k])}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="col-span-12 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="text-sm font-semibold text-slate-800">Graph</div>
              <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">
                {chartTypeHelp[(form.chart_type || 'line') as ChartType]}
              </p>
              <div className="mt-3 grid grid-cols-12 gap-3">
                <div className={form.chart_type === 'table' ? 'col-span-12' : 'col-span-4'}>
                  <label className="label">Graph</label>
                  <select
                    className="input"
                    value={form.chart_type || 'line'}
                    onChange={(e) => setForm({ ...form, chart_type: e.target.value as ChartType })}
                  >
                    {chartTypes.map((t) => (
                      <option key={t} value={t}>
                        {chartTypeLabels[t]}
                      </option>
                    ))}
                  </select>
                </div>
                {form.chart_type !== 'table' && form.chart_type !== 'kpi' && form.chart_type !== 'gauge' && (
                  <div className="col-span-4">
                    <label className="label">{graphNameLabel(form.chart_type)}</label>
                    <ColumnPick
                      columns={previewRows && previewRows.length ? Object.keys(previewRows[0]) : []}
                      value={form.label_field || ''}
                      placeholder="REMARKS"
                      onChange={(label_field) => setForm({ ...form, label_field })}
                    />
                  </div>
                )}
                {form.chart_type !== 'table' && (
                  <div className={form.chart_type === 'kpi' || form.chart_type === 'gauge' ? 'col-span-8' : 'col-span-4'}>
                    <label className="label">{graphNumberLabel(form.chart_type)}</label>
                    <ColumnPick
                      columns={previewRows && previewRows.length ? Object.keys(previewRows[0]) : []}
                      value={form.value_field || ''}
                      placeholder="Count"
                      onChange={(value_field) => setForm({ ...form, value_field })}
                    />
                  </div>
                )}
                {previewHasHourColumns(previewRows) &&
                  (form.chart_type === 'line' || form.chart_type === 'bar' || form.chart_type === 'area') && (
                    <div className="col-span-12">
                      <label className="label">Hour columns</label>
                      <select
                        className="input"
                        value={form.chart_layout || 'auto'}
                        onChange={(e) =>
                          setForm({ ...form, chart_layout: e.target.value as 'auto' | 'single' | 'rows' })
                        }
                      >
                        <option value="auto">Plot H00–H23, one line for each name</option>
                        <option value="rows">Each row is its own line</option>
                        <option value="single">Ignore hour columns and use the name column</option>
                      </select>
                    </div>
                  )}
              </div>
              {form.chart_type !== 'table' && !(previewRows && previewRows.length) && (
                <p className="mt-2 text-[10px] text-slate-400">
                  Run Preview to choose the name and number columns from this query. A typed name such as Count still matches COUNT.
                </p>
              )}
            </div>
            {(form.chart_type === 'kpi' || form.chart_type === 'gauge') && (
              <div className="col-span-12 rounded-xl border border-slate-200 bg-white p-3">
                <div className="text-sm font-semibold text-slate-800">Side values</div>
                <p className="mt-1 text-[11px] text-slate-500">
                  A smaller number on the left and the right of the KPI. Pick a heading, or type your own, and give each side a query that returns one number.
                </p>
                <datalist id="kpi-side-headings">
                  <option value="Aging" />
                  <option value="Valid" />
                  <option value="Pending" />
                  <option value="Failed" />
                </datalist>
                <div className="mt-3 grid grid-cols-2 gap-3">
                  <div>
                    <label className="label">Left heading</label>
                    <input
                      className="input"
                      list="kpi-side-headings"
                      value={form.kpi_left_label || ''}
                      placeholder="Aging"
                      onChange={(e) => setForm({ ...form, kpi_left_label: e.target.value })}
                    />
                    <label className="label mt-2">Left query</label>
                    <textarea
                      className="input font-mono text-[12px] leading-relaxed"
                      rows={3}
                      value={form.kpi_left_query || ''}
                      placeholder="SELECT COUNT(*) FROM …"
                      onChange={(e) => setForm({ ...form, kpi_left_query: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="label">Right heading</label>
                    <input
                      className="input"
                      list="kpi-side-headings"
                      value={form.kpi_right_label || ''}
                      placeholder="Valid"
                      onChange={(e) => setForm({ ...form, kpi_right_label: e.target.value })}
                    />
                    <label className="label mt-2">Right query</label>
                    <textarea
                      className="input font-mono text-[12px] leading-relaxed"
                      rows={3}
                      value={form.kpi_right_query || ''}
                      placeholder="SELECT COUNT(*) FROM …"
                      onChange={(e) => setForm({ ...form, kpi_right_query: e.target.value })}
                    />
                  </div>
                </div>
              </div>
            )}
            {(form.chart_type === 'kpi' || form.chart_type === 'gauge') && (
              <div className="col-span-12 rounded-xl border border-slate-200 bg-white p-3">
                <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-800">
                  <input
                    type="checkbox"
                    checked={!!(form.graph_type || form.graph_query)}
                    onChange={(e) => {
                      if (e.target.checked) setForm({ ...form, graph_type: form.graph_type || 'pie' });
                      else
                        setForm({
                          ...form,
                          graph_type: null,
                          graph_query: '',
                          graph_label_field: '',
                          graph_value_field: '',
                        });
                    }}
                  />
                  Show a graph under this number
                </label>
                <p className="mt-1 text-[11px] text-slate-500">
                  The number still comes from the Oracle query above. The graph uses its own query and is drawn in the same card.
                </p>
                {(form.graph_type || form.graph_query) && (
                  <div className="mt-3 grid grid-cols-12 gap-3">
                    <div className="col-span-4">
                      <label className="label">Graph</label>
                      <select
                        className="input"
                        value={form.graph_type || 'pie'}
                        onChange={(e) => setForm({ ...form, graph_type: e.target.value as Scenario['graph_type'] })}
                      >
                        <option value="pie">Donut</option>
                        <option value="bar">Bar</option>
                        <option value="rank">Rank</option>
                        <option value="share">Share</option>
                        <option value="line">Line</option>
                        <option value="area">Area</option>
                      </select>
                    </div>
                    <div className="col-span-4">
                      <label className="label">{graphNameLabel(form.graph_type)}</label>
                      <ColumnPick
                        columns={graphPreviewRows && graphPreviewRows.length ? Object.keys(graphPreviewRows[0]) : []}
                        value={form.graph_label_field || ''}
                        placeholder="REMARKS"
                        onChange={(graph_label_field) => setForm({ ...form, graph_label_field })}
                      />
                    </div>
                    <div className="col-span-4">
                      <label className="label">{graphNumberLabel(form.graph_type)}</label>
                      <ColumnPick
                        columns={graphPreviewRows && graphPreviewRows.length ? Object.keys(graphPreviewRows[0]) : []}
                        value={form.graph_value_field || ''}
                        placeholder="Count"
                        onChange={(graph_value_field) => setForm({ ...form, graph_value_field })}
                      />
                    </div>
                    <div className="col-span-12">
                      <label className="label">Graph query</label>
                      <textarea
                        className="input font-mono text-[12px] leading-relaxed"
                        rows={4}
                        value={form.graph_query || ''}
                        onChange={(e) => setForm({ ...form, graph_query: e.target.value })}
                        placeholder="SELECT REMARKS, COUNT(*) Count FROM … GROUP BY REMARKS"
                      />
                      <button
                        type="button"
                        className="btn-secondary mt-2"
                        disabled={graphRunning || !form.graph_query}
                        onClick={runGraphPreview}
                      >
                        <Play size={12} /> {graphRunning ? 'Running…' : 'Preview graph'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
            {(form.chart_type === 'kpi' || form.chart_type === 'gauge') && (
              <div className="col-span-12">
                <label className="label">Records query</label>
                <textarea
                  className="input font-mono text-[12px] leading-relaxed"
                  rows={5}
                  value={form.detail_query || ''}
                  onChange={(e) => setForm({ ...form, detail_query: e.target.value })}
                  placeholder="SELECT order_id, status, created_at FROM … WHERE …"
                />
                <div className="text-[10px] text-slate-400 mt-1">
                  Clicking the number on the dashboard runs this query and shows the rows.
                </div>
              </div>
            )}
            <div className="col-span-3">
              <label className="label">Refresh (sec)</label>
              <input
                className="input"
                type="number"
                min={5}
                value={form.refresh_seconds ?? 60}
                onChange={(e) => setForm({ ...form, refresh_seconds: Number(e.target.value) })}
              />
            </div>

            <div className="col-span-3">
              <label className="label">Warning Threshold</label>
              <input
                className="input"
                type="number"
                value={form.threshold_warning ?? ''}
                onChange={(e) =>
                  setForm({
                    ...form,
                    threshold_warning: e.target.value === '' ? null : Number(e.target.value),
                  })
                }
              />
            </div>
            <div className="col-span-3">
              <label className="label">Critical Threshold</label>
              <input
                className="input"
                type="number"
                value={form.threshold_critical ?? ''}
                onChange={(e) =>
                  setForm({
                    ...form,
                    threshold_critical: e.target.value === '' ? null : Number(e.target.value),
                  })
                }
              />
            </div>
            <div className="col-span-3">
              <label className="label">Threshold Direction</label>
              <select
                className="input"
                value={form.threshold_direction || 'above'}
                onChange={(e) =>
                  setForm({ ...form, threshold_direction: e.target.value as 'above' | 'below' })
                }
              >
                <option value="above">Above (higher is worse)</option>
                <option value="below">Below (lower is worse)</option>
              </select>
            </div>

            <div className="col-span-12 rounded-lg border border-slate-200 bg-slate-50/80 p-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-800 mb-2">
                <Bell size={14} className="text-brand-primary" />
                Threshold alerts
              </div>
              <p className="text-[11px] text-slate-500 mb-3 leading-relaxed">
                Tick Trigger on warning or Trigger on critical for the on-screen alert and
                sound. The browser cannot draw on top of Excel or Word. Turn on{' '}
                <b>Force popup over other apps</b>, then start{' '}
                <b>Start-UDP-Alert-Overlay.bat</b> once on this PC. That window stays above
                other programs until you Acknowledge or Ignore it.
              </p>
              <div className="grid grid-cols-12 gap-3">
                <div className="col-span-12 flex flex-wrap gap-4">
                  <label className="inline-flex items-center gap-2 text-sm text-slate-700 font-medium">
                    <input
                      type="checkbox"
                      checked={!!form.alert_popup_enabled}
                      onChange={(e) =>
                        setForm({ ...form, alert_popup_enabled: e.target.checked })
                      }
                    />
                    On-screen blinking alert (inside browser)
                  </label>
                  <label className="inline-flex items-center gap-2 text-sm text-slate-700 font-medium">
                    <input
                      type="checkbox"
                      checked={!!form.alert_desktop_enabled}
                      onChange={(e) =>
                        setForm({ ...form, alert_desktop_enabled: e.target.checked })
                      }
                    />
                    Force popup over other apps (Excel, Word, ...)
                  </label>
                  <label className="inline-flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="checkbox"
                      checked={!!form.alert_sound_enabled}
                      onChange={(e) =>
                        setForm({ ...form, alert_sound_enabled: e.target.checked })
                      }
                    />
                    Sound alert (optional)
                  </label>
                  <label className="inline-flex items-center gap-2 text-sm text-slate-600">
                    <input
                      type="checkbox"
                      checked={!!form.alert_on_warning}
                      onChange={(e) =>
                        setForm({ ...form, alert_on_warning: e.target.checked })
                      }
                    />
                    Trigger on warning
                  </label>
                  <label className="inline-flex items-center gap-2 text-sm text-slate-600">
                    <input
                      type="checkbox"
                      checked={!!form.alert_on_critical}
                      onChange={(e) =>
                        setForm({ ...form, alert_on_critical: e.target.checked })
                      }
                    />
                    Trigger on critical
                  </label>
                </div>
                <div className="col-span-12 rounded-lg border border-slate-200 bg-white p-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-800 mb-1">
                    <Mail size={14} className="text-brand-primary" />
                    Email when the threshold is crossed
                  </div>
                  <p className="text-[11px] text-slate-500 mb-3 leading-relaxed">
                    The address is taken from Settings → Email. This query sends only when the
                    box you tick is crossed. Subject and body are the message for this query.
                    Placeholders: {'{timestamp}'} (current time), {'{severity}'} (critical, medium, or low),
                    {'{value}'} (the count that crossed the threshold), {'{query}'}, {'{count}'}, {'{url}'}.
                    The result table is added under this text, with the same threshold colours as the dashboard.
                  </p>
                  <div className="flex flex-wrap gap-4 mb-3">
                    <label className="inline-flex items-center gap-2 text-sm text-slate-700 font-medium">
                      <input
                        type="checkbox"
                        checked={!!form.email_on_warning}
                        onChange={(e) => setForm({ ...form, email_on_warning: e.target.checked })}
                      />
                      Send email on warning
                    </label>
                    <label className="inline-flex items-center gap-2 text-sm text-slate-700 font-medium">
                      <input
                        type="checkbox"
                        checked={!!form.email_on_critical}
                        onChange={(e) => setForm({ ...form, email_on_critical: e.target.checked })}
                      />
                      Send email on critical
                    </label>
                  </div>
                  <label className="label">Email subject</label>
                  <input
                    className="input mb-2"
                    value={form.email_subject || ''}
                    onChange={(e) => setForm({ ...form, email_subject: e.target.value })}
                  />
                  <label className="label">Email template</label>
                  <textarea
                    className="input font-mono text-xs min-h-[140px]"
                    value={form.email_body || ''}
                    onChange={(e) => setForm({ ...form, email_body: e.target.value })}
                  />
                </div>
                <div className="col-span-12 rounded-lg border border-slate-200 bg-white p-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-800 mb-1">
                    <MessageSquare size={14} className="text-brand-primary" />
                    Send webhook alerts to a chat
                  </div>
                  <p className="text-[11px] text-slate-500 mb-3 leading-relaxed">
                    In the Teams chat, create the workflow “Send webhook alerts to a chat” and paste
                    that webhook address under Settings → Email. This query posts only when the box
                    you tick is crossed. Subject and template below are the Teams message.
                    Placeholders: {'{timestamp}'}, {'{level}'}, {'{query}'}, {'{value}'}, {'{severity}'}.
                  </p>
                  <div className="flex flex-wrap gap-4 mb-3">
                    <label className="inline-flex items-center gap-2 text-sm text-slate-700 font-medium">
                      <input
                        type="checkbox"
                        checked={!!form.webhook_on_warning}
                        onChange={(e) => setForm({ ...form, webhook_on_warning: e.target.checked })}
                      />
                      Send webhook on warning
                    </label>
                    <label className="inline-flex items-center gap-2 text-sm text-slate-700 font-medium">
                      <input
                        type="checkbox"
                        checked={!!form.webhook_on_critical}
                        onChange={(e) => setForm({ ...form, webhook_on_critical: e.target.checked })}
                      />
                      Send webhook on critical
                    </label>
                  </div>
                  <label className="label">Alert subject</label>
                  <input
                    className="input mb-2"
                    value={form.webhook_subject || ''}
                    onChange={(e) => setForm({ ...form, webhook_subject: e.target.value })}
                  />
                  <label className="label">Alert template</label>
                  <textarea
                    className="input font-mono text-xs min-h-[140px]"
                    value={form.webhook_body || ''}
                    onChange={(e) => setForm({ ...form, webhook_body: e.target.value })}
                  />
                </div>
                <div className="col-span-3">
                  <label className="label">Ignore snooze (minutes)</label>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    disabled={form.alert_popup_enabled === false}
                    value={form.alert_popup_ignore_minutes ?? 60}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        alert_popup_ignore_minutes: Number(e.target.value) || 60,
                      })
                    }
                  />
                  <div className="text-[10px] text-slate-400 mt-1">
                    How long Ignore hides the banner while still breached
                  </div>
                </div>
                <div className="col-span-9 text-[11px] text-slate-600 leading-relaxed">
                  On this Windows PC, run once and leave it open:
                  <div className="font-mono text-[11px] bg-white border border-slate-200 rounded px-2 py-1 mt-1">
                    tools\Start-UDP-Alert-Overlay.bat
                  </div>
                  The checkbox only selects which scenarios that window watches. Chrome
                  notifications stay unused.
                </div>
                <div className="col-span-3">
                  <label className="label">Sound</label>
                  <select
                    className="input"
                    disabled={!form.alert_sound_enabled}
                    value={form.alert_sound_preset || 'alarm'}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        alert_sound_preset: e.target.value as AlertSoundPreset,
                      })
                    }
                  >
                    <option value="alarm">Alarm (default)</option>
                    <option value="beep">Beep</option>
                    <option value="chime">Chime</option>
                    <option value="siren">Siren</option>
                  </select>
                </div>
                <div className="col-span-3">
                  <label className="label">Repeat cooldown (sec)</label>
                  <input
                    className="input"
                    type="number"
                    min={5}
                    disabled={!form.alert_sound_enabled}
                    value={form.alert_sound_cooldown_seconds ?? 60}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        alert_sound_cooldown_seconds: Number(e.target.value) || 60,
                      })
                    }
                  />
                </div>
                <div className="col-span-3">
                  <label className="label">Volume</label>
                  <input
                    className="input"
                    type="range"
                    min={0.1}
                    max={1}
                    step={0.05}
                    disabled={!form.alert_sound_enabled}
                    value={form.alert_sound_volume ?? 0.5}
                    onChange={(e) =>
                      setForm({ ...form, alert_sound_volume: Number(e.target.value) })
                    }
                  />
                </div>
                <div className="col-span-3 flex items-end">
                  <button
                    type="button"
                    className="btn-secondary w-full"
                    onClick={async (e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      const ok = await playAlertSound(
                        form.alert_sound_preset || 'alarm',
                        form.alert_sound_volume ?? 0.5
                      );
                      if (ok)
                        toast.success(
                          'Sound started (~1–2 sec). If silent: raise Windows volume & unmute browser tab.'
                        );
                      else
                        toast.error(
                          'Browser blocked audio — click Test again or allow sound for this site'
                        );
                    }}
                  >
                    <Volume2 size={14} /> Test sound
                  </button>
                </div>
              </div>
            </div>

            {looseKpi(form) ? (
              <div className="col-span-12">
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="label">Row</label>
                    <select
                      className="input"
                      value={form.kpi_row || 1}
                      onChange={(e) => setForm({ ...form, kpi_row: Number(e.target.value) })}
                    >
                      {[1, 2, 3, 4, 5, 6].map((row) => (
                        <option key={row} value={row}>
                          {row}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="label">From the left</label>
                    <select
                      className="input"
                      value={form.kpi_slot || 1}
                      onChange={(e) => {
                        const slot = Number(e.target.value);
                        const across = Math.max(cardsAcross(form.width), slot);
                        setForm({ ...form, kpi_slot: slot, kpi_row: form.kpi_row || 1, width: widthForAcross(across) });
                      }}
                    >
                      <option value={1}>1st</option>
                      <option value={2}>2nd</option>
                      <option value={3}>3rd</option>
                      <option value={4}>4th</option>
                    </select>
                  </div>
                  <div>
                    <label className="label">Cards across</label>
                    <select
                      className="input"
                      value={cardsAcross(form.width)}
                      onChange={(e) => {
                        const across = Number(e.target.value);
                        setForm({
                          ...form,
                          width: widthForAcross(across),
                          kpi_row: form.kpi_row || 1,
                          kpi_slot: Math.min(form.kpi_slot || 1, across),
                        });
                      }}
                    >
                      <option value={2}>2</option>
                      <option value={3}>3</option>
                      <option value={4}>4</option>
                    </select>
                  </div>
                </div>
                <div className="text-[10px] text-slate-400 mt-1">
                  Same Row is one line. From the left is the column, and an empty column stays blank. Saving gives every card in that row the same width. A card already in that seat trades places with this one.
                </div>
              </div>
            ) : (
              <div className="col-span-3">
                <label className="label">Width (12 grid)</label>
                <select
                  className="input"
                  value={form.width ?? 6}
                  onChange={(e) => setForm({ ...form, width: Number(e.target.value) })}
                >
                  <option value={3}>3 (half narrow)</option>
                  <option value={4}>4 (third)</option>
                  <option value={6}>6 (half)</option>
                  <option value={8}>8 (two-third)</option>
                  <option value={12}>12 (full)</option>
                </select>
              </div>
            )}

            <div className="col-span-3">
              <label className="label">Color</label>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  className="w-10 h-9 rounded-lg border border-slate-200 cursor-pointer"
                  value={form.color || '#e60023'}
                  onChange={(e) => setForm({ ...form, color: e.target.value })}
                />
                <input
                  className="input"
                  value={form.color || ''}
                  onChange={(e) => setForm({ ...form, color: e.target.value })}
                />
              </div>
            </div>
            <div className="col-span-3">
              <label className="label">Unit</label>
              <input
                className="input"
                value={form.unit || ''}
                onChange={(e) => setForm({ ...form, unit: e.target.value })}
                placeholder="events / pending / %"
              />
            </div>
            <div className="col-span-6 flex items-end">
              <label className="inline-flex items-center gap-2 text-sm text-slate-600">
                <input
                  type="checkbox"
                  checked={!!form.enabled}
                  onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
                />
                Enabled (visible on dashboard)
              </label>
            </div>

            {form.chart_type === 'table' && (
              <div className="col-span-12">
                <TableFormattingPanel
                  config={form.table_config || {}}
                  sampleColumns={previewRows && previewRows.length ? Object.keys(previewRows[0]) : []}
                  onChange={(cfg) => setForm({ ...form, table_config: cfg })}
                />
              </div>
            )}

            <div className="col-span-12 flex items-center justify-between pt-3 border-t border-slate-100 mt-2">
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <Palette size={12} /> Colours & thresholds affect the KPI badge and gauges.
              </div>
              <div className="flex items-center gap-2">
                <button className="btn-ghost" onClick={() => setForm(null)}>
                  Cancel
                </button>
                <button className="btn-primary" onClick={save}>
                  <Save size={14} /> Save Scenario
                </button>
              </div>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={!!preview} onClose={() => setPreview(null)} title={preview?.name || ''} width="max-w-3xl">
        {preview && <div style={{ height: 380 }}><Widget scenario={preview} connectionId={active?.id} /></div>}
      </Modal>
    </div>
  );
}

const THEMES: { value: TableTheme; label: string }[] = [
  { value: 'modern', label: 'Modern (subtle rows)' },
  { value: 'striped', label: 'Striped' },
  { value: 'bordered', label: 'Bordered' },
  { value: 'striped-bordered', label: 'Striped + Bordered' },
  { value: 'minimal', label: 'Minimal (no borders)' },
];

const DENSITIES: { value: TableDensity; label: string }[] = [
  { value: 'compact', label: 'Compact' },
  { value: 'comfortable', label: 'Comfortable' },
];

const HEADER_PRESETS = [
  { bg: '#111827', color: '#f8fafc', label: 'Slate' },
  { bg: '#e60023', color: '#ffffff', label: 'Brand red' },
  { bg: '#1a0b2e', color: '#ffffff', label: 'Deep purple' },
  { bg: '#065f46', color: '#ecfdf5', label: 'Emerald' },
  { bg: '#0f172a', color: '#facc15', label: 'Navy / gold' },
  { bg: '#f1f5f9', color: '#0f172a', label: 'Light' },
];

const BORDER_PRESETS: Array<{ label: string; cfg: Partial<TableConfig> }> = [
  {
    label: 'Spreadsheet (black grid)',
    cfg: {
      borderColor: '#000000',
      borderWidth: 1,
      borderStyle: 'solid',
      showRowLines: true,
      showColumnLines: true,
      showOuterBorder: true,
    },
  },
  {
    label: 'Bold black',
    cfg: {
      borderColor: '#000000',
      borderWidth: 2,
      borderStyle: 'solid',
      showRowLines: true,
      showColumnLines: true,
      showOuterBorder: true,
    },
  },
  {
    label: 'Slate grid',
    cfg: {
      borderColor: '#334155',
      borderWidth: 1,
      borderStyle: 'solid',
      showRowLines: true,
      showColumnLines: true,
      showOuterBorder: true,
    },
  },
  {
    label: 'Dashed',
    cfg: {
      borderColor: '#94a3b8',
      borderWidth: 1,
      borderStyle: 'dashed',
      showRowLines: true,
      showColumnLines: true,
      showOuterBorder: true,
    },
  },
  {
    label: 'Rows only',
    cfg: {
      borderColor: '#e2e8f0',
      borderWidth: 1,
      borderStyle: 'solid',
      showRowLines: true,
      showColumnLines: false,
      showOuterBorder: true,
    },
  },
  {
    label: 'No borders',
    cfg: {
      borderWidth: 0,
      showRowLines: false,
      showColumnLines: false,
      showOuterBorder: false,
    },
  },
];

function TableFormattingPanel({
  config,
  sampleColumns,
  onChange,
}: {
  config: TableConfig;
  sampleColumns: string[];
  onChange: (cfg: TableConfig) => void;
}) {
  const cfg: TableConfig = {
    headerBg: '#111827',
    headerColor: '#f8fafc',
    theme: 'modern',
    density: 'compact',
    fitToWindow: true,
    columnThresholds: [],
    ...config,
  };
  const set = (patch: Partial<TableConfig>) => onChange({ ...cfg, ...patch });

  const thresholds = cfg.columnThresholds || [];
  const updateThreshold = (i: number, patch: Partial<ColumnThreshold>) => {
    const next = thresholds.slice();
    next[i] = { ...next[i], ...patch };
    set({ columnThresholds: next });
  };
  const removeThreshold = (i: number) => {
    const next = thresholds.slice();
    next.splice(i, 1);
    set({ columnThresholds: next });
  };
  const defaultBandColors = {
    warningColor: '#fef3c7',
    warningTextColor: '#b45309',
    criticalColor: '#fee2e2',
    criticalTextColor: '#b91c1c',
    goodColor: '#dcfce7',
    goodTextColor: '#166534',
    warningOperator: '>=' as const,
    criticalOperator: '>=' as const,
    goodOperator: '<=' as const,
  };
  const addThreshold = () => {
    set({
      columnThresholds: [
        ...thresholds,
        {
          columns: [],
          warning: null,
          critical: null,
          good: null,
          ...defaultBandColors,
        },
      ],
    });
  };
  const addRuleForAllColumns = () => {
    if (!sampleColumns.length) {
      addThreshold();
      return;
    }
    set({
      columnThresholds: [
        ...thresholds,
        {
          columns: [...sampleColumns],
          warning: null,
          critical: null,
          good: null,
          ...defaultBandColors,
        },
      ],
    });
  };
  // Preset: higher-is-worse (e.g. error counts) — critical ≥, warning ≥, good ≤
  const applyPresetHigherIsWorse = (i: number) =>
    updateThreshold(i, {
      criticalOperator: '>=',
      warningOperator: '>=',
      goodOperator: '<=',
      direction: 'above',
    });
  // Preset: lower-is-worse (e.g. throughput) — critical ≤, warning ≤, good ≥
  const applyPresetLowerIsWorse = (i: number) =>
    updateThreshold(i, {
      criticalOperator: '<=',
      warningOperator: '<=',
      goodOperator: '>=',
      direction: 'below',
    });

  return (
    <div className="rounded-xl border border-slate-200 p-4 bg-slate-50/60 space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <div className="font-semibold text-slate-800 flex items-center gap-2">
            <Palette size={16} /> Table Formatting
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            Applies when chart type is <b>table</b>. Table widgets always render on a
            full-width row so the SQL result gets all available horizontal space; cells stay
            on a single line.
          </div>
        </div>
        <label className="inline-flex items-center gap-2 text-xs text-slate-600">
          <input
            type="checkbox"
            checked={cfg.fitToWindow !== false}
            onChange={(e) => set({ fitToWindow: e.target.checked })}
          />
          Stretch table to full widget width
        </label>
      </div>

      <div className="rounded-lg border border-slate-200 bg-white p-3">
        <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-800">
          <input
            type="checkbox"
            checked={!!cfg.companionChart}
            onChange={(e) => set({ companionChart: e.target.checked })}
          />
          Also show a chart with this table
        </label>
        <p className="text-[11px] text-slate-500 mt-1">
          The chart uses the same rows and sits beside the table on a wide card. For a bill-cycle table, choose Line, set Series column to FEED_TYPE, and leave Value column as All numeric columns. That draws one line per feed type across BC1, BC2, and the other count columns. Donut, Rank, and Share still group matching names. Total rows are left off the chart.
        </p>
        {cfg.companionChart && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mt-3">
            <div>
              <label className="label">Chart</label>
              <select
                className="input"
                value={cfg.companionType || 'bar'}
                onChange={(e) => set({ companionType: e.target.value as TableConfig['companionType'] })}
              >
                <option value="bar">Bar</option>
                <option value="rank">Rank</option>
                <option value="share">Share</option>
                <option value="pie">Donut</option>
                <option value="line">Line</option>
                <option value="area">Area</option>
              </select>
            </div>
            <div>
              <label className="label">Series column</label>
              <select
                className="input"
                value={cfg.companionSeries || ''}
                onChange={(e) => set({ companionSeries: e.target.value })}
              >
                <option value="">Auto (the column that changes)</option>
                {sampleColumns.map((col) => (
                  <option key={col} value={col}>
                    {col}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Value columns</label>
              <select
                className="input"
                value={cfg.companionValue || ''}
                onChange={(e) => set({ companionValue: e.target.value })}
              >
                <option value="">All numeric columns</option>
                {sampleColumns.map((col) => (
                  <option key={col} value={col}>
                    {col}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
      </div>

      <div className="grid grid-cols-12 gap-3">
        <div className="col-span-4">
          <label className="label">Table theme</label>
          <select
            className="input"
            value={cfg.theme}
            onChange={(e) => set({ theme: e.target.value as TableTheme })}
          >
            {THEMES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
        <div className="col-span-3">
          <label className="label">Density</label>
          <select
            className="input"
            value={cfg.density}
            onChange={(e) => set({ density: e.target.value as TableDensity })}
          >
            {DENSITIES.map((d) => (
              <option key={d.value} value={d.value}>
                {d.label}
              </option>
            ))}
          </select>
        </div>
        <div className="col-span-3">
          <label className="label">Header background</label>
          <div className="flex items-center gap-2">
            <input
              type="color"
              className="w-10 h-9 rounded-lg border border-slate-200 cursor-pointer"
              value={cfg.headerBg || '#111827'}
              onChange={(e) => set({ headerBg: e.target.value })}
            />
            <input
              className="input"
              value={cfg.headerBg || ''}
              onChange={(e) => set({ headerBg: e.target.value })}
            />
          </div>
        </div>
        <div className="col-span-2">
          <label className="label">Header text</label>
          <div className="flex items-center gap-2">
            <input
              type="color"
              className="w-10 h-9 rounded-lg border border-slate-200 cursor-pointer"
              value={cfg.headerColor || '#f8fafc'}
              onChange={(e) => set({ headerColor: e.target.value })}
            />
          </div>
        </div>
      </div>

      <div>
        <div className="text-xs text-slate-500 mb-1">Quick header presets</div>
        <div className="flex flex-wrap gap-2">
          {HEADER_PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => set({ headerBg: p.bg, headerColor: p.color })}
              className="px-3 py-1 rounded-md text-xs font-semibold border border-slate-200 hover:brightness-105"
              style={{ background: p.bg, color: p.color }}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {/* ── Cell borders & lines ────────────────────────────────────────── */}
      <div className="border-t border-slate-200 pt-3">
        <div className="flex items-center justify-between mb-2">
          <div className="text-sm font-semibold text-slate-800">
            Cell borders &amp; lines
          </div>
          <div className="flex flex-wrap gap-1">
            {BORDER_PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => set(p.cfg)}
                className="px-2 py-1 rounded-md text-[11px] font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200"
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-12 gap-3">
          <div className="col-span-3">
            <label className="label">Border colour</label>
            <div className="flex items-center gap-2">
              <input
                type="color"
                className="w-10 h-9 rounded-lg border border-slate-200 cursor-pointer"
                value={cfg.borderColor || '#e5e7eb'}
                onChange={(e) => set({ borderColor: e.target.value })}
              />
              <input
                className="input"
                value={cfg.borderColor || ''}
                placeholder="auto (from theme)"
                onChange={(e) => set({ borderColor: e.target.value })}
              />
            </div>
          </div>
          <div className="col-span-2">
            <label className="label">Border width (px)</label>
            <select
              className="input"
              value={cfg.borderWidth ?? 1}
              onChange={(e) => set({ borderWidth: Number(e.target.value) })}
            >
              <option value={0}>0 (none)</option>
              <option value={1}>1</option>
              <option value={2}>2</option>
              <option value={3}>3</option>
              <option value={4}>4</option>
            </select>
          </div>
          <div className="col-span-2">
            <label className="label">Border style</label>
            <select
              className="input"
              value={cfg.borderStyle || 'solid'}
              onChange={(e) =>
                set({ borderStyle: e.target.value as BorderStyle })
              }
            >
              <option value="solid">Solid</option>
              <option value="dashed">Dashed</option>
              <option value="dotted">Dotted</option>
              <option value="double">Double</option>
            </select>
          </div>
          <div className="col-span-3">
            <label className="label">Row stripe colour</label>
            <div className="flex items-center gap-2">
              <input
                type="color"
                className="w-10 h-9 rounded-lg border border-slate-200 cursor-pointer"
                value={cfg.rowStripeColor || '#f8fafc'}
                onChange={(e) => set({ rowStripeColor: e.target.value })}
              />
              <input
                className="input"
                value={cfg.rowStripeColor || ''}
                placeholder="#f8fafc"
                onChange={(e) => set({ rowStripeColor: e.target.value })}
              />
            </div>
          </div>
          <div className="col-span-2 flex flex-col justify-end pb-1 gap-1">
            <label className="inline-flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={cfg.bodyBold === true}
                onChange={(e) => set({ bodyBold: e.target.checked })}
              />
              Bold body text
            </label>
          </div>
        </div>

        <div className="mt-2 grid grid-cols-12 gap-3">
          <label className="col-span-3 inline-flex items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={
                cfg.showRowLines != null
                  ? cfg.showRowLines
                  : cfg.theme !== 'minimal'
              }
              onChange={(e) => set({ showRowLines: e.target.checked })}
            />
            Row lines (horizontal)
          </label>
          <label className="col-span-3 inline-flex items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={
                cfg.showColumnLines != null
                  ? cfg.showColumnLines
                  : cfg.theme === 'bordered' || cfg.theme === 'striped-bordered'
              }
              onChange={(e) => set({ showColumnLines: e.target.checked })}
            />
            Column lines (vertical)
          </label>
          <label className="col-span-3 inline-flex items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={
                cfg.showOuterBorder != null
                  ? cfg.showOuterBorder
                  : cfg.theme !== 'minimal'
              }
              onChange={(e) => set({ showOuterBorder: e.target.checked })}
            />
            Outer border
          </label>
        </div>
      </div>

      {/* ── Total row (summary at the bottom) ─────────────────────────── */}
      <div className="border-t border-slate-200 pt-3">
        <div className="flex items-center justify-between mb-2">
          <div className="text-sm font-semibold text-slate-800">Total row</div>
          <label className="inline-flex items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={cfg.showTotalRow === true}
              onChange={(e) => set({ showTotalRow: e.target.checked })}
            />
            Show total row at the bottom
          </label>
        </div>
        <div className="text-[11px] text-slate-500 mb-2 leading-relaxed">
          Adds a summary row that sums <b>numeric</b> columns only. Non-numeric
          columns (e.g. <code>STATUS</code>, <code>ACTION_NAME</code>) stay
          blank in the total row — the first non-numeric column shows the
          label. Numbers are formatted with thousand separators by default.
        </div>

        {cfg.showTotalRow && (
          <>
            <div className="grid grid-cols-12 gap-3">
              <div className="col-span-3">
                <label className="label">Label</label>
                <input
                  className="input"
                  placeholder="Total"
                  value={cfg.totalRowLabel || ''}
                  onChange={(e) => set({ totalRowLabel: e.target.value })}
                />
              </div>
              <div className="col-span-3">
                <label className="label">Background</label>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    className="w-10 h-9 rounded-lg border border-slate-200 cursor-pointer"
                    value={cfg.totalRowBg || '#dcfce7'}
                    onChange={(e) => set({ totalRowBg: e.target.value })}
                  />
                  <input
                    className="input"
                    value={cfg.totalRowBg || ''}
                    placeholder="#dcfce7"
                    onChange={(e) => set({ totalRowBg: e.target.value })}
                  />
                </div>
              </div>
              <div className="col-span-3">
                <label className="label">Text colour</label>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    className="w-10 h-9 rounded-lg border border-slate-200 cursor-pointer"
                    value={cfg.totalRowTextColor || '#166534'}
                    onChange={(e) => set({ totalRowTextColor: e.target.value })}
                  />
                  <input
                    className="input"
                    value={cfg.totalRowTextColor || ''}
                    placeholder="#166534"
                    onChange={(e) => set({ totalRowTextColor: e.target.value })}
                  />
                </div>
              </div>
              <div className="col-span-3 flex flex-col justify-end pb-1 gap-1">
                <label className="inline-flex items-center gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={cfg.totalRowBold !== false}
                    onChange={(e) => set({ totalRowBold: e.target.checked })}
                  />
                  Bold text
                </label>
                <label className="inline-flex items-center gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={cfg.totalRowFormatted !== false}
                    onChange={(e) =>
                      set({ totalRowFormatted: e.target.checked })
                    }
                  />
                  Format with thousand separators
                </label>
              </div>
            </div>

            <div className="mt-3 grid grid-cols-12 gap-3">
              <div className="col-span-6">
                <label className="label">
                  Sum only these columns{' '}
                  <span className="text-slate-400 font-normal">
                    (allowlist — leave empty to sum every numeric column)
                  </span>
                </label>
                <ColumnMultiSelect
                  available={sampleColumns}
                  selected={cfg.totalColumns || []}
                  onChange={(cols) => set({ totalColumns: cols })}
                />
              </div>
              <div className="col-span-6">
                <label className="label">
                  Never sum these columns{' '}
                  <span className="text-slate-400 font-normal">
                    (denylist — great for ID/year/status columns)
                  </span>
                </label>
                <ColumnMultiSelect
                  available={sampleColumns}
                  selected={cfg.totalExcludeColumns || []}
                  onChange={(cols) => set({ totalExcludeColumns: cols })}
                />
              </div>
            </div>

            {/* Note about non-numeric columns */}
            {((cfg.totalColumns || []).length > 0 ||
              (cfg.totalExcludeColumns || []).length > 0) && (
              <div className="mt-2 text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-3 py-2 leading-relaxed">
                <b>Tip:</b> only <i>numeric</i> columns are ever summed —
                non-numeric columns like <code>STATUS</code>,{' '}
                <code>ACTION_NAME</code> or <code>LOB_ID</code> stay blank in
                the total row regardless of the allowlist. Run <b>Preview</b>{' '}
                once to see which columns actually contain numbers.
              </div>
            )}

            {/* Quick colour presets for the total row */}
            <div className="mt-2 flex flex-wrap gap-1">
              <span className="text-[11px] text-slate-500 mr-1 self-center">
                Presets:
              </span>
              {[
                { label: 'Green', bg: '#dcfce7', fg: '#166534' },
                { label: 'Slate', bg: '#e2e8f0', fg: '#0f172a' },
                { label: 'Amber', bg: '#fef3c7', fg: '#78350f' },
                { label: 'Blue', bg: '#dbeafe', fg: '#1e40af' },
                { label: 'Dark', bg: '#111827', fg: '#f8fafc' },
              ].map((p) => (
                <button
                  key={p.label}
                  type="button"
                  className="px-2 py-1 rounded text-[11px] font-semibold border border-slate-200 hover:brightness-105"
                  style={{ background: p.bg, color: p.fg }}
                  onClick={() =>
                    set({ totalRowBg: p.bg, totalRowTextColor: p.fg })
                  }
                >
                  {p.label}
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="border-t border-slate-200 pt-3">
        <div className="flex items-center justify-between mb-2">
          <div className="text-sm font-semibold text-slate-800">Column thresholds</div>
          <div className="flex items-center gap-2">
            {sampleColumns.length > 0 && (
              <button
                type="button"
                className="btn-secondary"
                onClick={addRuleForAllColumns}
                title="Add one rule pre-selected with every detected column"
              >
                + Add rule (all columns)
              </button>
            )}
            <button type="button" className="btn-secondary" onClick={addThreshold}>
              + Add rule
            </button>
          </div>
        </div>
        <div className="text-[11px] text-slate-500 mb-3 leading-relaxed">
          One rule can target <b>many columns at once</b>. Each band has its own
          operator so you can mix e.g. <i>Critical ≤ 0</i>, <i>Warning ≤ 1</i>,{' '}
          <i>Good &gt; 2</i>. Use <b>Higher / Lower is worse</b> to auto-set all three.
          <br />
          Add a <b>Row filter</b> to apply a rule only on rows where another column
          matches — e.g. only when <i>STATUS = &apos;Failed&apos;</i>. Create separate
          rules per status if you need different thresholds for each.
          <br />
          When multiple rules target the same cell, the <b>first matching rule</b>{' '}
          wins. Evaluation priority within a rule: <b>Critical &gt; Warning &gt; Good</b>.
        </div>

        {thresholds.length === 0 && (
          <div className="text-xs text-slate-400 py-2">No rules yet.</div>
        )}

        <div className="space-y-3">
          {thresholds.map((rule, i) => {
            const currentCols =
              rule.columns && rule.columns.length > 0
                ? rule.columns
                : rule.column
                ? [rule.column]
                : [];
            const dirOp: ThresholdOperator =
              (rule.direction || 'above') === 'above' ? '>=' : '<=';
            const warnOp = rule.warningOperator || dirOp;
            const critOp = rule.criticalOperator || dirOp;
            const goodOp = rule.goodOperator || (dirOp === '>=' ? '<=' : '>=');
            return (
              <div
                key={i}
                className="rounded-lg border border-slate-200 bg-white p-3 space-y-2"
              >
                {/* Row 1: column multi-select, quick presets, delete */}
                <div className="grid grid-cols-12 gap-2 items-end">
                  <div className="col-span-7">
                    <label className="label">Columns</label>
                    <ColumnMultiSelect
                      available={sampleColumns}
                      selected={currentCols}
                      onChange={(cols) =>
                        updateThreshold(i, { columns: cols, column: undefined })
                      }
                    />
                  </div>
                  <div className="col-span-4">
                    <label className="label">Quick preset</label>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        className="flex-1 px-2 py-1.5 rounded-md text-[11px] font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700"
                        onClick={() => applyPresetHigherIsWorse(i)}
                        title="Critical ≥, Warning ≥, Good ≤"
                      >
                        Higher is worse
                      </button>
                      <button
                        type="button"
                        className="flex-1 px-2 py-1.5 rounded-md text-[11px] font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700"
                        onClick={() => applyPresetLowerIsWorse(i)}
                        title="Critical ≤, Warning ≤, Good ≥"
                      >
                        Lower is worse
                      </button>
                    </div>
                  </div>
                  <div className="col-span-1 flex justify-end">
                    <button
                      type="button"
                      className="btn-danger !px-2 !py-2"
                      onClick={() => removeThreshold(i)}
                      title="Remove rule"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>

                {/* Row 1b: optional row-filter (only apply rule when another column matches) */}
                <RowFilterEditor
                  rule={rule}
                  sampleColumns={sampleColumns}
                  onChange={(patch) => updateThreshold(i, patch)}
                />

                {/* Row 2: three bands, each with its own operator + value + colours */}
                <div className="grid grid-cols-12 gap-2 items-end">
                  <ThresholdBand
                    title="Warning"
                    valueLabel="value"
                    value={rule.warning}
                    onValue={(v) => updateThreshold(i, { warning: v })}
                    bg={rule.warningColor || '#fef3c7'}
                    fg={rule.warningTextColor || '#b45309'}
                    onBg={(c) => updateThreshold(i, { warningColor: c })}
                    onFg={(c) => updateThreshold(i, { warningTextColor: c })}
                    presets={BAND_PRESETS.warning}
                    operator={warnOp}
                    onOperator={(op) => updateThreshold(i, { warningOperator: op })}
                  />
                  <ThresholdBand
                    title="Critical"
                    valueLabel="value"
                    value={rule.critical}
                    onValue={(v) => updateThreshold(i, { critical: v })}
                    bg={rule.criticalColor || '#fee2e2'}
                    fg={rule.criticalTextColor || '#b91c1c'}
                    onBg={(c) => updateThreshold(i, { criticalColor: c })}
                    onFg={(c) => updateThreshold(i, { criticalTextColor: c })}
                    presets={BAND_PRESETS.critical}
                    operator={critOp}
                    onOperator={(op) => updateThreshold(i, { criticalOperator: op })}
                  />
                  <ThresholdBand
                    title="Good"
                    valueLabel="value"
                    value={rule.good}
                    onValue={(v) => updateThreshold(i, { good: v })}
                    bg={rule.goodColor || '#dcfce7'}
                    fg={rule.goodTextColor || '#166534'}
                    onBg={(c) => updateThreshold(i, { goodColor: c })}
                    onFg={(c) => updateThreshold(i, { goodTextColor: c })}
                    presets={BAND_PRESETS.good}
                    operator={goodOp}
                    onOperator={(op) => updateThreshold(i, { goodOperator: op })}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ─── Threshold band UI helpers ──────────────────────────────────────────────
const BAND_PRESETS = {
  warning: [
    { bg: '#fef3c7', fg: '#b45309', label: 'Amber' },
    { bg: '#fde68a', fg: '#78350f', label: 'Gold' },
    { bg: '#fed7aa', fg: '#7c2d12', label: 'Orange' },
    { bg: '#e0e7ff', fg: '#3730a3', label: 'Indigo' },
  ],
  critical: [
    { bg: '#fee2e2', fg: '#b91c1c', label: 'Red' },
    { bg: '#fecaca', fg: '#7f1d1d', label: 'Deep red' },
    { bg: '#fbcfe8', fg: '#9d174d', label: 'Pink' },
    { bg: '#000000', fg: '#ffffff', label: 'Black' },
  ],
  good: [
    { bg: '#dcfce7', fg: '#166534', label: 'Green' },
    { bg: '#bbf7d0', fg: '#14532d', label: 'Emerald' },
    { bg: '#cffafe', fg: '#155e75', label: 'Cyan' },
    { bg: '#dbeafe', fg: '#1e40af', label: 'Blue' },
  ],
};

function ThresholdBand({
  title,
  valueLabel,
  value,
  onValue,
  bg,
  fg,
  onBg,
  onFg,
  presets,
  operator,
  onOperator,
}: {
  title: string;
  valueLabel: string;
  value: number | null | undefined;
  onValue: (v: number | null) => void;
  bg: string;
  fg: string;
  onBg: (c: string) => void;
  onFg: (c: string) => void;
  presets: Array<{ bg: string; fg: string; label: string }>;
  operator?: '>=' | '<=' | '>' | '<';
  onOperator?: (op: '>=' | '<=' | '>' | '<') => void;
}) {
  const active = value !== null && value !== undefined;
  const hint = active
    ? `Highlight when value ${operator || '>='} ${value}`
    : 'Leave blank to disable this band';
  return (
    <div className="col-span-4 rounded-md border border-slate-200 p-2 bg-slate-50/50">
      <div className="flex items-center justify-between mb-1">
        <div
          className="text-[11px] font-semibold px-2 py-0.5 rounded"
          style={{ background: bg, color: fg }}
        >
          {title}
        </div>
        <div className="flex items-center gap-1">
          {presets.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => {
                onBg(p.bg);
                onFg(p.fg);
              }}
              title={p.label}
              className="w-4 h-4 rounded-sm border border-slate-300 hover:scale-110 transition"
              style={{ background: p.bg }}
            />
          ))}
        </div>
      </div>
      <div className="flex items-center gap-1">
        {onOperator && (
          <select
            className="input !px-1 !py-1 !text-xs"
            style={{ width: 54 }}
            value={operator || '>='}
            onChange={(e) => onOperator(e.target.value as any)}
            title="Comparison operator"
          >
            <option value=">=">≥</option>
            <option value="<=">≤</option>
            <option value=">">&gt;</option>
            <option value="<">&lt;</option>
          </select>
        )}
        <input
          className="input !px-2 !py-1 !text-xs flex-1"
          type="number"
          value={value ?? ''}
          placeholder={valueLabel}
          onChange={(e) => onValue(e.target.value === '' ? null : Number(e.target.value))}
        />
        <input
          type="color"
          className="w-7 h-7 rounded border border-slate-200 cursor-pointer"
          value={bg}
          onChange={(e) => onBg(e.target.value)}
          title="Background colour"
        />
        <input
          type="color"
          className="w-7 h-7 rounded border border-slate-200 cursor-pointer"
          value={fg}
          onChange={(e) => onFg(e.target.value)}
          title="Text colour"
        />
      </div>
      <div
        className={`mt-1 text-[10px] ${
          active ? 'text-slate-600' : 'text-slate-400 italic'
        }`}
      >
        {hint}
      </div>
    </div>
  );
}

// ─── Searchable multi-select for column picker (portal-based, escapes modal clipping) ──
// ─── Row filter editor ──────────────────────────────────────────────────────
// Lets the user say "only apply this rule when column X equals Y".
function RowFilterEditor({
  rule,
  sampleColumns,
  onChange,
}: {
  rule: ColumnThreshold;
  sampleColumns: string[];
  onChange: (patch: Partial<ColumnThreshold>) => void;
}) {
  const active = !!rule.filterColumn;
  const op = rule.filterOperator || 'equals';
  const needsList = op === 'in' || op === 'notIn';
  const placeholder = needsList
    ? 'e.g. Failed, Initiated, Soft Success'
    : 'value';

  return (
    <div
      className={`rounded-md border ${
        active
          ? 'border-brand-primary/40 bg-brand-primary/5'
          : 'border-dashed border-slate-200 bg-slate-50/40'
      } p-2`}
    >
      <div className="flex items-center justify-between mb-1">
        <div className="text-[11px] font-semibold text-slate-700 flex items-center gap-1">
          <span className="inline-block w-2 h-2 rounded-full bg-brand-primary/70" />
          Row filter
          <span className="text-slate-400 font-normal">(optional)</span>
        </div>
        {active && (
          <button
            type="button"
            className="text-[10px] text-slate-500 hover:text-red-600 underline decoration-dotted"
            onClick={() =>
              onChange({
                filterColumn: undefined,
                filterOperator: undefined,
                filterValue: undefined,
              })
            }
          >
            Clear filter
          </button>
        )}
      </div>
      <div className="grid grid-cols-12 gap-2 items-end">
        <div className="col-span-4">
          {sampleColumns.length > 0 ? (
            <select
              className="input !py-1 !text-xs"
              value={rule.filterColumn || ''}
              onChange={(e) =>
                onChange({
                  filterColumn: e.target.value || undefined,
                  filterOperator: rule.filterOperator || 'equals',
                })
              }
            >
              <option value="">— apply to every row —</option>
              {sampleColumns.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
              {rule.filterColumn &&
                !sampleColumns.some(
                  (c) => c.toUpperCase() === rule.filterColumn!.toUpperCase()
                ) && (
                  <option value={rule.filterColumn}>{rule.filterColumn}</option>
                )}
            </select>
          ) : (
            <input
              className="input !py-1 !text-xs"
              placeholder="COLUMN_NAME"
              value={rule.filterColumn || ''}
              onChange={(e) =>
                onChange({
                  filterColumn: e.target.value || undefined,
                  filterOperator: rule.filterOperator || 'equals',
                })
              }
            />
          )}
        </div>
        <div className="col-span-3">
          <select
            className="input !py-1 !text-xs"
            value={op}
            onChange={(e) =>
              onChange({ filterOperator: e.target.value as FilterOperator })
            }
            disabled={!rule.filterColumn}
          >
            <option value="equals">equals</option>
            <option value="notEquals">not equals</option>
            <option value="contains">contains</option>
            <option value="startsWith">starts with</option>
            <option value="endsWith">ends with</option>
            <option value="in">is one of</option>
            <option value="notIn">is not one of</option>
          </select>
        </div>
        <div className="col-span-5">
          <input
            className="input !py-1 !text-xs"
            placeholder={placeholder}
            value={rule.filterValue || ''}
            onChange={(e) => onChange({ filterValue: e.target.value })}
            disabled={!rule.filterColumn}
          />
        </div>
      </div>
      {active && rule.filterValue && (
        <div className="mt-1 text-[10px] text-slate-600">
          Applied only when <b>{rule.filterColumn}</b>{' '}
          <span className="text-slate-500">
            {op === 'equals'
              ? '='
              : op === 'notEquals'
              ? '≠'
              : op === 'contains'
              ? 'contains'
              : op === 'startsWith'
              ? 'starts with'
              : op === 'endsWith'
              ? 'ends with'
              : op === 'in'
              ? 'is one of'
              : 'is not one of'}
          </span>{' '}
          <b>{rule.filterValue}</b>
        </div>
      )}
    </div>
  );
}

function ColumnMultiSelect({
  available,
  selected,
  onChange,
}: {
  available: string[];
  selected: string[];
  onChange: (cols: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [pos, setPos] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
    dropUp: boolean;
  } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  // Position the popover under (or above) the trigger button, using fixed
  // positioning so we escape any overflow-clipping ancestor (e.g. the modal).
  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const btn = btnRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const gap = 4;
      const vh = window.innerHeight;
      const spaceBelow = vh - rect.bottom - gap - 8;
      const spaceAbove = rect.top - gap - 8;
      const preferBelow = spaceBelow >= 280 || spaceBelow >= spaceAbove;
      const maxHeight = Math.max(220, preferBelow ? spaceBelow : spaceAbove);
      setPos({
        top: preferBelow ? rect.bottom + gap : Math.max(8, rect.top - gap - maxHeight),
        left: rect.left,
        width: rect.width,
        maxHeight,
        dropUp: !preferBelow,
      });
    };
    update();
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [open]);

  // Click-outside — must consider both trigger and portalized popover
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      const target = e.target as Node;
      if (btnRef.current?.contains(target)) return;
      if (popRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const selectedSet = useMemo(
    () => new Set(selected.map((c) => c.toUpperCase())),
    [selected]
  );
  const filtered = useMemo(() => {
    const needle = q.trim().toUpperCase();
    if (!needle) return available;
    return available.filter((c) => c.toUpperCase().includes(needle));
  }, [available, q]);
  const extras = useMemo(
    () =>
      selected.filter(
        (c) => !available.some((a) => a.toUpperCase() === c.toUpperCase())
      ),
    [selected, available]
  );

  const toggle = (col: string) => {
    if (selectedSet.has(col.toUpperCase())) {
      onChange(selected.filter((c) => c.toUpperCase() !== col.toUpperCase()));
    } else {
      onChange([...selected, col]);
    }
  };
  const selectAll = () => onChange([...available]);
  const selectVisible = () => {
    const merged = new Set(selected);
    filtered.forEach((c) => merged.add(c));
    onChange(Array.from(merged));
  };
  const clearAll = () => onChange([]);
  const invert = () => {
    const inverted = available.filter((c) => !selectedSet.has(c.toUpperCase()));
    onChange(inverted);
  };

  const summary =
    selected.length === 0
      ? available.length > 0
        ? 'Pick columns…'
        : 'Run Preview to load columns'
      : selected.length === available.length && available.length > 0
      ? `All ${available.length} columns`
      : selected.length <= 3
      ? selected.join(', ')
      : `${selected.slice(0, 3).join(', ')} +${selected.length - 3} more`;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="input text-left flex items-center justify-between gap-2 w-full"
        onClick={() => setOpen((o) => !o)}
      >
        <span
          className={`truncate ${
            selected.length === 0 ? 'text-slate-400' : 'text-slate-800'
          }`}
        >
          {summary}
        </span>
        <span className="text-slate-400 text-xs ml-2 flex-shrink-0">
          {selected.length > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold mr-1">
              {selected.length}
            </span>
          )}
          ▾
        </span>
      </button>

      {open &&
        pos &&
        createPortal(
          <div
            ref={popRef}
            style={{
              position: 'fixed',
              top: pos.top,
              left: pos.left,
              width: pos.width,
              maxHeight: pos.maxHeight,
              zIndex: 9999,
            }}
            className="rounded-lg border border-slate-200 bg-white shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="p-2 border-b border-slate-100 space-y-2 flex-shrink-0">
              <input
                autoFocus
                className="input !py-1 !text-xs"
                placeholder="Search columns…"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
              <div className="flex items-center gap-1 flex-wrap text-[11px]">
                <button
                  type="button"
                  className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700"
                  onClick={selectAll}
                  disabled={available.length === 0}
                >
                  All ({available.length})
                </button>
                {q.trim() && (
                  <button
                    type="button"
                    className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700"
                    onClick={selectVisible}
                    title="Select every column matching the search"
                  >
                    Select visible ({filtered.length})
                  </button>
                )}
                <button
                  type="button"
                  className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700"
                  onClick={invert}
                  disabled={available.length === 0}
                >
                  Invert
                </button>
                <button
                  type="button"
                  className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 ml-auto"
                  onClick={clearAll}
                  disabled={selected.length === 0}
                >
                  Clear
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto pretty-scroll">
              {filtered.length === 0 && extras.length === 0 && (
                <div className="text-xs text-slate-400 p-3 text-center">
                  {available.length === 0
                    ? 'Run Preview once to load columns.'
                    : 'No columns match your search.'}
                </div>
              )}
              {filtered.map((c) => {
                const checked = selectedSet.has(c.toUpperCase());
                return (
                  <label
                    key={c}
                    className={`flex items-center gap-2 px-3 py-1.5 text-xs cursor-pointer border-b border-slate-50 last:border-0 ${
                      checked ? 'bg-brand-primary/5' : 'hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="rounded border-slate-300"
                      checked={checked}
                      onChange={() => toggle(c)}
                    />
                    <span className="truncate">{c}</span>
                  </label>
                );
              })}
              {extras.length > 0 && (
                <div className="border-t border-amber-100">
                  {extras.map((c) => (
                    <label
                      key={`extra-${c}`}
                      className="flex items-center gap-2 px-3 py-1.5 text-xs cursor-pointer bg-amber-50"
                      title="Not present in current preview"
                    >
                      <input
                        type="checkbox"
                        className="rounded border-slate-300"
                        checked
                        onChange={() => toggle(c)}
                      />
                      <span className="truncate">
                        {c}
                        <span className="text-amber-600 ml-1">(not in preview)</span>
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between px-3 py-1.5 bg-slate-50 border-t border-slate-100 text-[11px] text-slate-500 flex-shrink-0">
              <span>
                {selected.length} of {available.length} selected
              </span>
              <button
                type="button"
                className="px-2 py-0.5 rounded bg-slate-800 text-white hover:bg-slate-700"
                onClick={() => setOpen(false)}
              >
                Done
              </button>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
