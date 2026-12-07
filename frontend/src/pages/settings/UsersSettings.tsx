import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { KeyRound, Pencil, Plus, Save, Trash2, Users } from 'lucide-react';
import api from '../../lib/api';
import Modal from '../../components/Modal';
import { ACCESS_AREAS, roleLabel } from '../../lib/access';

interface UserRow {
  id: number;
  username: string;
  full_name?: string;
  role: string;
  areas?: string[];
  must_change_password?: boolean;
  created_at?: string;
}

const empty = { username: '', password: '', role: 'view', full_name: '', areas: [] as string[] };

function roleClass(role: string) {
  if (role === 'admin') return 'bg-red-100 text-red-700';
  if (role === 'full') return 'bg-amber-100 text-amber-800';
  if (role === 'medium') return 'bg-blue-100 text-blue-700';
  return 'bg-slate-100 text-slate-700';
}

export default function UsersSettings() {
  const [items, setItems] = useState<UserRow[]>([]);
  const [form, setForm] = useState<any>(null);
  const [resetFor, setResetFor] = useState<UserRow | null>(null);
  const [resetPassword, setResetPassword] = useState('');

  const load = async () => {
    try {
      const r = await api.get<UserRow[]>('/settings/users');
      setItems(r.data);
    } catch (e: any) {
      toast.error(e?.response?.data?.error || 'Failed to load users (admin only)');
    }
  };
  useEffect(() => {
    load();
  }, []);

  const save = async () => {
    if (!form.username || (!form.id && !form.password)) {
      toast.error('Username and password required');
      return;
    }
    if (form.password && form.password.length < 6) {
      toast.error('Password must be at least 6 characters');
      return;
    }
    if (form.role === 'medium' && (!form.areas || form.areas.length === 0)) {
      toast.error('Pick at least one area this user can change');
      return;
    }
    const payload = {
      username: form.username,
      full_name: form.full_name,
      role: form.role,
      areas: form.role === 'medium' ? form.areas : [],
      ...(form.password ? { password: form.password } : {}),
    };
    try {
      if (form.id) await api.put(`/settings/users/${form.id}`, payload);
      else await api.post('/settings/users', payload);
      toast.success('Saved');
      setForm(null);
      load();
    } catch (e: any) {
      toast.error(e?.response?.data?.error || 'Could not save the user');
    }
  };

  const reset = async () => {
    if (!resetFor) return;
    if (resetPassword.length < 6) {
      toast.error('Password must be at least 6 characters');
      return;
    }
    try {
      await api.put(`/settings/users/${resetFor.id}`, { password: resetPassword });
      toast.success('Password reset. They can sign in with it, and change it later if they want.');
      setResetFor(null);
      setResetPassword('');
      load();
    } catch (e: any) {
      toast.error(e?.response?.data?.error || 'Could not reset the password');
    }
  };

  const del = async (id: number) => {
    if (!confirm('Delete user?')) return;
    try {
      await api.delete(`/settings/users/${id}`);
      load();
    } catch (e: any) {
      toast.error(e?.response?.data?.error || 'Could not delete the user');
    }
  };

  const toggleArea = (id: string) => {
    const areas: string[] = form.areas || [];
    setForm({
      ...form,
      areas: areas.includes(id) ? areas.filter((area) => area !== id) : [...areas, id],
    });
  };

  return (
    <div className="card p-5">
      <div className="flex items-center justify-between mb-4">
        <div>
          <div className="section-title flex items-center gap-2">
            <Users size={18} /> Users
          </div>
          <div className="text-xs text-slate-500 mt-1 max-w-3xl">
            Admin can manage users and every area. Full can change every area except users. Medium can change only the areas you tick. View only can look at the dashboard, SANITY, Solace, and UDP Pendency.
          </div>
        </div>
        <button className="btn-primary" onClick={() => setForm({ ...empty, areas: [] })}>
          <Plus size={14} /> Add User
        </button>
      </div>

      <table className="data">
        <thead>
          <tr>
            <th>Username</th>
            <th>Full Name</th>
            <th>Access</th>
            <th>Created</th>
            <th className="text-right pr-3">Actions</th>
          </tr>
        </thead>
        <tbody>
          {items.length === 0 && (
            <tr>
              <td colSpan={5} className="text-center text-slate-400 py-6">
                No users.
              </td>
            </tr>
          )}
          {items.map((u) => (
            <tr key={u.id}>
              <td className="font-semibold">{u.username}</td>
              <td>{u.full_name}</td>
              <td>
                <div className="flex flex-wrap items-center gap-1">
                  <span className={`text-[10px] font-semibold px-2 py-0.5 rounded ${roleClass(u.role)}`}>
                    {roleLabel(u)}
                  </span>
                  {u.role === 'medium'
                    ? (u.areas || []).map((area) => (
                        <span key={area} className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                          {ACCESS_AREAS.find((item) => item.id === area)?.label || area}
                        </span>
                      ))
                    : null}
                </div>
              </td>
              <td className="text-xs text-slate-400">{u.created_at ? new Date(u.created_at).toISOString() : ''}</td>
              <td className="text-right whitespace-nowrap">
                <button className="btn-secondary" onClick={() => setForm({ ...u, password: '', areas: u.areas || [] })}>
                  <Pencil size={12} /> Edit
                </button>
                <button
                  className="btn-secondary ml-1"
                  onClick={() => {
                    setResetPassword('');
                    setResetFor(u);
                  }}
                >
                  <KeyRound size={12} /> Reset password
                </button>
                <button className="btn-danger ml-1" onClick={() => del(u.id)}>
                  <Trash2 size={12} /> Delete
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <Modal open={!!form} onClose={() => setForm(null)} title={form?.id ? 'Edit User' : 'Add User'} width="max-w-3xl">
        {form && (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Username</label>
              <input className="input" autoComplete="off" value={form.username || ''} onChange={(e) => setForm({ ...form, username: e.target.value })} />
            </div>
            <div>
              <label className="label">Full Name</label>
              <input className="input" value={form.full_name || ''} onChange={(e) => setForm({ ...form, full_name: e.target.value })} />
            </div>
            <div className="col-span-2">
              <label className="label">Access</label>
              <select className="input" value={form.role || 'view'} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                <option value="admin">Admin — all rights, including users</option>
                <option value="full">Full — change every area, except users</option>
                <option value="medium">Medium — choose which areas they can change</option>
                <option value="view">View only — look, without changing anything</option>
              </select>
            </div>
            {form.role === 'medium' ? (
              <div className="col-span-2 grid grid-cols-2 gap-2">
                {ACCESS_AREAS.map((area) => (
                  <label key={area.id} className="flex items-start gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={(form.areas || []).includes(area.id)}
                      onChange={() => toggleArea(area.id)}
                    />
                    <span>
                      <span className="font-medium text-slate-800">{area.label}</span>
                      <span className="block text-xs text-slate-500">{area.hint}</span>
                    </span>
                  </label>
                ))}
              </div>
            ) : null}
            <div className="col-span-2">
              <label className="label">
                {form.id ? 'New password (leave blank to keep the current one)' : 'Password'}
              </label>
              <input
                className="input"
                type="password"
                autoComplete="new-password"
                value={form.password || ''}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
              />
              <div className="mt-1 text-xs text-slate-500">
                They can sign in with this password and keep it. Change password in the account menu is always available.
              </div>
            </div>
            <div className="col-span-2 flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button className="btn-ghost" onClick={() => setForm(null)}>Cancel</button>
              <button className="btn-primary" onClick={save}><Save size={14} /> Save</button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={!!resetFor} onClose={() => setResetFor(null)} title={`Reset password · ${resetFor?.username || ''}`} width="max-w-md">
        <div className="space-y-3">
          <p className="text-sm text-slate-500">
            Set the password for {resetFor?.full_name || resetFor?.username}. They can sign in with it and keep it, or change it later from the account menu.
          </p>
          <div>
            <label className="label">New password</label>
            <input
              className="input"
              type="password"
              autoComplete="new-password"
              value={resetPassword}
              onChange={(event) => setResetPassword(event.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2">
            <button className="btn-ghost" onClick={() => setResetFor(null)}>Cancel</button>
            <button className="btn-primary" onClick={reset}>
              <KeyRound size={14} /> Reset password
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
