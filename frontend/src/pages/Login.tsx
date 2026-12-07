import { FormEvent, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';

export default function Login() {
  const { login, user } = useAuth();
  const { theme, reload } = useTheme();
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);

  if (user) {
    navigate('/dashboard', { replace: true });
  }

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await login(username, password);
      sessionStorage.setItem('udp_tour_after_login', '1');
      try {
        await reload();
      } catch {
        /* theme refresh must not block the tour */
      }
      toast.success('Welcome back!');
      navigate('/dashboard', { replace: true });
    } catch (err: any) {
      sessionStorage.removeItem('udp_tour_after_login');
      toast.error(err?.response?.data?.error || 'Login failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="min-h-screen w-full flex items-center justify-center relative"
      style={{
        backgroundImage: "url('/assets/login-bg.png')",
        backgroundSize: 'cover',
        backgroundPosition: 'center',
      }}
    >
      <div className="absolute inset-0 bg-black/40" />
      <div className="relative z-10 grid md:grid-cols-2 max-w-5xl w-[92%] rounded-3xl overflow-hidden shadow-2xl backdrop-blur-md">
        <div className="hidden md:flex flex-col p-10 text-white bg-gradient-to-br from-black/40 to-black/10">
          <div className="flex items-center gap-3">
            <img src="/assets/amdocs-logo.png" alt="amdocs" className="h-8" />
            <div className="text-lg font-bold tracking-wide">{theme.appName}</div>
          </div>
          <div className="mt-8">
            <div className="text-4xl font-extrabold leading-tight drop-shadow">
              Health check &<br />
              observability<br />
              at a glance.
            </div>
          </div>
          <div className="mt-auto pt-8 flex items-end">
            <img
              src="/assets/amdocs-brand.png"
              className="h-20 w-auto object-contain drop-shadow-[0_2px_10px_rgba(0,0,0,0.55)]"
              alt="amdocs"
            />
          </div>
        </div>

        <div className="bg-white/95 p-8 md:p-10">
          <div className="flex items-center justify-between mb-8">
            <div>
              <div className="text-xs uppercase tracking-widest text-slate-400">Sign in</div>
              <div className="text-2xl font-bold text-slate-800 mt-1">
                Welcome, please login
              </div>
            </div>
            <img src="/assets/airtel-logo.png" alt="tenant" className="h-9 object-contain" />
          </div>

          <form onSubmit={onSubmit} className="space-y-4" autoComplete="off">
            <div>
              <label className="label">Username</label>
              <input
                className="input"
                name="udp-login-user"
                autoComplete="off"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Username"
                required
              />
            </div>
            <div>
              <label className="label">Password</label>
              <div className="relative">
                <input
                  className="input pr-10"
                  name="udp-login-pass"
                  autoComplete="new-password"
                  type={showPw ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Password"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPw((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                >
                  {showPw ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 rounded-lg text-white font-semibold text-sm shadow-lg transition disabled:opacity-70"
              style={{
                background: `linear-gradient(90deg, ${theme.primary}, ${theme.accent})`,
              }}
            >
              {busy ? (
                <span className="inline-flex items-center gap-2 justify-center w-full">
                  <Loader2 className="animate-spin" size={16} /> Signing in...
                </span>
              ) : (
                'Sign in'
              )}
            </button>

          </form>
        </div>
      </div>
    </div>
  );
}
