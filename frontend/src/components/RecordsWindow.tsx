import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowDown, ArrowUp, ArrowUpDown, CheckCircle2, Copy, Download, Loader2, Mail, Search } from 'lucide-react';
import toast from 'react-hot-toast';
import { resolveAlertEmail, type AlertEmailFields } from '../config/alertRecordEmail';
import api from '../lib/api';
import { displayValue, formatIst } from '../lib/istTime';
import { openOutlookDraft } from '../lib/outlookDraft';
import { useAuth } from '../context/AuthContext';
import { canChange } from '../lib/access';
import Modal from './Modal';
import type { Scenario } from '../lib/types';

function compareCells(a: unknown, b: unknown) {
  const left = Number(String(a ?? '').replace(/,/g, ''));
  const right = Number(String(b ?? '').replace(/,/g, ''));
  const leftText = String(a ?? '').trim();
  const rightText = String(b ?? '').trim();
  if (leftText && rightText && Number.isFinite(left) && Number.isFinite(right)) return left - right;
  return displayValue(a).localeCompare(displayValue(b), undefined, { numeric: true, sensitivity: 'base' });
}

function csvCell(value: string) {
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

function buildRecordsCsv(columns: string[], rows: Array<Record<string, unknown>>) {
  const lines = [columns.map(csvCell).join(',')];
  rows.forEach((row) => lines.push(columns.map((column) => csvCell(displayValue(row[column]))).join(',')));
  return `\uFEFF${lines.join('\r\n')}`;
}

function downloadCsv(name: string, columns: string[], rows: Array<Record<string, unknown>>) {
  const blob = new Blob([buildRecordsCsv(columns, rows)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

const ERROR_COLUMN = [/error/i, /remark/i, /reason/i, /message/i, /exception/i, /fail/i];

function errorDetails(columns: string[], rows: Array<Record<string, unknown>>) {
  const ranked = columns
    .map((column) => ({ column, rank: ERROR_COLUMN.findIndex((pattern) => pattern.test(column)) }))
    .filter((item) => item.rank >= 0)
    .sort((a, b) => a.rank - b.rank || columns.indexOf(a.column) - columns.indexOf(b.column));
  const column = ranked[0]?.column;
  if (!column) return 'No error text is present on these rows.';
  const values: string[] = [];
  rows.forEach((row) => {
    const text = displayValue(row[column]).replace(/\s+/g, ' ').trim();
    if (text && !values.includes(text)) values.push(text);
  });
  if (!values.length) return 'No error text is present on these rows.';
  const listed = values.slice(0, 6);
  const extra = values.length > listed.length ? ` (+${values.length - listed.length} more)` : '';
  const text = `${column}: ${listed.join('; ')}${extra}`;
  return text.length > 1200 ? `${text.slice(0, 1197)}...` : text;
}

export default function RecordsWindow({
  scenario,
  connectionId,
  slice,
  emailContext,
  onClose,
}: {
  scenario: Scenario;
  connectionId?: string | null;
  slice?: string;
  emailContext?: { category: string; alertType: string; severity: string };
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const admin = canChange(user, 'reco');
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [query, setQuery] = useState(slice || '');
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(null);
  const [facet, setFacet] = useState('');
  const [healJobs, setHealJobs] = useState<Array<{ id: string; name: string }>>([]);
  const [healJobId, setHealJobId] = useState('');
  const [healing, setHealing] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const listTop = useRef(0);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError('');
      let showedSaved = false;
      try {
        const saved = sessionStorage.getItem(`udp_rec_${scenario.id}`);
        if (saved) {
          const parsed = JSON.parse(saved) as { rows?: Array<Record<string, unknown>>; total?: number };
          if (!cancelled && Array.isArray(parsed.rows) && parsed.rows.length) {
            setRows(parsed.rows);
            setTotal(parsed.total ?? parsed.rows.length);
            showedSaved = true;
            setNote('Showing saved rows');
          }
        }
      } catch {
        /* a bad saved copy is ignored */
      }
      try {
        const url = `/scenarios/${scenario.id}/records${connectionId ? `?conn=${encodeURIComponent(connectionId)}` : ''}`;
        const response = await api.post(url, undefined, { timeout: 40000 });
        if (cancelled) return;
        const next = response.data.rows || [];
        setRows(next);
        setTotal(response.data.total ?? next.length);
        setNote('');
        try {
          sessionStorage.setItem(
            `udp_rec_${scenario.id}`,
            JSON.stringify({ rows: next.slice(0, 500), total: response.data.total ?? next.length })
          );
        } catch {
          /* the browser can refuse a large copy */
        }
      } catch (err: any) {
        if (cancelled) return;
        if (!showedSaved) {
          setRows([]);
          setTotal(0);
          setError(err?.response?.data?.error || err.message || 'Could not load records');
        } else {
          setNote('Showing saved rows. A fresh fetch did not finish.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [scenario.id, connectionId]);

  useEffect(() => {
    if (!admin) return;
    api
      .get<Array<{ id: string; name: string; enabled?: boolean }>>('/clearance-jobs', { params: { section: 'heal', view: 'summary' } })
      .then((response) => {
        const jobs = (response.data || []).filter((job) => job.enabled !== false);
        setHealJobs(jobs.map((job) => ({ id: job.id, name: job.name })));
        setHealJobId(jobs[0]?.id || '');
      })
      .catch(() => setHealJobs([]));
  }, [admin]);

  const columns = useMemo(() => (rows[0] ? Object.keys(rows[0]) : []), [rows]);
  const dateColumn = useMemo(
    () => columns.find((column) => /date|time|_at$|_dt$|created|updated|stamp/i.test(column) && rows.some((row) => Number.isFinite(Date.parse(displayValue(row[column]))))) || '',
    [columns, rows]
  );
  const facetColumn = useMemo(() => columns.find((column) => /remark|status|lob|state/i.test(column)) || '', [columns]);
  const facetValues = useMemo(() => {
    if (!facetColumn) return [];
    const values = new Set<string>();
    rows.forEach((row) => {
      const text = displayValue(row[facetColumn]).trim();
      if (text) values.add(text);
    });
    return Array.from(values).sort((a, b) => a.localeCompare(b)).slice(0, 40);
  }, [rows, facetColumn]);
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    let list = rows;
    if (facetColumn && facet.trim()) {
      const wanted = facet.trim().toLowerCase();
      list = list.filter((row) => displayValue(row[facetColumn]).toLowerCase().includes(wanted));
    }
    list = needle
      ? list.filter((row) => columns.some((column) => displayValue(row[column]).toLowerCase().includes(needle)))
      : list;
    if (!sort) return list;
    const dir = sort.dir === 'asc' ? 1 : -1;
    list = [...list].sort((a, b) => compareCells(a[sort.key], b[sort.key]) * dir);
    return list;
  }, [rows, columns, query, sort, facet, facetColumn]);

  useEffect(() => {
    const node = listRef.current;
    if (!node || listTop.current <= 0) return;
    node.scrollTop = listTop.current;
  }, [rows, shown]);

  const toggleSort = (column: string) => {
    setSort((current) => {
      if (!current || current.key !== column) return { key: column, dir: 'asc' };
      if (current.dir === 'asc') return { key: column, dir: 'desc' };
      return null;
    });
  };

  const openEmail = () => {
    if (!emailContext) return;
    if (!shown.length) {
      toast.error('No matching records to attach');
      return;
    }
    const count = shown.length.toLocaleString('en-IN');
    const filter = [facet.trim() && facetColumn ? `${facetColumn}: ${facet.trim()}` : '', query.trim() ? `Search: ${query.trim()}` : ''].filter(Boolean).join(' · ') || 'None';
    const scope = query.trim() || facet.trim()
      ? `${count} of ${rows.length.toLocaleString('en-IN')} rows match the current filter.`
      : total > rows.length
        ? `Showing ${rows.length.toLocaleString('en-IN')} of ${total.toLocaleString('en-IN')} rows. The CSV contains the loaded rows.`
        : `${count} row(s) are attached.`;
    const fields: AlertEmailFields = {
      category: emailContext.category || scenario.category || 'Alert States',
      check: scenario.name || 'Check',
      alertType: emailContext.alertType || slice || 'Records',
      severity: emailContext.severity || 'Not graded',
      count,
      errorDetails: errorDetails(columns, shown),
      timestamp: formatIst(new Date()),
      scope: note ? `${scope} ${note}` : scope,
      filter,
    };
    try {
      const message = resolveAlertEmail(fields.category, fields);
      const fileName = message.csvFileName.toLowerCase().endsWith('.csv') ? message.csvFileName : `${message.csvFileName}.csv`;
      openOutlookDraft({
        to: message.to,
        cc: message.cc,
        subject: message.subject,
        html: message.bodyHtml,
        attachment: message.attachCsv ? { fileName, content: buildRecordsCsv(columns, shown) } : undefined,
      });
      toast.success('Outlook draft is ready. Open it, review the message, then send.');
    } catch {
      toast.error('Could not open the Outlook draft');
    }
  };

  const copyShown = async () => {
    const text = [columns.join('\t'), ...shown.map((row) => columns.map((column) => displayValue(row[column])).join('\t'))].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Copied');
    } catch {
      toast.error('Could not copy');
    }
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

  return (
    <Modal
      open
      onClose={onClose}
      title={`${scenario.name}${slice ? ` · ${slice}` : ''} · records`}
      width="max-w-[78vw]"
      fill
      frame="h-[64vh] max-h-[64vh]"
      extra={
        <div className="flex flex-nowrap items-center justify-end gap-1.5">
          {facetValues.length > 1 ? (
            <select className="input h-9 px-2 text-[11px]" style={{ width: '8.5rem' }} title={facet ? facet : `All ${facetColumn}`} value={facet} onChange={(event) => setFacet(event.target.value)}>
              <option value="">All {facetColumn}</option>
              {facetValues.map((value) => (
                <option key={value} value={value}>{value}</option>
              ))}
            </select>
          ) : null}
          <div className="relative" style={{ width: '8.5rem' }}>
            <Search size={14} className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" />
            <input className="input h-9 pl-7 text-xs" value={query} placeholder="Search" onChange={(event) => setQuery(event.target.value)} />
          </div>
          {emailContext ? (
            <button type="button" className="btn-secondary h-9 px-2.5 text-xs" disabled={!rows.length || loading} onClick={openEmail}>
              <Mail size={14} /> Email
            </button>
          ) : null}
          <button type="button" className="btn-secondary h-9 px-2.5 text-xs" disabled={!shown.length || loading} onClick={copyShown}>
            <Copy size={14} /> Copy
          </button>
          <button
            type="button"
            className="btn-primary h-9 px-2.5 text-xs !bg-brand-primary"
            disabled={!rows.length || loading}
            onClick={() => downloadCsv(`${scenario.name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'records'}-records.csv`, columns, shown)}
          >
            <Download size={14} /> CSV
          </button>
          {admin ? (
            <>
              <button
                type="button"
                className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
                disabled={!healJobId || healing || (loading && !rows.length)}
                onClick={runHeal}
              >
                {healing ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />}
                Heal
              </button>
              {healJobs.length ? (
                <select
                  className="input h-9 px-2 text-[11px]"
                  style={{ width: '13rem' }}
                  title={healJobs.find((job) => job.id === healJobId)?.name || 'Heal job'}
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
                <button type="button" className="text-[11px] font-semibold text-emerald-700 underline" onClick={() => navigate('/settings/heal-sop')}>
                  Add a heal job
                </button>
              )}
            </>
          ) : null}
        </div>
      }
    >
      {loading && !rows.length ? (
        <div className="py-8 text-center text-sm text-slate-400">Loading records…</div>
      ) : error && !rows.length ? (
        <div className="text-sm text-red-600">{error}</div>
      ) : rows.length === 0 ? (
        <div className="py-6 text-center text-sm text-slate-400">No records</div>
      ) : (
        <div className="flex h-full min-h-0 flex-col gap-2">
          <div className="shrink-0 text-xs text-slate-500">
            {query.trim() || facet.trim()
              ? `${shown.length} of ${rows.length} shown`
              : total > rows.length
                ? `Showing ${rows.length} of ${total} rows`
                : `${rows.length} row(s)`}
            {note ? ` · ${note}` : ''}
            {loading ? ' · refreshing' : ''}
          </div>
          <div
            ref={listRef}
            className="min-h-0 flex-1 overflow-auto pretty-scroll rounded-lg border border-slate-100"
            style={{ overflowAnchor: 'none' }}
            onScroll={(event) => {
              listTop.current = event.currentTarget.scrollTop;
            }}
          >
            <table className="w-max min-w-full border-collapse text-[11px] leading-tight">
              <thead className="sticky top-0 z-10">
                <tr>
                  {columns.map((column) => {
                    const active = sort?.key === column;
                    return (
                      <th key={column} className="whitespace-nowrap border-b border-slate-200 bg-slate-50 px-2 py-1.5 text-left font-semibold uppercase tracking-wide text-slate-500">
                        <button type="button" className="inline-flex items-center gap-1 hover:text-slate-800" onClick={() => toggleSort(column)}>
                          {column}
                          {active ? (
                            sort.dir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />
                          ) : (
                            <ArrowUpDown size={11} className="text-slate-300" />
                          )}
                        </button>
                      </th>
                    );
                      })}
                      {dateColumn ? <th className="whitespace-nowrap border-b border-slate-200 bg-slate-50 px-2 py-1.5 text-left font-semibold uppercase tracking-wide text-slate-500">Age</th> : null}
                    </tr>
                  </thead>
              <tbody>
                {shown.length === 0 ? (
                  <tr>
                    <td colSpan={Math.max(columns.length + (dateColumn ? 1 : 0), 1)} className="px-2 py-6 text-center text-slate-400">
                      No rows match this search.
                    </td>
                  </tr>
                ) : (
                  shown.map((row, index) => (
                    <tr key={index}>
                      {columns.map((column) => {
                        const text = displayValue(row[column]);
                        return (
                          <td key={column} title={text} className="max-w-[16rem] truncate whitespace-nowrap border-t border-slate-100 px-2 py-1 text-slate-700">
                            {text}
                          </td>
                        );
                      })}
                      {dateColumn ? (
                        <td className="whitespace-nowrap border-t border-slate-100 px-2 py-1 text-slate-700">
                          {(() => {
                            const parsed = Date.parse(displayValue(row[dateColumn]));
                            if (!Number.isFinite(parsed)) return '';
                            const minutes = Math.max(0, Math.floor((Date.now() - parsed) / 60000));
                            if (minutes < 60) return `${minutes} min`;
                            const hours = Math.floor(minutes / 60);
                            if (hours < 48) return `${hours} hr`;
                            return `${Math.floor(hours / 24)} d`;
                          })()}
                        </td>
                      ) : null}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Modal>
  );
}
