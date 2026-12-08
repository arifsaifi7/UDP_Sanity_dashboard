import { lazy, memo, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { canChange } from '../lib/access';
import toast from 'react-hot-toast';
import { AlertTriangle, ArrowDown, ArrowUp, ArrowUpDown, CheckCircle2, Copy, Download, Loader2, RefreshCcw, Search, XCircle } from 'lucide-react';
import api from '../lib/api';
import { scheduleQuery } from '../lib/queryQueue';
import Modal from './Modal';
import { playScenarioAlert } from '../lib/alertSound';
import { useReportThreshold } from '../context/ThresholdAlertContext';

const WidgetChart = lazy(() => import('./WidgetChart'));
import {
  evaluateScenarioThresholdLevel,
  shouldPlayAlertForLevel,
} from '../lib/thresholdEvaluation';
import type { ClearanceJob, Scenario } from '../lib/types';
import { displayValue } from '../lib/istTime';

function csvCell(value: unknown) {
  const text = value == null || value === '' ? '' : displayValue(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

async function copyText(text: string) {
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

function cellSortValue(value: unknown) {
  if (value == null || value === '') return { kind: 'empty' as const, text: '' };
  if (typeof value === 'number' && Number.isFinite(value)) return { kind: 'num' as const, num: value, text: String(value) };
  const text = displayValue(value);
  const num = Number(text);
  if (text !== '' && Number.isFinite(num) && /^-?\d+(\.\d+)?$/.test(text.trim())) return { kind: 'num' as const, num, text };
  return { kind: 'text' as const, text };
}

function compareCells(a: unknown, b: unknown) {
  const left = cellSortValue(a);
  const right = cellSortValue(b);
  if (left.kind === 'empty' && right.kind === 'empty') return 0;
  if (left.kind === 'empty') return 1;
  if (right.kind === 'empty') return -1;
  if (left.kind === 'num' && right.kind === 'num') return left.num - right.num;
  return left.text.localeCompare(right.text, undefined, { numeric: true, sensitivity: 'base' });
}

function downloadRecordsCsv(name: string, rows: Array<Record<string, unknown>>) {
  const columns = rows.length ? Object.keys(rows[0]) : [];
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

interface Props {
  scenario: Scenario;
  connectionId?: string | null;
  showExecutiveDeck?: boolean;
  /** Stretch a free KPI so every card in its row shares one height. */
  stretch?: boolean;
  /** chart = trend only, table = rows only, both = table beside its graph. */
  presentation?: 'chart' | 'table' | 'both';
}

interface RunResp {
  ok: boolean;
  rows: Array<Record<string, any>>;
  graphRows?: Array<Record<string, any>>;
  graphError?: string;
  kpiLeft?: number | null;
  kpiRight?: number | null;
  kpiLeftError?: string;
  kpiRightError?: string;
  error?: string;
  fetchedAt?: string;
  connectionName?: string;
  pending?: boolean;
  stale?: boolean;
  cached?: boolean;
  refreshError?: string;
  queued?: boolean;
  queueAhead?: number;
}

async function downloadExecutiveDeck(setBusy: (busy: boolean) => void) {
  setBusy(true);
  try {
    const response = await api.get('/bill-feed/executive.pptx', { responseType: 'blob', timeout: 120000 });
    const blob = response.data as Blob;
    const type = blob.type || '';
    if (type.includes('json') || type.startsWith('text/')) {
      const payload = JSON.parse(await blob.text());
      throw new Error(payload.error || 'Could not prepare the PPT');
    }
    const header = String(response.headers['content-disposition'] || '');
    const match = /filename="([^"]+)"/.exec(header);
    const name = match?.[1] || 'FX_UDP_Profile_Feed_Executive.pptx';
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    URL.revokeObjectURL(url);
    toast.success('Executive PPT downloaded');
  } catch (err: any) {
    let message = err?.message || 'Could not prepare the PPT';
    const data = err?.response?.data;
    if (data instanceof Blob) {
      try {
        const payload = JSON.parse(await data.text());
        if (payload.error) message = payload.error;
      } catch {
        /* keep the original message */
      }
    }
    toast.error(message);
  } finally {
    setBusy(false);
  }
}

function storedSnap(id: string) {
  try {
    const raw = sessionStorage.getItem(`udp_snap_${id}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.rows)) return null;
    return parsed as {
      rows: Array<Record<string, any>>;
      graphRows?: Array<Record<string, any>>;
      kpiLeft?: number | null;
      kpiRight?: number | null;
      fetchedAt?: string;
      connectionName?: string;
    };
  } catch {
    return null;
  }
}

function rememberSnap(id: string, data: RunResp) {
  if (!data?.ok || !Array.isArray(data.rows)) return;
  try {
    sessionStorage.setItem(
      `udp_snap_${id}`,
      JSON.stringify({
        rows: data.rows.slice(0, 40),
        graphRows: (data.graphRows || []).slice(0, 40),
        kpiLeft: data.kpiLeft,
        kpiRight: data.kpiRight,
        fetchedAt: data.fetchedAt,
        connectionName: data.connectionName,
      })
    );
  } catch {
    /* the next visit loads from Oracle */
  }
}

function Widget({ scenario, connectionId, showExecutiveDeck, stretch, presentation }: Props) {
  const reportFromScenario = useReportThreshold();
  const rootRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [deckBusy, setDeckBusy] = useState(false);
  const [data, setData] = useState<RunResp | null>(() => {
    const snap = scenario.snapshot?.rows ? scenario.snapshot : storedSnap(scenario.id);
    if (!snap?.rows) return null;
    return {
      ok: true,
      rows: snap.rows,
      graphRows: snap.graphRows,
      kpiLeft: snap.kpiLeft,
      kpiRight: snap.kpiRight,
      fetchedAt: snap.fetchedAt,
      connectionName: snap.connectionName,
    };
  });
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [refreshNote, setRefreshNote] = useState<string | null>(null);
  const dataRef = useRef(data);
  dataRef.current = data;
  const busy = useRef(false);
  const [recordsOpen, setRecordsOpen] = useState(false);
  const [recordSlice, setRecordSlice] = useState('');
  const [recordsLoading, setRecordsLoading] = useState(false);
  const [recordsErr, setRecordsErr] = useState<string | null>(null);
  const [recordsNote, setRecordsNote] = useState('');
  const [recordRows, setRecordRows] = useState<Array<Record<string, any>>>([]);
  const [recordTotal, setRecordTotal] = useState(0);
  const [recordQuery, setRecordQuery] = useState('');
  const [recordSort, setRecordSort] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(null);
  const [recordPick, setRecordPick] = useState<string[]>([]);
  const [cellSel, setCellSel] = useState<{ ar: number; ac: number; fr: number; fc: number } | null>(null);
  const recordAnchor = useRef('');
  const recordDrag = useRef(false);
  const dragMode = useRef<'col' | 'cell' | ''>('');
  const recordPointer = useRef({ x: 0, y: 0 });
  const lastHit = useRef('');
  const scrollTick = useRef(0);
  const recordScroll = useRef<HTMLDivElement>(null);
  const [healJobs, setHealJobs] = useState<Array<{ id: string; name: string }>>([]);
  const [healJobId, setHealJobId] = useState('');
  const [healing, setHealing] = useState(false);
  const timer = useRef<any>(null);
  const navigate = useNavigate();
  const { user } = useAuth();
  const admin = canChange(user, 'reco');

  useEffect(() => {
    if (!recordsOpen) return;
    api
      .get<ClearanceJob[]>('/clearance-jobs', { params: { section: 'heal', view: 'summary' } })
      .then((response) => {
        const jobs = (response.data || []).filter((job) => job.enabled !== false);
        setHealJobs(jobs.map((job) => ({ id: job.id, name: job.name })));
        setHealJobId((current) => (current && jobs.some((job) => job.id === current) ? current : jobs[0]?.id || ''));
      })
      .catch(() => setHealJobs([]));
  }, [recordsOpen]);

  const recordColumns = useMemo(() => (recordRows[0] ? Object.keys(recordRows[0]) : []), [recordRows]);
  const recordColumnKey = recordColumns.join('\u0001');

  useEffect(() => {
    setRecordQuery(recordSlice);
    setRecordSort(null);
    setRecordPick([]);
    setCellSel(null);
    recordAnchor.current = '';
  }, [recordColumnKey, recordsOpen, recordSlice]);

  useEffect(() => {
    const stop = () => {
      recordDrag.current = false;
      dragMode.current = '';
      if (scrollTick.current) cancelAnimationFrame(scrollTick.current);
      scrollTick.current = 0;
    };
    window.addEventListener('mouseup', stop);
    return () => window.removeEventListener('mouseup', stop);
  }, []);

  const visibleRecords = useMemo(() => {
    const query = recordQuery.trim().toLowerCase();
    let list = recordRows;
    if (query) {
      list = recordRows.filter((row) =>
        recordColumns.some((column) => displayValue(row[column]).toLowerCase().includes(query))
      );
    }
    if (!recordSort) return list;
    const dir = recordSort.dir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => compareCells(a[recordSort.key], b[recordSort.key]) * dir);
  }, [recordRows, recordColumns, recordQuery, recordSort]);

  const columnRange = (from: string, to: string) => {
    const start = recordColumns.indexOf(from);
    const end = recordColumns.indexOf(to);
    if (start < 0 || end < 0) return;
    const [low, high] = start < end ? [start, end] : [end, start];
    setRecordPick(recordColumns.slice(low, high + 1));
  };

  const visibleCountRef = useRef(0);
  visibleCountRef.current = visibleRecords.length;
  const columnCountRef = useRef(0);
  columnCountRef.current = recordColumns.length;

  const cellFromPoint = (x: number, y: number) => {
    const scroller = recordScroll.current;
    if (!scroller) return null;
    const box = scroller.getBoundingClientRect();
    const cx = Math.min(Math.max(x, box.left + 2), box.right - 2);
    const cy = Math.min(Math.max(y, box.top + 2), box.bottom - 2);
    const hit = document.elementFromPoint(cx, cy);
    const cell = hit?.closest('[data-row][data-col]') as HTMLElement | null;
    if (!cell) return null;
    const row = Number(cell.getAttribute('data-row'));
    const column = cell.getAttribute('data-col') || '';
    const ci = recordColumns.indexOf(column);
    if (!column || ci < 0 || !Number.isFinite(row)) return null;
    return { row, column, ci };
  };

  const applyPointer = (x: number, y: number) => {
    const hit = cellFromPoint(x, y);
    if (!hit) return;
    const key = `${dragMode.current}:${hit.row}:${hit.ci}`;
    if (lastHit.current === key) return;
    lastHit.current = key;
    if (dragMode.current === 'col') {
      if (recordAnchor.current) columnRange(recordAnchor.current, hit.column);
      return;
    }
    if (dragMode.current === 'cell' && hit.row >= 0) {
      setCellSel((current) => (current ? { ...current, fr: hit.row, fc: hit.ci } : current));
    }
  };
  const applyPointerRef = useRef(applyPointer);
  applyPointerRef.current = applyPointer;

  const pumpScroll = () => {
    const scroller = recordScroll.current;
    if (!recordDrag.current || !scroller) return;
    const box = scroller.getBoundingClientRect();
    const { x, y } = recordPointer.current;
    if (x > box.right - 36) scroller.scrollLeft += 22;
    else if (x < box.left + 36) scroller.scrollLeft -= 22;
    if (y > box.bottom - 28) scroller.scrollTop += 18;
    else if (y < box.top + 42) scroller.scrollTop -= 18;
    applyPointerRef.current(x, y);
    scrollTick.current = requestAnimationFrame(pumpScroll);
  };

  const beginDrag = (mode: 'col' | 'cell', x: number, y: number) => {
    recordDrag.current = true;
    dragMode.current = mode;
    lastHit.current = '';
    recordPointer.current = { x, y };
    if (scrollTick.current) cancelAnimationFrame(scrollTick.current);
    scrollTick.current = requestAnimationFrame(pumpScroll);
  };

  const onColumnDown = (column: string, event: React.MouseEvent) => {
    event.preventDefault();
    setCellSel(null);
    if (event.shiftKey && recordAnchor.current) {
      columnRange(recordAnchor.current, column);
      return;
    }
    if (event.metaKey || event.ctrlKey) {
      setRecordPick((current) =>
        current.includes(column) ? current.filter((item) => item !== column) : [...current, column]
      );
      recordAnchor.current = column;
      return;
    }
    recordAnchor.current = column;
    setRecordPick([column]);
    beginDrag('col', event.clientX, event.clientY);
  };

  const onCellDown = (row: number, column: string, colIndex: number, event: React.MouseEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    setRecordPick([]);
    if (event.shiftKey && cellSel) {
      setCellSel({ ...cellSel, fr: row, fc: colIndex });
      return;
    }
    setCellSel({ ar: row, ac: colIndex, fr: row, fc: colIndex });
    beginDrag('cell', event.clientX, event.clientY);
  };

  const onRecordsMove = (event: React.MouseEvent) => {
    recordPointer.current = { x: event.clientX, y: event.clientY };
    if (!recordDrag.current) return;
    applyPointer(event.clientX, event.clientY);
  };

  const onRecordsWheel = (event: React.WheelEvent) => {
    if (event.buttons !== 1 && !recordDrag.current) return;
    if (!recordDrag.current) beginDrag(cellSel ? 'cell' : 'col', event.clientX, event.clientY);
    recordPointer.current = { x: event.clientX, y: event.clientY };
    const growRow = event.deltaY === 0 ? 0 : Math.sign(event.deltaY) * Math.max(1, Math.min(8, Math.round(Math.abs(event.deltaY) / 28)));
    const growCol = event.deltaX === 0 ? 0 : Math.sign(event.deltaX) * Math.max(1, Math.min(4, Math.round(Math.abs(event.deltaX) / 40)));
    if (dragMode.current === 'cell' && (growRow || growCol)) {
      const maxR = Math.max(0, visibleCountRef.current - 1);
      const maxC = Math.max(0, columnCountRef.current - 1);
      setCellSel((current) =>
        current
          ? {
              ...current,
              fr: Math.min(maxR, Math.max(0, current.fr + growRow)),
              fc: Math.min(maxC, Math.max(0, current.fc + growCol)),
            }
          : current
      );
      return;
    }
    requestAnimationFrame(() => applyPointerRef.current(event.clientX, event.clientY));
  };
  const toggleRecordSort = (column: string) => {
    setRecordSort((current) => {
      if (!current || current.key !== column) return { key: column, dir: 'asc' };
      return { key: column, dir: current.dir === 'asc' ? 'desc' : 'asc' };
    });
  };

  const copyRecords = () => {
    if (cellSel && visibleRecords.length) {
      const r0 = Math.min(cellSel.ar, cellSel.fr);
      const r1 = Math.max(cellSel.ar, cellSel.fr);
      const c0 = Math.min(cellSel.ac, cellSel.fc);
      const c1 = Math.max(cellSel.ac, cellSel.fc);
      const columns = recordColumns.slice(c0, c1 + 1);
      const rows = visibleRecords.slice(r0, r1 + 1);
      if (!columns.length || !rows.length) {
        toast.error('Nothing to copy');
        return;
      }
      const lines =
        columns.length === 1
          ? rows.map((row) => displayValue(row[columns[0]]))
          : rows.map((row) => columns.map((column) => displayValue(row[column])).join('\t'));
      const count = rows.length * columns.length;
      void copyText(lines.join('\n')).then(() => toast.success(`Copied ${count} cell${count === 1 ? '' : 's'}`));
      return;
    }
    const columns = recordColumns.filter((column) => recordPick.includes(column));
    if (!columns.length || !visibleRecords.length) {
      toast.error(columns.length ? 'Nothing to copy' : 'Select cells or a column heading');
      return;
    }
    const lines =
      columns.length === 1
        ? visibleRecords.map((row) => displayValue(row[columns[0]]))
        : [
            columns.join('\t'),
            ...visibleRecords.map((row) => columns.map((column) => displayValue(row[column])).join('\t')),
          ];
    void copyText(lines.join('\n')).then(() =>
      toast.success(columns.length === 1 ? `Copied ${visibleRecords.length} values` : `Copied ${visibleRecords.length} rows`)
    );
  };
  const copyRecordsRef = useRef(copyRecords);
  copyRecordsRef.current = copyRecords;
  const recordPickRef = useRef(recordPick);
  recordPickRef.current = recordPick;
  const cellSelRef = useRef(cellSel);
  cellSelRef.current = cellSel;

  useEffect(() => {
    if (!recordsOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'c' || event.altKey || !(event.ctrlKey || event.metaKey)) return;
      if (!recordPickRef.current.length && !cellSelRef.current) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
        const field = target as HTMLInputElement;
        if (typeof field.selectionStart === 'number' && field.selectionStart !== field.selectionEnd) return;
      }
      event.preventDefault();
      copyRecordsRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [recordsOpen]);
  const downloadCsv = () => {
    if (!recordRows.length) return;
    const slug = scenario.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'records';
    downloadRecordsCsv(`${slug}-records.csv`, recordRows);
  };

  const runHeal = async () => {
    if (!healJobId) {
      toast.error('Choose a heal job. Add one under Settings → Heal SOP.');
      return;
    }
    setHealing(true);
    try {
      await api.post(`/clearance-jobs/${healJobId}/run`, { inputs: {} });
      const job = healJobs.find((item) => item.id === healJobId);
      toast.success(`${job?.name || 'Heal'} started`);
    } catch (err: any) {
      toast.error(err?.response?.data?.error || err.message || 'Heal failed');
    } finally {
      setHealing(false);
    }
  };

  const openRecords = async (slice?: string) => {
    if (!scenario.detail_query?.trim()) return;
    const name = String(slice || '').trim();
    setRecordSlice(name);
    setRecordQuery(name);
    setRecordsOpen(true);
    setRecordsErr(null);
    setRecordsNote('');
    let showedSaved = false;
    try {
      const saved = sessionStorage.getItem(`udp_rec_${scenario.id}`);
      if (saved) {
        const parsed = JSON.parse(saved) as { rows?: Array<Record<string, any>>; total?: number };
        if (Array.isArray(parsed.rows) && parsed.rows.length) {
          setRecordRows(parsed.rows);
          setRecordTotal(parsed.total ?? parsed.rows.length);
          showedSaved = true;
          setRecordsNote('Showing saved rows');
        }
      }
    } catch {
      /* a bad saved copy is ignored */
    }
    setRecordsLoading(!showedSaved);
    try {
      const url = `/scenarios/${scenario.id}/records${connectionId ? `?conn=${connectionId}` : ''}`;
      const r = await api.post(url, undefined, { timeout: 40000 });
      const rows = r.data.rows || [];
      setRecordRows(rows);
      setRecordTotal(r.data.total ?? rows.length);
      setRecordsNote(r.data.cached ? '' : '');
      try {
        sessionStorage.setItem(
          `udp_rec_${scenario.id}`,
          JSON.stringify({ rows: rows.slice(0, 500), total: r.data.total ?? rows.length })
        );
      } catch {
        /* the browser can refuse a large copy */
      }
    } catch (e: any) {
      if (!showedSaved) {
        setRecordRows([]);
        setRecordTotal(0);
        setRecordsErr(e?.response?.data?.error || e.message || 'Could not load records');
      } else {
        setRecordsNote('Showing saved rows. A fresh fetch did not finish.');
      }
    } finally {
      setRecordsLoading(false);
    }
  };

  const load = async (background = false, cancelled?: () => boolean) => {
    if (busy.current) return;
    busy.current = true;
    if (!background) {
      setLoading(true);
      setErr(null);
    }
    const apply = (body: RunResp) => {
      setData(body);
      setErr(null);
      setRefreshNote(null);
      rememberSnap(scenario.id, body);
      if (body?.ok && body.rows) {
        reportFromScenario(scenario, body.rows);
        const level = evaluateScenarioThresholdLevel(scenario, body.rows);
        if (shouldPlayAlertForLevel(level, scenario)) {
          void playScenarioAlert(
            scenario.id,
            scenario.alert_sound_preset || 'alarm',
            scenario.alert_sound_volume ?? 0.5,
            Math.max(5, scenario.alert_sound_cooldown_seconds ?? 60)
          );
        }
      }
    };
    try {
      const params = new URLSearchParams();
      if (connectionId) params.set('conn', connectionId);
      if (!background) params.set('force', '1');
      const qs = params.toString();
      const url = `/scenarios/${scenario.id}/run${qs ? `?${qs}` : ''}`;
      const r = await scheduleQuery(() => api.post<RunResp>(url, undefined, { timeout: 15000 }));
      if (cancelled?.()) return;
      const body = r.data;
      if (body?.rows && body.rows.length) apply(body);
      if (body?.fetchedAt && !body.pending && !body.stale) return;
      const watch = new URLSearchParams();
      if (connectionId) watch.set('conn', connectionId);
      watch.set('watch', '1');
      for (let i = 0; i < 45 && !cancelled?.(); i += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 2000));
        if (cancelled?.()) return;
        const next = await api.post<RunResp>(`/scenarios/${scenario.id}/run?${watch.toString()}`, undefined, { timeout: 8000 });
        if (cancelled?.()) return;
        if (next.data?.rows && next.data.rows.length && next.data.ok !== false) {
          apply(next.data);
          if (!next.data.pending && !next.data.stale) return;
          continue;
        }
        if (next.data?.ok === false) {
          if (dataRef.current?.rows?.length) return;
          setErr(next.data.error || 'Query failed');
          return;
        }
      }
    } catch (e: any) {
      if (cancelled?.() || e?.code === 'ERR_CANCELED' || e?.name === 'CanceledError') return;
      const raw = e?.response?.data?.error || e?.message || 'Query failed';
      if (dataRef.current?.rows?.length) setRefreshNote(raw);
      else setErr(raw);
    } finally {
      busy.current = false;
      if (!cancelled?.()) setLoading(false);
    }
  };

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const obs = new IntersectionObserver(
      (entries) => setVisible(entries.some((entry) => entry.isIntersecting)),
      { rootMargin: '40px' }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    const run = (background: boolean) => {
      if (cancelled || document.hidden) return;
      void load(background, () => cancelled);
    };
    const secs = Math.max(15, Number(scenario.refresh_seconds) || 60);
    const snap = dataRef.current;
    const fetchedAt = snap?.fetchedAt;
    const age = fetchedAt ? Date.now() - new Date(fetchedAt).getTime() : Number.POSITIVE_INFINITY;
    if (!(Number.isFinite(age) && age < secs * 1000)) run(!!snap?.rows);
    timer.current = setInterval(() => run(true), secs * 1000);
    return () => {
      cancelled = true;
      clearInterval(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scenario.id, scenario.refresh_seconds, connectionId]);

  const rows = data?.rows || [];
  const columnKeys = rows[0] ? Object.keys(rows[0]) : [];
  const labelField = resolveColumn(columnKeys, scenario.label_field) || detectLabel(rows);
  const valueField = resolveColumn(columnKeys, scenario.value_field) || detectValue(rows);
  const singleValue = rows.length ? numericValue(rows[0], valueField) : NaN;
  const compact =
    (scenario.chart_type === 'kpi' || scenario.chart_type === 'gauge') &&
    scenario.graph_type !== 'line' &&
    scenario.graph_type !== 'bar' &&
    scenario.graph_type !== 'area' &&
    scenario.graph_type !== 'rank' &&
    scenario.graph_type !== 'share';
  const fitContent =
    scenario.graph_type === 'pie' ||
    scenario.graph_type === 'donut' ||
    scenario.chart_type === 'pie' ||
    scenario.chart_type === 'donut';

  const state = useMemo(() => {
    if (isNaN(singleValue) && scenario.chart_type !== 'table') return 'normal';
    const v = singleValue;
    const warn = scenario.threshold_warning;
    const crit = scenario.threshold_critical;
    const dir = scenario.threshold_direction || 'above';
    if (crit != null) {
      if (dir === 'above' && v >= crit) return 'critical';
      if (dir === 'below' && v <= crit) return 'critical';
    }
    if (warn != null) {
      if (dir === 'above' && v >= warn) return 'warning';
      if (dir === 'below' && v <= warn) return 'warning';
    }
    return 'ok';
  }, [singleValue, scenario]);

  return (
    <div ref={rootRef} className={`card flex flex-col ${stretch || !fitContent ? 'h-full' : 'h-auto'} ${compact ? 'px-2 py-1' : 'p-4'}`}>
      <div className={`flex items-start justify-between gap-1 ${compact ? 'mb-0.5' : 'mb-2'}`}>
        <div className="min-w-0">
          <div className="flex items-center gap-1">
            <span
              className={`inline-block rounded-full ${compact ? 'w-1.5 h-1.5' : 'w-2.5 h-2.5'}`}
              style={{ background: scenario.color || '#e60023' }}
            />
            <div className={`font-semibold text-slate-800 truncate ${compact ? 'text-[11px] leading-none' : ''}`}>{scenario.name}</div>
            <StateBadge state={state} />
          </div>
          {scenario.description && !compact && (
            <div className="text-xs text-slate-500 mt-0.5">{scenario.description}</div>
          )}
        </div>
        <div className="flex items-center gap-1">
          {showExecutiveDeck && (
            <button
              className="btn-primary !px-2.5 !py-1"
              disabled={deckBusy}
              title="Prepare the FX vs UDP executive PPT"
              onClick={() => downloadExecutiveDeck(setDeckBusy)}
            >
              {deckBusy ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              {deckBusy ? 'Preparing PPT…' : 'Executive PPT'}
            </button>
          )}
          {loading && <Loader2 size={14} className="animate-spin text-slate-400" />}
          <button className={`btn-ghost ${compact ? '!px-1 !py-0' : '!px-2 !py-1'}`} onClick={() => load(false)} title="Refresh">
            <RefreshCcw size={compact ? 12 : 14} />
          </button>
        </div>
      </div>

      {err ? (
        <div className="flex-1 flex items-center justify-center text-red-600 text-sm p-3 bg-red-50 rounded-lg">
          <XCircle size={16} className="mr-2" /> {err}
        </div>
      ) : rows.length === 0 && !loading ? (
        <div className="flex-1 flex items-center justify-center text-slate-400 text-sm">
          {refreshNote || (visible ? 'No data' : 'Loading…')}
        </div>
      ) : (
        <div className={compact || fitContent ? 'py-0' : 'flex-1 min-h-[160px]'}>
          {renderChart(
            scenario,
            rows,
            labelField,
            valueField,
            singleValue,
            scenario.detail_query?.trim() ? (slice?: string) => openRecords(slice) : undefined,
            data?.graphRows || [],
            data?.graphError,
            data?.kpiLeft,
            data?.kpiRight,
            data?.kpiLeftError,
            data?.kpiRightError,
            state,
            presentation
          )}
        </div>
      )}

      <div className={`${stretch ? 'mt-auto text-[11px]' : compact ? 'mt-1 text-[10px]' : 'mt-2 text-[11px]'} flex items-center justify-between gap-2 text-slate-400`}>
        <span className="flex min-w-0 items-center gap-2">
          {scenario.detail_query?.trim() ? (
            <button type="button" className="font-semibold text-slate-600 hover:text-slate-900" onClick={() => openRecords()}>
              Records
            </button>
          ) : null}
          <button type="button" className="hover:text-slate-700" onClick={() => navigate('/alert-history')}>
            History
          </button>
          {admin ? (
            <button type="button" className="text-emerald-700 hover:text-emerald-800" onClick={() => (scenario.detail_query?.trim() ? openRecords() : navigate('/settings/heal-sop'))}>
              Heal
            </button>
          ) : null}
          {scenario.alert_on_warning || scenario.alert_on_critical ? <span title="Alert is on">Alert</span> : null}
          {scenario.webhook_on_warning || scenario.webhook_on_critical ? <span title="Teams delivery is on">Teams</span> : null}
        </span>
        <span title={refreshNote || undefined}>
          {data?.connectionName || ''} · {data?.fetchedAt ? new Date(data.fetchedAt).toLocaleTimeString() : ''}
        </span>
      </div>
      <Modal
        open={recordsOpen}
        onClose={() => setRecordsOpen(false)}
        title={`${scenario.name}${recordSlice ? ` · ${recordSlice}` : ''} · records`}
        width="max-w-[78vw]"
        fill
        frame="h-[64vh] max-h-[64vh]"
        extra={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <div className="relative">
              <Search size={13} className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                className="input h-8 w-44 pl-7 text-xs"
                value={recordQuery}
                placeholder="Search"
                onChange={(event) => setRecordQuery(event.target.value)}
              />
            </div>
            <button
              type="button"
              className="btn-secondary"
              disabled={!visibleRecords.length || (!recordPick.length && !cellSel) || recordsLoading}
              title="Copy selection (Ctrl+C)"
              onClick={copyRecords}
            >
              <Copy size={14} /> Copy
            </button>
            <button
              type="button"
              className="btn-primary !bg-brand-primary"
              disabled={!recordRows.length || recordsLoading}
              onClick={downloadCsv}
            >
              <Download size={14} /> Download CSV
            </button>
            {admin ? <div className="flex flex-col gap-1 min-w-[11rem]">
              <button
                type="button"
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
                disabled={!healJobId || healing || (recordsLoading && !recordRows.length)}
                onClick={runHeal}
              >
                {healing ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                Heal
              </button>
              {healJobs.length ? (
                <select
                  className="input h-8 text-xs"
                  value={healJobId}
                  onChange={(event) => setHealJobId(event.target.value)}
                >
                  {healJobs.map((job) => (
                    <option key={job.id} value={job.id}>
                      {job.name}
                    </option>
                  ))}
                </select>
              ) : (
                <button type="button" className="text-[11px] text-emerald-700 underline text-left" onClick={() => navigate('/settings/heal-sop')}>
                  Add a heal job
                </button>
              )}
            </div> : null}
          </div>
        }
      >
        {recordsLoading && !recordRows.length ? (
          <div className="text-sm text-slate-400 py-8 text-center">Loading records…</div>
        ) : recordsErr && !recordRows.length ? (
          <div className="text-sm text-red-600">{recordsErr}</div>
        ) : recordRows.length === 0 ? (
          <div className="text-sm text-slate-400 py-6 text-center">No records</div>
        ) : (
          <div className="flex flex-col h-full min-h-0 gap-2">
            <div className="text-xs text-slate-500 shrink-0">
              {recordQuery.trim()
                ? `${visibleRecords.length} of ${recordRows.length} shown`
                : recordTotal > recordRows.length
                  ? `Showing ${recordRows.length} of ${recordTotal} rows`
                  : `${recordRows.length} row(s)`}
              {recordsNote ? ` · ${recordsNote}` : ''}
              {recordsLoading ? ' · refreshing' : ''}
              {cellSel
                ? ` · ${(Math.abs(cellSel.fr - cellSel.ar) + 1) * (Math.abs(cellSel.fc - cellSel.ac) + 1)} cell${
                    (Math.abs(cellSel.fr - cellSel.ar) + 1) * (Math.abs(cellSel.fc - cellSel.ac) + 1) === 1 ? '' : 's'
                  } selected`
                : recordPick.length
                  ? ` · ${recordPick.length} column${recordPick.length === 1 ? '' : 's'} selected`
                  : ' · click a cell, then drag or scroll'}
            </div>
            <div
              ref={recordScroll}
              onMouseMove={onRecordsMove}
              onWheel={onRecordsWheel}
              className="flex-1 min-h-0 overflow-auto pretty-scroll rounded-lg border border-slate-100"
            >
              <table className="w-max min-w-full border-collapse text-[11px] leading-tight select-none">
                <thead className="sticky top-0 z-10">
                  <tr>
                    {recordColumns.map((column, colIndex) => {
                      const inCells =
                        !!cellSel &&
                        colIndex >= Math.min(cellSel.ac, cellSel.fc) &&
                        colIndex <= Math.max(cellSel.ac, cellSel.fc);
                      const picked = recordPick.includes(column) || inCells;
                      const active = recordSort?.key === column;
                      return (
                        <th
                          key={column}
                          data-row={-1}
                          data-col={column}
                          onMouseDown={(event) => onColumnDown(column, event)}
                          className={`cursor-cell px-2 py-1.5 text-left font-semibold whitespace-nowrap border-b border-slate-200 ${
                            picked ? 'bg-sky-200 text-sky-950' : 'bg-slate-50 text-slate-500'
                          }`}
                        >
                          <span className="inline-flex items-center gap-1 uppercase tracking-wide">
                            {column}
                            <button
                              type="button"
                              className="rounded p-0.5 hover:bg-white/70"
                              title="Sort"
                              onMouseDown={(event) => event.stopPropagation()}
                              onClick={() => toggleRecordSort(column)}
                            >
                              {active ? (
                                recordSort.dir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />
                              ) : (
                                <ArrowUpDown size={11} className="text-slate-300" />
                              )}
                            </button>
                          </span>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {visibleRecords.length === 0 ? (
                    <tr>
                      <td colSpan={Math.max(recordColumns.length, 1)} className="px-2 py-6 text-center text-slate-400">
                        No rows match this search.
                      </td>
                    </tr>
                  ) : (
                    visibleRecords.map((row, index) => (
                      <tr key={index}>
                        {recordColumns.map((column, colIndex) => {
                          const text = row[column] == null ? '' : displayValue(row[column]);
                          const inCells =
                            !!cellSel &&
                            index >= Math.min(cellSel.ar, cellSel.fr) &&
                            index <= Math.max(cellSel.ar, cellSel.fr) &&
                            colIndex >= Math.min(cellSel.ac, cellSel.fc) &&
                            colIndex <= Math.max(cellSel.ac, cellSel.fc);
                          const picked = inCells || (!cellSel && recordPick.includes(column));
                          return (
                            <td
                              key={column}
                              data-row={index}
                              data-col={column}
                              title={text}
                              onMouseDown={(event) => onCellDown(index, column, colIndex, event)}
                              onMouseEnter={() => {
                                if (!recordDrag.current || dragMode.current !== 'cell') return;
                                setCellSel((current) => (current ? { ...current, fr: index, fc: colIndex } : current));
                              }}
                              className={`max-w-[11rem] cursor-cell truncate whitespace-nowrap border-t border-slate-100 px-2 py-1 ${
                                picked ? 'bg-sky-100 text-slate-900' : 'text-slate-700'
                              }`}
                            >
                              {text}
                            </td>
                          );
                        })}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

function StateBadge({ state }: { state: string }) {
  if (state === 'critical')
    return (
      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-red-700 bg-red-100 px-2 py-0.5 rounded-full">
        <XCircle size={10} /> CRITICAL
      </span>
    );
  if (state === 'warning')
    return (
      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-700 bg-amber-100 px-2 py-0.5 rounded-full">
        <AlertTriangle size={10} /> WARN
      </span>
    );
  if (state === 'ok')
    return (
      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded-full">
        <CheckCircle2 size={10} /> OK
      </span>
    );
  return null;
}

const chartTypeLabels: Record<string, string> = {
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

function resolveColumn(keys: string[], name: string | null | undefined) {
  const wanted = (name || '').trim();
  if (!wanted) return null;
  return keys.find((key) => key.toUpperCase() === wanted.toUpperCase()) || null;
}

function looksLikeDate(key: string, rows: any[]) {
  if (/\bdate\b|_date|date$|\bday\b/i.test(key)) return true;
  const sample = rows.map((row) => row[key]).find((value) => value != null && value !== '');
  if (sample instanceof Date) return true;
  if (typeof sample !== 'string') return false;
  const text = sample.trim();
  return /^\d{4}-\d{2}-\d{2}/.test(text) || /^\d{2}-[A-Za-z]{3}-\d{2,4}/.test(text);
}

function formatAxisLabel(value: unknown) {
  if (value instanceof Date) return value.toLocaleDateString(undefined, { day: '2-digit', month: 'short' });
  const text = String(value ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
    const parsed = new Date(text);
    if (!Number.isNaN(parsed.getTime())) return parsed.toLocaleDateString(undefined, { day: '2-digit', month: 'short' });
  }
  return text.length > 32 ? `${text.slice(0, 30)}…` : text;
}

function hourTrend(rows: any[], layout?: string | null) {
  if (!rows.length || layout === 'single') return false;
  const keys = Object.keys(rows[0]);
  return layout === 'rows' || keys.filter((key) => /^H\d{1,2}$/i.test(key)).length >= 8;
}

function coerceValue(rows: any[], valueField: string | null) {
  if (!valueField) return rows;
  return rows.map((row) => {
    const amount = Number(readField(row, valueField));
    if (!Number.isFinite(amount)) return row;
    return { ...row, [valueField]: amount };
  });
}

function prepareSeries(
  rows: any[],
  scenario: Scenario,
  labelField: string | null,
  valueField: string | null
) {
  const kind = scenario.chart_type;
  const clean = rowsForChart(rows, labelField);
  if (!clean.length || !valueField) {
    return { rows: clean, labelField, valueField, valueFields: undefined as string[] | undefined, note: '' };
  }
  if ((kind === 'bar' || kind === 'line' || kind === 'area') && hourTrend(clean, scenario.chart_layout)) {
    return {
      rows: clean,
      labelField,
      valueField,
      valueFields: undefined,
      note: 'One line for each name, across the hour columns.',
    };
  }
  const numeric = coerceValue(clean, valueField);
  if (kind === 'bar' || kind === 'pie' || kind === 'rank' || kind === 'share') {
    const grouped = labelField ? aggregateByLabel(numeric, labelField, [valueField]) : numeric;
    const note =
      grouped.length < numeric.length
        ? `${grouped.length} names · matching rows are added together`
        : `${grouped.length} ${grouped.length === 1 ? 'name' : 'names'}`;
    return { rows: grouped, labelField, valueField, valueFields: undefined, note };
  }
  const keys = Object.keys(numeric[0] || {});
  const dateKey = keys.find((key) => key !== labelField && key !== valueField && looksLikeDate(key, numeric)) || null;
  const names = Array.from(
    new Set(numeric.map((row) => String(readField(row, labelField) ?? '').trim()).filter(Boolean))
  );
  if (dateKey && labelField && names.length > 1 && names.length < numeric.length) {
    const ranked = names
      .map((name) => ({
        name,
        total: numeric.reduce((sum, row) => {
          if (String(readField(row, labelField) ?? '').trim() !== name) return sum;
          const amount = Number(readField(row, valueField));
          return sum + (Number.isFinite(amount) ? amount : 0);
        }, 0),
      }))
      .sort((a, b) => b.total - a.total);
    const series = ranked.slice(0, 8).map((item) => item.name);
    const byX = new Map<string, Record<string, any>>();
    const order: string[] = [];
    numeric.forEach((row) => {
      const x = formatAxisLabel(readField(row, dateKey));
      const name = String(readField(row, labelField) ?? '').trim();
      const amount = Number(readField(row, valueField));
      if (!x || !series.includes(name) || !Number.isFinite(amount)) return;
      if (!byX.has(x)) {
        order.push(x);
        byX.set(x, { [dateKey]: x });
      }
      const point = byX.get(x)!;
      point[name] = (Number(point[name]) || 0) + amount;
    });
    const extra = ranked.length - series.length;
    return {
      rows: order.map((x) => byX.get(x)!),
      labelField: dateKey,
      valueField: series[0],
      valueFields: series,
      note:
        extra > 0
          ? `Each line is ${labelField} across ${dateKey} · largest ${series.length}`
          : `Each line is ${labelField} across ${dateKey}`,
    };
  }
  return { rows: numeric, labelField, valueField, valueFields: undefined, note: '' };
}

function readField(row: Record<string, any> | undefined, name: string | null | undefined) {
  if (!row || !name) return undefined;
  if (row[name] !== undefined && row[name] !== null && row[name] !== '') return row[name];
  const up = name.toUpperCase();
  for (const k of Object.keys(row)) {
    if (k.toUpperCase() === up && row[k] !== undefined && row[k] !== null && row[k] !== '') return row[k];
  }
  return undefined;
}

function numericValue(row: Record<string, any>, preferred: string | null) {
  const direct = Number(readField(row, preferred));
  if (Number.isFinite(direct)) return direct;
  for (const k of Object.keys(row)) {
    const raw = row[k];
    if (typeof raw === 'boolean' || raw == null || raw === '') continue;
    const n = Number(raw);
    if (Number.isFinite(n) && (typeof raw === 'number' || String(raw).trim() !== '')) return n;
  }
  return NaN;
}

function detectLabel(rows: any[]) {
  if (!rows.length) return null;
  const keys = Object.keys(rows[0]);
  return keys.find((k) => typeof rows[0][k] === 'string') || keys[0];
}
function aggregateByLabel(rows: any[], labelField: string | null, fields: string[]) {
  if (!labelField || !fields.length) return rows;
  const totals = new Map<string, Record<string, number>>();
  rows.forEach((row) => {
    const name = String(readField(row, labelField) ?? '').trim();
    if (!name) return;
    const bucket = totals.get(name) || {};
    let used = false;
    fields.forEach((field) => {
      const amount = Number(readField(row, field));
      if (!Number.isFinite(amount)) return;
      bucket[field] = (bucket[field] || 0) + amount;
      used = true;
    });
    if (used && fields.some((field) => bucket[field])) totals.set(name, bucket);
  });
  const primary = fields[0];
  return Array.from(totals.entries())
    .map(([name, amounts]) => ({ [labelField]: name, ...amounts }))
    .sort((a, b) => Number(b[primary] || 0) - Number(a[primary] || 0));
}

function rowsForChart(rows: any[], labelField: string | null) {
  return rows.filter((row) => {
    const label = String(readField(row, labelField) ?? '').trim().toUpperCase();
    if (!label) return true;
    return label !== 'TOTAL' && !label.startsWith('GRAND') && !/\bTOTAL\b/.test(label);
  });
}

function isChartNumber(value: unknown) {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (!text || /[a-z]/i.test(text)) return false;
  return Number.isFinite(Number(text));
}

function chartFields(rows: any[], labelField: string | null, preferred?: string | null) {
  if (!rows.length) return [];
  const keys = Object.keys(rows[0]).filter((key) => {
    if (labelField && key.toUpperCase() === labelField.toUpperCase()) return false;
    return rows.some((row) => isChartNumber(row[key]));
  });
  const wanted = (preferred || '').trim();
  if (wanted) {
    const match = keys.find((key) => key.toUpperCase() === wanted.toUpperCase());
    return match ? [match] : keys.slice(0, 6);
  }
  return keys.slice(0, 24);
}

function distinctCount(rows: any[], key: string) {
  return new Set(rows.map((row) => String(row[key] ?? '').trim()).filter(Boolean)).size;
}

function pickSeriesColumn(rows: any[], explicit?: string | null) {
  if (!rows.length) return null;
  const texts = Object.keys(rows[0]).filter((key) => !rows.some((row) => isChartNumber(row[key])));
  const wanted = (explicit || '').trim();
  if (wanted) {
    const match = texts.find((key) => key.toUpperCase() === wanted.toUpperCase());
    if (match) return match;
  }
  const varying = texts
    .map((key) => ({ key, n: distinctCount(rows, key) }))
    .filter((item) => item.n > 1)
    .sort((a, b) => b.n - a.n);
  return varying[0]?.key || null;
}

function trendBySeries(rows: any[], seriesField: string, measures: string[]) {
  const names: string[] = [];
  const seen = new Set<string>();
  rows.forEach((row) => {
    const name = String(row[seriesField] ?? '').trim() || 'Value';
    if (seen.has(name)) return;
    seen.add(name);
    names.push(name);
  });
  const labelKey = names.some((name) => name.toUpperCase() === 'POINT') ? '__point' : 'point';
  const chartRows = measures.map((field) => {
    const point: Record<string, string | number> = { [labelKey]: field };
    rows.forEach((row) => {
      const name = String(row[seriesField] ?? '').trim() || 'Value';
      const amount = Number(row[field]);
      const next = Number.isFinite(amount) ? amount : 0;
      point[name] = Number(point[name] || 0) + next;
    });
    return point;
  });
  return { rows: chartRows, labelField: labelKey, valueFields: names };
}

function detectValue(rows: any[]) {
  if (!rows.length) return null;
  const keys = Object.keys(rows[0]);
  return keys.find((k) => typeof rows[0][k] === 'number') || keys[keys.length - 1];
}

function toneColor(state: string, fallback: string) {
  if (state === 'critical') return '#e11d48';
  if (state === 'warning') return '#d97706';
  if (state === 'ok') return '#059669';
  return fallback;
}

const SPLIT_COLORS = ['#e11d48', '#f97316', '#eab308', '#22c55e', '#0ea5e9', '#6366f1', '#94a3b8'];

function KpiNumber({
  scenario,
  singleValue,
  onDrill,
  left,
  right,
  leftError,
  rightError,
  tone,
}: {
  scenario: Scenario;
  singleValue: number;
  onDrill?: () => void;
  left?: number | null;
  right?: number | null;
  leftError?: string;
  rightError?: string;
  tone?: string;
}) {
  const color = toneColor(tone || '', scenario.color || '#e60023');
  const value = Number.isFinite(singleValue) ? singleValue : null;
  const compactKpi = !scenario.graph_type;
  const denseKpi = scenario.graph_type === 'pie' || scenario.graph_type === 'donut';
  const sides = !!(scenario.kpi_left_label || scenario.kpi_right_label);
  const figure = (
    <div className="flex flex-col items-center justify-center">
      <button
        type="button"
        onClick={() => onDrill?.()}
        disabled={!onDrill}
        title={onDrill ? 'Show records' : 'Add a records query on this scenario to open the rows'}
        className={`${compactKpi ? 'text-sm' : denseKpi ? 'text-2xl' : (scenario.width || 6) <= 4 ? 'text-3xl' : 'text-5xl'} font-extrabold leading-none ${
          onDrill ? 'cursor-pointer hover:underline decoration-2 underline-offset-4' : 'cursor-default'
        }`}
        style={{ color }}
      >
        {typeof value === 'number' ? value.toLocaleString() : '—'}
      </button>
      {scenario.unit && <div className="text-xs text-slate-500 mt-1">{scenario.unit}</div>}
    </div>
  );
  if (!sides) return figure;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 w-full">
      <SideStat label={scenario.kpi_left_label} value={left} error={leftError} />
      {figure}
      <SideStat label={scenario.kpi_right_label} value={right} error={rightError} align="end" />
    </div>
  );
}

function SideStat({
  label,
  value,
  error,
  align,
}: {
  label?: string | null;
  value?: number | null;
  error?: string;
  align?: 'end';
}) {
  if (!label) return <div />;
  const shown = value == null || Number.isNaN(Number(value)) ? '—' : Number(value).toLocaleString();
  return (
    <div className={`min-w-0 flex flex-col ${align === 'end' ? 'items-end text-right' : 'items-start'}`} title={error || undefined}>
      <div className="max-w-full truncate text-[10px] font-semibold uppercase tracking-wide text-slate-900">{label}</div>
      <div className="mt-0.5 text-sm font-bold leading-none tabular-nums text-slate-600">{shown}</div>
    </div>
  );
}

function GaugeNumber({ scenario, singleValue }: { scenario: Scenario; singleValue: number }) {
  const color = scenario.color || '#e60023';
  const v = Number(singleValue) || 0;
  const max = Math.max(scenario.threshold_critical || 100, v);
  const pct = Math.min(100, Math.max(0, (v / max) * 100));
  return (
    <div className="flex flex-col items-center justify-center gap-2">
      <div className="w-full max-w-[220px] h-3 bg-slate-100 rounded-full overflow-hidden">
        <div className="h-full rounded-full transition-all" style={{ width: `${pct}%`, background: color }} />
      </div>
      <div className="text-3xl font-bold" style={{ color }}>
        {v.toLocaleString()}
      </div>
    </div>
  );
}

function CompactSplit({
  scenario,
  rows,
  onDrill,
}: {
  scenario: Scenario;
  rows: any[];
  onDrill?: (slice?: string) => void;
}) {
  const keys = Object.keys(rows[0] || {});
  const labelKey = resolveColumn(keys, scenario.graph_label_field) || detectLabel(rows);
  const valueKey = resolveColumn(keys, scenario.graph_value_field) || detectValue(rows);
  const parts = rows
    .map((row) => ({
      label: String(readField(row, labelKey) ?? '').trim() || 'Value',
      value: Number(readField(row, valueKey)),
    }))
    .filter((part) => part.label && Number.isFinite(part.value) && !/^total$/i.test(part.label))
    .sort((a, b) => b.value - a.value);
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  if (!parts.length) return null;
  return (
    <div className="mt-2">
      <div className="flex h-2 w-full overflow-hidden rounded-full bg-slate-100">
        {parts.map((part, index) => (
          <button
            key={`${part.label}-${index}`}
            type="button"
            title={`${part.label}: ${part.value.toLocaleString()}`}
            className="h-full"
            style={{
              width: `${total > 0 ? (part.value / total) * 100 : 0}%`,
              background: SPLIT_COLORS[index % SPLIT_COLORS.length],
            }}
            onClick={() => onDrill?.(part.label)}
          />
        ))}
      </div>
      <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] leading-tight text-slate-500">
        {parts.slice(0, 3).map((part, index) => (
          <button key={part.label} type="button" className="inline-flex items-center gap-1 hover:text-slate-800" onClick={() => onDrill?.(part.label)}>
            <span className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: SPLIT_COLORS[index % SPLIT_COLORS.length] }} />
            <span className="max-w-[9rem] truncate">{part.label}</span>
            <span className="tabular-nums text-slate-700">{part.value.toLocaleString()}</span>
          </button>
        ))}
        {parts.length > 3 ? <span>+{parts.length - 3}</span> : null}
      </div>
    </div>
  );
}

function KpiGraph({
  scenario,
  rows,
  error,
  onDrill,
}: {
  scenario: Scenario;
  rows: any[];
  error?: string;
  onDrill?: (slice?: string) => void;
}) {
  const donut = scenario.graph_type === 'pie' || scenario.graph_type === 'donut';
  if (error && !rows.length) {
    return <div className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-600">{error}</div>;
  }
  const kind = scenario.graph_type || 'pie';
  if (!rows.length && kind !== 'pie' && kind !== 'donut') {
    return <div className="min-h-[80px] flex items-center justify-center text-xs text-slate-400">No rows returned for the graph.</div>;
  }
  const graphScenario = {
    ...scenario,
    chart_type: scenario.graph_type || 'pie',
    chart_layout: 'single' as const,
  };
  const keys = Object.keys(rows[0] || {});
  const label = resolveColumn(keys, scenario.graph_label_field) || detectLabel(rows);
  const value = resolveColumn(keys, scenario.graph_value_field) || detectValue(rows);
  const prepared = prepareSeries(rows, graphScenario, label, value);
  return (
    <div className={donut ? 'flex flex-col' : 'min-h-[180px] flex-1 flex flex-col'}>
      {prepared.note && <div className="mb-1 text-[10px] font-medium text-slate-400">{prepared.note}</div>}
      <div className={donut ? '' : 'flex-1 min-h-[160px]'}>
        <Suspense fallback={<div className="h-full flex items-center justify-center text-xs text-slate-400">Loading chart…</div>}>
          <WidgetChart
            scenario={graphScenario}
            rows={prepared.rows}
            labelField={prepared.labelField}
            valueField={prepared.valueField}
            valueFields={prepared.valueFields}
            onDrill={onDrill}
          />
        </Suspense>
      </div>
    </div>
  );
}

function renderChart(
  scenario: Scenario,
  rows: any[],
  labelField: string | null,
  valueField: string | null,
  singleValue: number,
  onDrill?: (slice?: string) => void,
  graphRows: any[] = [],
  graphError?: string,
  kpiLeft?: number | null,
  kpiRight?: number | null,
  kpiLeftError?: string,
  kpiRightError?: string,
  tone?: string,
  presentation?: 'chart' | 'table' | 'both'
) {
  const color = scenario.color || '#e60023';
  const chartType = scenario.chart_type;
  if (presentation === 'table') {
    return <StyledTable scenario={scenario} rows={rows} />;
  }

  if (presentation === 'both' && chartType !== 'table') {
    const tableRows = (chartType === 'kpi' || chartType === 'gauge') && graphRows.length ? graphRows : rows;
    const prepared = prepareSeries(rows, scenario, labelField, valueField);
    const chart =
      chartType === 'kpi' || chartType === 'gauge' ? (
        <KpiGraph scenario={scenario} rows={graphRows} error={graphError} onDrill={onDrill} />
      ) : (
        <Suspense fallback={<div className="h-full flex items-center justify-center text-xs text-slate-400">Loading chart…</div>}>
          <WidgetChart
            scenario={scenario}
            rows={prepared.rows}
            labelField={prepared.labelField}
            valueField={prepared.valueField}
            valueFields={prepared.valueFields}
            onDrill={scenario.chart_type === 'pie' || scenario.chart_type === 'donut' ? onDrill : undefined}
          />
        </Suspense>
      );
    return (
      <div className="h-full min-h-[280px] flex flex-col xl:flex-row gap-3 items-stretch">
        <div className="min-w-0 flex-1 min-h-[180px]">
          <StyledTable scenario={scenario} rows={tableRows} />
        </div>
        <div className="xl:w-[40%] min-h-[260px] flex flex-col rounded-xl border border-slate-200 bg-slate-50/60 p-3">
          <div className="flex-1 min-h-[220px]">{chart}</div>
        </div>
      </div>
    );
  }

  if (chartType === 'kpi' || chartType === 'gauge') {
    const number =
      chartType === 'kpi' ? (
        <KpiNumber
          scenario={scenario}
          singleValue={singleValue}
          onDrill={onDrill}
          left={kpiLeft}
          right={kpiRight}
          leftError={kpiLeftError}
          rightError={kpiRightError}
          tone={tone}
        />
      ) : (
        <GaugeNumber scenario={scenario} singleValue={singleValue} />
      );
    if (!scenario.graph_type) return number;
    const donut = scenario.graph_type === 'pie' || scenario.graph_type === 'donut';
    const sides = !!(scenario.kpi_left_label || scenario.kpi_right_label);
    if (donut) {
      return (
        <div>
          {sides ? (
            <div className="mb-1 grid grid-cols-2 gap-2">
              <SideStat label={scenario.kpi_left_label} value={kpiLeft} error={kpiLeftError} />
              <SideStat label={scenario.kpi_right_label} value={kpiRight} error={kpiRightError} align="end" />
            </div>
          ) : null}
          {number}
          {graphError && !graphRows.length ? (
            <div className="mt-1 rounded-lg bg-red-50 px-2 py-1 text-[10px] text-red-600">{graphError}</div>
          ) : (
            <CompactSplit scenario={scenario} rows={graphRows} onDrill={onDrill} />
          )}
        </div>
      );
    }
    return (
      <div className="h-full flex flex-col gap-2">
        <div className="shrink-0">{number}</div>
        <KpiGraph scenario={scenario} rows={graphRows} error={graphError} />
      </div>
    );
  }

  if (chartType === 'table' || presentation === 'both') {
    const table = <StyledTable scenario={scenario} rows={rows} />;
    const cfg = scenario.table_config || {};
    const showChart = presentation === 'chart' || presentation === 'both' || (!presentation && !!cfg.companionChart);
    const showTable = presentation !== 'chart';
    if (!showChart) return table;
    const kind = cfg.companionType || (presentation === 'chart' ? 'line' : 'bar');
    const namedLabel = (scenario.label_field || '').trim();
    const labelKeys = rows[0] ? Object.keys(rows[0]) : [];
    const label =
      labelKeys.find((key) => namedLabel && key.toUpperCase() === namedLabel.toUpperCase()) || detectLabel(rows);
    const plotted = rowsForChart(rows, label);
    const fields = chartFields(plotted, label, cfg.companionValue || scenario.value_field);
    const numericPlotted = plotted.map((row) => {
      const copy = { ...row };
      for (const key of fields) {
        const n = Number(copy[key]);
        if (Number.isFinite(n)) copy[key] = n;
      }
      return copy;
    });
    const seriesField = pickSeriesColumn(plotted, cfg.companionSeries);
    const labelVaries = !!(label && distinctCount(plotted, label) > 1);
    const trendShape =
      fields.length > 1 &&
      !!seriesField &&
      (kind === 'line' || kind === 'area' || (kind === 'bar' && (!labelVaries || !!cfg.companionSeries)));
    const trend = trendShape && seriesField ? trendBySeries(numericPlotted, seriesField, fields) : null;
    const chartKind = trend ? (kind === 'area' ? 'area' : 'line') : kind;
    const chartScenario = { ...scenario, chart_type: chartKind, chart_layout: 'single' as const };
    const grouped = !trend && (kind === 'pie' || kind === 'donut' || kind === 'rank' || kind === 'share' || kind === 'bar');
    const chartRows = trend ? trend.rows : grouped ? aggregateByLabel(numericPlotted, label, fields) : numericPlotted;
    const chartLabel = trend ? trend.labelField : label;
    const chartValueFields = trend ? trend.valueFields : kind === 'bar' && fields.length > 1 ? fields : undefined;
    const chartTitle = trend
      ? 'Trend'
      : kind === 'rank'
        ? 'Rank'
        : kind === 'line' || kind === 'area'
          ? 'Trend'
          : kind === 'bar'
            ? 'Compare'
            : 'Share';
    const chartPane = (
        <div className={`${showTable ? 'xl:w-[40%]' : 'w-full'} min-h-[260px] flex flex-col rounded-xl border border-slate-200 bg-slate-50/60 p-3`}>
          <div className="px-1 pb-1 flex items-baseline justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">{chartTitle}</span>
            <span className="text-[10px] text-slate-400 truncate">{trend ? seriesField : fields[0]}</span>
          </div>
          <div className="flex-1 min-h-[220px]">
            {fields.length === 0 || chartRows.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-slate-400 px-3 text-center">
                No numeric column to chart.
              </div>
            ) : (
              <Suspense fallback={<div className="h-full flex items-center justify-center text-xs text-slate-400">Loading chart…</div>}>
                <WidgetChart
                  scenario={chartScenario}
                  rows={chartRows}
                  labelField={chartLabel}
                  valueField={trend ? trend.valueFields[0] : fields[0]}
                  valueFields={chartValueFields}
                />
              </Suspense>
            )}
          </div>
        </div>
    );
    if (!showTable) return chartPane;
    return (
      <div className="h-full min-h-[280px] flex flex-col xl:flex-row gap-3 items-stretch">
        <div className="min-w-0 flex-1 min-h-[180px]">{table}</div>
        {chartPane}
      </div>
    );
  }

  const prepared = prepareSeries(rows, scenario, labelField, valueField);
  return (
    <div className="h-full flex flex-col">
      {prepared.note && <div className="mb-1 text-[10px] font-medium text-slate-400">{prepared.note}</div>}
      <div className="flex-1 min-h-[180px]">
        <Suspense fallback={<div className="h-full flex items-center justify-center text-xs text-slate-400">Loading chart…</div>}>
          <WidgetChart
            scenario={scenario}
            rows={prepared.rows}
            labelField={prepared.labelField}
            valueField={prepared.valueField}
            valueFields={prepared.valueFields}
            onDrill={scenario.chart_type === 'pie' || scenario.chart_type === 'donut' ? onDrill : undefined}
          />
        </Suspense>
      </div>
    </div>
  );
}

function StyledTable({
  scenario,
  rows,
}: {
  scenario: Scenario;
  rows: Array<Record<string, any>>;
}) {
  const cfg = scenario.table_config || {};
  const theme = cfg.theme || 'modern';
  const density = cfg.density || 'compact';
  const fitToWindow = cfg.fitToWindow !== false; // default true
  const headerBg = cfg.headerBg || '#111827';
  const headerColor = cfg.headerColor || '#f8fafc';
  const columnThresholds = cfg.columnThresholds || [];

  const keys = rows.length ? Object.keys(rows[0]) : [];

  // Case-insensitive lookup of a row value by column name
  const readCol = (row: Record<string, any>, col: string): any => {
    if (row[col] !== undefined) return row[col];
    const up = col.toUpperCase();
    for (const k of Object.keys(row)) {
      if (k.toUpperCase() === up) return row[k];
    }
    return undefined;
  };

  const rowFilterMatches = (
    rule: { filterColumn?: string; filterOperator?: string; filterValue?: string },
    row: Record<string, any>
  ): boolean => {
    if (!rule.filterColumn) return true; // no filter → always match
    const raw = readCol(row, rule.filterColumn);
    const cellStr = raw == null ? '' : String(raw).trim().toLowerCase();
    const wanted = (rule.filterValue || '').trim().toLowerCase();
    const op = rule.filterOperator || 'equals';
    const list = wanted
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    switch (op) {
      case 'equals':
        return cellStr === wanted;
      case 'notEquals':
        return cellStr !== wanted;
      case 'contains':
        return cellStr.includes(wanted);
      case 'startsWith':
        return cellStr.startsWith(wanted);
      case 'endsWith':
        return cellStr.endsWith(wanted);
      case 'in':
        return list.includes(cellStr);
      case 'notIn':
        return !list.includes(cellStr);
      default:
        return true;
    }
  };

  // Priority: critical > warning > good. Returns background + text color, or null.
  const cellDecoration = (
    col: string,
    val: any,
    row: Record<string, any>
  ): { bg: string; color: string } | null => {
    const target = col.toUpperCase();
    // First rule whose column list AND row filter match wins.
    const rule = columnThresholds.find((r) => {
      const cols =
        r.columns && r.columns.length > 0
          ? r.columns
          : r.column
          ? [r.column]
          : [];
      if (!cols.some((c) => (c || '').toUpperCase() === target)) return false;
      return rowFilterMatches(r, row);
    });
    if (!rule) return null;
    const n = Number(val);
    if (!isFinite(n)) return null;
    // Fallback op derived from legacy `direction` field
    const dirOp = (rule.direction || 'above') === 'above' ? '>=' : '<=';
    const match = (v: number, op: string, threshold: number): boolean => {
      switch (op) {
        case '>=':
          return v >= threshold;
        case '<=':
          return v <= threshold;
        case '>':
          return v > threshold;
        case '<':
          return v < threshold;
        default:
          return false;
      }
    };

    if (rule.critical != null) {
      if (match(n, rule.criticalOperator || dirOp, rule.critical)) {
        return {
          bg: rule.criticalColor || '#fee2e2',
          color: rule.criticalTextColor || '#b91c1c',
        };
      }
    }
    if (rule.warning != null) {
      if (match(n, rule.warningOperator || dirOp, rule.warning)) {
        return {
          bg: rule.warningColor || '#fef3c7',
          color: rule.warningTextColor || '#b45309',
        };
      }
    }
    if (rule.good != null) {
      // Good defaults to the OPPOSITE of the bad direction
      const defaultGoodOp = dirOp === '>=' ? '<=' : '>=';
      if (match(n, rule.goodOperator || defaultGoodOp, rule.good)) {
        return {
          bg: rule.goodColor || '#dcfce7',
          color: rule.goodTextColor || '#166534',
        };
      }
    }
    return null;
  };

  const cellStyle = (
    deco: { bg: string; color: string } | null
  ): React.CSSProperties => {
    if (!deco) return {};
    return { background: deco.bg, color: deco.color, fontWeight: 600 };
  };

  // Padding is expressed in em so it scales with font-size — that means when
  // we shrink font-size to fit the widget, padding shrinks proportionally.
  const padEm = density === 'compact' ? '0.35em 0.55em' : '0.6em 0.9em';
  const baseFont = density === 'compact' ? 12 : 13;
  const [fontSize, setFontSize] = useState<number>(baseFont);

  // ── Total row: sums numeric columns ──────────────────────────────────
  const showTotalRow = cfg.showTotalRow === true;
  const totalRowBg = cfg.totalRowBg || '#dcfce7';
  const totalRowTextColor = cfg.totalRowTextColor || '#166534';
  const totalRowBold = cfg.totalRowBold !== false; // default true
  const totalRowLabel = cfg.totalRowLabel || 'Total';
  const totalRowFormatted = cfg.totalRowFormatted !== false; // default true

  const totals = useMemo(() => {
    if (!showTotalRow || rows.length === 0) return null;
    const restrict = (cfg.totalColumns || []).map((c) =>
      (c || '').toUpperCase()
    );
    const exclude = new Set(
      (cfg.totalExcludeColumns || []).map((c) => (c || '').toUpperCase())
    );
    const sums: Record<string, number> = {};
    const eligible: Record<string, boolean> = {};
    for (const k of keys) {
      const up = k.toUpperCase();
      const inRestrict = restrict.length === 0 || restrict.includes(up);
      const excluded = exclude.has(up);
      if (!inRestrict || excluded) {
        eligible[k] = false;
        continue;
      }
      let allNumeric = true;
      let sum = 0;
      for (const r of rows) {
        const raw = r[k];
        if (raw === null || raw === undefined || raw === '') continue;
        const n = Number(raw);
        if (!isFinite(n)) {
          allNumeric = false;
          break;
        }
        sum += n;
      }
      eligible[k] = allNumeric;
      if (allNumeric) sums[k] = sum;
    }
    // Always return — even when sums is empty. The row still renders with
    // the label so the user gets visible feedback that the config isn't
    // matching anything (rather than the row silently disappearing).
    return { sums, eligible };
  }, [showTotalRow, rows, keys, cfg.totalColumns, cfg.totalExcludeColumns]);

  const fmt = (n: number): string =>
    totalRowFormatted ? n.toLocaleString() : String(n);

  const stripeColor = cfg.rowStripeColor || '#f8fafc';
  const bodyRowStyle = (i: number): React.CSSProperties => {
    const isEven = i % 2 === 1;
    if (theme === 'striped' || theme === 'striped-bordered') {
      return { background: isEven ? stripeColor : '#ffffff' };
    }
    return {};
  };

  // Theme defaults for border colour / visibility
  const themeBorderColor =
    theme === 'bordered' || theme === 'striped-bordered'
      ? '#e5e7eb'
      : theme === 'minimal'
      ? 'transparent'
      : '#f1f5f9';
  const themeRowLines = theme !== 'minimal';
  const themeColumnLines =
    theme === 'bordered' || theme === 'striped-bordered';
  const themeOuterBorder = theme !== 'minimal';

  // Effective (config overrides theme)
  const borderColor = cfg.borderColor || themeBorderColor;
  const borderWidth = cfg.borderWidth != null ? cfg.borderWidth : 1;
  const borderStyle = cfg.borderStyle || 'solid';
  const showRowLines =
    cfg.showRowLines != null ? cfg.showRowLines : themeRowLines;
  const showColumnLines =
    cfg.showColumnLines != null ? cfg.showColumnLines : themeColumnLines;
  const showOuterBorder =
    cfg.showOuterBorder != null ? cfg.showOuterBorder : themeOuterBorder;

  const cellBorderCss =
    borderWidth > 0 ? `${borderWidth}px ${borderStyle} ${borderColor}` : 'none';
  const outerBorderCss = showOuterBorder ? cellBorderCss : 'none';

  // ─── AUTO-FIT: measure the table's natural width vs the container and
  //     shrink font-size (padding is in em, so it scales too) until the
  //     entire table fits without any horizontal scroll or clipped columns.
  //     Cross-browser: no `zoom` or `transform` tricks.
  const outerRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);

  useLayoutEffect(() => {
    if (!fitToWindow) {
      setFontSize(baseFont);
      return;
    }
    const outer = outerRef.current;
    const table = tableRef.current;
    if (!outer || !table) return;

    const fit = () => {
      const cw = outer.clientWidth;
      if (cw <= 0) return;

      // Temporarily size to natural content width for measurement, so we can
      // tell whether the table wants MORE room than the container has.
      table.style.width = 'max-content';
      table.style.fontSize = `${baseFont}px`;
      const tw = table.scrollWidth;

      let fs = baseFont;
      if (tw > cw) {
        // Table is too wide — shrink font (padding is em-based so scales too)
        fs = Math.max(6, (baseFont * cw) / tw);
        table.style.fontSize = `${fs}px`;
        let iter = 0;
        while (table.scrollWidth > cw && fs > 6 && iter < 12) {
          fs -= 0.3;
          table.style.fontSize = `${fs}px`;
          iter++;
        }
      }

      // Always stretch table to fill container width so no dead space appears
      // on the right when the natural content is narrower than the widget.
      table.style.width = '100%';
      setFontSize(fs);
    };

    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(outer);
    return () => ro.disconnect();
  }, [rows.length, keys.length, density, theme, fitToWindow, baseFont]);

  const bodyWeight = cfg.bodyBold ? 600 : undefined;

  return (
    <div
      ref={outerRef}
      className={`pretty-scroll rounded-md ${fitToWindow ? 'h-full' : ''}`}
      style={{
        // When stretching, fill the widget. When not, shrink-wrap to the
        // table's natural size so no empty area is framed by the border.
        width: fitToWindow ? '100%' : 'max-content',
        maxWidth: '100%',
        overflowX: fitToWindow ? 'hidden' : 'auto',
        overflowY: 'auto',
        border: outerBorderCss,
      }}
    >
      <table
        ref={tableRef}
        className="text-slate-700"
        style={{
          width: fitToWindow ? '100%' : 'max-content',
          maxWidth: 'none',
          // Stretch to fill vertically only when the "fit to window" flag is
          // on. Otherwise let the table size to its natural row heights so
          // no blank area appears below the last row.
          height: fitToWindow ? '100%' : 'auto',
          tableLayout: 'auto',
          fontSize: `${fontSize}px`,
          borderCollapse: 'separate',
          borderSpacing: 0,
        }}
      >
        <thead>
          <tr>
            {keys.map((k, hi) => (
              <th
                key={k}
                className="text-left font-semibold uppercase tracking-wider"
                style={{
                  background: headerBg,
                  color: headerColor,
                  padding: padEm,
                  fontSize: '0.92em',
                  letterSpacing: '0.05em',
                  borderBottom: '1px solid rgba(255,255,255,0.15)',
                  borderRight:
                    showColumnLines && hi < keys.length - 1
                      ? '1px solid rgba(255,255,255,0.18)'
                      : 'none',
                  whiteSpace: 'nowrap',
                }}
              >
                {k}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, 200).map((r, i) => (
            <tr key={i} style={{ ...bodyRowStyle(i), height: '1px' }}>
              {keys.map((k, ci) => {
                const state = cellDecoration(k, r[k], r);
                return (
                  <td
                    key={k}
                    style={{
                      padding: padEm,
                      borderTop: showRowLines ? cellBorderCss : 'none',
                      borderRight:
                        showColumnLines && ci < keys.length - 1
                          ? cellBorderCss
                          : 'none',
                      whiteSpace: 'nowrap',
                      fontWeight: bodyWeight,
                      ...cellStyle(state),
                    }}
                  >
                    {r[k] === null || r[k] === undefined ? '' : displayValue(r[k])}
                  </td>
                );
              })}
            </tr>
          ))}
          {/* Total row — sums numeric columns */}
          {totals && (
            <tr
              style={{
                background: totalRowBg,
                color: totalRowTextColor,
              }}
            >
              {keys.map((k, ci) => {
                const val = totals.sums[k];
                const isSummed = totals.eligible[k];
                // First non-eligible column shows the "Total" label; others empty
                const firstNonEligibleIdx = keys.findIndex(
                  (kk) => !totals.eligible[kk]
                );
                const content = isSummed
                  ? fmt(val)
                  : ci === firstNonEligibleIdx
                  ? totalRowLabel
                  : '';
                return (
                  <td
                    key={`total-${k}`}
                    style={{
                      padding: padEm,
                      borderTop: showRowLines ? cellBorderCss : 'none',
                      borderRight:
                        showColumnLines && ci < keys.length - 1
                          ? cellBorderCss
                          : 'none',
                      whiteSpace: 'nowrap',
                      fontWeight: totalRowBold ? 700 : 500,
                      textAlign: isSummed ? 'right' : 'left',
                    }}
                  >
                    {content}
                  </td>
                );
              })}
            </tr>
          )}
          {/* Spacer row absorbs leftover vertical space so borders extend
              to the bottom — only useful when we're stretching to fill the
              widget. Skip it when the table should shrink-wrap to its data. */}
          {rows.length > 0 && fitToWindow && (
            <tr aria-hidden="true" style={{ height: '100%' }}>
              {keys.map((k, ci) => (
                <td
                  key={`spacer-${k}`}
                  style={{
                    padding: 0,
                    borderTop: showRowLines ? cellBorderCss : 'none',
                    borderRight:
                      showColumnLines && ci < keys.length - 1
                        ? cellBorderCss
                        : 'none',
                    background: 'transparent',
                  }}
                />
              ))}
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export default memo(Widget);
