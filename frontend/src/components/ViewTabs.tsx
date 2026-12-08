import { NavLink } from 'react-router-dom';

const tabClass = ({ isActive }: { isActive: boolean }) =>
  `rounded-lg px-3 py-1.5 text-sm font-semibold transition ${
    isActive ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'
  }`;

export default function ViewTabs() {
  return (
    <div className="mt-1 inline-flex items-center gap-1 rounded-xl bg-slate-100 p-1">
      <NavLink to="/dashboard" end className={tabClass} data-tour="/dashboard">
        Dashboard
      </NavLink>
      <NavLink to="/alert-states" className={tabClass}>
        Alert States
      </NavLink>
    </div>
  );
}
