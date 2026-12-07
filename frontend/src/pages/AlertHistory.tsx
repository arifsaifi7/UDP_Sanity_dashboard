import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { History, Mail, RefreshCcw, RotateCcw } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../lib/api';

interface AlertRow {
  id: string;
  created_at: string;
  scenario_name: string;
  category: string;
  level: string;
  channel: string;
  status: string;
  subject: string;
  recipients: string;
  detail: string;
  value: string;
}

function when(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value || '';
  return date.toLocaleString('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export default function AlertHistory() {
  const navigate = useNavigate();
  const [rows, setRows] = useState<AlertRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [sending, setSending] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const response = await api.get<AlertRow[]>('/alerts');
      setRows(Array.isArray(response.data) ? response.data : []);
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Could not load alert history');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (!rows.some((row) => row.status === 'queued' || row.status === 'sending')) return undefined;
    const timer = setInterval(() => {
      api
        .get<AlertRow[]>('/alerts')
        .then((response) => {
          if (Array.isArray(response.data)) setRows(response.data);
        })
        .catch(() => {});
    }, 3000);
    return () => clearInterval(timer);
  }, [rows]);

  const retryAlert = async (row: AlertRow) => {
    setSending(`retry:${row.id}`);
    try {
      await api.post(`/alerts/${row.id}/retry`);
      toast.success('Alert queued. The dashboard server will post it to Teams.');
      await load();
    } catch (e: any) {
      toast.error(e?.response?.data?.error || 'Could not queue the alert');
    } finally {
      setSending('');
    }
  };

  const sendEmail = async (row: AlertRow) => {
    setSending(`email:${row.id}`);
    try {
      await api.post(`/alerts/${row.id}/email`, undefined, { timeout: 45000 });
      toast.success(`Email sent for ${row.scenario_name || 'this alert'}`);
      await load();
    } catch (e: any) {
      toast.error(e?.response?.data?.error || 'Could not send the email');
    } finally {
      setSending('');
    }
  };

  return (
    <div className="max-w-[1600px] mx-auto space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <button className="text-sm text-slate-500 hover:text-slate-800" onClick={() => navigate('/dashboard')}>
            Dashboard
          </button>
          <h1 className="text-2xl font-bold text-slate-800 flex items-center gap-2">
            <History size={22} /> Alert History
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Email and Teams alerts are kept here. Retry Alert queues the Teams message again for the dashboard server. Send email uses Settings → Email.
          </p>
        </div>
        <button className="btn-secondary" onClick={load} disabled={loading}>
          <RefreshCcw size={14} className={loading ? 'animate-spin' : ''} /> Refresh
        </button>
      </div>

      <div className="card p-0 overflow-hidden">
        {error ? (
          <div className="p-4 text-sm text-red-700">{error}</div>
        ) : loading && rows.length === 0 ? (
          <div className="p-4 text-sm text-slate-500">Loading alert history…</div>
        ) : rows.length === 0 ? (
          <div className="p-4 text-sm text-slate-500">
            No alerts yet. A warning or critical alert is added when email or Teams is posted.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="data">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Scenario</th>
                  <th>Level</th>
                  <th>Via</th>
                  <th>Status</th>
                  <th>Value</th>
                  <th>Subject</th>
                  <th>Sent to</th>
                  <th className="text-right pr-3">Action</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td className="whitespace-nowrap text-xs">{when(row.created_at)}</td>
                    <td>
                      <div className="font-semibold text-slate-800">{row.scenario_name || 'Alert'}</div>
                      <div className="text-xs text-slate-500">{row.category}</div>
                    </td>
                    <td className="capitalize">{row.level || '—'}</td>
                    <td className="capitalize">{row.channel === 'webhook' ? 'Teams' : row.channel || '—'}</td>
                    <td>
                      <span
                        className={
                          row.status === 'sent'
                            ? 'text-emerald-700'
                            : row.status === 'queued' || row.status === 'sending'
                              ? 'text-amber-700'
                              : 'text-red-700'
                        }
                      >
                        {row.status === 'sent'
                          ? 'Sent'
                          : row.status === 'queued'
                            ? 'Queued'
                            : row.status === 'sending'
                              ? 'Sending'
                              : 'Failed'}
                      </span>
                      {row.detail ? <div className="text-xs text-slate-500 max-w-[220px]">{row.detail}</div> : null}
                    </td>
                    <td>{row.value || '—'}</td>
                    <td className="max-w-[240px]">
                      <div className="truncate" title={row.subject}>{row.subject || '—'}</div>
                    </td>
                    <td className="text-xs max-w-[180px] truncate" title={row.recipients}>{row.recipients || '—'}</td>
                    <td className="text-right">
                      <div className="inline-flex flex-col items-end gap-1">
                        <button
                          className="btn-secondary"
                          disabled={sending === `retry:${row.id}`}
                          onClick={() => retryAlert(row)}
                        >
                          <RotateCcw size={12} /> {sending === `retry:${row.id}` ? 'Queuing…' : 'Retry Alert'}
                        </button>
                        <button
                          className="btn-secondary"
                          disabled={sending === `email:${row.id}`}
                          onClick={() => sendEmail(row)}
                        >
                          <Mail size={12} /> {sending === `email:${row.id}` ? 'Sending…' : 'Send email'}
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
}
