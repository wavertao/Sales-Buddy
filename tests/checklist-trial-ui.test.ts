import assert from 'node:assert/strict';
import { test } from 'node:test';
import { needsFullTrial } from '../packages/contracts/tender.ts';
import { currentTrialSummaries } from '../apps/web/src/tender/checklist/data.ts';

test('全量试跑刷新保留当前未暂存指纹的单项结果', () => {
  const single = { itemHash: 'edited', passed: true, at: '2026-12-10T00:01:00Z' };
  const full = { itemHash: 'saved', passed: false, at: '2026-12-10T00:02:00Z' };
  const unrelated = { itemHash: 'other', passed: false, at: full.at };
  const current = { item: 'edited', another: 'other' };

  assert.deepEqual(currentTrialSummaries({ another: unrelated }, { item: single }, current), {
    item: single, another: unrelated,
  });
  assert.equal(currentTrialSummaries({ item: full }, { item: single }, current).item, single);
  assert.equal(currentTrialSummaries({ item: full }, { item: single }, { item: 'saved' }).item, full);

  const earlier = { ...single, at: '2026-12-10T00:00:00Z', passed: false };
  const newer = { ...single, at: '2026-12-10T00:03:00Z', passed: false };
  assert.equal(currentTrialSummaries({ item: earlier }, { item: single }, current).item, single);
  assert.equal(currentTrialSummaries({ item: newer }, { item: single }, current).item, newer);
});

test('只跑需要的纳入同指纹待复核项，保留其他失败项的筛选规则', () => {
  const itemHash = 'published';
  const unchanged = { enabled: true, itemHash, publishedHash: itemHash, legacy: false };
  const pending = { itemHash, passed: false, pending: 1 };
  assert.equal(needsFullTrial({ ...unchanged, trial: pending }), true);
  assert.equal(needsFullTrial({ ...unchanged, enabled: false, trial: pending }), false);
  assert.equal(needsFullTrial({ ...unchanged, trial: { ...pending, itemHash: 'stale' } }), false);
  assert.equal(needsFullTrial({ ...unchanged, publishedHash: 'previous', trial: { itemHash, passed: false } }), false);
});
