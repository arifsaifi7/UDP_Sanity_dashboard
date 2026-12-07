import type { User } from './types';

export const ACCESS_AREAS: Array<{ id: string; label: string; hint: string }> = [
  { id: 'scenarios', label: 'Query scenarios', hint: 'Add and edit dashboard widgets' },
  { id: 'reco', label: 'Reco and Healing', hint: 'Healing jobs and the Heal SOP' },
  { id: 'repush', label: 'Transaction repush', hint: 'Repush orders and query repush setup' },
  { id: 'automation', label: 'Automation', hint: 'Automation jobs' },
  { id: 'sanity', label: 'SANITY', hint: 'Run sanity and edit its queries' },
  { id: 'pendency', label: 'UDP Pendency', hint: 'Act on pendency rows and edit pendency setup' },
  { id: 'settings', label: 'Settings', hint: 'Oracle, curls, email, theme, and order lookup' },
];

export function roleOf(user: User | null | undefined) {
  if (!user) return 'view';
  return user.role === 'user' ? 'view' : user.role;
}

export function roleLabel(user: User | null | undefined) {
  const role = roleOf(user);
  if (role === 'admin') return 'Admin';
  if (role === 'full') return 'Full';
  if (role === 'medium') return 'Medium';
  return 'View only';
}

export function isAdmin(user: User | null | undefined) {
  return roleOf(user) === 'admin';
}

export function canChange(user: User | null | undefined, area: string) {
  const role = roleOf(user);
  if (role === 'admin' || role === 'full') return true;
  if (role === 'medium') return (user?.areas || []).includes(area);
  return false;
}

export function canOpenSettings(user: User | null | undefined) {
  if (isAdmin(user)) return true;
  return ['scenarios', 'reco', 'repush', 'pendency', 'settings'].some((area) => canChange(user, area));
}
