import { useEffect, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  Layers,
  Repeat,
  Workflow,
  ShieldCheck,
  Activity,
  Bell,
  ListTodo,
  Settings as SettingsIcon,
  BarChart3,
  ChevronDown,
  ExternalLink,
  LogOut,
  User as UserIcon,
  KeyRound,
  Compass,
} from 'lucide-react';
import { useConnections } from '../context/ConnectionContext';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import api from '../lib/api';
import { canChange, canOpenSettings, isAdmin, roleLabel } from '../lib/access';
import ChangePasswordForm from './ChangePasswordForm';
import Modal from './Modal';

function isOcpLink(label: string) {
  return /ocp/i.test(label || '');
}

export default function Header() {
  const { active, connections, setActive, repushConnection, setRepushId } = useConnections();
  const { user, logout } = useAuth();
  const { theme } = useTheme();
  const savedName = (theme.appName || '').trim();
  const productName =
    !savedName || savedName === 'UDP PLATFORM' || /sanity dashboard/i.test(savedName)
      ? 'UDP UNIFIED DUNNING PLATFORM'
      : savedName;
  const navigate = useNavigate();
  const location = useLocation();
  const admin = isAdmin(user);
  const showReco = canChange(user, 'reco');
  const showRepush = canChange(user, 'repush');
  const showAutomation = canChange(user, 'automation');
  const showSettings = canOpenSettings(user);
  const canSettings = canChange(user, 'settings');
  const onRepush = location.pathname.startsWith('/transaction-repush');
  const onBillFeed =
    (location.pathname === '/dashboard' || location.pathname === '/alert-states') &&
    /bill[\s_-]*feed/i.test(new URLSearchParams(location.search).get('category') || '');
  const [openDb, setOpenDb] = useState(false);
  const [ocpLinks, setOcpLinks] = useState<Array<{ id: string; label: string; url: string; color?: string }>>([]);
  const [openRepushDb, setOpenRepushDb] = useState(false);
  const [openUser, setOpenUser] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);

  const initials = (user?.full_name || user?.username || 'A')
    .split(' ')
    .map((s) => s[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  useEffect(() => {
    api
      .get<Array<{ id: string; label: string; url: string; color?: string }>>('/settings/links')
      .then((response) => setOcpLinks((response.data || []).filter((link) => isOcpLink(link.label) && link.url)))
      .catch(() => setOcpLinks([]));
  }, [location.pathname]);

  return (
    <header
      className="app-header text-white sticky top-0 z-30"
      style={{
        background: `linear-gradient(90deg, ${theme.headerFrom} 0%, ${theme.headerTo} 55%, #3a0b4a 100%)`,
      }}
    >
      <div className="w-full min-w-0 flex items-center gap-2 px-3 h-16">
        <div className="flex items-center gap-2 min-w-0 max-w-[34rem] shrink">
          <img src="/assets/amdocs-logo.png" alt="brand" className="h-8 w-8 shrink-0" />
          <span
            className="min-w-0 truncate font-bold tracking-wide text-lg uppercase bg-clip-text text-transparent"
            style={{
              backgroundImage:
                'linear-gradient(90deg, #f7a800 0%, #f26522 40%, #e6007e 100%)',
              WebkitBackgroundClip: 'text',
              WebkitTextFillColor: 'transparent',
            }}
            title={productName}
          >
            {productName}
          </span>
        </div>

        <nav className="flex-1 min-w-0 flex items-center justify-center gap-0.5">
          <NavItem
            to="/dashboard"
            icon={<LayoutDashboard size={16} />}
            label="Dashboard"
            active={location.pathname === '/dashboard' && !onBillFeed}
          />
          <NavItem
            to="/alert-states"
            icon={<Bell size={16} />}
            label="Alert States"
            active={location.pathname === '/alert-states' && !onBillFeed}
          />
          {showReco ? <NavItem to="/order-clearance" icon={<Layers size={16} />} label="Reco and Healing" /> : null}
          {showRepush ? <NavItem to="/transaction-repush" icon={<Repeat size={16} />} label="Transaction repush" /> : null}
          {showAutomation ? <NavItem to="/automation" icon={<Workflow size={16} />} label="AUTOMATION" /> : null}
          <NavItem to="/sanity" icon={<ShieldCheck size={16} />} label="SANITY" />
          <NavItem to="/solace" icon={<Activity size={16} />} label="Solace Health" />
          <NavItem to="/udp-pendency" icon={<ListTodo size={16} />} label="UDP Pendency" />
        </nav>

        <div className="flex items-center gap-1.5 min-w-0 shrink">
          <NavItem
            to="/alert-states?category=BILL_FEED"
            icon={<BarChart3 size={16} />}
            label="Bill Feed"
            active={onBillFeed}
          />
          {ocpLinks.map((link) => (
            <a
              key={link.id}
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              title={link.url}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-sm font-semibold text-white min-w-0 max-w-[14rem]"
              style={{ background: link.color || '#e60023' }}
            >
              <ExternalLink size={14} className="shrink-0" />
              <span className="truncate">{link.label}</span>
            </a>
          ))}
          {showSettings ? <NavItem to="/settings" icon={<SettingsIcon size={16} />} label="Settings" /> : null}
          <div className="relative">
            <button
              onClick={() => {
                if (!canSettings) return;
                setOpenDb((v) => !v);
                setOpenRepushDb(false);
              }}
                className="env-pill hover:brightness-110 max-w-[8rem] min-w-0"
                title={active ? `${active.name} ${active.host}:${active.port}/${active.service_name}` : 'No active DB'}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                <span className="truncate">{active ? active.name : 'No DB'}</span>
                {canSettings ? <ChevronDown size={12} className="shrink-0" /> : null}
            </button>
            {canSettings && openDb && (
              <div className="absolute right-0 mt-2 w-64 bg-white rounded-xl shadow-2xl text-slate-800 py-2 z-40 animate-floatUp">
                <div className="px-3 py-1.5 text-[11px] uppercase tracking-wider text-slate-400">
                  Switch Active DB
                </div>
                {connections.length === 0 && (
                  <div className="px-3 py-2 text-xs text-slate-500">
                    No connections configured. Add one in Settings.
                  </div>
                )}
                {connections.map((c) => (
                  <button
                    key={c.id}
                    onClick={async () => {
                      await setActive(c.id);
                      setOpenDb(false);
                    }}
                    className={`w-full text-left px-3 py-2 text-sm hover:bg-slate-50 flex items-center justify-between ${
                      c.is_active ? 'text-brand-primary font-semibold' : ''
                    }`}
                    style={c.is_active ? { color: theme.primary } : undefined}
                  >
                    <span>{c.name}</span>
                    <span className="text-[11px] text-slate-400">
                      {c.host}:{c.port}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {onRepush && (
            <div className="relative">
              <button
                onClick={() => {
                  setOpenRepushDb((v) => !v);
                  setOpenDb(false);
                }}
                className="env-pill hover:brightness-110 max-w-[8.5rem] min-w-0"
                title={repushConnection ? `Repush: ${repushConnection.name} ${repushConnection.host}:${repushConnection.port}/${repushConnection.service_name}` : 'Database for Transaction repush only'}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                <span className="truncate">{repushConnection ? repushConnection.name : 'Repush DB'}</span>
                <ChevronDown size={12} className="shrink-0" />
              </button>
              {openRepushDb && (
                <div className="absolute right-0 mt-2 w-72 bg-white rounded-xl shadow-2xl text-slate-800 py-2 z-40">
                  <div className="px-3 py-1.5 text-[11px] uppercase tracking-wider text-slate-400">
                    Transaction repush DB
                  </div>
                  <div className="px-3 pb-2 text-[11px] text-slate-500">
                    Used only on this page. Other pages keep their own database.
                  </div>
                  {connections.length === 0 && (
                    <div className="px-3 py-2 text-xs text-slate-500">
                      No connections configured. Add one in Settings.
                    </div>
                  )}
                  {connections.map((c) => (
                    <button
                      key={c.id}
                      onClick={() => {
                        setRepushId(c.id);
                        setOpenRepushDb(false);
                      }}
                      className={`w-full text-left px-3 py-2 text-sm hover:bg-slate-50 flex items-center justify-between ${
                        c.id === repushConnection?.id ? 'text-brand-primary font-semibold' : ''
                      }`}
                      style={c.id === repushConnection?.id ? { color: theme.primary } : undefined}
                    >
                      <span>{c.name}</span>
                      <span className="text-[11px] text-slate-400">{c.host}:{c.port}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <img
            src="/assets/airtel-logo.png"
            alt="tenant"
            className="h-8 w-auto max-w-[4.5rem] object-contain select-none shrink-0"
            style={{ filter: 'url(#remove-white)' }}
          />

          <div className="relative">
            <button
              onClick={() => setOpenUser((v) => !v)}
              className="flex items-center gap-1.5 pl-1 pr-2 py-1 rounded-full bg-white/10 hover:bg-white/15 transition min-w-0 max-w-[9rem]"
            >
              <span
                className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold shrink-0"
                style={{
                  background: `linear-gradient(135deg, ${theme.primary}, ${theme.accent})`,
                }}
              >
                {initials}
              </span>
              <div className="text-left leading-tight min-w-0">
                <div className="text-xs font-semibold truncate">{user?.full_name || user?.username}</div>
                <div className="text-[10px] uppercase tracking-wider text-white/60 truncate">
                  {roleLabel(user)}
                </div>
              </div>
              <ChevronDown size={12} className="shrink-0" />
            </button>
            {openUser && (
              <div className="absolute right-0 mt-2 w-56 bg-white rounded-xl shadow-2xl text-slate-800 py-1.5 z-40 animate-floatUp">
                <div className="px-3 py-2 border-b border-slate-100">
                  <div className="text-sm font-semibold">{user?.full_name || user?.username}</div>
                  <div className="text-[11px] text-slate-500">
                    {user?.username} · {roleLabel(user)}
                  </div>
                </div>
                <button
                  onClick={() => {
                    setOpenUser(false);
                    window.dispatchEvent(new Event('udp-open-tour'));
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-slate-50"
                >
                  <Compass size={14} /> Tour preview
                </button>
                {admin ? (
                  <button
                    onClick={() => {
                      setOpenUser(false);
                      navigate('/settings/tour');
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-slate-50"
                  >
                    <SettingsIcon size={14} /> Edit tour
                  </button>
                ) : null}
                {admin ? (
                  <button
                    onClick={() => {
                      setOpenUser(false);
                      navigate('/settings/users');
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-slate-50"
                  >
                    <UserIcon size={14} /> Manage Users
                  </button>
                ) : null}
                {canSettings ? (
                  <button
                    onClick={() => {
                      setOpenUser(false);
                      navigate('/settings/theme');
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-slate-50"
                  >
                    <KeyRound size={14} /> Theme &amp; App
                  </button>
                ) : null}
                <button
                  onClick={() => {
                    setOpenUser(false);
                    setPasswordOpen(true);
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-slate-50"
                >
                  <KeyRound size={14} /> Change password
                </button>
                <div className="border-t border-slate-100 my-1" />
                <button
                  onClick={() => {
                    setOpenUser(false);
                    logout();
                    navigate('/login');
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-sm text-red-600 hover:bg-red-50"
                >
                  <LogOut size={14} /> Logout
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
      <Modal open={passwordOpen} onClose={() => setPasswordOpen(false)} title="Change password" width="max-w-md">
        <ChangePasswordForm onDone={() => setPasswordOpen(false)} />
      </Modal>
    </header>
  );
}

function NavItem({
  to,
  icon,
  label,
  active,
}: {
  to: string;
  icon: React.ReactNode;
  label: string;
  active?: boolean;
}) {
  const on = (isActive: boolean) => active ?? isActive;
  return (
    <NavLink
      to={to}
      data-tour={to.includes('?') ? undefined : to}
      title={label}
      end={to === '/dashboard'}
      className={({ isActive }) =>
        `flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-sm min-w-0 transition-all ${
          on(isActive)
            ? 'text-white font-semibold shadow-[0_6px_18px_rgba(230,0,35,0.45)]'
            : 'text-white/75 hover:text-white hover:bg-white/5'
        }`
      }
      style={({ isActive }) =>
        on(isActive)
          ? { background: 'linear-gradient(90deg, #e60023, #ff6f00)' }
          : undefined
      }
    >
      <span className="shrink-0">{icon}</span>
      <span className="truncate">{label}</span>
    </NavLink>
  );
}
