/**
 * Minimal 5-field cron parser and matcher — zero external deps.
 *
 * Supported syntax per field:
 *   *           any value
 *   5           literal
 *   1,3,5       list
 *   1-5         range
 *   *\/5         step (every N starting from field min)
 *   1-30/5      range with step
 *
 * Fields (in order):
 *   minute (0-59)  hour (0-23)  day-of-month (1-31)  month (1-12)  day-of-week (0-6, Sunday=0)
 *
 * Day-of-month vs day-of-week uses standard Unix cron semantics:
 *   - If BOTH are restricted (i.e. neither is "*"), the job fires when EITHER
 *     matches (OR).
 *   - Otherwise both must match (AND).
 */

const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'dom', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'dow', min: 0, max: 6 },
];

function parseField(raw, min, max) {
  const set = new Set();
  const isWildcard = raw === '*';
  for (const part of raw.split(',')) {
    let step = 1;
    let range = part;
    if (part.includes('/')) {
      const [r, s] = part.split('/');
      range = r || '*';
      step = parseInt(s, 10);
      if (!Number.isFinite(step) || step < 1) {
        throw new Error(`invalid step in "${part}"`);
      }
    }
    let start;
    let end;
    if (range === '*') {
      start = min;
      end = max;
    } else if (range.includes('-')) {
      const [a, b] = range.split('-').map((n) => parseInt(n, 10));
      start = a;
      end = b;
    } else {
      const v = parseInt(range, 10);
      start = v;
      end = v;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      throw new Error(`invalid range in "${part}"`);
    }
    if (start < min || end > max || start > end) {
      throw new Error(`"${part}" out of range ${min}-${max}`);
    }
    for (let i = start; i <= end; i += step) set.add(i);
  }
  return { set, wildcard: isWildcard };
}

function parseCron(expr) {
  if (!expr || typeof expr !== 'string') throw new Error('empty cron expression');
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) {
    throw new Error(`cron must have 5 fields, got ${parts.length}`);
  }
  const parsed = {};
  for (let i = 0; i < FIELDS.length; i++) {
    const { name, min, max } = FIELDS[i];
    parsed[name] = parseField(parts[i], min, max);
  }
  return parsed;
}

/** Returns true if `date` (local time) matches the cron expression. */
function matches(parsed, date) {
  const mMin = parsed.minute.set.has(date.getMinutes());
  const mHour = parsed.hour.set.has(date.getHours());
  const mMonth = parsed.month.set.has(date.getMonth() + 1);
  const mDom = parsed.dom.set.has(date.getDate());
  const mDow = parsed.dow.set.has(date.getDay());

  // Unix OR-semantics for DOM/DOW when both are restricted
  const dayMatch =
    parsed.dom.wildcard || parsed.dow.wildcard ? mDom && mDow : mDom || mDow;

  return mMin && mHour && mMonth && dayMatch;
}

function safeParse(expr) {
  try {
    return { ok: true, parsed: parseCron(expr) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/**
 * Return the next Date (>= after) that matches `parsed`, or null if not
 * found within 400 days. Iterates minute-by-minute; adequate for a UI
 * "next 3 runs" preview and the every-30s scheduler.
 */
function nextRun(parsed, after = new Date()) {
  const d = new Date(after.getTime());
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  const stopAt = d.getTime() + 400 * 24 * 60 * 60 * 1000;
  while (d.getTime() < stopAt) {
    if (matches(parsed, d)) return new Date(d.getTime());
    d.setMinutes(d.getMinutes() + 1);
  }
  return null;
}

module.exports = { parseCron, matches, safeParse, nextRun };
