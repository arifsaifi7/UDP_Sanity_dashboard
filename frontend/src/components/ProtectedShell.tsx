import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import Header from './Header';
import Footer from './Footer';
import { ThresholdAlertProvider } from '../context/ThresholdAlertContext';
import ThresholdAlertOverlay from './ThresholdAlertOverlay';
import TourPreview from '../pages/TourPreview';

export default function ProtectedShell() {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  return (
    <ThresholdAlertProvider>
      <div className="h-screen overflow-hidden flex flex-col app-bg">
        <Header />
        <main className="flex-1 min-h-0 overflow-hidden px-8 py-4 flex flex-col">
          <div className="flex-1 min-h-0 h-full overflow-y-auto pretty-scroll">
            <Outlet />
          </div>
        </main>
        <Footer />
      </div>
      <ThresholdAlertOverlay />
      <TourPreview />
    </ThresholdAlertProvider>
  );
}
