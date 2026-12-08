function readCol(row, col) {
  if (!row || !col) return undefined;
  if (row[col] !== undefined) return row[col];
  const up = String(col).toUpperCase();
  for (const k of Object.keys(row)) {
    if (k.toUpperCase() === up) return row[k];
  }
  return undefined;
}

function rowFilterMatches(rule, row) {
  if (!rule.filterColumn) return true;
  const raw = readCol(row, rule.filterColumn);
  const cellStr = raw == null ? '' : String(raw).trim().toLowerCase();
  const wanted = (rule.filterValue || '').trim().toLowerCase();
  const op = rule.filterOperator || 'equals';
  const list = wanted.split(',').map((s) => s.trim()).filter(Boolean);
  switch (op) {
    case 'equals': return cellStr === wanted;
    case 'notEquals': return cellStr !== wanted;
    case 'contains': return cellStr.includes(wanted);
    case 'startsWith': return cellStr.startsWith(wanted);
    case 'endsWith': return cellStr.endsWith(wanted);
    case 'in': return list.includes(cellStr);
    case 'notIn': return !list.includes(cellStr);
    default: return true;
  }
}

function matchThreshold(v, op, threshold) {
  switch (op) {
    case '>=': return v >= threshold;
    case '<=': return v <= threshold;
    case '>': return v > threshold;
    case '<': return v < threshold;
    default: return false;
  }
}

function cellDecoration(col, val, row, rules) {
  const target = String(col).toUpperCase();
  const rule = (rules || []).find((r) => {
    const cols = r.columns && r.columns.length ? r.columns : r.column ? [r.column] : [];
    if (!cols.some((c) => String(c || '').toUpperCase() === target)) return false;
    return rowFilterMatches(r, row);
  });
  if (!rule) return null;
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  const dirOp = (rule.direction || 'above') === 'above' ? '>=' : '<=';
  if (rule.critical != null && matchThreshold(n, rule.criticalOperator || dirOp, Number(rule.critical))) {
    return {
      level: 'critical',
      bg: rule.criticalColor || '#fee2e2',
      color: rule.criticalTextColor || '#b91c1c',
    };
  }
  if (rule.warning != null && matchThreshold(n, rule.warningOperator || dirOp, Number(rule.warning))) {
    return {
      level: 'warning',
      bg: rule.warningColor || '#fef3c7',
      color: rule.warningTextColor || '#b45309',
    };
  }
  if (rule.good != null) {
    const defaultGoodOp = dirOp === '>=' ? '<=' : '>=';
    if (matchThreshold(n, rule.goodOperator || defaultGoodOp, Number(rule.good))) {
      return {
        level: 'good',
        bg: rule.goodColor || '#dcfce7',
        color: rule.goodTextColor || '#166534',
      };
    }
  }
  return null;
}

function cellLevel(col, val, row, rules) {
  const target = String(col).toUpperCase();
  const rule = (rules || []).find((r) => {
    const cols = r.columns && r.columns.length ? r.columns : r.column ? [r.column] : [];
    if (!cols.some((c) => String(c || '').toUpperCase() === target)) return false;
    return rowFilterMatches(r, row);
  });
  if (!rule) return 'ok';
  const n = Number(val);
  if (!Number.isFinite(n)) return 'ok';
  const dirOp = (rule.direction || 'above') === 'above' ? '>=' : '<=';
  if (rule.critical != null && matchThreshold(n, rule.criticalOperator || dirOp, Number(rule.critical))) {
    return 'critical';
  }
  if (rule.warning != null && matchThreshold(n, rule.warningOperator || dirOp, Number(rule.warning))) {
    return 'warning';
  }
  return 'ok';
}

function parseTableConfig(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw); } catch (_) { return {}; }
}

function tableLevel(cfg, rows) {
  const rules = cfg.columnThresholds || [];
  if (!rules.length || !rows.length) return 'ok';
  let max = 'ok';
  const rank = { ok: 0, warning: 1, critical: 2 };
  for (const row of rows) {
    for (const col of Object.keys(row)) {
      const lvl = cellLevel(col, row[col], row, rules);
      if (rank[lvl] > rank[max]) max = lvl;
      if (max === 'critical') return 'critical';
    }
  }
  return max;
}

function pipLevel(scenario, rows) {
  if (!/pip/i.test(String(scenario.name || '')) || !rows.length) return null;
  const warn = scenario.threshold_warning;
  const crit = scenario.threshold_critical;
  const threshold = warn != null && warn !== '' && Number.isFinite(Number(warn))
    ? Number(warn)
    : crit != null && crit !== '' && Number.isFinite(Number(crit))
      ? Number(crit)
      : null;
  if (threshold == null) return null;
  const criticalAt = warn != null && warn !== '' && crit != null && crit !== '' && Number.isFinite(Number(crit))
    ? Number(crit)
    : threshold * 1.25;
  const keys = Object.keys(rows[0]);
  const field = scenario.value_field || keys.find((key) => typeof rows[0][key] === 'number') || keys[keys.length - 1];
  const value = Number(field ? rows[0][field] ?? readCol(rows[0], field) : NaN);
  if (!Number.isFinite(value)) return null;
  if (value <= threshold) return 'ok';
  if (value <= Math.max(criticalAt, threshold)) return 'warning';
  return 'critical';
}

function kpiLevel(scenario, rows) {
  if (!rows.length) return 'ok';
  const keys = Object.keys(rows[0]);
  const field = scenario.value_field || keys.find((k) => typeof rows[0][k] === 'number') || keys[keys.length - 1];
  if (!field) return 'ok';
  const v = Number(rows[0][field] ?? readCol(rows[0], field));
  if (!Number.isFinite(v)) return 'ok';
  const dir = scenario.threshold_direction || 'above';
  const crit = scenario.threshold_critical;
  const warn = scenario.threshold_warning;
  if (crit != null && crit !== '' && ((dir === 'above' && v >= Number(crit)) || (dir === 'below' && v <= Number(crit)))) {
    return 'critical';
  }
  if (warn != null && warn !== '' && ((dir === 'above' && v >= Number(warn)) || (dir === 'below' && v <= Number(warn)))) {
    return 'warning';
  }
  return 'ok';
}

function evaluateScenarioThresholdLevel(scenario, rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return 'ok';
  const pip = pipLevel(scenario, list);
  if (pip) return pip;
  const cfg = parseTableConfig(scenario.table_config);
  if (scenario.chart_type === 'table') {
    const table = tableLevel(cfg, list);
    if (table !== 'ok') return table;
  }
  const hasKpi = scenario.threshold_warning != null || scenario.threshold_critical != null;
  if (hasKpi) {
    const kpi = kpiLevel(scenario, list);
    if (kpi !== 'ok') return kpi;
  }
  if (scenario.chart_type === 'table') return tableLevel(cfg, list);
  return kpiLevel(scenario, list);
}

function shouldTriggerThresholdAlert(level, scenario) {
  if (level === 'ok') return false;
  if (level === 'critical' && scenario.alert_on_critical) return true;
  if (level === 'warning' && scenario.alert_on_warning) return true;
  return false;
}

function alertSummary(scenario, level) {
  if (scenario.chart_type === 'table') {
    return `Table column threshold breached (${level}). Review highlighted cells.`;
  }
  return `Threshold ${level} breached.`;
}

module.exports = {
  evaluateScenarioThresholdLevel,
  shouldTriggerThresholdAlert,
  alertSummary,
  cellLevel,
  cellDecoration,
  parseTableConfig,
};
