import type { ColumnThreshold, Scenario, TableConfig } from './types';

export type ThresholdLevel = 'ok' | 'warning' | 'critical';

function readCol(row: Record<string, unknown>, col: string): unknown {
  if (row[col] !== undefined) return row[col];
  const up = col.toUpperCase();
  for (const k of Object.keys(row)) {
    if (k.toUpperCase() === up) return row[k];
  }
  return undefined;
}

function rowFilterMatches(
  rule: Pick<ColumnThreshold, 'filterColumn' | 'filterOperator' | 'filterValue'>,
  row: Record<string, unknown>
): boolean {
  if (!rule.filterColumn) return true;
  const raw = readCol(row, rule.filterColumn);
  const cellStr = raw == null ? '' : String(raw).trim().toLowerCase();
  const wanted = (rule.filterValue || '').trim().toLowerCase();
  const op = rule.filterOperator || 'equals';
  const list = wanted
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  switch (op) {
    case 'equals':
      return cellStr === wanted;
    case 'notEquals':
      return cellStr !== wanted;
    case 'contains':
      return cellStr.includes(wanted);
    case 'startsWith':
      return cellStr.startsWith(wanted);
    case 'endsWith':
      return cellStr.endsWith(wanted);
    case 'in':
      return list.includes(cellStr);
    case 'notIn':
      return !list.includes(cellStr);
    default:
      return true;
  }
}

function matchThreshold(
  v: number,
  op: string,
  threshold: number
): boolean {
  switch (op) {
    case '>=':
      return v >= threshold;
    case '<=':
      return v <= threshold;
    case '>':
      return v > threshold;
    case '<':
      return v < threshold;
    default:
      return false;
  }
}

/** Severity for one numeric cell against column-threshold rules. */
export function cellThresholdLevel(
  col: string,
  val: unknown,
  row: Record<string, unknown>,
  columnThresholds: ColumnThreshold[]
): ThresholdLevel {
  const target = col.toUpperCase();
  const rule = columnThresholds.find((r) => {
    const cols =
      r.columns && r.columns.length > 0
        ? r.columns
        : r.column
        ? [r.column]
        : [];
    if (!cols.some((c) => (c || '').toUpperCase() === target)) return false;
    return rowFilterMatches(r, row);
  });
  if (!rule) return 'ok';
  const n = Number(val);
  if (!Number.isFinite(n)) return 'ok';
  const dirOp = (rule.direction || 'above') === 'above' ? '>=' : '<=';

  if (rule.critical != null) {
    if (matchThreshold(n, rule.criticalOperator || dirOp, rule.critical)) {
      return 'critical';
    }
  }
  if (rule.warning != null) {
    if (matchThreshold(n, rule.warningOperator || dirOp, rule.warning)) {
      return 'warning';
    }
  }
  return 'ok';
}

function detectValue(rows: Array<Record<string, unknown>>): string | null {
  if (!rows.length) return null;
  const keys = Object.keys(rows[0]);
  const prefer = keys.find((k) => /^(value|count|cnt|total|qty|amount|pending)/i.test(k));
  return prefer || keys.find((k) => typeof rows[0][k] === 'number') || keys[1] || keys[0];
}

function pipThreshold(scenario: Scenario) {
  const warn = scenario.threshold_warning;
  const crit = scenario.threshold_critical;
  const threshold = warn != null && Number.isFinite(Number(warn))
    ? Number(warn)
    : crit != null && Number.isFinite(Number(crit))
      ? Number(crit)
      : null;
  if (threshold == null) return null;
  const criticalAt = warn != null && crit != null && Number.isFinite(Number(crit))
    ? Number(crit)
    : threshold * 1.25;
  return { threshold, criticalAt: Math.max(criticalAt, threshold) };
}

function evaluatePipLevel(scenario: Scenario, rows: Array<Record<string, unknown>>): ThresholdLevel | null {
  if (!/pip/i.test(scenario.name || '')) return null;
  const lines = pipThreshold(scenario);
  if (!lines) return null;
  const valueField = scenario.value_field || detectValue(rows);
  if (!valueField) return null;
  const value = Number(rows[0][valueField] ?? readCol(rows[0], valueField));
  if (!Number.isFinite(value)) return null;
  if (value <= lines.threshold) return 'ok';
  if (value <= lines.criticalAt) return 'warning';
  return 'critical';
}

function evaluateKpiLevel(scenario: Scenario, rows: Array<Record<string, unknown>>): ThresholdLevel {
  const valueField = scenario.value_field || detectValue(rows);
  if (!valueField || !rows.length) return 'ok';
  const v = Number(rows[0][valueField] ?? readCol(rows[0], valueField));
  if (!Number.isFinite(v)) return 'ok';

  const warn = scenario.threshold_warning;
  const crit = scenario.threshold_critical;
  const dir = scenario.threshold_direction || 'above';

  if (crit != null) {
    if (dir === 'above' && v >= crit) return 'critical';
    if (dir === 'below' && v <= crit) return 'critical';
  }
  if (warn != null) {
    if (dir === 'above' && v >= warn) return 'warning';
    if (dir === 'below' && v <= warn) return 'warning';
  }
  return 'ok';
}

function evaluateTableLevel(
  cfg: TableConfig,
  rows: Array<Record<string, unknown>>
): ThresholdLevel {
  const rules = cfg.columnThresholds || [];
  if (!rules.length || !rows.length) return 'ok';
  let max: ThresholdLevel = 'ok';
  const rank = { ok: 0, warning: 1, critical: 2 };
  for (const row of rows) {
    for (const col of Object.keys(row)) {
      const lvl = cellThresholdLevel(col, row[col], row, rules);
      if (rank[lvl] > rank[max]) max = lvl;
      if (max === 'critical') return 'critical';
    }
  }
  return max;
}

/** Worst threshold level for a scenario after a query run. */
export function evaluateScenarioThresholdLevel(
  scenario: Scenario,
  rows: Array<Record<string, unknown>>
): ThresholdLevel {
  if (!rows.length) return 'ok';

  const pip = evaluatePipLevel(scenario, rows);
  if (pip) return pip;

  if (scenario.chart_type === 'table') {
    const tableLevel = evaluateTableLevel(scenario.table_config || {}, rows);
    if (tableLevel !== 'ok') return tableLevel;
  }

  const hasScenarioThresholds =
    scenario.threshold_warning != null || scenario.threshold_critical != null;
  if (hasScenarioThresholds && scenario.chart_type !== 'table') {
    return evaluateKpiLevel(scenario, rows);
  }
  if (hasScenarioThresholds && scenario.chart_type === 'table') {
    const kpi = evaluateKpiLevel(scenario, rows);
    if (kpi !== 'ok') return kpi;
  }

  if (scenario.chart_type === 'table') {
    return evaluateTableLevel(scenario.table_config || {}, rows);
  }

  return evaluateKpiLevel(scenario, rows);
}

export function shouldTriggerThresholdAlert(
  level: ThresholdLevel,
  scenario: Scenario
): boolean {
  if (level === 'ok') return false;
  if (level === 'critical' && scenario.alert_on_critical) return true;
  if (level === 'warning' && scenario.alert_on_warning) return true;
  return false;
}

export function shouldPlayAlertForLevel(
  level: ThresholdLevel,
  scenario: Scenario
): boolean {
  if (!scenario.alert_sound_enabled) return false;
  return shouldTriggerThresholdAlert(level, scenario);
}

export function shouldShowPopupForLevel(
  level: ThresholdLevel,
  scenario: Scenario
): boolean {
  if (!scenario.alert_popup_enabled) return false;
  return shouldTriggerThresholdAlert(level, scenario);
}

/** OS-level browser notification (toast over other apps while browser runs). */
export function shouldShowDesktopForLevel(
  level: ThresholdLevel,
  scenario: Scenario
): boolean {
  if (!scenario.alert_desktop_enabled) return false;
  return shouldTriggerThresholdAlert(level, scenario);
}

function readFirstNumeric(
  scenario: Scenario,
  rows: Array<Record<string, unknown>>
): number | null {
  const valueField = scenario.value_field || detectValue(rows);
  if (!valueField || !rows.length) return null;
  const v = Number(rows[0][valueField] ?? readCol(rows[0], valueField));
  return Number.isFinite(v) ? v : null;
}

/** Human-readable line for on-screen alert banner. */
export function buildThresholdAlertSummary(
  scenario: Scenario,
  rows: Array<Record<string, unknown>>,
  level: Exclude<ThresholdLevel, 'ok'>
): string {
  const v = readFirstNumeric(scenario, rows);
  const unit = scenario.unit ? ` ${scenario.unit}` : '';
  if (scenario.chart_type === 'table') {
    const tableLevel = evaluateTableLevel(scenario.table_config || {}, rows);
    if (tableLevel !== 'ok') {
      return `Table column threshold breached (${level}). Review highlighted cells.`;
    }
  }
  if (v != null && scenario.threshold_critical != null && level === 'critical') {
    const dir = scenario.threshold_direction || 'above';
    return dir === 'above'
      ? `Value ${v}${unit} is at or above critical threshold ${scenario.threshold_critical}${unit}.`
      : `Value ${v}${unit} is at or below critical threshold ${scenario.threshold_critical}${unit}.`;
  }
  if (v != null && scenario.threshold_warning != null && level === 'warning') {
    const dir = scenario.threshold_direction || 'above';
    return dir === 'above'
      ? `Value ${v}${unit} is at or above warning threshold ${scenario.threshold_warning}${unit}.`
      : `Value ${v}${unit} is at or below warning threshold ${scenario.threshold_warning}${unit}.`;
  }
  if (v != null) {
    return `Threshold ${level}: current value ${v}${unit}.`;
  }
  return `Threshold ${level} breached for "${scenario.name}".`;
}
