import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ReviewItem } from '../packages/contracts/tender.ts';
import type { User } from '../packages/contracts/index.ts';

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'tender-checklist-rules-')), 'test.sqlite');
delete process.env.MODEL_NAME;
const { get, put } = await import('../apps/server/src/db.ts');
const { DEFAULT_RULES } = await import('../apps/server/src/tender/default-rules.ts');
const { LEGACY_DEFAULT_ITEMS } = await import('../apps/server/src/tender/default-checklist.ts');
const { getRules, upgrade, getChecklistDraft, saveChecklistDraft, publishChecklistDraft, resetRules, ruleSnapshot } = await import('../apps/server/src/tender/rules.ts');
const { checklistItemHash, compileChecklistItem } = await import('../apps/server/src/tender/checklist-redlines.ts');
const { programChecks } = await import('../apps/server/src/tender/checks.ts');
const { itemsSection } = await import('../apps/server/src/tender/judge.ts');

const admin: User = { id: 'rules-admin', name: '规则管理员', role: 'admin', teamId: 'test' };

test('旧规则和历史快照读取时迁移，原文档保持不动，恢复默认使用六个模块', () => {
  const { modules: _modules, items: _items, ...old } = DEFAULT_RULES;
  const legacy = { ...old, version: 7, updatedAt: '', updatedBy: '旧维护者', items: LEGACY_DEFAULT_ITEMS,
    owners: [{ category: 'technical', role: 'QA' as const, reviewer: 'BSD' as const, dueOffsetDays: 12 }] };
  put('tender_rules', 'active', legacy);
  put('tender_rules_history', 'v7', legacy);
  const migrated = upgrade(legacy);
  assert.deepEqual(getRules(), migrated);
  assert.deepEqual(ruleSnapshot(7), migrated);
  assert.deepEqual(get('tender_rules', 'active'), JSON.parse(JSON.stringify(legacy)));
  assert.deepEqual(get('tender_rules_history', 'v7'), JSON.parse(JSON.stringify(legacy)));
  assert.equal(migrated.modules.length, 6);
  assert.equal(migrated.modules[0].defaults.dueOffsetDays, 12);
  assert.equal(migrated.modules[0].defaults.owner, 'QA');
  assert.ok(migrated.modules.every((m) => m.deliverables.filter((d) => d.mode === 'carry').length === 1));
  assert.deepEqual(migrated.items.map((i) => i.id), [...legacy.items.filter((i) => i.id !== 'ri-deviation').map((i) => i.id), 'ri-qms']);
  assert.equal(migrated.items.find((i) => i.id === 'ri-warranty')?.moduleId, 'aftersales');
  assert.ok(migrated.items.flatMap((i) => i.redLines).some((line) => line.level === 'veto'));
  assert.ok(migrated.items.every((i) => i.typicalResponses.length >= 2));
  assert.equal(resetRules(admin).modules[0].defaults.dueOffsetDays, 7);
});

test('保存红线不接受传入的执行方式，数值由程序比较，其他红线按模型命中编号落风险', async () => {
  const item: ReviewItem = { id: 'test', moduleId: 'aftersales', name: '质保期', ask: '检查质保期和审批后果', supporters: [],
    typicalResponses: [], enabled: true, terms: ['质保'],
    redLines: [
      { id: 'a', text: '质保超过 15 年', level: 'high', compiledText: '质保超过 15 年', compiled: { mode: 'judge' } },
      { id: 'b', text: '审批未通过时由我方承担后果', level: 'veto' },
      { id: 'c', text: '无法提供维修计划', level: 'low' },
    ] };
  const compiled = await compileChecklistItem(item, undefined, async (_system, context) => {
    if (context.includes('15 年')) return '{"mode":"check","field":"质保期","unit":"年","op":">","value":15}';
    if (context.includes('审批未通过')) return '{"mode":"judge"}';
    return '{"mode":"check","field":"维修计划","op":">"}';
  });
  assert.deepEqual(compiled.redLines.map((line) => line.compiled?.mode), ['check', 'judge', 'judge']);
  const short = programChecks('', compiled, [{ field: '质保期', value: 60, unit: '月' }], [], ['a']);
  assert.equal(short.risks.length, 0);
  const long = programChecks('', compiled, [{ field: '质保期', value: 16, unit: '年' }], [], ['b', 'c', 'unknown']);
  assert.equal(long.strength, 'prohibited');
  assert.deepEqual(long.risks.map((r) => r.severity), ['high', 'low']);
  const section = itemsSection([], [compiled]);
  assert.match(section, /质保超过 15 年/);
  assert.match(section, /需要抽取的数值：质保期/);
  assert.match(section, /审批未通过时由我方承担后果 → 否决/);
  const offline = await compileChecklistItem(item, undefined, async () => { throw Error('无模型'); });
  assert.equal(offline.redLines[2].compiled?.mode, 'judge');
});

test('试跑摘要与浏览器的规则内容指纹一致', async () => {
  const item = structuredClone(getRules().items[0]);
  const raw = JSON.stringify([item.moduleId, item.name, item.ask, item.redLines.map((line) => [line.text, line.level]), item.terms, item.enabled]);
  const encoded = new TextEncoder().encode(raw);
  const browserHash = Buffer.from(await crypto.subtle.digest('SHA-256', encoded)).toString('hex').slice(0, 12);
  assert.equal(checklistItemHash(item), browserHash);
  item.supporters.push('BSD');
  assert.equal(checklistItemHash(item), browserHash);
});

test('共享草稿阻止并发覆盖，发布校验承接、重名、试跑及例外理由', async () => {
  const active = getRules();
  const { draftRev } = getChecklistDraft();
  const proposal = structuredClone(active);
  proposal.items[0].ask += ' 检查有效期。';
  const revisions = await Promise.allSettled([
    saveChecklistDraft(admin, { baseVersion: active.version, draftRev, rules: proposal }),
    saveChecklistDraft(admin, { baseVersion: active.version, draftRev, rules: proposal }),
  ]);
  assert.equal(revisions.filter((p) => p.status === 'fulfilled').length, 1);
  const rejected = revisions.find((p) => p.status === 'rejected');
  assert.match(String(rejected?.reason), /草稿已被别人改过/);
  const rev = getChecklistDraft().draftRev;
  assert.throws(() => publishChecklistDraft(admin, { draftRev: rev }), /请先试跑/);
  const item = proposal.items[0];
  put('tender_item_trials', item.id, { itemId: item.id, itemHash: checklistItemHash(active.items[0]), passed: true });
  assert.throws(() => publishChecklistDraft(admin, { draftRev: rev }), /请先试跑/);
  put('tender_item_trials', item.id, { itemId: item.id, itemHash: checklistItemHash(item), passed: false });
  assert.throws(() => publishChecklistDraft(admin, { draftRev: rev }), /填写发布理由/);
  const noCarry = structuredClone(proposal);
  noCarry.modules[0].deliverables = [];
  const invalid = await saveChecklistDraft(admin, { baseVersion: active.version, draftRev: rev, rules: noCarry });
  assert.throws(() => publishChecklistDraft(admin, { draftRev: invalid.draftRev }), /只能有一个承接交付物/);
  const duplicate = structuredClone(proposal);
  duplicate.items.push({ ...duplicate.items[0], id: 'duplicate' });
  const duplicated = await saveChecklistDraft(admin, { baseVersion: active.version, draftRev: invalid.draftRev, rules: duplicate });
  assert.throws(() => publishChecklistDraft(admin, { draftRev: duplicated.draftRev }), /重名/);
  proposal.items[0].typicalResponses.push('检测报告清单');
  const restored = await saveChecklistDraft(admin, { baseVersion: active.version, draftRev: duplicated.draftRev, rules: proposal });
  const published = publishChecklistDraft(admin, { draftRev: restored.draftRev, override: { reason: '复核人已确认适用范围' } });
  assert.equal(published.version, active.version + 1);
  assert.match(published.changeNote, /复核人已确认适用范围/);
  assert.equal(getChecklistDraft().draft, null);
  assert.deepEqual(ruleSnapshot(published.version), JSON.parse(JSON.stringify(published)));
});
