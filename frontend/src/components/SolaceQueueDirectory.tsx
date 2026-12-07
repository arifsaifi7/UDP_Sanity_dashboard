import { useEffect, useMemo, useState } from 'react';
import { ExternalLink, RefreshCw, Search } from 'lucide-react';
import api from '../lib/api';

interface VpnCard {
  name: string;
  label: string;
  short: string;
  state: string;
  messages: number;
  spoolPct: number;
}

interface QueueRow {
  vpn: string;
  name: string;
  label?: string;
  group?: string;
  lob?: string;
  tone?: string;
  messages: number | null;
  consumers: number | null;
  consumerLimit?: number | null;
  spoolBytes?: number | null;
  quotaMb?: number | null;
  spoolPct: number | null;
  highWaterBytes?: number | null;
  inMsg?: number | null;
  inByte?: number | null;
  outMsg?: number | null;
  outByte?: number | null;
  in: number;
  out: number;
  health: string;
  note?: string;
}

interface Directory {
  managerUrl: string;
  fetchedAt?: string;
  stale?: boolean;
  vpns: VpnCard[];
  attention: number;
  queues: QueueRow[];
}

const BLOCKS: Record<string, { lob: string; rows: [string, string]; group: [string, string] }> = {
  common: {
    lob: 'bg-indigo-100 text-indigo-950',
    rows: ['bg-indigo-50', 'bg-sky-50'],
    group: ['bg-indigo-50 text-indigo-950', 'bg-sky-50 text-sky-950'],
  },
  mobility: {
    lob: 'bg-violet-100 text-violet-950',
    rows: ['bg-violet-50', 'bg-fuchsia-50'],
    group: ['bg-violet-50 text-violet-950', 'bg-fuchsia-50 text-fuchsia-950'],
  },
  telemedia: {
    lob: 'bg-orange-100 text-orange-950',
    rows: ['bg-orange-50', 'bg-amber-50'],
    group: ['bg-orange-50 text-orange-950', 'bg-amber-50 text-amber-950'],
  },
  udp: {
    lob: 'bg-teal-100 text-teal-950',
    rows: ['bg-teal-50', 'bg-emerald-50'],
    group: ['bg-teal-50 text-teal-950', 'bg-emerald-50 text-emerald-950'],
  },
  prepaid: {
    lob: 'bg-rose-100 text-rose-950',
    rows: ['bg-rose-50', 'bg-pink-50'],
    group: ['bg-rose-50 text-rose-950', 'bg-pink-50 text-pink-950'],
  },
  ecom: {
    lob: 'bg-lime-100 text-lime-950',
    rows: ['bg-lime-50', 'bg-green-50'],
    group: ['bg-lime-50 text-lime-950', 'bg-green-50 text-green-950'],
  },
  case: {
    lob: 'bg-cyan-100 text-cyan-950',
    rows: ['bg-cyan-50', 'bg-sky-50'],
    group: ['bg-cyan-50 text-cyan-950', 'bg-sky-50 text-sky-950'],
  },
  other: {
    lob: 'bg-slate-100 text-slate-900',
    rows: ['bg-slate-50', 'bg-white'],
    group: ['bg-slate-50 text-slate-900', 'bg-white text-slate-800'],
  },
};

function blockKey(lob: string) {
  const text = lob.toLowerCase();
  if (text.includes('common')) return 'common';
  if (text.includes('telemedia')) return 'telemedia';
  if (text.includes('mobility')) return 'mobility';
  if (text.includes('udp')) return 'udp';
  if (text.includes('prepaid')) return 'prepaid';
  if (text.includes('ecom')) return 'ecom';
  if (text.includes('case')) return 'case';
  return 'other';
}

function LobLabel({ value }: { value: string }) {
  const match = value.match(/^(.*?)\s*(\(.*\))$/);
  if (!match) return <>{value}</>;
  return (
    <>
      {match[1]}
      <br />
      <span className="text-[11px] font-medium opacity-90">{match[2]}</span>
    </>
  );
}

function pct(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return '—';
  if (value <= 0) return '0%';
  const digits = value >= 10 ? 0 : value >= 1 ? 1 : 2;
  return `${value.toFixed(digits)}%`;
}

function megabytes(bytes: number | null | undefined) {
  if (bytes == null) return '—';
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '0 MB';
  const mb = value / (1024 * 1024);
  if (mb >= 100) return `${Math.round(mb).toLocaleString()} MB`;
  if (mb >= 10) return `${mb.toFixed(1)} MB`;
  if (mb >= 0.01) return `${mb.toFixed(2)} MB`;
  return `${mb.toFixed(4)} MB`;
}

function countText(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return '—';
  return Number(value).toLocaleString(undefined, { maximumFractionDigits: 1 });
}

export default function SolaceQueueDirectory() {
  const [data, setData] = useState<Directory | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState('');
  const [applied, setApplied] = useState('');

  const load = async (fresh = false) => {
    if (fresh) setRefreshing(true);
    try {
      const response = await api.get<Directory>('/solace/queues', {
        params: fresh ? { fresh: 1 } : undefined,
        timeout: 60000,
      });
      setData(response.data);
      setError('');
      if (response.data.stale && !fresh) load(true);
    } catch (err: any) {
      setError(err.response?.data?.error || err.message || 'Could not read Solace');
    } finally {
      setLoading(false);
      if (fresh) setRefreshing(false);
    }
  };

  useEffect(() => {
    load();
    const timer = window.setInterval(load, 45_000);
    return () => window.clearInterval(timer);
  }, []);

  const rows = useMemo(() => {
    const all = data?.queues || [];
    const needle = applied.trim().toLowerCase();
    if (!needle) return all;
    return all.filter((row) =>
      [row.name, row.label, row.group, row.lob, row.vpn].some((value) => (value || '').toLowerCase().includes(needle))
    );
  }, [data, applied]);

  const lobSpan = useMemo(() => {
    const spans = rows.map(() => 0);
    let index = 0;
    while (index < rows.length) {
      const lob = rows[index].lob || '';
      let next = index + 1;
      while (next < rows.length && lob && (rows[next].lob || '') === lob) next += 1;
      spans[index] = Math.max(1, next - index);
      index = next;
    }
    return spans;
  }, [rows]);

  const vpns = data?.vpns || [];

  return (
    <div className="card p-0 overflow-hidden flex flex-col min-h-0 flex-1">
      <div className="px-4 py-2 bg-indigo-50 text-indigo-950 border-b border-indigo-100">
        <div className="text-sm font-semibold tracking-wide">Queue health</div>
        <div className="mt-1 flex flex-wrap gap-1.5">
          {vpns.length === 0 ? (
            <span className="text-[11px] text-indigo-800">Monitored queues</span>
          ) : (
            vpns.map((item) => (
              <span key={item.name} className="text-[11px] bg-white/80 border border-indigo-200 rounded px-2 py-0.5 text-indigo-900">
                {item.label} · {item.state} · spool {pct(item.spoolPct)}
              </span>
            ))
          )}
          {data?.attention ? (
            <span className="text-[11px] text-indigo-800">{data.attention} need attention</span>
          ) : null}
          {error ? <span className="text-[11px] text-rose-700">{error}</span> : null}
        </div>
      </div>
      <div className="px-3 py-2 flex items-center gap-1.5 border-b border-slate-100 bg-white">
        <input
          className="input !py-1 !text-xs !w-44"
          placeholder="Queue name"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') setApplied(query);
          }}
        />
        <button className="btn-primary !px-2 !py-1 text-xs shrink-0" onClick={() => setApplied(query)}>
          <Search size={12} /> Check
        </button>
        <a
          className="btn-secondary !px-2 !py-1 text-xs shrink-0"
          href={data?.managerUrl || 'http://10.5.151.135/#/login'}
          target="_blank"
          rel="noopener noreferrer"
        >
          <ExternalLink size={12} /> Open Solace
        </a>
        <button className="btn-secondary !px-2 !py-1 text-xs shrink-0 ml-auto" onClick={() => load(true)} disabled={refreshing}>
          <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} /> Refresh
        </button>
      </div>

      {loading && !data ? (
        <div className="px-3 py-4 text-xs text-slate-400">Reading Solace…</div>
      ) : error && !data ? (
        <div className="px-3 py-4 text-xs text-red-600">{error}</div>
      ) : (
        <div className="overflow-auto pretty-scroll">
          <table className="w-full text-sm border-collapse">
            <thead className="sticky top-0 z-10">
              <tr className="bg-indigo-100 text-indigo-950">
                {['Label/LOB', 'Group', 'Queue name', 'Message VPN', 'Messages', 'Consumers', 'Spool', 'Incoming', 'Outgoing', 'Health'].map(
                  (heading) => (
                    <th key={heading} className="px-3 py-2 text-left font-semibold whitespace-nowrap border border-indigo-200">
                      {heading}
                    </th>
                  )
                )}
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-3 py-4 text-slate-400">
                    No queues match that name.
                  </td>
                </tr>
              ) : (
                rows.map((row, index) => {
                  let start = index;
                  while (start > 0 && lobSpan[start] === 0) start -= 1;
                  const shade = Math.min(index - start, 1) as 0 | 1;
                  const block = BLOCKS[blockKey(row.lob || '')] || BLOCKS.other;
                  const span = lobSpan[index];
                  const spoolHot = row.spoolPct >= 80;
                  return (
                    <tr key={`${row.vpn}:${row.lob}:${row.name}`}>
                      {span > 0 ? (
                        <td
                          rowSpan={span}
                          className={`px-3 py-2 text-center font-semibold align-middle min-w-[8rem] leading-tight border border-white ${block.lob}`}
                        >
                          <LobLabel value={row.lob || '—'} />
                        </td>
                      ) : null}
                      <td className={`px-3 py-2 font-semibold border border-white ${block.group[shade]}`}>
                        {row.group || row.label || '—'}
                      </td>
                      <td className={`px-3 py-2 border border-white ${block.rows[shade]}`}>
                        <div className="font-mono text-[13px] font-medium text-slate-900">{row.name}</div>
                        {row.note ? <div className="font-sans text-[11px] font-medium text-rose-700">{row.note}</div> : null}
                      </td>
                      <td className={`px-3 py-2 font-mono text-[12px] border border-white ${block.rows[shade]}`}>
                        {row.vpn || '—'}
                      </td>
                      <td className={`px-3 py-2 text-right border border-white ${block.rows[shade]}`}>
                        <div className={`tabular-nums text-base font-bold leading-none ${row.messages ? 'text-slate-950' : 'text-slate-500'}`}>
                          {countText(row.messages)}
                        </div>
                        <div className="text-[10px] text-slate-600">queued</div>
                      </td>
                      <td className={`px-3 py-2 text-right border border-white ${block.rows[shade]}`}>
                        <div className="tabular-nums font-bold leading-none text-slate-950">{countText(row.consumers)}</div>
                        <div className="text-[10px] text-slate-600">
                          {row.consumerLimit ? `of ${row.consumerLimit.toLocaleString()}` : 'connected'}
                        </div>
                      </td>
                      <td
                        className={`px-3 py-2 text-right border border-white ${
                          spoolHot ? 'bg-rose-100 text-rose-800' : `${block.rows[shade]} text-slate-950`
                        }`}
                      >
                        <div className="tabular-nums font-bold leading-none">{pct(row.spoolPct)}</div>
                        <div className="text-[10px] leading-tight">
                          {megabytes(row.spoolBytes)}
                          {row.quotaMb ? ` / ${row.quotaMb.toLocaleString()} MB` : ''}
                        </div>
                        {row.highWaterBytes ? (
                          <div className="text-[10px] text-slate-600">peak {megabytes(row.highWaterBytes)}</div>
                        ) : null}
                      </td>
                      <td className={`px-3 py-2 text-right border border-white ${block.rows[shade]}`}>
                        <div className="tabular-nums font-bold leading-none text-slate-950">{countText(row.inMsg ?? row.in)} <span className="text-[10px] font-semibold text-slate-600">msg/s</span></div>
                        <div className="text-[10px] text-slate-600">{countText(row.inByte)} B/s</div>
                      </td>
                      <td className={`px-3 py-2 text-right border border-white ${block.rows[shade]}`}>
                        <div className="tabular-nums font-bold leading-none text-slate-950">{countText(row.outMsg ?? row.out)} <span className="text-[10px] font-semibold text-slate-600">msg/s</span></div>
                        <div className="text-[10px] text-slate-600">{countText(row.outByte)} B/s</div>
                      </td>
                      <td className={`px-3 py-2 border border-white ${block.rows[shade]}`}>
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold capitalize ${
                            row.health === 'healthy' ? 'bg-emerald-500 text-white' : 'bg-amber-500 text-white'
                          }`}
                        >
                          {row.health}
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
