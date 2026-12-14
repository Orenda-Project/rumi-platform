/**
 * A coaching report whose worker job was lost (a deploy restarted the worker
 * mid-report, seen live) is re-queued by the worker's periodic sweep instead
 * of leaving the session at 'generating_report' forever; after the attempts
 * run out the session is marked failed, so the teacher is told.
 */

const { recoverStaleCoachingReports, MAX_ATTEMPTS } = require('../../bot/shared/services/coaching/stale-coaching-recovery');

const NOW = Date.parse('2026-12-14T14:10:00Z');

function makeDeps(rows) {
  const updates = [];
  const filters = [];
  const counts = new Map();
  const db = {
    from: () => {
      const chain = {
        select: () => chain,
        eq: (col, val) => { filters.push([col, val]); return chain; },
        lt: (col, val) => { filters.push([col, val]); return chain; },
        limit: async () => ({ data: rows, error: null }),
        update: (patch) => ({ eq: async (col, id) => { updates.push({ id, patch }); return { error: null }; } }),
      };
      return chain;
    },
  };
  return {
    updates,
    filters,
    deps: {
      db,
      redis: {
        incr: jest.fn(async (k) => { counts.set(k, (counts.get(k) || 0) + 1); return counts.get(k); }),
        expire: jest.fn(async () => true),
      },
      queue: { queueReport: jest.fn(async () => 'job-1') },
      sessions: { markAsFailed: jest.fn(async () => true) },
      log: jest.fn(),
      now: () => NOW,
    },
  };
}

test('a report stuck at generating_report is re-queued with a fresh dedup identity, to the session\'s recipient', async () => {
  const { deps, updates, filters } = makeDeps([{ id: 'cs-1', recipient_identifier: '919812345678' }]);

  const result = await recoverStaleCoachingReports(deps);

  expect(result.requeued).toEqual(['cs-1']);
  expect(filters).toEqual(expect.arrayContaining([['status', 'generating_report'], ['updated_at', '2026-12-14T14:00:00.000Z']]));
  expect(deps.queue.queueReport).toHaveBeenCalledWith('cs-1', { from: '919812345678', dedupNonce: 'recovery-1' });
  expect(updates).toEqual([{ id: 'cs-1', patch: { updated_at: '2026-12-14T14:10:00.000Z' } }]);
});

test('after the last attempt the session is marked failed instead of re-queued again', async () => {
  const { deps } = makeDeps([{ id: 'cs-2', recipient_identifier: '919812345678' }]);
  for (let i = 0; i < MAX_ATTEMPTS; i++) await recoverStaleCoachingReports(deps);
  deps.queue.queueReport.mockClear();

  const result = await recoverStaleCoachingReports(deps);

  expect(result.failed).toEqual(['cs-2']);
  expect(deps.queue.queueReport).not.toHaveBeenCalled();
  expect(deps.sessions.markAsFailed).toHaveBeenCalledWith('cs-2', 'report_generation', expect.any(String));
});

test('nothing stale: nothing queued', async () => {
  const { deps } = makeDeps([]);
  expect(await recoverStaleCoachingReports(deps)).toEqual({ requeued: [], failed: [] });
  expect(deps.queue.queueReport).not.toHaveBeenCalled();
});
