import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { ExternalLink, Palette, Plus, Save, Trash2 } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import api from '../../lib/api';

interface QuickLink {
  id: string;
  label: string;
  url: string;
  color?: string;
}

const LINK_TAB_COLORS = ['#e60023', '#ff6f00', '#0f766e', '#2563eb', '#7c3aed', '#db2777', '#15803d', '#b45309'];

export default function ThemeSettings() {
  const { theme, setTheme } = useTheme();
  const [form, setForm] = useState(theme);

  const save = async () => {
    try {
      await setTheme(form);
      toast.success('Theme updated');
    } catch (e: any) {
      toast.error(e?.response?.data?.error || 'Save failed');
    }
  };

  return (
    <div className="card p-5 max-w-4xl">
      <div className="flex items-center gap-2 mb-2">
        <Palette size={18} />
        <div className="section-title">Theme &amp; App Branding</div>
      </div>
      <div className="text-xs text-slate-500 mb-4">
        Rebrand the header, colours, and app title. Applied instantly.
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="label">App Name</label>
          <input className="input" value={form.appName} onChange={(e) => setForm({ ...form, appName: e.target.value })} />
        </div>
        <div>
          <label className="label">Tenant Key</label>
          <input className="input" value={form.tenant} onChange={(e) => setForm({ ...form, tenant: e.target.value })} />
        </div>

        <ColorField label="Primary" value={form.primary} onChange={(v) => setForm({ ...form, primary: v })} />
        <ColorField label="Accent" value={form.accent} onChange={(v) => setForm({ ...form, accent: v })} />
        <ColorField label="Header From" value={form.headerFrom} onChange={(v) => setForm({ ...form, headerFrom: v })} />
        <ColorField label="Header To" value={form.headerTo} onChange={(v) => setForm({ ...form, headerTo: v })} />
      </div>

      <div className="mt-6 border border-slate-100 rounded-xl p-4 bg-slate-50">
        <div className="text-xs text-slate-500 mb-2">Preview</div>
        <div className="rounded-lg overflow-hidden shadow">
          <div
            className="h-12 flex items-center px-4 text-white font-bold text-sm"
            style={{ background: `linear-gradient(90deg, ${form.headerFrom}, ${form.headerTo})` }}
          >
            {form.appName}
          </div>
          <div className="bg-white p-4 flex items-center gap-3">
            <button
              className="px-4 py-2 rounded-lg text-white text-sm font-semibold"
              style={{ background: `linear-gradient(90deg, ${form.primary}, ${form.accent})` }}
            >
              Primary CTA
            </button>
            <span className="text-xs text-slate-500">Buttons and highlights use these colours.</span>
          </div>
        </div>
      </div>

      <div className="mt-4 flex justify-end">
        <button className="btn-primary" onClick={save}>
          <Save size={14} /> Save Theme
        </button>
      </div>

      <DashboardLinks />
    </div>
  );
}

function DashboardLinks() {
  const [links, setLinks] = useState<QuickLink[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get<QuickLink[]>('/settings/links')
      .then((r) => setLinks(Array.isArray(r.data) ? r.data : []))
      .catch(() => setLinks([]));
  }, []);

  const persist = async (next: QuickLink[], okMessage: string) => {
    setBusy(true);
    try {
      const r = await api.put<QuickLink[]>('/settings/links', { links: next });
      setLinks(r.data);
      toast.success(okMessage);
    } catch (e: any) {
      toast.error(e?.response?.data?.error || 'Could not save links');
    } finally {
      setBusy(false);
    }
  };

  const saveLinks = () => persist(links, 'Dashboard links saved');

  const removeLink = (i: number) => {
    const next = links.filter((_, idx) => idx !== i);
    setLinks(next);
    const removed = links[i];
    if (removed?.label && removed?.url) persist(next, 'Link deleted');
  };

  return (
    <div className="mt-6 border border-slate-100 rounded-xl p-4">
      <div className="flex items-center gap-2 mb-1">
        <ExternalLink size={16} />
        <div className="font-semibold text-slate-800">Dashboard links</div>
      </div>
      <p className="text-xs text-slate-500 mb-3">
        Change the label, URL, or color, then Save links. Delete removes that tab immediately.
        Each saved link is a different color on the dashboard.
      </p>
      <div className="space-y-2">
        {links.map((link, i) => (
          <div key={link.id} className="grid grid-cols-12 gap-2 items-center">
            <input
              type="color"
              className="col-span-1 h-9 w-full rounded-lg border border-slate-200 cursor-pointer"
              value={link.color || LINK_TAB_COLORS[i % LINK_TAB_COLORS.length]}
              title="Tab color"
              onChange={(e) =>
                setLinks(links.map((item, idx) => (idx === i ? { ...item, color: e.target.value } : item)))
              }
            />
            <input
              className="input col-span-3"
              value={link.label}
              placeholder="Label"
              onChange={(e) =>
                setLinks(links.map((item, idx) => (idx === i ? { ...item, label: e.target.value } : item)))
              }
            />
            <input
              className="input col-span-6"
              value={link.url}
              placeholder="https://example.com"
              onChange={(e) =>
                setLinks(links.map((item, idx) => (idx === i ? { ...item, url: e.target.value } : item)))
              }
            />
            <button
              type="button"
              className="btn-danger col-span-2 justify-center"
              disabled={busy}
              onClick={() => removeLink(i)}
            >
              <Trash2 size={14} /> Delete
            </button>
          </div>
        ))}
      </div>
      <div className="mt-3 flex items-center justify-between">
        <button
          type="button"
          className="btn-secondary"
          onClick={() =>
            setLinks([
              ...links,
              {
                id: `new-${Date.now()}`,
                label: '',
                url: '',
                color: LINK_TAB_COLORS[links.length % LINK_TAB_COLORS.length],
              },
            ])
          }
        >
          <Plus size={14} /> Add link
        </button>
        <button type="button" className="btn-primary" disabled={busy} onClick={saveLinks}>
          <Save size={14} /> Save links
        </button>
      </div>
    </div>
  );
}

function ColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div>
      <label className="label">{label}</label>
      <div className="flex items-center gap-2">
        <input
          type="color"
          className="w-10 h-9 rounded-lg border border-slate-200 cursor-pointer"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        <input className="input" value={value} onChange={(e) => onChange(e.target.value)} />
      </div>
    </div>
  );
}
