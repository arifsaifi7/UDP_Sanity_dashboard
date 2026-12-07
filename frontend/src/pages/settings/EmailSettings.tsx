import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Mail, Save } from 'lucide-react';
import api from '../../lib/api';

interface EmailStatus {
  configured: boolean;
  smtpHost: string;
  smtpPort: number;
  mailScriptPath: string;
  mailFrom: string;
  mailTo: string;
  mailCc: string;
  mailBcc: string;
  subject: string;
  body: string;
  repeatSeconds: number;
  webhookChat: string;
  webhookUrl: string;
  webhookConfigured: boolean;
}

const empty: EmailStatus = {
  configured: false,
  smtpHost: 'localhost',
  smtpPort: 25,
  mailScriptPath: '/home/brp_user/auto_scripts/utils',
  mailFrom: '',
  mailTo: '',
  mailCc: '',
  mailBcc: '',
  subject: 'UDP Sanity {level}: {query}',
  body: [
    'Query: {query}',
    'Level: {level}',
    'Current value: {value}{unit}',
    'Warning threshold: {warning}',
    'Critical threshold: {critical}',
    'Direction: {direction}',
    '{summary}',
    '{url}',
  ].join('\n'),
  repeatSeconds: 300,
  webhookChat: '',
  webhookUrl: '',
  webhookConfigured: false,
};

interface WebhookTestStatus {
  state: string;
  httpStatus: number | null;
  message: string;
  chat: string;
  updatedAt: string;
}

export default function EmailSettings() {
  const [form, setForm] = useState<EmailStatus>(empty);
  const [busy, setBusy] = useState(false);
  const [testStatus, setTestStatus] = useState<WebhookTestStatus | null>(null);

  useEffect(() => {
    api
      .get<EmailStatus>('/email/status')
      .then((r) => setForm({ ...empty, ...r.data }))
      .catch(() => toast.error('Could not load email settings'));
  }, []);

  const patch = (next: Partial<EmailStatus>) => setForm((cur) => ({ ...cur, ...next }));

  const save = async () => {
    setBusy(true);
    try {
      const r = await api.put<EmailStatus>('/email/config', form);
      setForm({ ...empty, ...r.data });
      toast.success('Email alert saved');
    } catch (e: any) {
      toast.error(e?.response?.data?.error || 'Save failed');
    } finally {
      setBusy(false);
    }
  };

  const testWebhook = async () => {
    setBusy(true);
    try {
      const saved = await api.put<EmailStatus>('/email/config', form);
      setForm({ ...empty, ...saved.data });
      const queued = await api.post<WebhookTestStatus>('/email/webhook-test', undefined, { timeout: 70000 });
      setTestStatus(queued.data);
      if (queued.data.state === 'accepted') toast.success(queued.data.message || 'Teams accepted the test.');
      else toast.error(queued.data.message || 'Teams did not accept the card.');
    } catch (e: any) {
      toast.error(e?.response?.data?.error || e?.message || 'Webhook test failed');
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    try {
      const saved = await api.put<EmailStatus>('/email/config', form);
      setForm({ ...empty, ...saved.data });
      const r = await api.post<{ sent?: string[]; detail?: string }>('/email/test', undefined, { timeout: 45000 });
      const via = r.data.sent?.[0] === 't_mailO' ? 't_mailO.py' : r.data.sent?.[0] || 'mail';
      const where = r.data.detail ? ` (${r.data.detail})` : '';
      toast.success(`Mail server accepted the test for ${saved.data.mailTo} via ${via}${where}`);
    } catch (e: any) {
      toast.error(e?.response?.data?.error || 'Email test failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card p-5 max-w-4xl space-y-4">
      <div className="flex items-center gap-2">
        <Mail size={18} />
        <div className="section-title">Email alerts</div>
      </div>
      <p className="text-xs text-slate-500 leading-relaxed">
        A warning or critical breach sends mail through t_mailO.py when that script
        is on this server. This host does not have it, so set SMTP host to the
        company mail server. localhost port 25 is closed here. Warning and critical
        numbers stay on each query.
        The address, subject, and body are set here. Placeholders: {'{query}'}, {'{level}'},
        {'{value}'}, {'{unit}'}, {'{warning}'}, {'{critical}'}, {'{direction}'}, {'{summary}'},
        {'{count}'}, {'{timestamp}'}, {'{url}'}.
      </p>
      <div className="text-sm">
        {form.configured ? (
          <span className="text-emerald-700 font-medium">Email alert saved</span>
        ) : (
          <span className="text-slate-500">Email alert is not set</span>
        )}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="label">Your email (To)</label>
          <input className="input" value={form.mailTo} onChange={(e) => patch({ mailTo: e.target.value })} />
        </div>
        <div>
          <label className="label">From address</label>
          <input className="input" value={form.mailFrom} onChange={(e) => patch({ mailFrom: e.target.value })} />
        </div>
        <div>
          <label className="label">Cc</label>
          <input className="input" value={form.mailCc} onChange={(e) => patch({ mailCc: e.target.value })} />
        </div>
        <div>
          <label className="label">Bcc</label>
          <input className="input" value={form.mailBcc} onChange={(e) => patch({ mailBcc: e.target.value })} />
        </div>
        <div className="col-span-2">
          <label className="label">Subject</label>
          <input className="input" value={form.subject} onChange={(e) => patch({ subject: e.target.value })} />
        </div>
        <div className="col-span-2">
          <label className="label">t_mailO.py folder</label>
          <input className="input font-mono text-xs" value={form.mailScriptPath} onChange={(e) => patch({ mailScriptPath: e.target.value })} />
        </div>
        <div>
          <label className="label">SMTP host (fallback)</label>
          <input className="input" value={form.smtpHost} onChange={(e) => patch({ smtpHost: e.target.value })} />
        </div>
        <div>
          <label className="label">SMTP port</label>
          <input
            className="input"
            type="number"
            min={1}
            max={65535}
            value={form.smtpPort || 25}
            onChange={(e) => patch({ smtpPort: Number(e.target.value) || 25 })}
          />
        </div>
        <div>
          <label className="label">Repeat every (sec)</label>
          <input
            className="input"
            type="number"
            min={60}
            value={form.repeatSeconds || 300}
            onChange={(e) => patch({ repeatSeconds: Number(e.target.value) || 300 })}
          />
        </div>
      </div>
      <div>
        <label className="label">Email body</label>
        <textarea
          className="input font-mono text-xs min-h-[160px]"
          value={form.body}
          onChange={(e) => patch({ body: e.target.value })}
        />
      </div>
      <div className="rounded-lg border border-slate-200 p-3 space-y-3">
        <div className="text-sm font-semibold text-slate-800">Send webhook alerts to a chat</div>
        <p className="text-xs text-slate-500 leading-relaxed">
          In the Teams chat, open Workflows and choose “Send webhook alerts to a chat”.
          Use Copy webhook link so the whole address is copied, including sig= at the end.
          In the flow trigger, set Who can trigger the flow to Anyone. Send test posts the
          card from the dashboard server. The card shows the click time.
        </p>
        <div className="text-sm">
          {form.webhookConfigured ? (
            <span className="text-emerald-700 font-medium">
              Webhook saved{form.webhookChat ? ` for ${form.webhookChat}` : ''}
            </span>
          ) : (
            <span className="text-slate-500">Teams webhook is not set</span>
          )}
        </div>
        <div>
          <label className="label">Chat name</label>
          <input className="input" value={form.webhookChat} onChange={(e) => patch({ webhookChat: e.target.value })} />
        </div>
        <div>
          <label className="label">Webhook URL</label>
          <textarea
            className="input font-mono text-xs min-h-[72px]"
            autoComplete="off"
            spellCheck={false}
            value={form.webhookUrl}
            placeholder="https://….environment.api.powerplatform.com/…sig="
            onChange={(e) => patch({ webhookUrl: e.target.value.replace(/\s+/g, '') })}
          />
        </div>
        <button className="btn-primary" disabled={busy} onClick={testWebhook}>
          {busy ? 'Sending…' : 'Send test to the chat'}
        </button>
        {testStatus?.message ? (
          <div
            className={`text-sm font-medium ${
              testStatus.state === 'accepted'
                ? 'text-emerald-700'
                : testStatus.state === 'queued' || testStatus.state === 'sending'
                  ? 'text-amber-700'
                  : 'text-red-700'
            }`}
          >
            {testStatus.message}
          </div>
        ) : null}
      </div>
      <div className="flex gap-2">
        <button className="btn-secondary" disabled={busy} onClick={save}>
          <Save size={14} /> Save
        </button>
        <button className="btn-primary" disabled={busy} onClick={test}>
          Send test email
        </button>
      </div>
    </div>
  );
}
