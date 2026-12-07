const AREAS = ['scenarios', 'reco', 'repush', 'automation', 'sanity', 'pendency', 'settings'];
const ROLES = ['admin', 'full', 'medium', 'view'];

function cleanRole(role) {
  if (role === 'user') return 'view';
  return ROLES.includes(role) ? role : 'view';
}

function cleanAreas(role, areas) {
  if (cleanRole(role) !== 'medium') return [];
  const list = Array.isArray(areas) ? areas : [];
  return AREAS.filter((area) => list.includes(area));
}

function presentUser(row) {
  if (!row) return null;
  let areas = [];
  try {
    const parsed = JSON.parse(row.areas || '[]');
    if (Array.isArray(parsed)) areas = cleanAreas('medium', parsed);
  } catch (_) {}
  return {
    id: row.id,
    username: row.username,
    role: cleanRole(row.role),
    full_name: row.full_name || '',
    areas,
    must_change_password: !!row.must_change_password,
    created_at: row.created_at,
  };
}

function canChange(user, area) {
  if (!user || !AREAS.includes(area)) return false;
  const role = cleanRole(user.role);
  if (role === 'admin' || role === 'full') return true;
  if (role === 'medium') return Array.isArray(user.areas) && user.areas.includes(area);
  return false;
}

module.exports = { AREAS, ROLES, cleanRole, cleanAreas, presentUser, canChange };
