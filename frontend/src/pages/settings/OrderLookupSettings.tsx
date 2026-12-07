import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { CheckCircle2, Loader2, Plus, Search, Trash2 } from 'lucide-react';
import api, { requestError } from '../../lib/api';
import LoadNotice from '../../components/LoadNotice';

interface LookupQuery {
  id: string;
  name: string;
  sql: string;
  enabled?: boolean;
  section?: string;
}

interface NamedItem {
  id: string;
  name: string;
  enabled?: boolean | number | null;
}

export default function OrderLookupSettings() {
  const [queries, setQueries] = useState<LookupQuery[]>([]);
  const [udpJobs, setUdpJobs] = useState<Record<string, string>>({ DPD: '', BILLABLE_ID: '', SERVICE_ID: '' });
  const [fxProcedureId, setFxProcedureId] = useState('');
  const [jobs, setJobs] = useState<NamedItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [section, setSection] = useState<'order' | 'udp' | 'fx'>('order');

  const load = () => {
    setLoading(true);
    setLoadError('');
    Promise.all([
      api.get<{
        queries: LookupQuery[];
        udp?: { job_id?: string; jobs?: Record<string, { job_id?: string }> };
        fx?: { procedure_id?: string };
      }>('/order-lookup'),
      api.get<NamedItem[]>('/clearance-jobs', { params: { section: 'automation', view: 'summary' } }),
    ])
      .then(([lookup, jobList]) => {
        setQueries((lookup.data.queries || []).filter((query) => (query.section || 'order') === 'order'));
        const savedJobs = lookup.data.udp?.jobs;
        const legacy = savedJobs ? '' : lookup.data.udp?.job_id || '';
        setUdpJobs({
          DPD: savedJobs?.DPD?.job_id || savedJobs?.DPO?.job_id || legacy,
          BILLABLE_ID: savedJobs?.BILLABLE_ID?.job_id || legacy,
          SERVICE_ID: savedJobs?.SERVICE_ID?.job_id || legacy,
        });
        setFxProcedureId(lookup.data.fx?.procedure_id || '');
        setJobs(jobList.data || []);
      })
      .catch((err) => setLoadError(requestError(err, 'Could not load Order Lookup')))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
  }, []);

  const save = async () => {
    if (queries.some((query) => !query.name.trim() || !query.sql.trim())) {
      toast.error('Each query needs a name and SQL');
      return;
    }
    setSaving(true);
    try {
      const response = await api.put<{
        queries: LookupQuery[];
        udp?: { jobs?: Record<string, { job_id?: string }> };
        fx?: { procedure_id?: string };
      }>('/order-lookup', {
        queries,
        udp: { jobs: udpJobs },
        fx: { procedure_id: fxProcedureId },
      });
      setQueries(response.data.queries || []);
      setUdpJobs({
        DPD: response.data.udp?.jobs?.DPD?.job_id || '',
        BILLABLE_ID: response.data.udp?.jobs?.BILLABLE_ID?.job_id || '',
        SERVICE_ID: response.data.udp?.jobs?.SERVICE_ID?.job_id || '',
      });
      setFxProcedureId(response.data.fx?.procedure_id || '');
      toast.success('Order Lookup saved');
    } catch (err: any) {
      toast.error(err?.response?.data?.error || 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  if (loading || loadError) return <LoadNotice loading={loading} error={loadError} onRetry={load} />;

  const sections = [
    {
      id: 'order' as const,
      name: 'Order status',
      ready: queries.some((query) => query.enabled !== false && query.sql.trim()),
    },
    {
      id: 'udp' as const,
      name: 'UDP order trigger',
      ready: Boolean(udpJobs.DPD && udpJobs.BILLABLE_ID && udpJobs.SERVICE_ID),
    },
    {
      id: 'fx' as const,
      name: 'Siebel / FX status',
      ready: true,
    },
  ];

  return (
    <div className="space-y-4">
      <div>
        <div className="section-title flex items-center gap-2">
          <Search size={16} /> Order Lookup
        </div>
        <div className="text-xs text-slate-500 mt-1">
          Pick a section on the left. Order status runs SQL. UDP order trigger runs an Automation SOP. Siebel / FX
          status returns every column from HOMES_RECO_TD2PD_UI.
        </div>
      </div>

      <div className="flex items-start gap-4">
        <aside className="card p-0 w-72 shrink-0 overflow-hidden">
          <div className="px-3 py-2 border-b border-slate-100">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Sections ({sections.length})
            </div>
          </div>
          {sections.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`w-full flex items-center gap-2 px-3 py-2 border-b border-slate-100 text-left ${
                section === item.id ? 'bg-slate-100' : 'hover:bg-slate-50'
              }`}
              onClick={() => setSection(item.id)}
            >
              <span
                className={`inline-block w-2 h-2 rounded-full shrink-0 ${item.ready ? 'bg-emerald-500' : 'bg-amber-400'}`}
              />
              <span className="truncate text-xs font-semibold text-slate-800">{item.name}</span>
            </button>
          ))}
        </aside>

        <div className="card p-5 flex-1 min-w-0 space-y-4">
          {section === 'order' && (
            <section className="space-y-3">
              <div>
                <div className="font-semibold text-slate-800">Order status</div>
                <p className="text-xs text-slate-500 mt-1">
                  Put <span className="font-mono">{'{{LOOKUP}}'}</span> in the SQL. Order number uses a.ORDR_NMBR,
                  Service ID uses e.SRVC_ID, and Parent account uses A.PRNT_ACC_NMBR.
                </p>
              </div>
              {queries.map((query, index) => (
        <div key={query.id || index} className="border border-slate-200 rounded-lg p-3 space-y-2">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div>
              <label className="label">Name</label>
              <input
                className="input"
                value={query.name}
                onChange={(event) =>
                  setQueries((current) => current.map((item, i) => (i === index ? { ...item, name: event.target.value } : item)))
                }
              />
            </div>
          </div>
          <div>
            <label className="label">SQL</label>
            <textarea
              className="input font-mono text-xs min-h-[10rem]"
              value={query.sql}
              onChange={(event) =>
                setQueries((current) => current.map((item, i) => (i === index ? { ...item, sql: event.target.value } : item)))
              }
            />
          </div>
          <div className="flex items-center justify-between">
            <label className="flex items-center gap-2 text-sm text-slate-600">
              <input
                type="checkbox"
                checked={query.enabled !== false}
                onChange={(event) =>
                  setQueries((current) =>
                    current.map((item, i) => (i === index ? { ...item, enabled: event.target.checked } : item))
                  )
                }
              />
              Enabled
            </label>
            <button className="btn-ghost text-xs" onClick={() => setQueries((current) => current.filter((_, i) => i !== index))}>
              <Trash2 size={14} /> Remove query
            </button>
          </div>
        </div>
      ))}
      <div className="flex items-center gap-2">
        <button
          className="btn-secondary"
          onClick={() =>
            setQueries((current) => [
              ...current,
              {
                id: '',
                name: '',
                section: 'order',
                sql: `SELECT a.ORDR_NMBR, e.SRVC_ID, A.PRNT_ACC_NMBR\nFROM omus01s2.ORDERS@ATOMRPT a, omus01s2.SUBORDERS@ATOMRPT e\nWHERE a.ORDR_NMBR = e.ORDR_NMBR\n  AND {{LOOKUP}}`,
                enabled: true,
              },
            ])
          }
        >
          <Plus size={14} /> Add query
        </button>
      </div>
            </section>
          )}

          {section === 'udp' && (
            <section className="space-y-3">
              <div>
                <div className="font-semibold text-slate-800">UDP order trigger</div>
                <p className="text-xs text-slate-500 mt-1">
                  Assign one Automation SOP for each selection. DPD, Billable ID, and Service ID each run their own
                  SOP, and the pasted value is sent to every bind in that SOP’s select query.
                </p>
              </div>
              {(
                [
                  ['DPD', 'DPD'],
                  ['BILLABLE_ID', 'Billable ID'],
                  ['SERVICE_ID', 'Service ID'],
                ] as const
              ).map(([field, label]) => (
                <div key={field}>
                  <label className="label">{label}</label>
                  <select
                    className="input"
                    value={udpJobs[field] || ''}
                    onChange={(event) => setUdpJobs((current) => ({ ...current, [field]: event.target.value }))}
                  >
                    <option value="">— none —</option>
                    {jobs.map((job) => (
                      <option key={job.id} value={job.id}>{job.name}</option>
                    ))}
                  </select>
                </div>
              ))}
            </section>
          )}

          {section === 'fx' && (
            <section className="space-y-3">
              <div>
                <div className="font-semibold text-slate-800">Siebel / FX status</div>
                <p className="text-xs text-slate-500 mt-1">
                  Paste one or more billable IDs or Service IDs. Search fills{' '}
                  <span className="font-mono">HOMES_RECO_TD2PD_UI</span> for those ids with the same columns as{' '}
                  <span className="font-mono">RECO4_BLACK_TD2PD_UI_PROC</span>, then shows every column.
                </p>
              </div>
            </section>
          )}

          <div>
            <button className="btn-primary" onClick={save} disabled={saving}>
              {saving ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />} Save
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
