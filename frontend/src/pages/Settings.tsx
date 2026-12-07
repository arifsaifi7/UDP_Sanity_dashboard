import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import OracleSettings from './settings/OracleSettings';
import ScenariosSettings from './settings/ScenariosSettings';
import QueryRepushSettings from './settings/QueryRepushSettings';
import CurlSettings from './settings/CurlSettings';
import ProceduresSettings from './settings/ProceduresSettings';
import LobsSettings from './settings/LobsSettings';
import UsersSettings from './settings/UsersSettings';
import ThemeSettings from './settings/ThemeSettings';
import EmailSettings from './settings/EmailSettings';
import PendencySettings from './settings/PendencySettings';
import OrderLookupSettings from './settings/OrderLookupSettings';
import OrderClearance from './OrderClearance';
import TourSettings from './settings/TourSettings';
import { useAuth } from '../context/AuthContext';
import { canChange, canOpenSettings, isAdmin } from '../lib/access';

const tabs = [
  { to: 'oracle', label: 'Oracle DB', area: 'settings' },
  { to: 'scenarios', label: 'Query Scenarios', area: 'scenarios' },
  { to: 'query-repush', label: 'Query Repush', area: 'repush' },
  { to: 'curls', label: 'Curl Endpoints', area: 'settings' },
  { to: 'procedures', label: 'Procedures', area: 'settings' },
  { to: 'lobs', label: 'LOBs & Actions', area: 'settings' },
  { to: 'users', label: 'Users', admin: true },
  { to: 'pendency', label: 'UDP Pendency', area: 'pendency' },
  { to: 'order-lookup', label: 'Order Lookup', area: 'settings' },
  { to: 'heal-sop', label: 'Heal SOP', area: 'reco' },
  { to: 'email', label: 'Email', area: 'settings' },
  { to: 'theme', label: 'Theme & App', area: 'settings' },
  { to: 'tour', label: 'Tour', admin: true },
];

export default function Settings() {
  const loc = useLocation();
  const { user } = useAuth();
  const visible = tabs.filter((tab) => (tab.admin ? isAdmin(user) : canChange(user, tab.area || '')));
  const first = visible[0]?.to || 'scenarios';
  const onTab = visible.some((tab) => loc.pathname.endsWith(`/${tab.to}`));
  if (!canOpenSettings(user)) return <Navigate to="/dashboard" replace />;
  if (!onTab && !/\/settings\/?$/.test(loc.pathname)) return <Navigate to={`/settings/${first}`} replace />;
  return (
    <div className="max-w-[1600px] mx-auto">
      <div className="mb-4">
        <div className="flex items-center gap-2 text-sm text-slate-500">Configuration</div>
        <h1 className="text-2xl font-bold text-slate-800">Settings</h1>
      </div>

      <div className="flex items-center gap-1 border-b border-slate-200 mb-5 overflow-x-auto scroll-hidden">
        {visible.map((t) => {
          const active = loc.pathname.endsWith(`/${t.to}`);
          return (
            <NavLink
              key={t.to}
              to={t.to}
              className={() =>
                [
                  'relative px-4 py-2.5 text-sm whitespace-nowrap transition-all cursor-pointer -mb-px border-b-[3px]',
                  active
                    ? 'text-brand-primary font-semibold border-brand-primary'
                    : 'text-slate-500 hover:text-slate-800 border-transparent hover:border-slate-200',
                ].join(' ')
              }
              style={active ? { color: 'var(--brand-primary)', borderColor: 'var(--brand-primary)' } : undefined}
            >
              {t.label}
              {active && (
                <span
                  className="absolute inset-x-3 -bottom-[3px] h-[3px] rounded-t-full"
                  style={{
                    background: `linear-gradient(90deg, var(--brand-primary), var(--brand-accent))`,
                  }}
                />
              )}
            </NavLink>
          );
        })}
      </div>

      <Routes>
        <Route index element={<Navigate to={first} replace />} />
        <Route path="oracle" element={<OracleSettings />} />
        <Route path="scenarios" element={<ScenariosSettings />} />
        <Route path="query-repush" element={<QueryRepushSettings />} />
        <Route path="curls" element={<CurlSettings />} />
        <Route path="procedures" element={<ProceduresSettings />} />
        <Route path="lobs" element={<LobsSettings />} />
        <Route path="users" element={<UsersSettings />} />
        <Route path="pendency" element={<PendencySettings />} />
        <Route path="order-lookup" element={<OrderLookupSettings />} />
        <Route path="heal-sop" element={<OrderClearance section="heal" title="Heal SOP" />} />
        <Route path="email" element={<EmailSettings />} />
        <Route path="theme" element={<ThemeSettings />} />
        <Route path="tour" element={<TourSettings />} />
      </Routes>
    </div>
  );
}
