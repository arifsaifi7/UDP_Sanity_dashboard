import { useEffect, type ReactElement } from 'react';
import { Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import AlertStates from './pages/AlertStates';
import OrderClearance from './pages/OrderClearance';
import TransactionRepush from './pages/TransactionRepush';
import Automation from './pages/Automation';
import Sanity from './pages/Sanity';
import SolaceHealth from './pages/SolaceHealth';
import UdpPendency from './pages/UdpPendency';
import Settings from './pages/Settings';
import AlertHistory from './pages/AlertHistory';
import ProtectedShell from './components/ProtectedShell';
import SvgFilters from './components/SvgFilters';
import { useAuth } from './context/AuthContext';
import { canChange, canOpenSettings } from './lib/access';

function Allow({ area, children }: { area: string; children: ReactElement }) {
  const { user } = useAuth();
  if (!canChange(user, area)) return <Navigate to="/dashboard" replace />;
  return children;
}

function SettingsGate({ children }: { children: ReactElement }) {
  const { user } = useAuth();
  if (!canOpenSettings(user)) return <Navigate to="/dashboard" replace />;
  return children;
}

function TourRedirect() {
  const navigate = useNavigate();
  useEffect(() => {
    window.dispatchEvent(new Event('udp-open-tour'));
    navigate('/dashboard', { replace: true });
  }, [navigate]);
  return null;
}

export default function App() {
  return (
    <>
    <SvgFilters />
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route element={<ProtectedShell />}>
        <Route path="/" element={<Navigate to="/dashboard" replace />} />
        <Route path="/dashboard" element={<Dashboard />} />
        <Route path="/alert-states" element={<AlertStates />} />
        <Route path="/alert-history" element={<AlertHistory />} />
        <Route path="/order-clearance" element={<Allow area="reco"><OrderClearance /></Allow>} />
        {/* Legacy alias */}
        <Route path="/bulk-repush" element={<Navigate to="/order-clearance" replace />} />
        <Route path="/transaction-repush" element={<Allow area="repush"><TransactionRepush /></Allow>} />
        <Route path="/automation" element={<Allow area="automation"><Automation /></Allow>} />
        <Route path="/sanity" element={<Sanity />} />
        <Route path="/solace" element={<SolaceHealth />} />
        <Route path="/udp-pendency" element={<UdpPendency />} />
        <Route path="/history" element={<Navigate to="/dashboard" replace />} />
        <Route path="/archive" element={<Navigate to="/dashboard" replace />} />
        <Route path="/settings/*" element={<SettingsGate><Settings /></SettingsGate>} />
        <Route path="/tour" element={<TourRedirect />} />
      </Route>
      <Route path="*" element={<Navigate to="/dashboard" replace />} />
    </Routes>
    </>
  );
}
