import { FormEvent, useState } from 'react';
import toast from 'react-hot-toast';
import { Loader2 } from 'lucide-react';
import api from '../lib/api';
import { useAuth } from '../context/AuthContext';

export default function ChangePasswordForm({ onDone }: { onDone?: () => void }) {
  const { applySession } = useAuth();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (newPassword.length < 6) {
      toast.error('New password must be at least 6 characters');
      return;
    }
    if (newPassword !== confirm) {
      toast.error('The new passwords do not match');
      return;
    }
    setBusy(true);
    try {
      const response = await api.post('/auth/change-password', { currentPassword, newPassword });
      applySession(response.data.user, response.data.token);
      setCurrentPassword('');
      setNewPassword('');
      setConfirm('');
      toast.success('Password updated');
      onDone?.();
    } catch (err: any) {
      toast.error(err?.response?.data?.error || 'Could not change the password');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={onSubmit} className="space-y-3" autoComplete="off">
      <div>
        <label className="label">Current password</label>
        <input
          className="input"
          type="password"
          autoComplete="current-password"
          value={currentPassword}
          onChange={(event) => setCurrentPassword(event.target.value)}
          required
        />
      </div>
      <div>
        <label className="label">New password</label>
        <input
          className="input"
          type="password"
          autoComplete="new-password"
          value={newPassword}
          onChange={(event) => setNewPassword(event.target.value)}
          required
        />
      </div>
      <div>
        <label className="label">Confirm new password</label>
        <input
          className="input"
          type="password"
          autoComplete="new-password"
          value={confirm}
          onChange={(event) => setConfirm(event.target.value)}
          required
        />
      </div>
      <button className="btn-primary" type="submit" disabled={busy}>
        {busy ? <Loader2 size={14} className="animate-spin" /> : null}
        Save password
      </button>
    </form>
  );
}
