import type { Env } from './env';

const RECHECK_MS = 15 * 60_000;
const LATE_UPLOAD_WINDOW_MS = 24 * 60 * 60_000;
type DeletionJob = { id: string; prefix: string; created_at: number; through_generation: number };

async function removeFiles(env: Env, job: DeletionJob, now: number) {
  let cursor: string | undefined;
  do {
    const objects = await env.TELEMETRY.list({ prefix: job.prefix, cursor, limit: 500 });
    const keys = objects.objects
      .filter(o => Number(o.key.split('/')[1]) <= job.through_generation)
      .map(o => o.key);
    if (keys.length) await env.TELEMETRY.delete(keys);
    cursor = objects.truncated ? objects.cursor : undefined;
  } while (cursor);
  if (job.created_at <= now - LATE_UPLOAD_WINDOW_MS) {
    await env.DB.prepare('DELETE FROM deletion_jobs WHERE id=?').bind(job.id).run();
  }
}

// Jobs remain for 24 hours: uploads already in flight may finish after deletion.
// Only generations at/before the deletion are removed; newly consented data survives.
export async function cleanup(env:Env,now=Date.now()) {
  const expired=await env.DB.prepare('SELECT user_id,id,generation FROM measurements WHERE expires_at<=? LIMIT 100').bind(now).all<{user_id:string;id:string;generation:number}>();
  for(const row of expired.results) await env.DB.batch([
    env.DB.prepare('INSERT INTO deletion_jobs(id,user_id,prefix,created_at,through_generation) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(),row.user_id,`${row.user_id}/${row.generation}/${row.id}/`,now,row.generation),
    env.DB.prepare('UPDATE measurement_receipts SET erased=1 WHERE user_id=? AND measurement_id=?').bind(row.user_id,row.id),
    env.DB.prepare('DELETE FROM measurements WHERE user_id=? AND id=? AND generation=?').bind(row.user_id,row.id,row.generation),
  ]);
  // Claim atomically so overlapping requests and the cron sweep share the work.
  // New jobs are due at zero. Rechecks rotate behind them even on R2 failures.
  const jobs = await env.DB.prepare(`UPDATE deletion_jobs SET next_check_at=?
    WHERE id IN (SELECT id FROM deletion_jobs WHERE next_check_at<=?
      ORDER BY next_check_at,created_at,id LIMIT 100)
    RETURNING id,prefix,created_at,through_generation`)
    .bind(now + RECHECK_MS, now).all<DeletionJob>();
  const errors: unknown[] = [];
  // Bound concurrent R2 requests and let independent jobs finish on failure.
  for (let i = 0; i < jobs.results.length; i += 5) {
    const results = await Promise.allSettled(jobs.results.slice(i, i + 5).map(job => removeFiles(env, job, now)));
    for (const result of results) if (result.status === 'rejected') errors.push(result.reason);
  }
  await env.DB.batch([
    env.DB.prepare('DELETE FROM profile_snapshots WHERE expires_at<=?').bind(now),
    env.DB.prepare('DELETE FROM survey_responses WHERE expires_at<=?').bind(now),
    env.DB.prepare('DELETE FROM mail_quotas WHERE expires_at<=?').bind(now),
    env.DB.prepare('DELETE FROM native_handoffs WHERE expires_at<=?').bind(now),
    env.DB.prepare('DELETE FROM rate_limits WHERE expires_at<=?').bind(now),
    env.DB.prepare('DELETE FROM session WHERE expiresAt<=?').bind(now),
    env.DB.prepare('DELETE FROM verification WHERE expiresAt<=?').bind(now),
  ]);
  if (errors.length) throw new AggregateError(errors, 'Deletion jobs pending retry');
}
