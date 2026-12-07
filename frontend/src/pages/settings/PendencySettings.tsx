import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { CheckCircle2, Loader2, Plus, Trash2 } from 'lucide-react';
import api, { requestError } from '../../lib/api';
import LoadNotice from '../../components/LoadNotice';

interface PendencyJob {
  id: string;
  name: string;
  section: 'heal';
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

interface DetailQuery {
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

interface PresetDraft {
  id: string;
  label: string;
  columnsText: string;
}

const blank = (): PendencyReport => ({
  id: '',
  name: '',
  sql: '',
  buttonLabel: 'Heal',
  jobId: '',
  scopeToRow: true,
  rowActions: {},
  enabled: true,
  refreshSeconds: 0,
});

const blankDetail = (): DetailQuery => ({
  name: 'Order detail',
  sql: '',
  enabled: true,
  refreshSeconds: 0,
});

export default function PendencySettings() {
  const [reports, setReports] = useState<PendencyReport[]>([]);
  const [detail, setDetail] = useState<DetailQuery>(blankDetail());
  const [presets, setPresets] = useState<PresetDraft[]>([]);
  const [jobs, setJobs] = useState<PendencyJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);

  const load = () => {
    setLoading(true);
    setLoadError('');
    api
      .get<{ reports: PendencyReport[]; jobs: PendencyJob[]; detail?: DetailQuery; presets?: ColumnPreset[] }>(
        '/pendency'
      )
      .then((response) => {
        setReports(response.data.reports || []);
        setDetail({ ...blankDetail(), ...(response.data.detail || {}) });
        setPresets(
          (response.data.presets || []).map((item) => ({
            id: item.id,
            label: item.label,
            columnsText: item.columns.join(', '),
          }))
        );
        setJobs(response.data.jobs || []);
      })
      .catch((err) => setLoadError(requestError(err, 'Could not load UDP Pendency')))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
  }, []);

  const update = (index: number, patch: Partial<PendencyReport>) => {
    setReports((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  const save = async () => {
    if (reports.some((report) => !report.name.trim() || !report.sql.trim())) {
      toast.error('Each query needs a name and SQL');
      return;
    }
    if (presets.some((item) => !item.label.trim() || !item.columnsText.trim())) {
      toast.error('Each column preset needs a name and at least one column');
      return;
    }
    setSaving(true);
    try {
      const response = await api.put<{
        reports: PendencyReport[];
        jobs: PendencyJob[];
        detail?: DetailQuery;
        presets?: ColumnPreset[];
      }>('/pendency', {
        reports,
        detail,
        presets: presets.map((item) => ({
          id: item.id,
          label: item.label,
          columns: item.columnsText.split(/[\s,]+/).filter(Boolean),
        })),
      });
      setReports(response.data.reports);
      setDetail({ ...blankDetail(), ...(response.data.detail || {}) });
      setPresets(
        (response.data.presets || []).map((item) => ({
          id: item.id,
          label: item.label,
          columnsText: item.columns.join(', '),
        }))
      );
      setJobs(response.data.jobs || []);
      toast.success('UDP Pendency saved');
    } catch (err: any) {
      toast.error(err?.response?.data?.error || 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  if (loading || loadError) return <LoadNotice loading={loading} error={loadError} onRetry={load} />;

  return (
    <div className="card p-5 space-y-4">
      <div>
        <div className="section-title">UDP Pendency</div>
        <div className="text-xs text-slate-500 mt-1">
          Each query is a single SELECT. Turn a query off to hide it on UDP Pendency. Refresh interval is in seconds;
          0 refreshes only when someone clicks Refresh. The order list opened from a remark uses the detail query
          below. Leave that SQL empty to keep using the summary query’s table. Use <span className="font-mono">:remark</span>{' '}
          for the clicked remark. Column presets are the buttons above that order list. ALL always shows every column.
          Leave “Limit the button to the clicked row” on when that job’s select returns the same columns, such as
          REMARKS and OWNER.
        </div>
      </div>
      <div className="border border-slate-200 rounded-lg p-3 space-y-2">
        <div className="font-semibold text-sm text-slate-800">Order detail query</div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="label">Name</label>
            <input className="input" value={detail.name} onChange={(event) => setDetail({ ...detail, name: event.target.value })} />
          </div>
          <div>
            <label className="label">Refresh interval (sec)</label>
            <input
              className="input"
              type="number"
              min={0}
              value={detail.refreshSeconds || 0}
              onChange={(event) => setDetail({ ...detail, refreshSeconds: Number(event.target.value) || 0 })}
            />
          </div>
        </div>
        <div>
          <label className="label">SQL</label>
          <textarea
            className="input font-mono text-xs min-h-[7rem]"
            placeholder="SELECT * FROM UDP_ORDER_WF_STUCK WHERE REMARKS = :remark"
            value={detail.sql}
            onChange={(event) => setDetail({ ...detail, sql: event.target.value })}
          />
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          <input
            type="checkbox"
            checked={detail.enabled !== false}
            onChange={(event) => setDetail({ ...detail, enabled: event.target.checked })}
          />
          Enabled
        </label>
      </div>
      <div className="border border-slate-200 rounded-lg p-3 space-y-2">
        <div className="font-semibold text-sm text-slate-800">Column presets</div>
        <div className="text-xs text-slate-500">
          SMART, BDER, SIEBEL, FX, and ERROR show only the columns listed here. Separate names with commas. A name that
          is not in the query result is skipped. ALL is not listed because it always shows every column.
        </div>
        {presets.map((item, index) => (
          <div key={item.id || index} className="grid grid-cols-[8rem_1fr_auto] gap-2 items-start">
            <div>
              <label className="label">Button</label>
              <input
                className="input"
                value={item.label}
                onChange={(event) =>
                  setPresets((current) =>
                    current.map((row, i) => (i === index ? { ...row, label: event.target.value } : row))
                  )
                }
              />
            </div>
            <div>
              <label className="label">Columns</label>
              <input
                className="input font-mono text-xs"
                value={item.columnsText}
                onChange={(event) =>
                  setPresets((current) =>
                    current.map((row, i) => (i === index ? { ...row, columnsText: event.target.value } : row))
                  )
                }
              />
            </div>
            <button
              className="btn-ghost text-xs mt-5"
              onClick={() => setPresets((current) => current.filter((_, i) => i !== index))}
            >
              <Trash2 size={14} />
            </button>
          </div>
        ))}
        <button
          className="btn-secondary"
          onClick={() => setPresets((current) => [...current, { id: '', label: '', columnsText: '' }])}
        >
          <Plus size={14} /> Add preset
        </button>
      </div>
      {reports.map((report, index) => (
        <div key={report.id || index} className="border border-slate-200 rounded-lg p-3 space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="label">Name</label>
              <input className="input" value={report.name} onChange={(event) => update(index, { name: event.target.value })} />
            </div>
            <div>
              <label className="label">Refresh interval (sec)</label>
              <input
                className="input"
                type="number"
                min={0}
                value={report.refreshSeconds || 0}
                onChange={(event) => update(index, { refreshSeconds: Number(event.target.value) || 0 })}
              />
            </div>
            <div>
              <label className="label">Button label</label>
              <input
                className="input"
                value={report.buttonLabel}
                onChange={(event) => update(index, { buttonLabel: event.target.value })}
              />
            </div>
          </div>
          <div>
            <label className="label">Query</label>
            <textarea
              className="input font-mono text-xs min-h-[7rem]"
              value={report.sql}
              onChange={(event) => update(index, { sql: event.target.value })}
            />
          </div>
          <div className="grid grid-cols-2 gap-2 items-end">
            <div>
              <label className="label">Default Heal SOP</label>
              <select
                className="input"
                value={jobs.some((job) => job.id === report.jobId) ? report.jobId : ''}
                onChange={(event) => update(index, { jobId: event.target.value })}
              >
                <option value="">None — choose on each row</option>
                {jobs.map((job) => (
                  <option key={job.id} value={job.id}>
                    {job.name}
                  </option>
                ))}
              </select>
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-600 pb-2">
              <input
                type="checkbox"
                checked={report.scopeToRow !== false}
                onChange={(event) => update(index, { scopeToRow: event.target.checked })}
              />
              Limit the button to the clicked row
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-600 pb-2">
              <input
                type="checkbox"
                checked={report.enabled !== false}
                onChange={(event) => update(index, { enabled: event.target.checked })}
              />
              Enabled
            </label>
          </div>
          <button
            className="btn-ghost text-xs"
            onClick={() => setReports((current) => current.filter((_, i) => i !== index))}
          >
            <Trash2 size={14} /> Remove query
          </button>
        </div>
      ))}
      <div className="flex items-center gap-2">
        <button className="btn-secondary" onClick={() => setReports((current) => [...current, blank()])}>
          <Plus size={14} /> Add query
        </button>
        <button className="btn-primary" onClick={save} disabled={saving}>
          {saving ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />} Save
        </button>
      </div>
    </div>
  );
}
