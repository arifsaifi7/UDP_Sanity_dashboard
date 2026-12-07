import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import {
  CheckCircle2,
  ClipboardCheck,
  Workflow,
  Clock,
  Copy,
  History as HistoryIcon,
  Loader2,
  ListTodo,
  Pause,
  Pencil,
  Play,
  Plus,
  Power,
  RefreshCw,
  Square,
  Trash2,
} from 'lucide-react';
import api, { requestError } from '../lib/api';
import LoadNotice from '../components/LoadNotice';
import type { ClearanceJob, ClearanceRun } from '../lib/types';
import JobEditorModal from '../components/clearance/JobEditorModal';
import RunLogModal from '../components/clearance/RunLogModal';
import RunHistoryModal from '../components/clearance/RunHistoryModal';

function sqlBindNames(sql: string) {
  const names: string[] = [];
  const seen = new Set<string>();
  const text = String(sql || '');
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'") {
      i += 1;
      while (i < text.length) {
        if (text[i] === "'" && text[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (text[i] === "'") {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === '-' && text[i + 1] === '-') {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    if (ch === ':' && /[A-Za-z]/.test(text[i + 1] || '')) {
      let j = i + 1;
      while (j < text.length && /[A-Za-z0-9_$#]/.test(text[j])) j += 1;
      const name = text.slice(i + 1, j);
      const key = name.toUpperCase();
      if (!seen.has(key)) {
        seen.add(key);
        names.push(name);
      }
      i = j;
      continue;
    }
    i += 1;
  }
  return names;
}

const jobListCache = new Map<string, ClearanceJob[]>();

function jobInputNames(job: Pick<ClearanceJob, 'select_query' | 'before_count_query' | 'after_count_query' | 'input_names'>) {
  if (Array.isArray(job.input_names)) return job.input_names;
  const seen = new Set<string>();
  const names: string[] = [];
  [job.select_query, job.before_count_query, job.after_count_query].forEach((sql) => {
    sqlBindNames(sql || '').forEach((name) => {
      const key = name.toUpperCase();
      if (seen.has(key)) return;
      seen.add(key);
      names.push(name);
    });
  });
  return names;
}

type CountState = {
  value?: number;
  loading?: boolean;
  error?: string;
  configured?: boolean;
  ts?: number;
};

export default function OrderClearance({
  section = 'reco',
  title = 'Reco and Healing',
}: {
  section?: 'reco' | 'automation' | 'heal';
  title?: string;
}) {
  const [jobs, setJobs] = useState<ClearanceJob[]>(() => jobListCache.get(section) || []);
  const [loading, setLoading] = useState(() => !jobListCache.has(section));
  const [loadError, setLoadError] = useState('');
  const [editing, setEditing] = useState<Partial<ClearanceJob> | null>(null);
  const [runLog, setRunLog] = useState<{ jobId: string; runId: string } | null>(
    null
  );
  const [history, setHistory] = useState<ClearanceJob | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [picking, setPicking] = useState(false);
  // counts[jobId] = { before, after }
  const [counts, setCounts] = useState<
    Record<string, { before?: CountState; after?: CountState }>
  >({});
  const [inputDraft, setInputDraft] = useState<Record<string, Record<string, string>>>({});
  const countPolls = useRef<Record<string, number>>({});

  const valuesFor = (job: ClearanceJob) => {
    const saved = job.run_inputs || {};
    const draft = inputDraft[job.id] || {};
    const out: Record<string, string> = {};
    jobInputNames(job).forEach((name) => {
      if (Object.prototype.hasOwnProperty.call(draft, name)) {
        out[name] = draft[name];
        return;
      }
      const found = Object.entries(saved).find(([key]) => key.toUpperCase() === name.toUpperCase());
      out[name] = found ? String(found[1] ?? '') : '';
    });
    return out;
  };

  const rememberInputs = (jobId: string, inputs: Record<string, string>) => {
    setInputDraft((prev) => ({ ...prev, [jobId]: { ...(prev[jobId] || {}), ...inputs } }));
    setJobs((prev) => prev.map((job) => (job.id === jobId ? { ...job, run_inputs: { ...(job.run_inputs || {}), ...inputs } } : job)));
  };

  const saveInputs = async (job: ClearanceJob, inputs: Record<string, string>) => {
    rememberInputs(job.id, inputs);
    try {
      await api.put(`/clearance-jobs/${job.id}/run-inputs`, { inputs });
    } catch (e: any) {
      toast.error(e.response?.data?.error || e.message);
    }
  };

  const fetchCount = async (jobId: string, kind: 'before' | 'after', inputs?: Record<string, string>, attempt = 0) => {
    const pollKey = `${jobId}:${kind}`;
    const token = attempt === 0 ? Date.now() : countPolls.current[pollKey];
    if (attempt === 0) countPolls.current[pollKey] = token;
    if (attempt === 0) {
      setCounts((prev) => ({
        ...prev,
        [jobId]: {
          ...(prev[jobId] || {}),
          [kind]: { ...(prev[jobId]?.[kind] || {}), loading: prev[jobId]?.[kind]?.value == null, error: undefined },
        },
      }));
    }
    try {
      const { data } = await api.get<{
        ok: boolean;
        configured: boolean;
        count?: number;
        error?: string;
        message?: string;
        pending?: boolean;
        stale?: boolean;
      }>(`/clearance-jobs/${jobId}/count`, {
        params: inputs ? { kind, inputs: JSON.stringify(inputs) } : { kind },
        timeout: 15000,
      });
      if (countPolls.current[pollKey] !== token) return;
      const waiting = !!data.pending && typeof data.count !== 'number';
      setCounts((prev) => ({
        ...prev,
        [jobId]: {
          ...(prev[jobId] || {}),
          [kind]: {
            loading: waiting,
            configured: data.configured !== false,
            value: typeof data.count === 'number' ? data.count : prev[jobId]?.[kind]?.value,
            error: data.ok ? undefined : data.error || data.message,
            ts: Date.now(),
          },
        },
      }));
      if ((data.pending || data.stale) && attempt < 40) {
        window.setTimeout(() => {
          if (countPolls.current[pollKey] === token) void fetchCount(jobId, kind, inputs, attempt + 1);
        }, 3000);
      } else if (data.pending) {
        setCounts((prev) => ({
          ...prev,
          [jobId]: {
            ...(prev[jobId] || {}),
            [kind]: {
              ...(prev[jobId]?.[kind] || {}),
              loading: false,
              error: 'Oracle is still counting. Click the count again in a moment.',
            },
          },
        }));
      }
    } catch (e: any) {
      if (countPolls.current[pollKey] !== token) return;
      setCounts((prev) => ({
        ...prev,
        [jobId]: {
          ...(prev[jobId] || {}),
          [kind]: {
            ...(prev[jobId]?.[kind] || {}),
            loading: false,
            configured: true,
            error: e.response?.data?.error || e.message,
            ts: Date.now(),
          },
        },
      }));
    }
  };

  const refreshCounts = (jobId: string, inputs?: Record<string, string>) => {
    fetchCount(jobId, 'before', inputs);
    fetchCount(jobId, 'after', inputs);
  };

  const rememberList = (data: ClearanceJob[]) => {
    jobListCache.set(section, data);
    setJobs(data);
    setSelectedId((prev) => (prev && data.some((job) => job.id === prev) ? prev : null));
    setPicked((prev) => {
      const next = new Set([...prev].filter((id) => data.some((job) => job.id === id)));
      return next.size === prev.size ? prev : next;
    });
  };

  const load = async (background = false) => {
    if (!background && !jobListCache.has(section)) setLoading(true);
    if (!background) setLoadError('');
    try {
      const { data } = await api.get<ClearanceJob[]>('/clearance-jobs', {
        params: { section, view: 'summary' },
      });
      rememberList(data);
    } catch (e: any) {
      const message = requestError(e, 'Could not load jobs');
      if (!jobListCache.has(section)) setLoadError(message);
      else toast.error(message);
    } finally {
      setLoading(false);
    }
  };

  const fullJob = async (job: ClearanceJob) => {
    if (!job.summary) return job;
    const { data } = await api.get<ClearanceJob>(`/clearance-jobs/${job.id}`);
    return { ...data, running: job.running };
  };

  useEffect(() => {
    let live = true;
    const cached = jobListCache.get(section);
    if (cached) {
      setJobs(cached);
      setLoading(false);
    }
    load(!!cached);
    const timer = window.setInterval(async () => {
      if (!live) return;
      try {
        const { data } = await api.get<Array<Pick<ClearanceJob, 'id' | 'enabled' | 'last_run_at' | 'last_run_status' | 'running'>>>(
          '/clearance-jobs',
          { params: { section, view: 'status' } }
        );
        if (!live) return;
        const known = jobListCache.get(section) || [];
        const same =
          known.length === data.length && data.every((row) => known.some((job) => job.id === row.id));
        if (!same) {
          load(true);
          return;
        }
        const byId = new Map(data.map((row) => [row.id, row]));
        const next = known.map((job) => {
          const hit = byId.get(job.id);
          if (!hit) return job;
          if (
            job.running === hit.running &&
            job.enabled === hit.enabled &&
            job.last_run_at === hit.last_run_at &&
            job.last_run_status === hit.last_run_status
          ) {
            return job;
          }
          return {
            ...job,
            running: hit.running,
            enabled: hit.enabled,
            last_run_at: hit.last_run_at,
            last_run_status: hit.last_run_status,
          };
        });
        jobListCache.set(section, next);
        setJobs(next);
      } catch {
        /* the next pass retries */
      }
    }, 15_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [section]);

  const runNow = async (job: ClearanceJob) => {
    const inputs = valuesFor(job);
    const tId = toast.loading(`Triggering "${job.name}"…`);
    try {
      const { data } = await api.post<{ runId: string }>(`/clearance-jobs/${job.id}/run`, { inputs });
      rememberInputs(job.id, inputs);
      toast.success(`Run started`, { id: tId });
      setRunLog({ jobId: job.id, runId: data.runId });
      load();
      // Snapshot the pending-orders count as of the run start
      fetchCount(job.id, 'before', inputs);
    } catch (e: any) {
      toast.error(e.response?.data?.error || e.message, { id: tId });
    }
  };

  const toggleEnabled = async (job: ClearanceJob) => {
    try {
      await api.put(`/clearance-jobs/${job.id}`, { enabled: !job.enabled });
      load();
    } catch (e: any) {
      toast.error(e.response?.data?.error || e.message);
    }
  };

  const remove = async (job: ClearanceJob) => {
    if (!confirm(`Delete job "${job.name}"?`)) return;
    try {
      await api.delete(`/clearance-jobs/${job.id}`);
      toast.success('Deleted');
      load();
    } catch (e: any) {
      toast.error(e.response?.data?.error || e.message);
    }
  };

  const duplicate = async (job: ClearanceJob) => {
    try {
      const source = await fullJob(job);
      const { id, name, created_at, updated_at, last_run_at, last_run_status, running, summary, ...rest } = source;
      setEditing({ ...rest, name: `${name} (copy)` });
    } catch (e: any) {
      toast.error(e.response?.data?.error || e.message);
    }
  };

  const editJob = async (job: ClearanceJob) => {
    try {
      setEditing(await fullJob(job));
    } catch (e: any) {
      toast.error(e.response?.data?.error || e.message);
    }
  };

  const selected = jobs.find((job) => job.id === selectedId) || null;
  const allPicked = jobs.length > 0 && jobs.every((job) => picked.has(job.id));

  const togglePick = (id: string) => {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    setPicked(allPicked ? new Set() : new Set(jobs.map((job) => job.id)));
  };

  const exitPicking = () => {
    setPicking(false);
    setPicked(new Set());
  };

  const actOnPicked = async (action: 'start' | 'stop' | 'hold' | 'enable', explicit?: ClearanceJob[]) => {
    const chosen = explicit || jobs.filter((job) => picked.has(job.id));
    if (!chosen.length) {
      toast.error('Select one or more jobs first');
      return;
    }
    const label =
      action === 'start' ? 'Start' : action === 'stop' ? 'Stop' : action === 'hold' ? 'Hold' : 'Enable';
    const detail =
      action === 'start'
        ? `Start ${chosen.length} job${chosen.length === 1 ? '' : 's'} now?${
            chosen.some((job) => !job.enabled) ? ' Held jobs stay held after this run.' : ''
          }`
        : action === 'stop'
        ? `Stop ${chosen.length} job${chosen.length === 1 ? '' : 's'}? Rows already sent stay sent.`
        : action === 'hold'
        ? `Hold ${chosen.length} job${chosen.length === 1 ? '' : 's'}? The scheduler will skip them until you enable them again.`
        : `Enable ${chosen.length} job${chosen.length === 1 ? '' : 's'}? The scheduler can start them again.`;
    if (!confirm(detail)) return;
    const tId = toast.loading(`${label}…`);
    let doneCount = 0;
    const problems: string[] = [];
    for (const job of chosen) {
      try {
        if (action === 'start') {
          if (job.running) {
            problems.push(`${job.name}: already running`);
            continue;
          }
          await api.post(`/clearance-jobs/${job.id}/run`, { inputs: valuesFor(job) });
        } else if (action === 'stop') {
          if (!job.running) {
            problems.push(`${job.name}: not running`);
            continue;
          }
          await api.post(`/clearance-jobs/${job.id}/stop`);
        } else if (action === 'hold') {
          await api.put(`/clearance-jobs/${job.id}`, { enabled: false });
        } else {
          await api.put(`/clearance-jobs/${job.id}`, { enabled: true });
        }
        doneCount += 1;
      } catch (e: any) {
        problems.push(`${job.name}: ${e.response?.data?.error || e.message}`);
      }
    }
    if (doneCount) toast.success(`${label} applied to ${doneCount} job${doneCount === 1 ? '' : 's'}`, { id: tId });
    else toast.error(problems[0] || `${label} did nothing`, { id: tId });
    if (doneCount && problems.length) toast.error(problems.slice(0, 3).join('\n'));
    load(true);
  };

  return (
    <div className="max-w-[1600px] mx-auto">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-sm text-slate-500">
            {section === 'automation' ? <Workflow size={14} /> : section === 'heal' ? <ClipboardCheck size={14} /> : <ClipboardCheck size={14} />} Operations
          </div>
          <h1 className="text-2xl font-bold text-slate-800">{title}</h1>
          <div className="text-xs text-slate-500 mt-1 max-w-2xl">
            {section === 'heal'
              ? 'These jobs appear under Heal. Turn on service validation to fetch each SERVICE_ID and store it in RECO4_SVC_VALID before the if checks. A matching if runs that branch’s pre-flight SQL, the HTTPS call, then the post-success SQL. When nothing matches, the steps further down run, or the order is skipped.'
              : 'Configurable jobs that mimic the BLACK_PARTIAL_UNBARRING style scripts: pull rows from Oracle, optionally run pre-SQL updates, optionally POST to an HTTP endpoint, then run post-success SQL updates. Tick “Skip this HTTP call” on a job that should run only the SQL steps. Run manually with a click, or let the scheduler fire them on an interval.'}
          </div>
        </div>
        <button
          className="btn-primary"
          onClick={() =>
            setEditing({
              name: '',
              connection_id: '',
              target_system: '',
              select_query: '',
              endpoint_url: '',
              http_method: 'POST',
              request_body_template: '',
              skip_http: false,
              pre_sql: [],
              post_success_sql: [],
              schedule_type: 'manual',
              schedule_interval_minutes: 15,
              max_rows: 100,
              enabled: true,
              section,
              headers: { 'Content-Type': 'application/json' },
            })
          }
        >
          <Plus size={14} /> New Job
        </button>
      </div>

      <div className="flex items-start gap-4">
        <aside className="card p-0 w-80 shrink-0 overflow-hidden">
          <div className="px-3 py-2 border-b border-slate-100 flex items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500">
              {picking && (
                <input
                  type="checkbox"
                  checked={allPicked}
                  onChange={toggleAll}
                  disabled={!jobs.length}
                />
              )}
              Jobs{jobs.length ? ` (${jobs.length})` : ''}
            </label>
            <button
              type="button"
              className="text-[11px] font-semibold text-brand-primary hover:underline"
              onClick={() => (picking ? exitPicking() : setPicking(true))}
            >
              {picking ? (picked.size ? `${picked.size} selected · Done` : 'Done') : 'Select'}
            </button>
          </div>
          {picking && (
            <div className="px-3 py-2 border-b border-slate-100 flex flex-wrap items-center gap-1">
              <button
                className="btn-secondary !px-2 !py-1 text-xs disabled:opacity-40"
                disabled={!picked.size}
                title="Run the selected jobs now"
                onClick={() => actOnPicked('start')}
              >
                <Play size={12} /> Start
              </button>
              <button
                className="btn-secondary !px-2 !py-1 text-xs disabled:opacity-40"
                disabled={!picked.size}
                title="Stop selected jobs that are running"
                onClick={() => actOnPicked('stop')}
              >
                <Square size={12} /> Stop
              </button>
              <button
                className="btn-secondary !px-2 !py-1 text-xs disabled:opacity-40"
                disabled={!picked.size}
                title="Pause the schedule for the selected jobs"
                onClick={() => actOnPicked('hold')}
              >
                <Pause size={12} /> Hold
              </button>
              <button
                className="btn-secondary !px-2 !py-1 text-xs disabled:opacity-40"
                disabled={!picked.size}
                title="Turn the schedule back on for the selected jobs"
                onClick={() => actOnPicked('enable')}
              >
                <Power size={12} /> Enable
              </button>
            </div>
          )}
          {loading && jobs.length === 0 ? (
            <LoadNotice loading />
          ) : loadError && jobs.length === 0 ? (
            <LoadNotice error={loadError} onRetry={() => load()} />
          ) : jobs.length === 0 ? (
            <div className="p-6 text-center text-slate-400 text-sm">
              No jobs yet. Click <b>+ New Job</b>.
            </div>
          ) : (
            <div className={`overflow-y-auto ${picking ? 'max-h-[calc(100vh-320px)]' : 'max-h-[calc(100vh-260px)]'}`}>
              {jobs.map((j) => {
                const active = j.id === selectedId;
                const stateLabel = j.running ? 'running' : j.enabled ? j.last_run_status || 'ready' : 'held';
                return (
                  <div
                    key={j.id}
                    className={`flex items-center gap-2 px-2 py-1 border-b border-slate-100 ${
                      active ? 'bg-slate-100' : 'hover:bg-slate-50'
                    }`}
                  >
                    {picking && (
                      <input
                        type="checkbox"
                        checked={picked.has(j.id)}
                        onChange={() => togglePick(j.id)}
                      />
                    )}
                    <button
                      type="button"
                      className="min-w-0 flex-1 flex items-center gap-2 text-left"
                      title={`${j.name} — ${stateLabel}`}
                      onClick={() => setSelectedId(j.id)}
                    >
                      <span
                        className={`inline-block w-2 h-2 rounded-full shrink-0 ${
                          j.running ? 'bg-blue-500' : j.enabled ? 'bg-emerald-500' : 'bg-amber-400'
                        }`}
                      />
                      <span className="truncate whitespace-nowrap text-xs font-semibold leading-none text-slate-800">
                        {j.name}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </aside>

        <section className="card flex-1 min-w-0 p-5">
          {!selected ? (
            <div className="py-16 text-center text-sm text-slate-400">
              Select a job in the list to see its orders, schedule, and last run.
            </div>
          ) : (
            <div>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-block w-2 h-2 rounded-full ${
                        selected.running
                          ? 'bg-blue-500'
                          : selected.enabled
                          ? 'bg-emerald-500'
                          : 'bg-amber-400'
                      }`}
                    />
                    <h2 className="text-lg font-bold text-slate-800 break-all">{selected.name}</h2>
                  </div>
                  {selected.description && (
                    <p className="text-sm text-slate-500 mt-1">{selected.description}</p>
                  )}
                  {selected.skip_http && (
                    <p className="text-[11px] text-slate-600 mt-1">
                      HTTP call is skipped. This job runs pre-flight SQL, then post-success SQL.
                    </p>
                  )}
                  {!selected.enabled && (
                    <p className="text-[11px] text-amber-700 mt-1">
                      Held. The scheduler will not start this job until you enable it.
                    </p>
                  )}
                </div>
                <div className="inline-flex items-center gap-1 shrink-0">
                  <button
                    className="btn-ghost !px-2 !py-1"
                    title={selected.enabled ? 'Hold this job' : 'Enable this job'}
                    onClick={() => toggleEnabled(selected)}
                  >
                    <Power
                      size={13}
                      className={selected.enabled ? 'text-emerald-600' : 'text-slate-400'}
                    />
                  </button>
                  <button
                    className="btn-ghost !px-2 !py-1"
                    title="Run now"
                    onClick={() => runNow(selected)}
                  >
                    <Play size={13} className="text-brand-primary" />
                  </button>
                  <button
                    className="btn-ghost !px-2 !py-1"
                    title="Stop"
                    disabled={!selected.running}
                    onClick={() => actOnPicked('stop', [selected])}
                  >
                    <Square size={13} className={selected.running ? 'text-slate-700' : 'text-slate-300'} />
                  </button>
                  <button
                    className="btn-ghost !px-2 !py-1"
                    title="Run history"
                    onClick={() => setHistory(selected)}
                  >
                    <HistoryIcon size={13} />
                  </button>
                  <button
                    className="btn-ghost !px-2 !py-1"
                    title="Edit"
                    onClick={() => editJob(selected)}
                  >
                    <Pencil size={13} />
                  </button>
                  <button
                    className="btn-ghost !px-2 !py-1"
                    title="Duplicate"
                    onClick={() => duplicate(selected)}
                  >
                    <Copy size={13} />
                  </button>
                  <button
                    className="btn-ghost !px-2 !py-1"
                    title="Delete"
                    onClick={() => remove(selected)}
                  >
                    <Trash2 size={13} className="text-red-500" />
                  </button>
                </div>
              </div>

              <div className={`grid grid-cols-2 ${jobInputNames(selected).length ? 'xl:grid-cols-5' : 'xl:grid-cols-4'} gap-4 mt-5`}>
                <div>
                  <div className="text-[11px] uppercase tracking-wider text-slate-400 mb-1">Orders</div>
                  <OrderCounts
                    before={counts[selected.id]?.before}
                    after={counts[selected.id]?.after}
                    onClickBefore={() => fetchCount(selected.id, 'before', valuesFor(selected))}
                    onClickAfter={() => fetchCount(selected.id, 'after', valuesFor(selected))}
                    onRefreshBoth={() => refreshCounts(selected.id, valuesFor(selected))}
                  />
                </div>
                <div>
                  <div className="text-[11px] uppercase tracking-wider text-slate-400 mb-1">Target system</div>
                  <code className="text-[12px] bg-slate-100 rounded px-1.5 py-0.5">{selected.target_system}</code>
                </div>
                <div>
                  <div className="text-[11px] uppercase tracking-wider text-slate-400 mb-1">Schedule</div>
                  <ScheduleLabel job={selected} />
                </div>
                <div>
                  <div className="text-[11px] uppercase tracking-wider text-slate-400 mb-1">Last run</div>
                  <StatusPill status={selected.running ? 'running' : selected.last_run_status} at={selected.last_run_at} />
                </div>
                {jobInputNames(selected).length > 0 && (
                  <div>
                    <div className="text-[11px] uppercase tracking-wider text-slate-400 mb-1">Run value</div>
                    <div className="space-y-1">
                      {jobInputNames(selected).map((name) => (
                        <label key={name} className="block">
                          <span className="text-[10px] font-mono text-slate-500">:{name}</span>
                          <input
                            className="input h-8 text-xs font-mono"
                            value={valuesFor(selected)[name] || ''}
                            placeholder={`Value for :${name}`}
                            onChange={(event) =>
                              setInputDraft((prev) => ({
                                ...prev,
                                [selected.id]: { ...(prev[selected.id] || {}), [name]: event.target.value },
                              }))
                            }
                            onBlur={(event) => saveInputs(selected, { ...valuesFor(selected), [name]: event.target.value })}
                          />
                        </label>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      {editing && (
        <JobEditorModal
          initial={editing}
          sectionLabel={title}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
      {runLog && (
        <RunLogModal
          jobId={runLog.jobId}
          runId={runLog.runId}
          onClose={() => setRunLog(null)}
        />
      )}
      {history && (
        <RunHistoryModal
          job={history}
          onClose={() => setHistory(null)}
          onOpenRun={(runId) =>
            setRunLog({ jobId: history.id, runId })
          }
        />
      )}
    </div>
  );
}

function OrderCounts({
  before,
  after,
  onClickBefore,
  onClickAfter,
  onRefreshBoth,
}: {
  before?: CountState;
  after?: CountState;
  onClickBefore: () => void;
  onClickAfter: () => void;
  onRefreshBoth: () => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <CountChip
        label="Before"
        icon={<ListTodo size={11} />}
        tone="amber"
        state={before}
        onClick={onClickBefore}
        tooltip="Pending orders (would be processed by the next run)"
      />
      <CountChip
        label="After"
        icon={<CheckCircle2 size={11} />}
        tone="emerald"
        state={after}
        onClick={onClickAfter}
        tooltip="Cleared orders (processed by past runs)"
      />
      {(before?.ts || after?.ts) && (
        <button
          onClick={onRefreshBoth}
          className="text-[10px] text-slate-400 hover:text-brand-primary flex items-center gap-1 mt-0.5"
          title="Refresh both counts"
        >
          <RefreshCw size={9} /> refresh
        </button>
      )}
    </div>
  );
}

function CountChip({
  label,
  icon,
  tone,
  state,
  onClick,
  tooltip,
}: {
  label: string;
  icon: React.ReactNode;
  tone: 'amber' | 'emerald';
  state?: CountState;
  onClick: () => void;
  tooltip?: string;
}) {
  const idle =
    'border-slate-200 bg-white text-slate-600 hover:border-brand-primary/60 hover:text-brand-primary';
  const value =
    tone === 'amber'
      ? 'border-amber-200 bg-amber-50 text-amber-800'
      : 'border-emerald-200 bg-emerald-50 text-emerald-800';
  const err = 'border-red-200 bg-red-50 text-red-700';
  const hasVal = typeof state?.value === 'number';
  const isErr = !!state?.error;
  const notConf = state && state.configured === false;
  const cls = isErr ? err : hasVal ? value : idle;
  return (
    <button
      onClick={onClick}
      title={tooltip}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium transition ${cls}`}
    >
      <span className="opacity-70">{icon}</span>
      <span>{label}</span>
      <span className="mx-0.5 opacity-40">·</span>
      {state?.loading ? (
        <Loader2 size={11} className="animate-spin" />
      ) : notConf ? (
        <span className="text-[10px] opacity-60">not set</span>
      ) : isErr ? (
        <span className="text-[10px] truncate max-w-[80px]" title={state?.error}>
          error
        </span>
      ) : hasVal ? (
        <span className="font-bold tabular-nums">
          {state!.value!.toLocaleString()}
        </span>
      ) : (
        <span className="text-[10px] opacity-60">click</span>
      )}
    </button>
  );
}

function ScheduleLabel({ job }: { job: ClearanceJob }) {
  if (job.schedule_type === 'interval') {
    return (
      <span className="inline-flex items-center gap-1 text-sm text-slate-700">
        <Clock size={12} />
        every {job.schedule_interval_minutes || 15}m
      </span>
    );
  }
  if (job.schedule_type === 'cron') {
    return (
      <span className="inline-flex items-center gap-1 text-sm text-slate-700" title={job.schedule_cron}>
        <Clock size={12} />
        cron
        <code className="bg-slate-100 rounded px-1 py-0.5 text-[11px] font-mono">
          {job.schedule_cron || '(unset)'}
        </code>
      </span>
    );
  }
  return <span className="text-sm text-slate-500">manual only</span>;
}

function StatusPill({
  status,
  at,
}: {
  status?: string;
  at?: string;
}) {
  if (!status) return <span className="text-[11px] text-slate-400">never</span>;
  const color =
    status === 'success'
      ? 'bg-emerald-100 text-emerald-800'
      : status === 'partial'
      ? 'bg-amber-100 text-amber-800'
      : status === 'running' || status === 'queued'
      ? 'bg-blue-100 text-blue-800'
      : status === 'stopped'
      ? 'bg-slate-200 text-slate-700'
      : 'bg-red-100 text-red-800';
  return (
    <div className="flex flex-col">
      <span
        className={`inline-block w-fit rounded-full px-2 py-0.5 text-[10px] font-semibold ${color}`}
      >
        {status}
      </span>
      {at && (
        <span className="text-[10px] text-slate-500 mt-0.5">
          {new Date(at.replace(' ', 'T') + 'Z').toLocaleString()}
        </span>
      )}
    </div>
  );
}
