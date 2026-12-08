import { NavLink, useLocation } from 'react-router-dom';

const tabClass = (active: boolean) =>
  `rounded-lg px-3 py-1.5 text-sm font-semibold transition ${
    active ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'
  }`;

function billFeedOpen(search: string) {
  const category = new URLSearchParams(search).get('category') || '';
  return /bill[\s_-]*feed/i.test(category);
}

export default function ViewTabs() {
  const location = useLocation();
  const onBill = location.pathname === '/alert-states' && billFeedOpen(location.search);
  const onAlerts = location.pathname === '/alert-states' && !onBill;
  return (
    <div className="mt-1 inline-flex items-center gap-1 rounded-xl bg-slate-100 p-1">
      <NavLink to="/dashboard" end className={({ isActive }) => tabClass(isActive)} data-tour="/dashboard">
        Dashboard
      </NavLink>
      <NavLink to="/alert-states?category=BILL_FEED" className={() => tabClass(onBill)}>
        Bill Feed
      </NavLink>
      <NavLink to="/alert-states" className={() => tabClass(onAlerts)}>
        Alert States
      </NavLink>
    </div>
  );
}
