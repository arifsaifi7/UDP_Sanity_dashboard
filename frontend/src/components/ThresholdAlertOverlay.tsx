import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Bell, Check, Clock } from 'lucide-react';
import { useThresholdAlerts } from '../context/ThresholdAlertContext';

export default function ThresholdAlertOverlay() {
  const navigate = useNavigate();
  const { visibleAlerts, acknowledge, ignore } = useThresholdAlerts();

  const goToScenarioWidget = (scenarioId: string, category?: string) => {
    const cat = category || 'General';
    navigate(
      `/dashboard?focus=${encodeURIComponent(scenarioId)}&category=${encodeURIComponent(cat)}`
    );
  };

  if (typeof document === 'undefined' || visibleAlerts.length === 0) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[9999] pointer-events-none flex items-start justify-center pt-20 px-4"
      aria-live="assertive"
    >
      <div className="flex flex-col gap-3 w-full max-w-lg pointer-events-auto">
        {visibleAlerts.map((a) => (
          <div
            key={a.scenarioId}
            className={`threshold-alert-blink rounded-xl border-2 shadow-2xl p-4 backdrop-blur-sm ${
              a.level === 'critical'
                ? 'border-red-600 bg-red-50/95'
                : 'border-amber-500 bg-amber-50/95'
            }`}
          >
            <div className="flex items-start gap-3">
              <div
                className={`shrink-0 p-2 rounded-full ${
                  a.level === 'critical' ? 'bg-red-600 text-white' : 'bg-amber-500 text-white'
                }`}
              >
                {a.level === 'critical' ? (
                  <AlertTriangle size={22} className="animate-pulse" />
                ) : (
                  <Bell size={22} className="animate-pulse" />
                )}
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-xs font-bold uppercase tracking-wide text-slate-600">
                  Threshold breach — {a.level}
                </div>
                <div className="text-lg font-bold text-slate-900 truncate">{a.scenarioName}</div>
                <div className="text-sm text-slate-700 mt-1 leading-snug">{a.summary}</div>
                <div className="text-[10px] text-slate-500 mt-1">
                  Updated {new Date(a.updatedAt).toLocaleTimeString()}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 mt-4 justify-end">
              <button
                type="button"
                className="btn-secondary !py-2 !text-xs inline-flex items-center gap-1"
                onClick={() => ignore(a.scenarioId, a.ignoreMinutes)}
                title="Snooze on-screen alert while threshold stays breached"
              >
                <Clock size={14} /> Ignore ({a.ignoreMinutes}m)
              </button>
              <button
                type="button"
                className="btn-primary !py-2 !text-xs inline-flex items-center gap-1"
                onClick={() => {
                  goToScenarioWidget(a.scenarioId, a.scenarioCategory);
                  acknowledge(a.scenarioId);
                }}
                title="Hide until this scenario refreshes again, and scroll to its widget"
              >
                <Check size={14} /> Acknowledge & view
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>,
    document.body
  );
}
