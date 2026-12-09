export interface User {
  id: number;
  username: string;
  role: string;
  full_name?: string;
  areas?: string[];
  must_change_password?: boolean;
}

export interface DbConnection {
  id: string;
  name: string;
  host: string;
  port: number;
  service_name: string;
  username: string;
  is_active: boolean;
  updated_at?: string;
  created_at?: string;
}

export type ChartType = 'line' | 'bar' | 'area' | 'pie' | 'rank' | 'share' | 'kpi' | 'table' | 'gauge';

export type TableTheme =
  | 'modern'
  | 'striped'
  | 'bordered'
  | 'striped-bordered'
  | 'minimal';

export type TableDensity = 'compact' | 'comfortable';

export type ThresholdOperator = '>=' | '<=' | '>' | '<';

export type AlertSoundPreset = 'beep' | 'chime' | 'alarm' | 'siren';

export type FilterOperator =
  | 'equals'
  | 'notEquals'
  | 'contains'
  | 'startsWith'
  | 'endsWith'
  | 'in'
  | 'notIn';

export interface ColumnThreshold {
  /** @deprecated kept for backward compat — new rules should use `columns`. */
  column?: string;
  /** One or more column names this rule applies to. */
  columns?: string[];
  /** Optional row filter: only apply this rule when another column matches.
      For example: filterColumn='STATUS', filterOperator='equals', filterValue='Failed'.
      Multiple/comma-separated values are supported with 'in' and 'notIn'. */
  filterColumn?: string;
  filterOperator?: FilterOperator;
  filterValue?: string;
  /** Optional descriptive label shown in the settings UI. */
  label?: string;
  /** @deprecated fallback used when a band lacks its own operator. */
  direction?: 'above' | 'below';
  warning?: number | null;
  warningOperator?: ThresholdOperator;
  warningColor?: string;
  warningTextColor?: string;
  critical?: number | null;
  criticalOperator?: ThresholdOperator;
  criticalColor?: string;
  criticalTextColor?: string;
  /** Optional "healthy / success" band — evaluated with `goodOperator`. */
  good?: number | null;
  goodOperator?: ThresholdOperator;
  goodColor?: string;
  goodTextColor?: string;
}

export type BorderStyle = 'solid' | 'dashed' | 'dotted' | 'double';

export interface TableConfig {
  headerBg?: string;
  headerColor?: string;
  theme?: TableTheme;
  density?: TableDensity;
  fitToWindow?: boolean; // when true, no horizontal scroll; cells wrap
  columnThresholds?: ColumnThreshold[];
  /** Custom border colour (falls back to theme default if not set). */
  borderColor?: string;
  /** Border width in px, 0 disables borders. Default: derived from theme. */
  borderWidth?: number;
  /** Border style. Default: 'solid'. */
  borderStyle?: BorderStyle;
  /** Show horizontal cell borders (rows). Overrides theme. */
  showRowLines?: boolean;
  /** Show vertical cell borders (columns). Overrides theme. */
  showColumnLines?: boolean;
  /** Show the outer frame around the whole table. */
  showOuterBorder?: boolean;
  /** Custom row stripe colour (applies to striped themes). */
  rowStripeColor?: string;
  /** Body font weight. */
  bodyBold?: boolean;
  /** Show a summary row at the bottom that sums every numeric column. */
  showTotalRow?: boolean;
  /** Label to display in the first (non-numeric) column of the total row. */
  totalRowLabel?: string;
  /** Background colour of the total row (default: light green). */
  totalRowBg?: string;
  /** Text colour of the total row (default: dark green). */
  totalRowTextColor?: string;
  /** Whether the total row text is bold (default: true). */
  totalRowBold?: boolean;
  /** Restrict which columns are summed. When empty, every column whose values
      are all numeric will be totaled. */
  totalColumns?: string[];
  /** Columns to explicitly exclude from summing (applied AFTER the allowlist).
      Useful for skipping ID / year / status columns that happen to be numeric. */
  totalExcludeColumns?: string[];
  /** Format numbers with thousand separators in the total row (default: true). */
  totalRowFormatted?: boolean;
  /** Draw a chart from the same rows, beside the table when the card is wide. */
  companionChart?: boolean;
  /** Bar, line, area, or pie. Used only when companionChart is on. */
  companionType?: 'bar' | 'line' | 'area' | 'pie';
  /** One numeric column. Empty means every numeric column, drawn as points along the trend. */
  companionValue?: string;
  /** Text column that becomes one line, such as FEED_TYPE. Empty follows the column whose values change. */
  companionSeries?: string;
}


export interface Scenario {
  id: string;
  name: string;
  category?: string;
  /** Section title on Alert States. A new title starts a new heading. */
  check_heading?: string | null;
  /** Pendency row, such as Unbarring, Barring, Resumption, Disconnection. */
  status_row?: string | null;
  /** LOB column, such as BLACK, Mobility, Telemedia. */
  lob?: string | null;
  description?: string;
  query: string;
  /** SELECT that returns the rows behind a KPI number. Opened when the number is clicked. */
  detail_query?: string | null;
  /** Optional SELECT drawn under a KPI or gauge. Empty hides the graph. */
  graph_query?: string | null;
  /** Donut, bar, rank, share, line, or area. Used only with graph_query. */
  graph_type?: 'line' | 'bar' | 'area' | 'pie' | 'rank' | 'share' | null;
  graph_label_field?: string | null;
  graph_value_field?: string | null;
  /** Smaller figure on the left of a KPI, with its own heading and query. */
  kpi_left_label?: string | null;
  kpi_left_query?: string | null;
  /** Smaller figure on the right of a KPI, with its own heading and query. */
  kpi_right_label?: string | null;
  kpi_right_query?: string | null;
  chart_type: ChartType;
  /** single = one label/value series. rows = each row is a series and columns are the x-axis (H00–H23). auto = rows when hour columns are present. */
  chart_layout?: 'auto' | 'single' | 'rows' | null;
  value_field?: string | null;
  label_field?: string | null;
  refresh_seconds?: number | null;
  /** Last result kept on the server so the dashboard can paint without waiting on Oracle. */
  snapshot?: {
    rows: Array<Record<string, unknown>>;
    graphRows?: Array<Record<string, unknown>>;
    kpiLeft?: number | null;
    kpiRight?: number | null;
    fetchedAt?: string;
    connectionName?: string;
  } | null;
  threshold_warning?: number | null;
  threshold_critical?: number | null;
  threshold_direction?: 'above' | 'below';
  /** Blinking on-screen banner when thresholds are breached (works without RDP audio). */
  alert_popup_enabled?: boolean;
  /** Windows/macOS toast via browser — visible over other apps (browser must stay open). */
  alert_desktop_enabled?: boolean;
  /** Seconds between repeat desktop toasts for the same scenario while breached. */
  alert_desktop_cooldown_seconds?: number;
  /** Minutes to hide popup after Ignore while still breached. */
  alert_popup_ignore_minutes?: number;
  /** Play a system sound when KPI / table thresholds are breached. */
  alert_sound_enabled?: boolean;
  /** Alert when value hits warning threshold (and column rules → warning band). */
  alert_on_warning?: boolean;
  /** Alert when value hits critical threshold (and column rules → critical band). */
  alert_on_critical?: boolean;
  /** Send the scenario email when the warning threshold is crossed. */
  email_on_warning?: boolean;
  /** Send the scenario email when the critical threshold is crossed. */
  email_on_critical?: boolean;
  /** Subject template. Empty uses the template from Settings → Email. */
  email_subject?: string | null;
  /** Body template. Empty uses the template from Settings → Email. */
  email_body?: string | null;
  /** Post the same alert into the Teams chat webhook on warning. */
  webhook_on_warning?: boolean;
  /** Post the same alert into the Teams chat webhook on critical. */
  webhook_on_critical?: boolean;
  /** Teams subject template. Empty uses the email subject. */
  webhook_subject?: string | null;
  /** Teams message template. Empty uses the email template. */
  webhook_body?: string | null;
  alert_sound_preset?: AlertSoundPreset;
  /** Minimum seconds between repeat alerts for the same widget while still breached. */
  alert_sound_cooldown_seconds?: number;
  /** 0–1 browser volume for alert sounds. */
  alert_sound_volume?: number;
  color?: string;
  unit?: string;
  enabled?: boolean;
  position?: number;
  /** Line of a free KPI. 1 is the first line under the status grid. */
  kpi_row?: number | null;
  /** Column of a free KPI, from the left. 1 is the first card. */
  kpi_slot?: number | null;
  width?: number;
  table_config?: TableConfig | null;
  updated_at?: string;
  created_at?: string;
}

// ─── Order Clearance ─────────────────────────────────────────────────────
export interface ClearanceSqlStep {
  sql: string;
  /** Named bind map { bindName: 'ROW_COL_NAME' } OR positional array of col names */
  binds?: Record<string, string> | string[];
  description?: string;
}

/** One SELECT that is true when it returns a row. A COUNT(*) query is true when the number is above zero. */
export interface HealCondition {
  sql: string;
  binds?: Record<string, string> | string[];
  description?: string;
}

/** Steps used when this if matches the current order. */
export interface HealBranch {
  label?: string;
  /** all: every query must match. any: one query is enough. */
  match?: 'all' | 'any';
  conditions?: HealCondition[];
  pre_sql?: ClearanceSqlStep[];
  skip_http?: boolean;
  http_method?: string;
  endpoint_url?: string;
  headers?: Record<string, string> | null;
  request_body_template?: string;
  /** Column in the SELECT result that picks this branch's endpoint URL. */
  route_column?: string;
  endpoint_routes?: EndpointRoute[] | null;
  post_success_sql?: ClearanceSqlStep[];
}

/** Filled before the if checks. The query returns SERVICE_ID values for the order. */
export interface HealServiceCheck {
  enabled?: boolean;
  /** SELECT that returns SERVICE_ID. :names bind to columns on the order row. */
  sql?: string;
  binds?: Record<string, string> | string[];
  /** Older jobs named a column instead of a query. */
  column?: string;
}

export interface HealRules {
  branches: HealBranch[];
  /** default: run the job's own pre-flight, HTTP, and post-success steps. skip: leave the order alone. */
  else_action?: 'default' | 'skip';
  service_check?: HealServiceCheck | null;
}

export type ScheduleType = 'manual' | 'interval' | 'cron';

export interface EndpointRoute {
  /** Value in the routing column (e.g. "1" for LOB=1). Stored/compared as string. */
  value: string;
  /** Full endpoint URL to call when the row's routing column equals `value`. */
  url: string;
  /** Optional label shown in the UI, e.g. "Black", "Telemedia", "Mobility". */
  label?: string;
}

export interface ClearanceJob {
  id: string;
  name: string;
  description?: string;
  connection_id: string;
  target_system: string;
  select_query: string;
  required_field?: string;
  endpoint_url: string;
  http_method?: string;
  /** When true, the job runs pre-flight SQL then post-success SQL and does not call the endpoint. */
  skip_http?: boolean;
  headers?: Record<string, string> | null;
  request_body_template?: string;
  /** Column in the SELECT result that decides which endpoint URL to hit. */
  route_column?: string;
  /** Value → URL map. When a row's `route_column` value matches, that URL is used
   *  instead of `endpoint_url`. `endpoint_url` remains the fallback. */
  endpoint_routes?: EndpointRoute[] | null;
  pre_sql?: ClearanceSqlStep[] | null;
  post_success_sql?: ClearanceSqlStep[] | null;
  /** Heal SOP only. First matching branch runs its own steps. */
  heal_rules?: HealRules | null;
  /** SQL that returns a single number = pending orders (before next run). If empty, backend auto-wraps select_query as SELECT COUNT(*) FROM (…). */
  before_count_query?: string;
  /** SQL that returns a single number = cleared orders (after runs). */
  after_count_query?: string;
  enabled?: boolean;
  /** Which header tab owns this job. Existing rows are reco. */
  section?: 'reco' | 'automation' | 'heal';
  schedule_type?: ScheduleType;
  schedule_interval_minutes?: number;
  /** 5-field Unix cron expression: minute hour dom month dow */
  schedule_cron?: string;
  max_rows?: number;
  /** Values for :name placeholders in the select and count queries. */
  run_inputs?: Record<string, string>;
  /** Bind names from the select and count queries. Present on the light list. */
  input_names?: string[];
  /** True when this row is the light list, without SQL steps or the request body. */
  summary?: boolean;
  last_run_at?: string;
  last_run_status?: string;
  /** True while this process is executing the job. */
  running?: boolean;
  updated_at?: string;
  created_at?: string;
}

export interface ClearanceRun {
  id: string;
  job_id: string;
  started_at: string;
  finished_at?: string;
  status: 'running' | 'success' | 'partial' | 'failed';
  triggered_by?: string;
  rows_total?: number;
  rows_processed?: number;
  rows_success?: number;
  rows_failed?: number;
  rows_skipped?: number;
  log?: string;
  error?: string;
}

export interface SanityQueryArtifact {
  scenarioId: string;
  name: string;
  category?: string;
  status_row?: string;
  lob?: string;
  chartType?: string;
  level: 'ok' | 'warning' | 'critical' | 'failed';
  error?: string | null;
  rowCount?: number;
  columns?: string[];
  rows?: Record<string, string>[];
  truncated?: boolean;
  elapsedMs?: number;
}

export interface SanityQuery {
  id: string;
  name: string;
  sql: string;
  enabled: boolean;
  position?: number;
}

export interface SanityRun {
  id: string;
  started_at: string;
  finished_at?: string;
  status: 'success' | 'partial' | 'failed';
  triggered_by?: string;
  connection_name?: string;
  window_minutes?: number | null;
  query_count: number;
  ok_count: number;
  warn_count: number;
  crit_count: number;
  fail_count: number;
  summary?: { queries: SanityQueryArtifact[] };
}

export interface Theme {
  primary: string;
  accent: string;
  headerFrom: string;
  headerTo: string;
  appName: string;
  tenant: string;
}
