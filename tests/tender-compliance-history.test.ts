import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { User } from '../packages/contracts/index.ts';

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'tender-history-')), 'test.sqlite');
const { saveRecord, put } = await import('../apps/server/src/db.ts');
const { saveRequirementCompliance } = await import('../apps/server/src/tender/requirements.ts');
const { complianceHistory } = await import('../apps/server/src/tender/compliance-history.ts');

const sales: User = { id: 'sales', name: '小小', role: 'sales', teamId: 'test' };

function bidFor(id: string, ownerId: string) {
  const customerId = id + '-customer';
  saveRecord({ id: customerId, customerId, type: 'customer', name: customerId, ownerId });
  saveRecord({ id, customerId, type: 'bid', name: '投标 ' + id });
  return customerId;
}

function saveRun(bidId: string, customerId: string, version: string, items: unknown[]) {
  const run = bidId + '-' + version;
  put('tender_runs', run, { items, files: [] });
  saveRecord({ id: run, customerId, entityId: bidId, type: 'bid_doc', name: run, bidId, version, tenderRunId: run });
}

test('历史参考仅返回可访问投标的匹配结论，按条款选最新版并按时间上限返回', () => {
  const visible = bidFor('A', sales.id);
  const hidden = bidFor('B', 'other');
  const excluded = bidFor('C', sales.id);
  const reviewItem = 'ri-warranty';
  const clause = (clauseKey: string, extra = {}) => ({ clauseKey, reviewItem, ...extra });
  const known = Array.from({ length: 11 }, (_, i) => {
    const key = 'known-' + i;
    saveRequirementCompliance('A', key, { compliance: 'comply', complianceAt: new Date(Date.UTC(2026, 0, 1, i)).toISOString(), complianceBy: sales.id });
    return clause(key, { summary: '摘要' });
  });
  saveRun('A', visible, 'v9', [clause('carry', { summary: '旧摘要' }), clause('changed'), ...known]);
  saveRun('A', visible, 'v10', [
    clause('carry', { refined: '新版要求', summary: '新版摘要' }),
    clause('changed', { reviewItem: 'ri-other' }),
    clause('pending'), clause('unverified'), clause('inline', { compliance: 'comply' }),
  ]);
  saveRun('B', hidden, 'v1', [clause('hidden')]);
  saveRun('C', excluded, 'v1', [clause('excluded')]);
  const at = '2026-01-03T00:00:00.000Z';
  const confirm = { compliance: 'comply', complianceAt: at, complianceBy: sales.id } as const;
  saveRequirementCompliance('A', 'carry', { ...confirm, compliance: 'conditional', deviation: '先验收', basis: '检测报告' });
  saveRequirementCompliance('A', 'changed', confirm);
  saveRequirementCompliance('A', 'pending', { ...confirm, compliance: 'pending' });
  saveRequirementCompliance('A', 'unverified', { ...confirm, compliance: 'unverified' });
  saveRequirementCompliance('B', 'hidden', confirm);
  saveRequirementCompliance('C', 'excluded', confirm);
  const results = complianceHistory(sales, reviewItem, 'C');
  assert.deepEqual(results[0], {
    bidId: 'A', bidName: '投标 A', clauseKey: 'carry', refined: '新版要求',
    compliance: 'conditional', deviation: '先验收', basis: '检测报告', complianceAt: at, complianceBy: sales.id,
  });
  assert.equal(results.length, 10);
  assert.deepEqual(results.slice(1).map(({ clauseKey }) => clauseKey), known.slice(2).reverse().map(({ clauseKey }) => clauseKey));
  assert.equal(results[1]?.refined, '摘要');
  assert.ok(complianceHistory({ ...sales, role: 'admin' }, reviewItem, 'C').some(({ bidId }) => bidId === 'B'));
  assert.deepEqual(complianceHistory(sales, 'ri-not-found'), []);
});
