import type { Scenario } from './types';
import { shouldShowDesktopForLevel, type ThresholdLevel } from './thresholdEvaluation';

const lastDesktopAt = new Map<string, number>();

export function isDesktopNotificationSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export async function requestNotificationPermission(): Promise<
  NotificationPermission | 'unsupported'
> {
  if (!isDesktopNotificationSupported()) return 'unsupported';
  if (Notification.permission === 'granted') return 'granted';
  if (Notification.permission === 'denied') return 'denied';
  try {
    return await Notification.requestPermission();
  } catch {
    return 'denied';
  }
}

export function getNotificationPermission(): NotificationPermission | 'unsupported' {
  if (!isDesktopNotificationSupported()) return 'unsupported';
  return Notification.permission;
}

function navigateToScenario(scenarioId: string, category?: string) {
  const cat = category || 'General';
  const path = `/dashboard?focus=${encodeURIComponent(scenarioId)}&category=${encodeURIComponent(cat)}`;
  if (window.location.pathname + window.location.search !== path) {
    window.location.assign(path);
  } else {
    window.dispatchEvent(
      new CustomEvent('udp-focus-scenario', { detail: { scenarioId, category: cat } })
    );
  }
  window.focus();
}

export function showTestDesktopNotification(): boolean {
  if (!isDesktopNotificationSupported() || Notification.permission !== 'granted') {
    return false;
  }
  const n = new Notification('UDP Sanity Dashboard — test', {
    body: 'Desktop alerts are working. You will see this over other apps while the browser is open.',
    tag: 'udp-sanity-test',
    requireInteraction: true,
  });
  n.onclick = () => {
    n.close();
    window.focus();
  };
  return true;
}

export function maybeShowThresholdDesktopNotification(
  scenario: Scenario,
  level: ThresholdLevel,
  summary: string,
  opts?: { skipIfAcked?: boolean; skipIfIgnored?: boolean; acked?: boolean; ignoredUntil?: number }
): boolean {
  if (level === 'ok') return false;
  if (!shouldShowDesktopForLevel(level, scenario)) return false;
  if (!isDesktopNotificationSupported() || Notification.permission !== 'granted') {
    return false;
  }
  if (opts?.skipIfAcked && opts.acked) return false;
  if (opts?.skipIfIgnored && opts.ignoredUntil && opts.ignoredUntil > Date.now()) {
    return false;
  }

  const cooldownSec = Math.max(
    15,
    scenario.alert_desktop_cooldown_seconds ??
      scenario.alert_sound_cooldown_seconds ??
      60
  );
  const now = Date.now();
  const last = lastDesktopAt.get(scenario.id) || 0;
  if (now - last < cooldownSec * 1000) return false;
  lastDesktopAt.set(scenario.id, now);

  const title =
    level === 'critical'
      ? `CRITICAL: ${scenario.name}`
      : `Warning: ${scenario.name}`;

  try {
    const n = new Notification(title, {
      body: summary,
      tag: `udp-threshold-${scenario.id}`,
      requireInteraction: true,
      silent: false,
    });
    n.onclick = (ev) => {
      ev.preventDefault();
      n.close();
      navigateToScenario(scenario.id, scenario.category || 'General');
    };
    return true;
  } catch {
    return false;
  }
}
