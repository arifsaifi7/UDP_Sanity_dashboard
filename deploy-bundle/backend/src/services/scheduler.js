/**
 * Scheduler for Order Clearance jobs. Two trigger modes:
 *
 *   • interval  — run every N minutes (last_run_at gate)
 *   • cron      — 5-field Unix cron expression (per-minute matcher)
 *
 * We tick every 30 s. For cron we still fire at most once per minute per
 * job because `last_run_at` is compared to the current minute boundary.
 */

const { db } = require('../db/store');
const clearance = require('./clearance');
const cron = require('./cron');

const TICK_MS = 30_000;
let timer = null;

function nowMs() {
  return Date.now();
}

function parseTs(sqlTs) {
  if (!sqlTs) return 0;
  // sql.js stores CURRENT_TIMESTAMP as 'YYYY-MM-DD HH:MM:SS' in UTC.
  const t = Date.parse(String(sqlTs).replace(' ', 'T') + 'Z');
  return Number.isFinite(t) ? t : 0;
}

function minuteBoundary(ms) {
  return Math.floor(ms / 60_000);
}

function shouldFireInterval(job, now) {
  const interval = Math.max(1, job.schedule_interval_minutes || 15) * 60_000;
  const lastRun = parseTs(job.last_run_at);
  return now - lastRun >= interval;
}

function shouldFireCron(job, nowDate) {
  const parsed = cron.safeParse(job.schedule_cron);
  if (!parsed.ok) {
    console.warn(
      `[scheduler] job "${job.name}" has invalid cron "${job.schedule_cron}": ${parsed.error}`
    );
    return false;
  }
  // At most once per matched minute
  const nowMin = minuteBoundary(nowDate.getTime());
  const lastRunMin = minuteBoundary(parseTs(job.last_run_at));
  if (nowMin === lastRunMin) return false;
  return cron.matches(parsed.parsed, nowDate);
}

async function tick() {
  let candidates;
  try {
    candidates = db
      .prepare(
        `SELECT id, name, schedule_type, schedule_interval_minutes, schedule_cron, last_run_at
         FROM clearance_jobs
         WHERE enabled = 1 AND schedule_type IN ('interval', 'cron')`
      )
      .all();
  } catch (e) {
    console.error('[scheduler] failed to read jobs:', e.message);
    return;
  }

  const now = nowMs();
  const nowDate = new Date(now);
  for (const job of candidates) {
    if (clearance.isRunning(job.id)) continue;

    let fire = false;
    if (job.schedule_type === 'cron') {
      fire = shouldFireCron(job, nowDate);
    } else {
      fire = shouldFireInterval(job, now);
    }
    if (!fire) continue;

    console.log(
      `[scheduler] triggering "${job.name}" (${job.id}) — mode=${job.schedule_type}`
    );
    clearance.runJob(job.id, 'schedule').catch((e) => {
      console.error(`[scheduler] job "${job.name}" failed:`, e.message);
    });
  }
}

function start() {
  if (timer) return;
  timer = setInterval(tick, TICK_MS);
  setTimeout(tick, 5_000);
  console.log(`[scheduler] started — polling every ${TICK_MS / 1000}s`);
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { start, stop };
