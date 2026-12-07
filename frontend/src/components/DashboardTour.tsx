import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../lib/api';
import { useAuth } from '../context/AuthContext';

export default function DashboardTour() {
  const { user } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (!user) return;
    const openTour = async (fromLogin: boolean) => {
      if (!fromLogin) {
        navigate('/tour');
        return;
      }
      navigate('/tour', { replace: true });
      try {
        const response = await api.get('/settings/tour');
        const data = response.data;
        const hideKey = `udp_tour_hide_${user.id}`;
        const hidden = data?.showEveryLogin === false && localStorage.getItem(hideKey) === '1';
        if (data?.enabled === false || hidden) navigate('/dashboard', { replace: true });
      } catch {
        /* the tour page loads its own copy */
      }
    };
    if (sessionStorage.getItem('udp_tour_after_login') === '1') {
      sessionStorage.removeItem('udp_tour_after_login');
      openTour(true);
    }
    const replay = () => openTour(false);
    window.addEventListener('udp-open-tour', replay);
    return () => window.removeEventListener('udp-open-tour', replay);
  }, [user, navigate]);

  return null;
}
