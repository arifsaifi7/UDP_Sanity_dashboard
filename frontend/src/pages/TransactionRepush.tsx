import { Fragment, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { AlertTriangle, Copy, Download, History, Loader2, Repeat, Search, Square } from 'lucide-react';
import api from '../lib/api';
import { displayValue } from '../lib/istTime';
import { useConnections } from '../context/ConnectionContext';

interface Lob {
  id: string;
  name: string;
  value: string;
  flow_code?: string | null;
}
interface Action {
  id: string;
  name: string;
  value: string;
  url_segment?: string | null;
  requires_step?: boolean;
  procedure_id?: string | null;
  step_names?: Array<{ id: string; name: string; position?: number }>;
}
interface Flow {
  id: string;
  name: string;
  kind?: 'curl' | 'proc';
  enabled?: number | boolean | null;
  scenario_id?: string | null;
  body?: string | null;
  timeout_sec?: number | null;
}
interface ScenarioOpt {
  id: string;
  name: string;
  category?: string;
}
interface ResultRow {
  id: string;
  order_id: string;
  status: string;
  http_status?: number;
  detail?: string;
  elapsed_ms?: number;
  request?: {
    method?: string;
    url?: string;
    headers?: Record<string, string>;
    body?: string;
  } | null;
}
interface HistoryRun {
  id: string;
  started_at?: string;
  finished_at?: string | null;
  status: string;
  lob_name?: string;
  action_name?: string;
  flow_name?: string;
  mode?: string;
  total?: number;
  ok_count?: number;
  fail_count?: number;
  triggered_by?: string | null;
}
interface LiveRun {
  id: string;
  status: string;
  total: number;
  ok_count: number;
  fail_count: number;
  started_at: string;
  finished_at?: string | null;
  flow_name?: string;
  mode?: string;
  triggered_by?: string | null;
  results: ResultRow[];
}

type LoadTab = 'file' | 'oracle' | 'paste';

interface PreviewData {
  orderId: string;
  row?: Record<string, unknown>;
  request?: {
    method?: string;
    url?: string;
    headers?: Record<string, string>;
    body?: string;
  };
}

function csvCell(value: unknown) {
  const text = value == null ? '' : String(value);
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
    /* the portal is served over http, so fall through */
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

function downloadCsv(filename: string, header: string[], rows: unknown[][]) {
  const lines = [header.join(','), ...rows.map((row) => row.map(csvCell).join(','))];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

const ORDER_COPY_COLUMNS: Array<{ id: string; label: string; value: (row: ResultRow) => string }> = [
  { id: 'order_id', label: 'Order id', value: (row) => row.order_id || '' },
  { id: 'status', label: 'Status', value: (row) => (row.status === 'ok' ? 'SUCCESS' : 'FAILED') },
  { id: 'http', label: 'HTTP', value: (row) => (row.http_status == null ? '' : String(row.http_status)) },
  { id: 'duration', label: 'Duration', value: (row) => (row.elapsed_ms == null ? '' : `${row.elapsed_ms} ms`) },
  { id: 'error', label: 'Error', value: (row) => (row.status === 'ok' ? '' : row.detail || '') },
];

function resultLines(rows: ResultRow[]) {
  return rows.map((row) => [
    row.order_id,
    row.status,
    row.http_status ?? '',
    row.elapsed_ms ?? '',
    row.detail || '',
    row.request?.method || '',
    row.request?.url || '',
    row.request?.body || '',
  ]);
}

function unresolvedNames(preview: PreviewData | null) {
  const request = preview?.request;
  if (!request) return [];
  const chunks = [request.url, request.body, ...Object.values(request.headers || {})];
  const seen = new Set<string>();
  const names: string[] = [];
  const re = /\$\{\s*([A-Za-z0-9_]+)\s*\}|\{([A-Za-z0-9_]+)\}/g;
  for (const chunk of chunks) {
    const text = String(chunk ?? '');
    re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(text))) {
      const name = match[1] || match[2];
      if (seen.has(name)) continue;
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

function firstCell(line: string) {
  return line.split(/[,;\t]/)[0].trim().replace(/^"(.*)"$/, '$1').trim();
}

function idsFromText(text: string) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return [];
  let start = 0;
  const header = firstCell(lines[0]);
  if (!/^\d+$/.test(header) && /id|order|account/i.test(header)) start = 1;
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const line of lines.slice(start)) {
    const id = firstCell(line);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function flowKey(value?: string | null) {
  return String(value || '').replace(/\s+/g, '').toUpperCase();
}

const FLOW_ALIASES: Record<string, string[]> = {
  TELEMEDIA: ['TELE'],
};

function lobFlowCodes(lob: Lob) {
  const primary = [lob.flow_code, lob.value, lob.name]
    .map(flowKey)
    .filter((code, index, all) => code && all.indexOf(code) === index);
  const aliases: string[] = [];
  for (const code of primary) {
    for (const alias of FLOW_ALIASES[code] || []) {
      if (!primary.includes(alias) && !aliases.includes(alias)) aliases.push(alias);
    }
  }
  return { primary, aliases };
}

function pickFlow(named: Array<{ id: string; name: string }>, codes: string[], act: string) {
  for (const code of codes) {
    const exact = named.find((item) => item.name === `${code}_${act}`);
    if (exact) return exact.id;
  }
  for (const code of codes) {
    const universal = named.find((item) => item.name.startsWith(`${code}_`) && item.name.includes('UNIVERSAL'));
    if (universal) return universal.id;
  }
  for (const code of codes) {
    const prefixed = named.filter((item) => item.name.startsWith(`${code}_`));
    if (prefixed.length === 1) return prefixed[0].id;
  }
  return '';
}

function flowLabel(flow: Flow) {
  return flow.kind === 'proc' ? `${flow.name} (PROC)` : flow.name;
}

function matchFlow(flows: Flow[], lobs: Lob[], actions: Action[], lobId: string, actionId: string) {
  const lob = lobs.find((item) => item.id === lobId);
  const action = actions.find((item) => item.id === actionId);
  if (!action) return '';
  if (action.procedure_id) {
    const bound = flows.find((flow) => flow.kind === 'proc' && flow.id === action.procedure_id);
    if (bound) return bound.id;
  }
  const act = flowKey(action.value || action.name).replace(/_/g, '');
  if (act.includes('FXTOUDP')) {
    const named = flows.find((flow) => flow.kind === 'proc' && flowKey(flow.name).includes('FX_UDP_PROFILE_REPUSH'));
    if (named) return named.id;
  }
  if (!lob) return '';
  const { primary, aliases } = lobFlowCodes(lob);
  const actionKey = flowKey(action.value || action.name);
  const named = flows
    .filter((flow) => flow.kind !== 'proc')
    .map((flow) => ({ id: flow.id, name: flowKey(flow.name) }));
  return pickFlow(named, primary, actionKey) || pickFlow(named, aliases, actionKey);
}

export default function TransactionRepush() {
  const { repushConnection } = useConnections();
  const [lobs, setLobs] = useState<Lob[]>([]);
  const [actions, setActions] = useState<Action[]>([]);
  const [flows, setFlows] = useState<Flow[]>([]);
  const [scenarios, setScenarios] = useState<ScenarioOpt[]>([]);
  const [tab, setTab] = useState<LoadTab>('file');
  const [ids, setIds] = useState<string[]>([]);
  const [paste, setPaste] = useState('');
  const [oracleSql, setOracleSql] = useState('');
  const [fileName, setFileName] = useState('');
  const [lobId, setLobId] = useState('');
  const [actionId, setActionId] = useState('');
  const [flowId, setFlowId] = useState('');
  const [scenarioId, setScenarioId] = useState('');
  const [mode, setMode] = useState<'curl' | 'jmeter'>('curl');
  const [jnThreads, setJnThreads] = useState('10');
  const [jnRampUp, setJnRampUp] = useState('1');
  const [notes, setNotes] = useState('');
  const [stepName, setStepName] = useState('');
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState<LiveRun | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [liveQuery, setLiveQuery] = useState('');
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    api
      .get<{ lobs: Lob[]; actions: Action[]; flows: Flow[]; scenarios: ScenarioOpt[] }>('/repush/catalog')
      .then((r) => {
        setLobs(r.data.lobs);
        setActions(r.data.actions);
        setFlows(r.data.flows);
        setScenarios(r.data.scenarios);
      })
      .catch((e) => toast.error(e.response?.data?.error || e.message));
  }, []);

  const enabledFlows = flows.filter((flow) => flow.enabled == null || flow.enabled === 1 || flow.enabled === true);
  const selectedLob = lobs.find((lob) => lob.id === lobId);
  const selectedAction = actions.find((action) => action.id === actionId);
  const stepSuggestions = selectedAction?.step_names || [];
  const autoFlowId = matchFlow(enabledFlows, lobs, actions, lobId, actionId);
  const autoFlow = enabledFlows.find((flow) => flow.id === autoFlowId);
  const selectedFlow = enabledFlows.find((flow) => flow.id === flowId);
  const flowScenario = scenarios.find((scenario) => scenario.id === selectedFlow?.scenario_id);
  const running = live?.status === 'running' || live?.status === 'stopping';

  useEffect(() => {
    if (!live || !running) return;
    const timer = window.setInterval(async () => {
      try {
        const { data } = await api.get<LiveRun>(`/repush/runs/${live.id}`);
        setLive(data);
      } catch {
        /* keep the last snapshot */
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [live?.id, running]);

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  const elapsed = useMemo(() => {
    if (!live?.started_at) return '0s';
    const start = new Date(live.started_at).getTime();
    if (!Number.isFinite(start)) return '0s';
    const end = live.finished_at ? new Date(live.finished_at).getTime() : now;
    const seconds = Math.max(0, Math.round(((Number.isFinite(end) ? end : now) - start) / 1000));
    if (seconds < 60) return `${seconds}s`;
    return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  }, [live, now]);

  const onLob = (id: string) => {
    setLobId(id);
    setFlowId(matchFlow(enabledFlows, lobs, actions, id, actionId));
  };
  const onAction = (id: string) => {
    setActionId(id);
    setFlowId(matchFlow(enabledFlows, lobs, actions, lobId, id));
  };

  const loadFile = async (file: File) => {
    setFileName(file.name);
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.xlsx')) {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = '';
      bytes.forEach((b) => {
        binary += String.fromCharCode(b);
      });
      const { data } = await api.post<{ ids: string[] }>('/repush/parse-file', {
        filename: file.name,
        contentBase64: btoa(binary),
      });
      setIds(data.ids);
      toast.success(`${data.ids.length} ids loaded`);
      return;
    }
    const text = await file.text();
    const next = idsFromText(text);
    setIds(next);
    toast.success(`${next.length} ids loaded`);
  };

  const threadCount = Math.max(1, Math.min(50, parseInt(jnThreads, 10) || 10));
  const rampSeconds = Math.max(0, Number(jnRampUp) || 0);
  const loopCount = ids.length ? Math.ceil(ids.length / threadCount) : 0;

  const payload = () => ({
    ids,
    lobId,
    actionId,
    flowId,
    scenarioId,
    mode: selectedFlow?.kind === 'proc' ? 'proc' : mode,
    notes,
    stepName,
    connectionId: repushConnection?.id || '',
    threads: threadCount,
    rampUp: rampSeconds,
  });

  const previewFirst = async () => {
    setBusy(true);
    try {
      const { data } = await api.post<PreviewData>('/repush/preview', payload());
      setPreview(data);
    } catch (e: any) {
      toast.error(e.response?.data?.error || e.message);
    } finally {
      setBusy(false);
    }
  };

  const run = async () => {
    setBusy(true);
    try {
      const { data } = await api.post<{ id: string }>('/repush/runs', payload());
      const snap = await api.get<LiveRun>(`/repush/runs/${data.id}`);
      setLive(snap.data);
      toast.success('Repush started');
    } catch (e: any) {
      toast.error(e.response?.data?.error || e.message);
    } finally {
      setBusy(false);
    }
  };

  const done = (live?.ok_count || 0) + (live?.fail_count || 0);

  return (
    <div className="max-w-[1600px] mx-auto">
      <div className="mb-4">
        <div className="flex items-center gap-2 text-sm text-slate-500">
          <Repeat size={14} /> Operations
        </div>
        <h1 className="text-2xl font-bold text-slate-800">Transaction repush</h1>
      </div>

      <div className="card p-4 mb-4">
        <div className="flex items-center justify-between gap-3 mb-3">
          <div className="font-semibold text-slate-800">Load Orders</div>
          <div className="text-xs text-slate-400">
            {ids.length ? `${ids.length} ids ready` : 'Upload a CSV/Excel, fetch from Oracle, or paste IDs.'}
          </div>
        </div>
        <div className="flex gap-2 mb-3">
          {([
            ['file', 'CSV / Excel Upload'],
            ['oracle', 'Fetch from Oracle'],
            ['paste', 'Paste IDs'],
          ] as Array<[LoadTab, string]>).map(([key, label]) => (
            <button key={key} className={tab === key ? 'btn-primary' : 'btn-secondary'} onClick={() => setTab(key)}>
              {label}
            </button>
          ))}
        </div>
        {tab === 'file' && (
          <div className="flex items-center gap-2">
            <input
              type="file"
              accept=".csv,.txt,.tsv,.xlsx"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) loadFile(file).catch((err) => toast.error(err.response?.data?.error || err.message));
              }}
            />
            <span className="text-xs text-slate-500">{fileName || 'No file chosen'}</span>
            <span className="text-xs text-slate-400">First column is the order id. A header row is detected automatically.</span>
          </div>
        )}
        {tab === 'oracle' && (
          <div className="space-y-2">
            <textarea
              className="input font-mono text-xs min-h-[90px]"
              placeholder="SELECT order_id FROM ... WHERE ..."
              value={oracleSql}
              onChange={(e) => setOracleSql(e.target.value)}
            />
            <button
              className="btn-secondary"
              onClick={async () => {
                try {
                  const { data } = await api.post<{ ids: string[] }>('/repush/fetch-ids', {
                    sql: oracleSql,
                    connectionId: repushConnection?.id || '',
                  });
                  setIds(data.ids);
                  toast.success(`${data.ids.length} ids fetched`);
                } catch (e: any) {
                  toast.error(e.response?.data?.error || e.message);
                }
              }}
            >
              Fetch IDs
            </button>
          </div>
        )}
        {tab === 'paste' && (
          <div className="space-y-2">
            <textarea
              className="input font-mono text-xs min-h-[90px]"
              placeholder="One order id per line"
              value={paste}
              onChange={(e) => setPaste(e.target.value)}
            />
            <button className="btn-secondary" onClick={() => { const next = idsFromText(paste); setIds(next); toast.success(`${next.length} ids loaded`); }}>
              Load Pasted IDs
            </button>
          </div>
        )}
      </div>

      {ids.length > 0 && (
        <div className="card p-4 mb-4">
          <div className="font-semibold text-slate-800 mb-3">Loaded Orders ({ids.length})</div>
          <div className="flex flex-wrap gap-2 max-h-28 overflow-auto pretty-scroll">
            {ids.slice(0, 200).map((id) => (
              <span key={id} className="px-3 py-1 rounded-full border border-slate-200 bg-slate-50 text-xs font-mono text-slate-700">
                {id}
              </span>
            ))}
            {ids.length > 200 && (
              <span className="px-3 py-1 text-xs text-slate-500">+ {ids.length - 200} more</span>
            )}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <div className="card p-4">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div className="font-semibold text-slate-800">Trigger Repush</div>
            <div className="text-[11px] text-slate-400">Pick the flow + mode, then push.</div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">LOB</label>
              <select className="input" value={lobId} onChange={(e) => onLob(e.target.value)}>
                <option value="">— select LOB —</option>
                {lobs.map((lob) => <option key={lob.id} value={lob.id}>{lob.name}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Action</label>
              <select className="input" value={actionId} onChange={(e) => onAction(e.target.value)}>
                <option value="">— select action —</option>
                {actions.map((action) => <option key={action.id} value={action.id}>{action.name}</option>)}
              </select>
            </div>
            {selectedLob && selectedAction && (
              <p className="col-span-2 text-[11px] text-slate-500">
                Auto-selected flow:{' '}
                {autoFlow ? (
                  <span className="font-mono text-slate-700">{flowLabel(autoFlow)}</span>
                ) : (
                  <span className="text-amber-700">none — no curl or procedure matches this LOB and action</span>
                )}
                {autoFlow?.kind === 'proc' ? (
                  <>
                    . Each id runs <span className="font-mono">BEGIN &lt;proc&gt;(:order_id); END;</span> on the Transaction repush database.
                  </>
                ) : (
                  <>
                    {' · '}
                    <span className="font-mono">{'{LOB}'}</span>
                    {' = '}
                    <span className="font-mono text-slate-700">{selectedLob.value}</span>
                    {' · '}
                    <span className="font-mono">{'{ACTION}'}</span>
                    {' = '}
                    <span className="font-mono text-slate-700">{selectedAction.value}</span>
                    {' · '}
                    <span className="font-mono">{'{ACTION_URL_LOWER}'}</span>
                    {' = '}
                    <span className="font-mono text-slate-700">{String(selectedAction.url_segment || selectedAction.value || '').toLowerCase()}</span>
                    {' '}will be substituted into the curl.
                  </>
                )}
              </p>
            )}
            <div>
              <label className="label">Flow / Thread Group</label>
              <select className="input" value={flowId} onChange={(e) => setFlowId(e.target.value)}>
                <option value="">— select flow —</option>
                {enabledFlows.map((flow) => <option key={flow.id} value={flow.id}>{flowLabel(flow)}</option>)}
              </select>
              {selectedFlow?.kind === 'proc' ? (
                <p className="text-[11px] text-slate-500 mt-1">
                  Each id runs <span className="font-mono">BEGIN &lt;proc&gt;(:order_id); END;</span> on the Transaction repush database. A scenario is optional.
                </p>
              ) : selectedFlow ? (
                <p className="text-[11px] text-slate-500 mt-1">
                  Default scenario for this flow:{' '}
                  <span className="font-mono text-slate-700">{flowScenario?.name || 'none'}</span>.
                  Pick one in Query Repush scenario to override.
                </p>
              ) : null}
            </div>
            <div className={selectedFlow?.kind === 'proc' ? 'col-span-2' : ''}>
              <label className="label">Mode</label>
              {selectedFlow?.kind === 'proc' ? (
                <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  This flow is a database procedure. Each id is executed on the Transaction repush database. Direct curl and JMeter do not apply.
                </p>
              ) : (
              <div className="flex flex-col gap-1 text-sm pt-1">
                <label className="flex items-center gap-2">
                  <input type="radio" checked={mode === 'curl'} onChange={() => setMode('curl')} /> Direct curl (HTTP)
                </label>
                <label className="flex items-center gap-2">
                  <input type="radio" checked={mode === 'jmeter'} onChange={() => setMode('jmeter')} /> Run via JMeter
                </label>
              </div>
              )}
            </div>
            {mode === 'jmeter' && selectedFlow?.kind !== 'proc' && (
              <div className="col-span-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] font-semibold tracking-wide text-slate-500 mb-2">
                  JMETER THREAD PLAN (AUTO-CALCULATED)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="label">Number of Threads</label>
                    <input
                      className="input"
                      type="number"
                      min={1}
                      max={50}
                      value={jnThreads}
                      onChange={(e) => setJnThreads(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="label">Ramp-up (seconds)</label>
                    <input
                      className="input"
                      type="number"
                      min={0}
                      step="1"
                      value={jnRampUp}
                      onChange={(e) => setJnRampUp(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="label">Loop Count (= orders / threads)</label>
                    <input className="input bg-white" readOnly value={ids.length ? String(loopCount) : 'auto'} />
                  </div>
                </div>
                <p className="text-[11px] text-slate-500 mt-2">
                  {ids.length
                    ? `${ids.length} orders across ${threadCount} threads. Each thread runs about ${loopCount} order${loopCount === 1 ? '' : 's'}, starting over ${rampSeconds}s.`
                    : 'Load some order ids first to see the auto-calculated loop count.'}
                </p>
                <p className="text-[11px] text-slate-400 mt-1">
                  Your .jmx Thread Group must reference {'${__P(jnThreads,10)}'}, {'${__P(jnRampUp,1)}'}, {'${__P(jnLoops,1)}'}.
                </p>
              </div>
            )}
            {selectedAction?.requires_step && (
              <div className="col-span-2">
                <label className="label">Step name</label>
                <input
                  className="input"
                  list="repush-step-names"
                  value={stepName}
                  placeholder="Pick a suggestion or type any step name"
                  onChange={(e) => setStepName(e.target.value)}
                />
                <datalist id="repush-step-names">
                  {stepSuggestions.map((step) => (
                    <option key={step.id} value={step.name} />
                  ))}
                </datalist>
                <p className="text-[11px] text-slate-500 mt-1">
                  Sent to the curl as {'{STEP_NAME}'}. The list is only a suggestion.
                </p>
              </div>
            )}
            <div className="col-span-2">
              <label className="label">Query Repush scenario</label>
              <select className="input" value={scenarioId} onChange={(e) => setScenarioId(e.target.value)}>
                <option value="">— (use flow's default) —</option>
                {scenarios.map((scenario) => (
                  <option key={scenario.id} value={scenario.id}>{scenario.name}</option>
                ))}
              </select>
              <p className="text-[11px] text-slate-500 mt-1">
                Every loaded id is run through this scenario. The first bind receives the id, and returned
                columns such as {'{BILLABLE_ACCOUNT_ID}'} are substituted into the curl, then fired.
                Direct curl sends one request at a time. JMeter runs the thread plan above.
              </p>
            </div>
            <div className="col-span-2">
              <label className="label">Notes (optional)</label>
              <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. retry of today's batch" />
            </div>
          </div>
          <div className="flex gap-2 mt-4">
            <button className="btn-secondary" disabled={busy || running} onClick={previewFirst}>Preview First ID</button>
            <button className="btn-primary" disabled={busy || running} onClick={run}>
              {busy ? <Loader2 size={14} className="animate-spin" /> : null} Run Bulk Repush
            </button>
          </div>
          {preview && (
            <PreviewPanel
              preview={preview}
              total={ids.length}
              scenarioName={
                (scenarioId ? scenarios.find((item) => item.id === scenarioId)?.name : flowScenario?.name) || ''
              }
            />
          )}
        </div>

        <div className="card p-4 min-h-[320px]">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div className="font-semibold text-slate-800">{historyOpen ? 'Run History' : 'Live Result Tree'}</div>
            <div className="flex items-center gap-2">
              <button
                className={`btn-secondary ${historyOpen ? '!bg-rose-50 !text-rose-700' : ''}`}
                onClick={() => setHistoryOpen((open) => !open)}
              >
                <History size={12} /> History
              </button>
              <button className="btn-secondary" onClick={() => setSearchOpen((open) => !open)}>
                <Search size={12} /> Search
              </button>
              <button
                className="btn-secondary !bg-amber-50 !text-amber-800"
                disabled={!live?.results?.length}
                onClick={() =>
                  downloadCsv(
                    `repush-${(live?.id || 'run').slice(0, 8)}.csv`,
                    ['order_id', 'status', 'http', 'duration_ms', 'detail', 'method', 'url', 'body'],
                    resultLines(live?.results || [])
                  )
                }
              >
                <Download size={12} /> Download
              </button>
              <button
                className="btn-secondary"
                disabled={!running}
                onClick={() => live && api.post(`/repush/runs/${live.id}/stop`)}
              >
                <Square size={12} /> Stop
              </button>
            </div>
          </div>
          {searchOpen && !historyOpen && (
            <input
              className="input mb-3"
              value={liveQuery}
              placeholder="Search order id, status, or response"
              onChange={(e) => setLiveQuery(e.target.value)}
            />
          )}
          {historyOpen ? (
            <RepushHistory />
          ) : (
          <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] mb-3 px-3 py-2 rounded-lg bg-slate-50 border border-slate-100">
            <span className="text-slate-400">RUN</span>
            <span className="font-mono text-slate-700">{live ? live.id.slice(0, 8) : '—'}</span>
            <span className="text-slate-400">USER</span>
            <span className="font-mono text-slate-700">{live?.triggered_by || '—'}</span>
            <span className="text-slate-400">STATUS</span>
            <span className={`px-2 py-0.5 rounded-full font-semibold ${
              !live
                ? 'bg-slate-200 text-slate-500'
                : running
                  ? 'bg-sky-100 text-sky-700'
                  : live.status === 'success'
                    ? 'bg-emerald-100 text-emerald-700'
                    : 'bg-amber-100 text-amber-800'
            }`}>
              {live ? live.status.toUpperCase() : '—'}
            </span>
            <span className="text-slate-500">PROGRESS <b className="text-slate-800">{done} / {live?.total || 0}</b></span>
            <span className="text-emerald-700">OK <b>{live?.ok_count || 0}</b></span>
            <span className="text-red-600">FAIL <b>{live?.fail_count || 0}</b></span>
            <span className="text-slate-500">ELAPSED <b className="text-slate-800">{elapsed}</b></span>
          </div>
          {!live ? (
            <div className="text-sm text-slate-400 py-10 text-center">
              No active run. Submit the form on the left to start streaming results here.
            </div>
          ) : (
            <>
              <div className="max-h-[420px] overflow-auto pretty-scroll font-mono text-xs space-y-1">
                {live.results.length === 0 && <div className="text-slate-400">Waiting for the first response…</div>}
                {live.results
                  .filter((row) => {
                    const q = liveQuery.trim().toLowerCase();
                    if (!q || !searchOpen) return true;
                    return `${row.order_id} ${row.status} ${row.http_status || ''} ${row.detail || ''}`.toLowerCase().includes(q);
                  })
                  .map((row) => (
                  <div key={row.id} className="flex gap-2 border-b border-slate-50 py-1">
                    <span className={row.status === 'ok' ? 'text-emerald-600' : 'text-red-600'}>{row.status.toUpperCase()}</span>
                    <span className="text-slate-800">{row.order_id}</span>
                    <span className="text-slate-400">{row.http_status || ''}</span>
                    <span className="text-slate-500 truncate">{row.detail}</span>
                  </div>
                ))}
              </div>
            </>
          )}
          </>
          )}
        </div>
      </div>

    </div>
  );
}

function formatWhen(value?: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function prettyBody(body?: string) {
  const text = String(body || '').trim();
  if (!text) return '(no body)';
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function RepushHistory() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [q, setQ] = useState('');
  const [runs, setRuns] = useState<HistoryRun[]>([]);
  const [loading, setLoading] = useState(false);
  const [openId, setOpenId] = useState('');
  const [orders, setOrders] = useState<ResultRow[]>([]);
  const [orderId, setOrderId] = useState('');
  const [orderQuery, setOrderQuery] = useState('');
  const [copyCols, setCopyCols] = useState<string[]>(['order_id']);

  const load = async (nextFrom = from, nextTo = to, nextQ = q) => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (nextFrom) params.set('from', nextFrom);
      if (nextTo) params.set('to', nextTo);
      if (nextQ.trim()) params.set('q', nextQ.trim());
      const { data } = await api.get<HistoryRun[]>(`/repush/runs?${params.toString()}`);
      setRuns(data || []);
    } catch (err: any) {
      toast.error(err?.response?.data?.error || err.message || 'Could not load history');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // The first view uses today's empty filters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openRun = async (id: string) => {
    if (openId === id) {
      setOpenId('');
      setOrders([]);
      setOrderId('');
      return;
    }
    setOpenId(id);
    setOrderId('');
    setOrders([]);
    try {
      const { data } = await api.get<LiveRun>(`/repush/runs/${id}?detail=1`);
      setOrders(data.results || []);
    } catch (err: any) {
      toast.error(err?.response?.data?.error || err.message || 'Could not load the run');
    }
  };

  const visibleOrders = orders.filter((row) => {
    const text = orderQuery.trim().toLowerCase();
    if (!text) return true;
    return `${row.order_id} ${row.status} ${row.http_status || ''} ${row.detail || ''}`.toLowerCase().includes(text);
  });

  return (
    <div>
      <div className="flex flex-wrap items-end gap-2 mb-3">
        <label className="text-[11px] text-slate-500">
          From
          <input className="input mt-1" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="text-[11px] text-slate-500">
          To
          <input className="input mt-1" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        <input
          className="input flex-1 min-w-[160px]"
          value={q}
          placeholder="Search flow, status, user, or run id"
          onChange={(e) => setQ(e.target.value)}
        />
        <button className="btn-secondary" onClick={() => load()}>
          {loading ? <Loader2 size={12} className="animate-spin" /> : <Search size={12} />} Search
        </button>
        <button
          className="btn-secondary"
          disabled={!runs.length}
          onClick={() => {
            const lines = [
              ['flow', 'mode', 'status', 'ok', 'fail', 'total', 'started', 'finished', 'user'].join('\t'),
              ...runs.map((run) =>
                [
                  run.flow_name || '',
                  run.mode || '',
                  run.status || '',
                  run.ok_count || 0,
                  run.fail_count || 0,
                  run.total || 0,
                  formatWhen(run.started_at),
                  formatWhen(run.finished_at),
                  run.triggered_by || '',
                ].join('\t')
              ),
            ];
            void copyText(lines.join('\n')).then(() => toast.success(`Copied ${runs.length} runs`));
          }}
        >
          <Copy size={12} /> Copy
        </button>
        <button
          className="btn-secondary !bg-amber-50 !text-amber-800"
          disabled={!openId || !orders.length}
          onClick={() =>
            downloadCsv(
              `repush-${openId.slice(0, 8)}.csv`,
              ['order_id', 'status', 'http', 'duration_ms', 'detail', 'method', 'url', 'body'],
              resultLines(orders)
            )
          }
        >
          <Download size={12} /> Download
        </button>
      </div>
      <div className="overflow-auto pretty-scroll max-h-[520px]">
        <table className="w-full text-xs">
          <thead className="text-left text-slate-400">
            <tr>
              <th className="py-2 pr-2">#</th>
              <th className="py-2 pr-2">Flow</th>
              <th className="py-2 pr-2">Mode</th>
              <th className="py-2 pr-2">Status</th>
              <th className="py-2 pr-2">OK</th>
              <th className="py-2 pr-2">Fail</th>
              <th className="py-2 pr-2">Total</th>
              <th className="py-2 pr-2">Started</th>
              <th className="py-2 pr-2">Finished</th>
              <th className="py-2">User</th>
            </tr>
          </thead>
          <tbody>
            {runs.length === 0 && (
              <tr>
                <td colSpan={10} className="py-6 text-center text-slate-400">
                  No runs in this date range.
                </td>
              </tr>
            )}
            {runs.map((run, index) => (
              <Fragment key={run.id}>
                <tr className="border-t border-slate-100">
                  <td className="py-2 pr-2 font-mono text-slate-500">{runs.length - index}</td>
                  <td className="py-2 pr-2">
                    <button className="text-sky-700 font-medium hover:underline" onClick={() => openRun(run.id)}>
                      {run.flow_name || '—'}
                    </button>
                  </td>
                  <td className="py-2 pr-2 uppercase">{run.mode || '—'}</td>
                  <td className="py-2 pr-2">
                    <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-semibold">
                      {(run.status || '').toUpperCase()}
                    </span>
                  </td>
                  <td className="py-2 pr-2">{run.ok_count || 0}</td>
                  <td className="py-2 pr-2">{run.fail_count || 0}</td>
                  <td className="py-2 pr-2">{run.total || 0}</td>
                  <td className="py-2 pr-2 whitespace-nowrap">{formatWhen(run.started_at)}</td>
                  <td className="py-2 pr-2 whitespace-nowrap">{formatWhen(run.finished_at)}</td>
                  <td className="py-2 font-mono text-slate-700">{run.triggered_by || '—'}</td>
                </tr>
                {openId === run.id && (
                  <tr key={`${run.id}-orders`}>
                    <td colSpan={10} className="bg-slate-50 px-3 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                        <div className="text-sm font-semibold text-slate-700">Per-order Results ({orders.length})</div>
                        <div className="flex flex-wrap items-center gap-2">
                          {ORDER_COPY_COLUMNS.map((column) => (
                            <label key={column.id} className="inline-flex items-center gap-1 text-[11px] text-slate-600">
                              <input
                                type="checkbox"
                                checked={copyCols.includes(column.id)}
                                onChange={(e) =>
                                  setCopyCols((current) =>
                                    e.target.checked
                                      ? [...current, column.id]
                                      : current.filter((id) => id !== column.id)
                                  )
                                }
                              />
                              {column.label}
                            </label>
                          ))}
                          <button
                            className="btn-secondary"
                            disabled={!visibleOrders.length || !copyCols.length}
                            onClick={() => {
                              const chosen = ORDER_COPY_COLUMNS.filter((column) => copyCols.includes(column.id));
                              const lines =
                                chosen.length === 1 && chosen[0].id === 'order_id'
                                  ? visibleOrders.map((row) => row.order_id)
                                  : [
                                      chosen.map((column) => column.label).join('\t'),
                                      ...visibleOrders.map((row) => chosen.map((column) => column.value(row)).join('\t')),
                                    ];
                              void copyText(lines.join('\n')).then(() =>
                                toast.success(
                                  chosen.length === 1 && chosen[0].id === 'order_id'
                                    ? `Copied ${visibleOrders.length} order ids`
                                    : `Copied ${visibleOrders.length} rows`
                                )
                              );
                            }}
                          >
                            <Copy size={12} /> Copy
                          </button>
                          <input
                            className="input max-w-[180px]"
                            value={orderQuery}
                            placeholder="Search order id"
                            onChange={(e) => setOrderQuery(e.target.value)}
                          />
                        </div>
                      </div>
                      <table className="w-full text-xs bg-white rounded-lg">
                        <thead className="text-left text-slate-400">
                          <tr>
                            <th className="py-2 px-2">Order id</th>
                            <th className="py-2 px-2">Status</th>
                            <th className="py-2 px-2">HTTP</th>
                            <th className="py-2 px-2">Duration</th>
                            <th className="py-2 px-2">Error</th>
                          </tr>
                        </thead>
                        <tbody>
                          {visibleOrders.map((row) => {
                            const open = orderId === row.id;
                            const request = row.request || {};
                            return (
                              <Fragment key={row.id}>
                                <tr className="border-t border-slate-100">
                                  <td className="py-2 px-2">
                                    <button className="font-mono text-slate-800" onClick={() => setOrderId(open ? '' : row.id)}>
                                      {open ? '▾' : '▸'} {row.order_id}
                                    </button>
                                  </td>
                                  <td className="py-2 px-2">
                                    <span className={`px-2 py-0.5 rounded-full font-semibold ${row.status === 'ok' ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}`}>
                                      {row.status === 'ok' ? 'SUCCESS' : 'FAILED'}
                                    </span>
                                  </td>
                                  <td className="py-2 px-2">{row.http_status || ''}</td>
                                  <td className="py-2 px-2">{row.elapsed_ms != null ? `${row.elapsed_ms} ms` : ''}</td>
                                  <td className="py-2 px-2 text-slate-500 truncate max-w-[240px]">{row.status === 'ok' ? '' : row.detail}</td>
                                </tr>
                                {open && (
                                  <tr key={`${row.id}-request`}>
                                    <td colSpan={5} className="px-3 pb-3">
                                      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                                        <div className="text-[11px] font-semibold text-slate-400">REQUEST</div>
                                        <div className="flex items-center gap-2 text-xs">
                                          <span className="px-2 py-0.5 rounded-full bg-sky-100 text-sky-700 font-semibold">
                                            {(request.method || 'POST').toUpperCase()}
                                          </span>
                                          <span className="font-mono text-slate-700 break-all">{request.url || 'Request was not stored for this older run.'}</span>
                                        </div>
                                        {request.headers && (
                                          <pre className="text-[11px] font-mono text-slate-600 whitespace-pre-wrap break-all">
                                            {JSON.stringify(request.headers, null, 2)}
                                          </pre>
                                        )}
                                        <div className="text-[11px] font-semibold text-slate-400">BODY</div>
                                        <pre className="text-[11px] font-mono text-slate-700 whitespace-pre-wrap break-all">{prettyBody(request.body)}</pre>
                                      </div>
                                    </td>
                                  </tr>
                                )}
                              </Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function PreviewPanel({
  preview,
  total,
  scenarioName,
}: {
  preview: PreviewData;
  total: number;
  scenarioName: string;
}) {
  const request = preview.request || {};
  const headers = request.headers || {};
  const headerEntries = Object.entries(headers);
  const rowEntries = Object.entries(preview.row || {});
  const missing = unresolvedNames(preview);
  const body = String(request.body || '').trim();
  const isProc = String(request.method || '').toUpperCase() === 'PROC';

  return (
    <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4 space-y-4">
      <div className="flex items-center gap-2 text-sm">
        <span className="px-2 py-0.5 rounded-full bg-sky-100 text-sky-700 text-[11px] font-semibold">
          {(request.method || 'GET').toUpperCase()}
        </span>
        <span className="text-slate-600">
          first id <b className="font-mono text-slate-900">{preview.orderId}</b> of {total} loaded
        </span>
      </div>
      {missing.length > 0 && (
        <div className="flex items-start gap-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs px-3 py-2">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          <span>Unresolved placeholders (will be sent as literal text): {missing.join(', ')}</span>
        </div>
      )}
      <div>
        <div className="text-[11px] font-semibold tracking-wide text-slate-400 mb-2">
          QUERY DATA{scenarioName ? ` (SCENARIO: ${scenarioName})` : ''}
        </div>
        {rowEntries.length === 0 ? (
          <div className="text-xs text-slate-400">No query row. The curl is sent with the order id only.</div>
        ) : (
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-400">
                <th className="font-medium pb-1">COLUMN</th>
                <th className="font-medium pb-1">VALUE</th>
              </tr>
            </thead>
            <tbody>
              {rowEntries.map(([key, value]) => (
                <tr key={key} className="border-t border-slate-100">
                  <td className="py-1.5 pr-3">
                    <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-100 text-slate-700">{key}</span>
                  </td>
                  <td className="py-1.5 font-mono text-slate-800 break-all">{value == null ? '' : displayValue(value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div>
        <div className="text-[11px] font-semibold tracking-wide text-slate-400 mb-1">{isProc ? 'PROCEDURE' : 'URL'}</div>
        <div className="rounded-lg bg-slate-50 border border-slate-100 px-3 py-2 text-xs font-mono text-slate-700 break-all">
          {request.url || '—'}
        </div>
      </div>
      {headerEntries.length > 0 && (
        <div>
          <div className="text-[11px] font-semibold tracking-wide text-slate-400 mb-1">HEADERS</div>
          <pre className="rounded-lg bg-slate-50 border border-slate-100 px-3 py-2 text-xs font-mono text-slate-700 overflow-auto whitespace-pre-wrap">
            {JSON.stringify(headers, null, 2)}
          </pre>
        </div>
      )}
      <div>
        <div className="text-[11px] font-semibold tracking-wide text-slate-400 mb-1">{isProc ? 'STATEMENT' : 'BODY'}</div>
        <div className="rounded-lg bg-slate-50 border border-slate-100 px-3 py-2 text-xs font-mono text-slate-500 whitespace-pre-wrap break-all">
          {body || '(no body)'}
        </div>
        {isProc && (
          <p className="text-[11px] text-slate-500 mt-1">
            Bind <span className="font-mono">:order_id</span> = <span className="font-mono text-slate-700">{preview.orderId}</span>
          </p>
        )}
      </div>
      <p className="text-xs text-slate-500">
        If this looks right, click <b>Run Bulk Repush</b> to fire all {total} ids.
      </p>
    </div>
  );
}
