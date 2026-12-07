import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  buildThresholdAlertSummary,
  evaluateScenarioThresholdLevel,
  shouldTriggerThresholdAlert,
  type ThresholdLevel,
} from '../lib/thresholdEvaluation';
import type { Scenario } from '../lib/types';

export interface ActiveThresholdAlert {
  scenarioId: string;
  scenarioName: string;
  scenarioCategory?: string;
  level: Exclude<ThresholdLevel, 'ok'>;
  summary: string;
  updatedAt: number;
  /** User acknowledged — hide until this scenario's next query refresh while still breached. */
  ackedWhileBreached: boolean;
  /** Hide until this timestamp (Ignore / snooze). */
  ignoredUntil: number;
  ignoreMinutes: number;
  /** Whether in-page blinking banner is enabled for this scenario. */
  popupEnabled: boolean;
}

type Ctx = {
  alerts: ActiveThresholdAlert[];
  reportFromScenario: (
    scenario: Scenario,
    rows: Array<Record<string, unknown>>
  ) => void;
  acknowledge: (scenarioId: string) => void;
  ignore: (scenarioId: string, minutes?: number) => void;
  visibleAlerts: ActiveThresholdAlert[];
};

const ThresholdActionsContext = createContext<Pick<
  Ctx,
  'reportFromScenario' | 'acknowledge' | 'ignore'
> | null>(null);
const ThresholdStateContext = createContext<Pick<Ctx, 'alerts' | 'visibleAlerts'> | null>(null);

export function ThresholdAlertProvider({ children }: { children: ReactNode }) {
  const [alerts, setAlerts] = useState<ActiveThresholdAlert[]>([]);
  const [clock, setClock] = useState(() => Date.now());

  const alertsRef = useRef(alerts);
  alertsRef.current = alerts;

  useEffect(() => {
    const id = window.setInterval(() => {
      const waiting = alertsRef.current.some((alert) => alert.ignoredUntil > Date.now());
      if (waiting) setClock(Date.now());
    }, 3000);
    return () => window.clearInterval(id);
  }, []);

  const reportFromScenario = useCallback(
    (scenario: Scenario, rows: Array<Record<string, unknown>>) => {
      const level = evaluateScenarioThresholdLevel(scenario, rows);
      setAlerts((prev) => {
        const idx = prev.findIndex((a) => a.scenarioId === scenario.id);
        if (level === 'ok') {
          if (idx === -1) return prev;
          const next = prev.slice();
          next.splice(idx, 1);
          return next;
        }
        const anyAlertChannel =
          scenario.alert_popup_enabled ||
          scenario.alert_desktop_enabled ||
          scenario.alert_sound_enabled;
        if (!anyAlertChannel || !shouldTriggerThresholdAlert(level, scenario)) {
          if (idx === -1) return prev;
          const next = prev.slice();
          next.splice(idx, 1);
          return next;
        }
        const summary = buildThresholdAlertSummary(scenario, rows, level);
        const now = Date.now();
        const popupEnabled = !!scenario.alert_popup_enabled;
        let updated: ActiveThresholdAlert;

        if (idx === -1) {
          updated = {
            scenarioId: scenario.id,
            scenarioName: scenario.name,
            scenarioCategory: scenario.category || 'General',
            level,
            summary,
            updatedAt: now,
            ackedWhileBreached: false,
            ignoredUntil: 0,
            ignoreMinutes: scenario.alert_popup_ignore_minutes ?? 60,
            popupEnabled,
          };
          return [...prev, updated];
        }

        const existing = prev[idx];
        if (
          existing.level === level &&
          existing.summary === summary &&
          existing.scenarioName === scenario.name &&
          existing.popupEnabled === popupEnabled &&
          !existing.ackedWhileBreached
        ) {
          return prev;
        }
        updated = {
          ...existing,
          scenarioName: scenario.name,
          scenarioCategory: scenario.category || 'General',
          level,
          summary,
          updatedAt: now,
          ignoreMinutes: scenario.alert_popup_ignore_minutes ?? 60,
          popupEnabled,
          // Each query refresh (15s, 60s, ...) shows the banner again while
          // the threshold is still breached. Ignore still snoozes until its timer.
          ackedWhileBreached: false,
        };
        const next = prev.slice();
        next[idx] = updated;
        return next;
      });
    },
    []
  );

  const acknowledge = useCallback((scenarioId: string) => {
    setAlerts((prev) =>
      prev.map((a) =>
        a.scenarioId === scenarioId ? { ...a, ackedWhileBreached: true } : a
      )
    );
  }, []);

  const ignore = useCallback((scenarioId: string, minutes?: number) => {
    const mins = Math.max(1, minutes ?? 60);
    const until = Date.now() + mins * 60 * 1000;
    setAlerts((prev) =>
      prev.map((a) =>
        a.scenarioId === scenarioId
          ? { ...a, ignoredUntil: until, ackedWhileBreached: false }
          : a
      )
    );
  }, []);

  const visibleAlerts = useMemo(() => {
    return alerts.filter(
      (a) =>
        a.popupEnabled &&
        !a.ackedWhileBreached &&
        (a.ignoredUntil <= 0 || a.ignoredUntil <= clock)
    );
  }, [alerts, clock]);

  const actions = useMemo(
    () => ({ reportFromScenario, acknowledge, ignore }),
    [reportFromScenario, acknowledge, ignore]
  );
  const state = useMemo(() => ({ alerts, visibleAlerts }), [alerts, visibleAlerts]);

  return (
    <ThresholdActionsContext.Provider value={actions}>
      <ThresholdStateContext.Provider value={state}>{children}</ThresholdStateContext.Provider>
    </ThresholdActionsContext.Provider>
  );
}

const noopCtx: Ctx = {
  alerts: [],
  visibleAlerts: [],
  reportFromScenario: () => {},
  acknowledge: () => {},
  ignore: () => {},
};

export function useReportThreshold() {
  const ctx = useContext(ThresholdActionsContext);
  return ctx?.reportFromScenario ?? noopCtx.reportFromScenario;
}

export function useThresholdAlerts() {
  const actions = useContext(ThresholdActionsContext);
  const state = useContext(ThresholdStateContext);
  if (!actions || !state) return noopCtx;
  return { ...actions, ...state };
}
