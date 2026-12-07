import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { CheckCircle2, Loader2, Plus, Trash2 } from 'lucide-react';
import api, { requestError } from '../../lib/api';
import LoadNotice from '../../components/LoadNotice';
import { useAuth } from '../../context/AuthContext';

interface TourPerson {
  name: string;
  title: string;
  contribution: string;
  comment: string;
  image: string;
}

interface TourStep {
  title: string;
  body: string;
  image: string;
}

interface TourScreensaver {
  name: string;
  custom: boolean;
  updatedAt: number;
}

interface TourDoc {
  enabled: boolean;
  showEveryLogin: boolean;
  author: TourPerson;
  authors: TourPerson[];
  mentor: TourPerson;
  guidance: TourPerson;
  team: { name: string; contribution: string; comment: string; image: string };
  members: TourPerson[];
  steps: TourStep[];
  screensaver?: TourScreensaver;
}

const emptyPerson = (): TourPerson => ({ name: '', title: '', contribution: '', comment: '', image: '' });

function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('Choose an image file'));
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const max = 720;
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        URL.revokeObjectURL(url);
        reject(new Error('Could not read that image'));
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/jpeg', 0.72));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not read that image'));
    };
    img.src = url;
  });
}

function ImageField({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  return (
    <div className="flex items-center gap-3">
      {value ? <img src={value} alt="" className="h-16 w-16 rounded-lg object-cover bg-slate-100" /> : null}
      <label className="btn-secondary cursor-pointer">
        {value ? 'Change image' : 'Add image'}
        <input
          type="file"
          accept="image/*"
          className="hidden"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            try {
              onChange(await readImage(file));
            } catch (err: any) {
              toast.error(err.message || 'Could not read that image');
            }
          }}
        />
      </label>
      {value ? (
        <button className="btn-ghost" type="button" onClick={() => onChange('')}>
          Remove
        </button>
      ) : null}
    </div>
  );
}

function PersonFields({ person, onChange }: { person: TourPerson; onChange: (next: TourPerson) => void }) {
  return (
    <div>
      <div className="grid grid-cols-2 gap-2 mb-2">
        <input
          className="input"
          placeholder="Name"
          value={person.name}
          onChange={(event) => onChange({ ...person, name: event.target.value })}
        />
        <input
          className="input"
          placeholder="Title"
          value={person.title}
          onChange={(event) => onChange({ ...person, title: event.target.value })}
        />
      </div>
      <textarea
        className="input min-h-[88px] mb-2"
        placeholder="Contribution"
        value={person.contribution}
        onChange={(event) => onChange({ ...person, contribution: event.target.value })}
      />
      <textarea
        className="input min-h-[72px] mb-2"
        placeholder="Comment"
        value={person.comment}
        onChange={(event) => onChange({ ...person, comment: event.target.value })}
      />
      <ImageField value={person.image} onChange={(image) => onChange({ ...person, image })} />
    </div>
  );
}

export default function TourSettings() {
  const { user } = useAuth();
  const [form, setForm] = useState<TourDoc | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    if (user?.role !== 'admin') {
      setLoading(false);
      return;
    }
    setLoadError('');
    api
      .get<TourDoc>('/settings/tour')
      .then((response) => {
        const data = response.data;
        const authors =
          Array.isArray(data.authors) && data.authors.length
            ? data.authors.map((person) => ({ ...emptyPerson(), ...person }))
            : [{ ...emptyPerson(), ...(data.author || {}) }];
        setForm({
          ...data,
          authors,
          author: authors[0],
          mentor: { ...emptyPerson(), ...(data.mentor || {}) },
          guidance: { ...emptyPerson(), ...(data.guidance || {}) },
          team: { name: '', contribution: '', comment: '', image: '', ...(data.team || {}) },
          members: (data.members || []).map((person) => ({ ...emptyPerson(), ...person })),
          steps: data.steps || [],
          screensaver: data.screensaver || { name: 'Amdocs2026.scr', custom: false, updatedAt: 0 },
        });
      })
      .catch((err) => setLoadError(requestError(err, 'Could not load the tour')))
      .finally(() => setLoading(false));
  }, [user]);

  if (user?.role !== 'admin') {
    return <div className="card p-5 text-sm text-slate-600">Only an admin can edit the dashboard tour.</div>;
  }

  if (loading || loadError || !form) return <LoadNotice loading={loading || !form} error={loadError} onRetry={() => window.location.reload()} />;

  const set = (patch: Partial<TourDoc>) => setForm({ ...form, ...patch });

  const uploadScreensaver = async (file?: File) => {
    if (!file) return;
    if (!/\.scr$/i.test(file.name)) {
      toast.error('Choose an .scr screensaver file.');
      return;
    }
    setUploading(true);
    try {
      const body = new FormData();
      body.append('file', file);
      const response = await api.post<TourDoc>('/settings/tour/screensaver', body, { timeout: 180000 });
      setForm(response.data);
      toast.success('Screensaver updated');
    } catch (err: any) {
      toast.error(err?.response?.data?.error || 'Could not use that screensaver');
    } finally {
      setUploading(false);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const response = await api.put<TourDoc>('/settings/tour', form);
      setForm(response.data);
      toast.success('Tour saved');
    } catch (err: any) {
      toast.error(err?.response?.data?.error || 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4 max-w-4xl">
      <div className="card p-5">
        <div className="section-title">Dashboard tour</div>
        <p className="text-xs text-slate-500 mt-1 mb-4">
          This preview opens after a successful login. Edit the guide, the creators, the mentor, guidance, the team, and each member. Photos, contributions, and comments can all be changed later.
        </p>
        <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-800 mr-6">
          <input type="checkbox" checked={form.enabled} onChange={(event) => set({ enabled: event.target.checked })} />
          Show the tour
        </label>
        <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-800">
          <input
            type="checkbox"
            checked={form.showEveryLogin}
            onChange={(event) => set({ showEveryLogin: event.target.checked })}
          />
          Show on every login
        </label>
      </div>

      <div className="card p-5">
        <div className="section-title">First page screensaver</div>
        <p className="text-xs text-slate-500 mt-1 mb-3">
          The tour opens on this screensaver. Choose another .scr file when you want to replace it.
        </p>
        <div className="text-sm font-semibold text-slate-800 mb-3">{form.screensaver?.name || 'Amdocs2026.scr'}</div>
        <label className={`btn-secondary cursor-pointer ${uploading ? 'opacity-60 pointer-events-none' : ''}`}>
          {uploading ? <Loader2 size={14} className="animate-spin" /> : null}
          {uploading ? 'Preparing…' : 'Choose .scr'}
          <input
            type="file"
            accept=".scr"
            className="hidden"
            disabled={uploading}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              uploadScreensaver(file);
            }}
          />
        </label>
      </div>

      <div className="card p-5">
        <div className="section-title mb-3">Guide steps</div>
        <div className="space-y-4">
          {form.steps.map((step, index) => (
            <div key={index} className="rounded-lg border border-slate-200 p-3">
              <div className="flex items-center gap-2 mb-2">
                <span className="text-xs font-semibold text-slate-400">Step {index + 1}</span>
                <button
                  className="btn-ghost !px-2 !py-1 ml-auto"
                  type="button"
                  onClick={() => set({ steps: form.steps.filter((_, item) => item !== index) })}
                >
                  <Trash2 size={14} />
                </button>
              </div>
              <input
                className="input mb-2"
                placeholder="Title"
                value={step.title}
                onChange={(event) => {
                  const steps = form.steps.slice();
                  steps[index] = { ...step, title: event.target.value };
                  set({ steps });
                }}
              />
              <textarea
                className="input min-h-[88px] mb-2"
                placeholder="What should this step say?"
                value={step.body}
                onChange={(event) => {
                  const steps = form.steps.slice();
                  steps[index] = { ...step, body: event.target.value };
                  set({ steps });
                }}
              />
              <ImageField
                value={step.image || ''}
                onChange={(image) => {
                  const steps = form.steps.slice();
                  steps[index] = { ...step, image };
                  set({ steps });
                }}
              />
            </div>
          ))}
        </div>
        <button
          className="btn-secondary mt-3"
          type="button"
          onClick={() => set({ steps: [...form.steps, { title: '', body: '', image: '' }] })}
        >
          <Plus size={14} /> Add step
        </button>
      </div>

      <div className="card p-5">
        <div className="section-title mb-3">Creators</div>
        <div className="space-y-4">
          {form.authors.map((person, index) => (
            <div key={index} className="rounded-lg border border-slate-200 p-3">
              <div className="flex justify-end mb-2">
                <button
                  className="btn-ghost !px-2 !py-1"
                  type="button"
                  onClick={() => {
                    const authors = form.authors.filter((_, item) => item !== index);
                    set({ authors, author: authors[0] || emptyPerson() });
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </div>
              <PersonFields
                person={person}
                onChange={(next) => {
                  const authors = form.authors.slice();
                  authors[index] = next;
                  set({ authors, author: authors[0] || emptyPerson() });
                }}
              />
            </div>
          ))}
        </div>
        <button
          className="btn-secondary mt-3"
          type="button"
          onClick={() => set({ authors: [...form.authors, emptyPerson()] })}
        >
          <Plus size={14} /> Add creator
        </button>
      </div>

      <div className="card p-5">
        <div className="section-title mb-3">Mentor</div>
        <PersonFields person={form.mentor} onChange={(mentor) => set({ mentor })} />
      </div>

      <div className="card p-5">
        <div className="section-title mb-3">Guidance</div>
        <PersonFields person={form.guidance} onChange={(guidance) => set({ guidance })} />
      </div>

      <div className="card p-5">
        <div className="section-title mb-3">Team</div>
        <input
          className="input mb-2"
          placeholder="Team name"
          value={form.team.name}
          onChange={(event) => set({ team: { ...form.team, name: event.target.value } })}
        />
        <textarea
          className="input min-h-[88px] mb-2"
          placeholder="Contribution"
          value={form.team.contribution || ''}
          onChange={(event) => set({ team: { ...form.team, contribution: event.target.value } })}
        />
        <textarea
          className="input min-h-[88px] mb-3"
          placeholder="Comment"
          value={form.team.comment}
          onChange={(event) => set({ team: { ...form.team, comment: event.target.value } })}
        />
        <ImageField value={form.team.image} onChange={(image) => set({ team: { ...form.team, image } })} />
      </div>

      <div className="card p-5">
        <div className="section-title mb-3">Team members</div>
        <div className="space-y-4">
          {form.members.map((member, index) => (
            <div key={index} className="rounded-lg border border-slate-200 p-3">
              <div className="flex justify-end mb-2">
                <button
                  className="btn-ghost !px-2 !py-1"
                  type="button"
                  onClick={() => set({ members: form.members.filter((_, item) => item !== index) })}
                >
                  <Trash2 size={14} />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2 mb-2">
                <input
                  className="input"
                  placeholder="Name"
                  value={member.name}
                  onChange={(event) => {
                    const members = form.members.slice();
                    members[index] = { ...member, name: event.target.value };
                    set({ members });
                  }}
                />
                <input
                  className="input"
                  placeholder="Role"
                  value={member.title}
                  onChange={(event) => {
                    const members = form.members.slice();
                    members[index] = { ...member, title: event.target.value };
                    set({ members });
                  }}
                />
              </div>
              <textarea
                className="input min-h-[72px] mb-2"
                placeholder="Contribution"
                value={member.contribution}
                onChange={(event) => {
                  const members = form.members.slice();
                  members[index] = { ...member, contribution: event.target.value };
                  set({ members });
                }}
              />
              <textarea
                className="input min-h-[72px] mb-2"
                placeholder="Comment"
                value={member.comment}
                onChange={(event) => {
                  const members = form.members.slice();
                  members[index] = { ...member, comment: event.target.value };
                  set({ members });
                }}
              />
              <ImageField
                value={member.image}
                onChange={(image) => {
                  const members = form.members.slice();
                  members[index] = { ...member, image };
                  set({ members });
                }}
              />
            </div>
          ))}
        </div>
        <button className="btn-secondary mt-3" type="button" onClick={() => set({ members: [...form.members, emptyPerson()] })}>
          <Plus size={14} /> Add member
        </button>
      </div>

      <button className="btn-primary" onClick={save} disabled={saving}>
        {saving ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />} Save tour
      </button>
    </div>
  );
}
