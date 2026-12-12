import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ReviewItem, TenderRuleSet } from '../packages/contracts/tender.ts';
import type { User } from '../packages/contracts/index.ts';

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'tender-checklist-rules-')), 'test.sqlite');
delete process.env.MODEL_NAME;
const { db, get, put } = await import('../apps/server/src/db.ts');
const { DEFAULT_RULES } = await import('../apps/server/src/tender/default-rules.ts');
const { LEGACY_DEFAULT_ITEMS } = await import('../apps/server/src/tender/default-checklist.ts');
const { defaultModules, upgradeChecklist } = await import('../apps/server/src/tender/checklist-migration.ts');
const { getRules, upgrade, getChecklistDraft, saveChecklistDraft, publishChecklistDraft, resetRules, ruleSnapshot, ruleHistory, publishRules, checklistUnverifiedItems, checklistTrialSummaries, checklistLegacyTrialItemIds, ChecklistTrialConflict } = await import('../apps/server/src/tender/rules.ts');
const { checklistItemHash, compileChecklistItem } = await import('../apps/server/src/tender/checklist-redlines.ts');
const { CHECKLIST_TRIAL_LOGIC_VERSION, trialReportKey } = await import('../apps/server/src/tender/checklist-trial-reports.ts');
const { programChecks } = await import('../apps/server/src/tender/checks.ts');
const { itemsSection } = await import('../apps/server/src/tender/judge.ts');

const admin: User = { id: 'rules-admin', name: '规则管理员', role: 'admin', teamId: 'test' };

test('旧规则和历史快照读取时迁移，原文档保持不动，恢复默认使用 12 个 DOR 模块', () => {
  const { modules: _modules, items: _items, roles: _roles, ...old } = DEFAULT_RULES;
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
  assert.equal(migrated.modules[0].defaults.reviewer, 'BSPD');
  assert.ok(migrated.roles.some(({ code }) => code === 'BSPD'));
  assert.ok(migrated.modules.every((m) => m.deliverables.filter((d) => d.mode === 'carry').length === 1));
  assert.deepEqual(migrated.items.map((i) => i.id), [...legacy.items.filter((i) => i.id !== 'ri-deviation').map((i) => i.id), 'ri-qms']);
  assert.equal(migrated.items.find((i) => i.id === 'ri-warranty')?.moduleId, 'aftersales');
  assert.ok(migrated.items.flatMap((i) => i.redLines).some((line) => line.level === 'veto'));
  const redLines = migrated.items.flatMap((item) => item.redLines);
  for (const [id, text, compiled] of [
    ['ck-perf-years', '保证年限超过 15 年', { mode: 'check', field: '保证年限（年）', op: '>', unit: '年', value: 15 }],
    ['ck-rte', '要求往返效率超过 90%', { mode: 'check', field: '要求往返效率（%）', op: '>', unit: '%', value: 90 }],
    ['ck-perf-sec', '履约保函比例超过合同价 10%', { mode: 'check', field: '履约保函比例（占合同价 %）', op: '>', unit: '%', value: 10 }],
  ] as const) {
    const redLine = redLines.find((line) => line.id === id);
    assert.equal(redLine?.text, text);
    assert.equal(redLine?.compiledText, text);
    assert.deepEqual(redLine?.compiled, compiled);
  }
  assert.ok(migrated.items.every((i) => i.typicalResponses.length >= 2));
  const factory = resetRules(admin);
  assert.deepEqual([factory.modules.length, factory.items.length, factory.roles.length], [12, 172, 23]);
});

test('读取已存的旧出厂规则和同一版草稿时只修正未改的红线文案', () => {
  const saved: TenderRuleSet = upgrade({ ...DEFAULT_RULES, roles: undefined, modules: defaultModules(),
    items: upgradeChecklist(LEGACY_DEFAULT_ITEMS), version: 1, updatedAt: '', updatedBy: '系统默认' });
  const redLine = (rules: TenderRuleSet, id: string) => rules.items.flatMap((item) => item.redLines).find((line) => line.id === id)!;
  const setText = (id: string, text: string) => Object.assign(redLine(saved, id), { text, compiledText: text });
  setText('ck-perf-years', '保证年限（年）超过15年');
  setText('ck-rte', '要求往返效率（%）超过90%');
  setText('ck-delivery', '交货期（周）低于26周');
  const draft = structuredClone(saved);
  redLine(draft, 'ck-rte').text = '人工调整的效率描述';
  redLine(draft, 'ck-delivery').compiled = { mode: 'judge' };
  const activeBefore = get('tender_rules', 'active');
  const draftBefore = get('tender_rules', 'draft');
  const historyBefore = get('tender_rules_history', 'v7');
  try {
    put('tender_rules', 'active', saved);
    put('tender_rules_history', 'v7', { ...saved, version: 7 });
    put('tender_rules', 'draft', { draft, draftRev: 9 });
    const current = getRules();
    const shared = getChecklistDraft();
    assert.equal(shared.draftRev, 9);
    for (const rules of [current, shared.draft!]) {
      assert.equal(redLine(rules, 'ck-perf-years').text, '保证年限超过 15 年');
      assert.equal(redLine(rules, 'ck-perf-years').compiledText, '保证年限超过 15 年');
      assert.deepEqual(redLine(rules, 'ck-perf-years').compiled, redLine(saved, 'ck-perf-years').compiled);
    }
    assert.equal(redLine(shared.draft!, 'ck-rte').text, '人工调整的效率描述');
    assert.equal(redLine(shared.draft!, 'ck-delivery').text, '交货期（周）低于26周');
    assert.equal(redLine(ruleSnapshot(7)!, 'ck-perf-years').text, '保证年限（年）超过15年');
    assert.deepEqual(get('tender_rules', 'active'), JSON.parse(JSON.stringify(saved)));
    assert.deepEqual(get('tender_rules', 'draft'), JSON.parse(JSON.stringify({ draft, draftRev: 9 })));
    put('tender_rules', 'active', { ...saved, updatedBy: '已发布的自定义规则' });
    assert.equal(redLine(getRules(), 'ck-perf-years').text, '保证年限（年）超过15年');
    assert.equal(redLine(getChecklistDraft().draft!, 'ck-perf-years').text, '保证年限（年）超过15年');
  } finally {
    put('tender_rules', 'active', activeBefore);
    put('tender_rules', 'draft', draftBefore ?? { draft: null, draftRev: 0 });
    put('tender_rules_history', 'v7', historyBefore);
  }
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
  const input = [item.moduleId, item.name, item.ask, item.redLines.map((line) => [line.text, line.level]), item.terms, item.enabled];
  const encoded = new TextEncoder().encode(JSON.stringify(input));
  const browserHash = Buffer.from(await crypto.subtle.digest('SHA-256', encoded)).toString('hex').slice(0, 12);
  assert.equal(checklistItemHash(item), browserHash);
  item.supporters.push('BSPD');
  assert.equal(checklistItemHash(item), browserHash);
  const scopedInput = JSON.stringify([...input, ['EPC'], null]);
  const scopedHash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(scopedInput))).toString('hex').slice(0, 12);
  assert.equal(checklistItemHash({ ...item, applicability: ['EPC'] }), scopedHash);
  assert.notEqual(scopedHash, browserHash);
  assert.equal(checklistItemHash({ ...item, points: [], defaultLevel: 'high', firstRound: true }), browserHash);
  const withPoints = { ...item, points: ['质保期限'] };
  assert.notEqual(checklistItemHash(withPoints), browserHash);
  assert.notEqual(checklistItemHash({ ...withPoints, points: ['质保起算日'] }), checklistItemHash(withPoints));
  assert.equal(checklistItemHash({ ...withPoints, defaultLevel: 'veto', firstRound: false }), checklistItemHash(withPoints));
});

test('共享草稿阻止并发覆盖，发布校验承接、重名、试跑及例外理由', async () => {
  const active = getRules();
  const { draftRev } = getChecklistDraft();
  const proposal = structuredClone(active);
  const fields = { points: ['检查有效期'], defaultLevel: 'high', firstRound: true } as const;
  Object.assign(proposal.items[0], fields);
  const revisions = await Promise.allSettled([
    saveChecklistDraft(admin, { baseVersion: active.version, draftRev, rules: proposal }),
    saveChecklistDraft(admin, { baseVersion: active.version, draftRev, rules: proposal }),
  ]);
  assert.equal(revisions.filter((p) => p.status === 'fulfilled').length, 1);
  const rejected = revisions.find((p) => p.status === 'rejected');
  assert.match(String(rejected?.reason), /草稿已被别人改过/);
  const rev = getChecklistDraft().draftRev;
  assert.deepEqual(getChecklistDraft().draft?.items[0]?.points, fields.points);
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
  assert.match(published.changeNote ?? '', /复核人已确认适用范围/);
  assert.equal(getChecklistDraft().draft, null);
  assert.deepEqual(ruleSnapshot(published.version), JSON.parse(JSON.stringify(published)));
  for (const rules of [published, getRules(), ruleSnapshot(published.version)!]) {
    const { points, defaultLevel, firstRound } = rules.items[0]!;
    assert.deepEqual({ points, defaultLevel, firstRound }, fields);
  }
});

test('只允许替换导入明确移除历史审查项，发布仍须试跑且旧版本可读取', async () => {
  const active = getRules();
  const prior = getChecklistDraft();
  const next = structuredClone(active);
  const [removed] = next.items;
  next.items = next.items.filter(({ id }) => id !== removed.id);
  next.items[0].ask += ' 核对适用要求。';
  const save = (draftRev: number, mode?: 'replace') =>
    saveChecklistDraft(admin, { baseVersion: active.version, draftRev, rules: next }, undefined, mode);
  const manual = await save(prior.draftRev);
  assert.throws(() => publishChecklistDraft(admin, { draftRev: manual.draftRev }), /请停用审查项/);
  const replacement = await save(manual.draftRev, 'replace');
  assert.ok(getRules().items.some(({ id }) => id === removed.id));
  const edited = await save(replacement.draftRev);
  assert.throws(() => publishChecklistDraft(admin, { draftRev: edited.draftRev }), /请先试跑/);
  const item = edited.draft.items[0];
  put('tender_item_trials', item.id, { itemId: item.id, itemHash: checklistItemHash(item), passed: true });
  const published = publishChecklistDraft(admin, { draftRev: edited.draftRev });
  assert.ok(!published.items.some(({ id }) => id === removed.id));
  assert.ok(ruleSnapshot(active.version)?.items.some(({ id }) => id === removed.id));
});

test('未试跑项只允许管理员确认理由后发布，未验证标记随当前指纹试跑结果更新', async () => {
  const active = getRules();
  const next = structuredClone(active);
  const items = next.items.filter((item) => item.enabled);
  const [untrialed, failed, noSample] = items;
  for (const item of [untrialed, failed, noSample]) item.ask += ' 更新试跑范围。';
  const saveTrial = (item: ReviewItem, passed: boolean, noSample = false) => {
    put('tender_item_trials', item.id, { itemId: item.id, itemHash: checklistItemHash(item), passed, noSample });
  };
  saveTrial(failed, false);
  saveTrial(noSample, true, true);
  const { draftRev } = await saveChecklistDraft(admin, {
    baseVersion: active.version, draftRev: getChecklistDraft().draftRev, rules: next,
  });
  const verifiedConflict = (error: unknown) => {
    assert.ok(error instanceof ChecklistTrialConflict);
    assert.equal(error.http, 409);
    assert.deepEqual(error.trials, { missing: [untrialed.id], failed: [failed.id], noSample: [noSample.id] });
    return true;
  };
  const manager: User = { ...admin, role: 'manager' };
  const override = { reason: ' 已复核风险并记录待验证事项 ', acceptUntrialed: true };
  assert.throws(() => publishChecklistDraft(manager, { draftRev, override }), verifiedConflict);
  assert.throws(() => publishChecklistDraft(admin, { draftRev }), verifiedConflict);
  assert.throws(() => publishChecklistDraft(admin, { draftRev, override: { ...override, reason: ' 不足十字 ' } }), verifiedConflict);
  const published = publishChecklistDraft(admin, { draftRev, override });
  assert.deepEqual(published.forced, {
    by: admin.name, at: published.updatedAt, reason: override.reason.trim(), untrialed: [untrialed.id], failed: [failed.id],
  });
  assert.deepEqual(ruleHistory()[0].forced, published.forced);
  assert.deepEqual(checklistUnverifiedItems(getRules()), { [untrialed.id]: published.version, [failed.id]: published.version });
  const subsequent = publishRules(admin.name, '更新系统规则', (rules) => rules);
  assert.equal(subsequent.forced, undefined);
  assert.deepEqual(checklistUnverifiedItems(getRules()), { [untrialed.id]: published.version, [failed.id]: published.version });
  saveTrial(active.items.find((item) => item.id === untrialed.id)!, true);
  assert.deepEqual(checklistUnverifiedItems(getRules()), { [untrialed.id]: published.version, [failed.id]: published.version });
  saveTrial(untrialed, true);
  assert.deepEqual(checklistUnverifiedItems(getRules()), { [failed.id]: published.version });
  saveTrial(failed, true);
  assert.deepEqual(checklistUnverifiedItems(getRules()), {});
});

test('草稿、发布规则和历史快照迁移跨模块重复的子类别编号', () => {
  const saved = structuredClone({ ...DEFAULT_RULES, version: 700, updatedBy: '规则管理员' });
  assert.equal(new Set(saved.modules.flatMap((module) => module.subcategories.map((sub) => sub.id))).size,
    saved.modules.reduce((count, module) => count + module.subcategories.length, 0));
  const [first, second] = saved.modules;
  const oldId = second.subcategories[0].id;
  const duplicateId = first.subcategories[0].id;
  second.subcategories[0].id = duplicateId;
  const movedItems = saved.items.filter((item) => item.moduleId === second.id && item.subcategoryId === oldId);
  assert.ok(movedItems.length > 0);
  for (const item of movedItems) item.subcategoryId = duplicateId;
  const activeBefore = get('tender_rules', 'active');
  const draftBefore = get('tender_rules', 'draft');
  try {
    put('tender_rules', 'active', saved);
    put('tender_rules', 'draft', { draftRev: 3, draft: saved });
    put('tender_rules_history', 'v700', saved);
    const active = getRules();
    assert.deepEqual(getChecklistDraft().draft, active);
    assert.deepEqual(ruleSnapshot(700), active);
    assert.deepEqual(upgrade(active), active);
    assert.equal(active.modules[0].subcategories[0].id, duplicateId);
    const newId = active.modules[1].subcategories[0].id;
    assert.notEqual(newId, duplicateId);
    for (const item of movedItems) assert.equal(active.items.find(({ id }) => id === item.id)?.subcategoryId, newId);
    assert.deepEqual(get('tender_rules_history', 'v700'), JSON.parse(JSON.stringify(saved)));
  } finally {
    put('tender_rules', 'active', activeBefore);
    put('tender_rules', 'draft', draftBefore);
  }
});

test('旧版 DOR 条目的活动规则、草稿和历史快照读取时清理，旧试跑结果仍使用原指纹', async () => {
  const legacyItem: ReviewItem = JSON.parse(readFileSync(new URL('../fixtures/p9/legacy-checklist-item.json', import.meta.url), 'utf8'));
  const activeBefore = get('tender_rules', 'active');
  const draftBefore = get('tender_rules', 'draft');
  const expectedItem = DEFAULT_RULES.items.find(({ id }) => id === legacyItem.id)!;
  const stored = { ...DEFAULT_RULES, version: 701, updatedAt: '', updatedBy: '旧维护者', items: [legacyItem] };
  const oldTrial = { itemId: legacyItem.id, itemHash: 'dfc2cd80ba9a', passed: true };
  const storedDraft = { draftRev: 3, draft: stored };
  try {
    put('tender_rules', 'active', stored);
    put('tender_rules', 'draft', storedDraft);
    put('tender_rules_history', 'v701', stored);
    put('tender_item_trials', legacyItem.id, oldTrial);
    assert.deepEqual(getRules().items, [expectedItem]);
    assert.deepEqual(getChecklistDraft().draft?.items, [expectedItem]);
    assert.deepEqual(ruleSnapshot(701)?.items, [expectedItem]);
    assert.deepEqual(get('tender_rules', 'active'), JSON.parse(JSON.stringify(stored)));
    assert.deepEqual(get('tender_rules', 'draft'), JSON.parse(JSON.stringify(storedDraft)));
    assert.equal(checklistItemHash(expectedItem), 'caeaade40892');
    assert.notEqual(checklistItemHash(expectedItem), oldTrial.itemHash);
    assert.deepEqual(checklistTrialSummaries(getRules().items), {});
    assert.deepEqual(checklistTrialSummaries(getChecklistDraft().draft!.items), {});
    const required = (error: unknown) => error instanceof ChecklistTrialConflict && error.trials.missing.includes(legacyItem.id);
    const saved = await saveChecklistDraft(admin, { baseVersion: 701, draftRev: 3, rules: getChecklistDraft().draft });
    assert.deepEqual(Object.keys(saved.draft.items[0]!).sort(), Object.keys(expectedItem).sort());
    assert.deepEqual(checklistLegacyTrialItemIds(getRules(), saved.draft), [legacyItem.id]);
    assert.throws(() => publishChecklistDraft(admin, { draftRev: saved.draftRev }), required);
    assert.deepEqual(get('tender_item_trials', legacyItem.id), oldTrial);
    const key = trialReportKey(legacyItem.id, checklistItemHash(expectedItem));
    const sameHashTrial = { ...oldTrial, itemHash: checklistItemHash(expectedItem) };
    for (const slot of [legacyItem.id, key]) {
      put('tender_item_trials', slot, sameHashTrial);
      assert.deepEqual(checklistTrialSummaries(saved.draft.items), {});
      assert.throws(() => publishChecklistDraft(admin, { draftRev: saved.draftRev }), required);
      db.prepare('DELETE FROM documents WHERE collection = ? AND id = ?').run('tender_item_trials', slot);
    }
    put('tender_item_trials', legacyItem.id, sameHashTrial);
    const forced = publishChecklistDraft(admin, { draftRev: saved.draftRev, override: { acceptUntrialed: true, reason: '等待本周复核当前审查项判定结果' } });
    assert.deepEqual(forced.forced?.untrialed, [legacyItem.id]);
    assert.deepEqual(checklistUnverifiedItems(getRules()), { [legacyItem.id]: forced.version });
    const second = await saveChecklistDraft(admin, { baseVersion: forced.version, draftRev: saved.draftRev + 1, rules: getRules() });
    assert.throws(() => publishChecklistDraft(admin, { draftRev: second.draftRev }), required);
    assert.deepEqual(get('tender_rules_history', 'v701'), JSON.parse(JSON.stringify(stored)));
    const currentTrial = { itemHash: checklistItemHash(expectedItem), passed: true, at: '2026-12-08T08:00:00Z', noSample: false };
    put('tender_item_trials', key, { itemId: legacyItem.id, ...currentTrial, logicVersion: CHECKLIST_TRIAL_LOGIC_VERSION, passed: false });
    assert.throws(() => publishChecklistDraft(admin, { draftRev: second.draftRev }), (error: unknown) =>
      error instanceof ChecklistTrialConflict && error.trials.failed.includes(legacyItem.id));
    const currentReport = { itemId: legacyItem.id, ...currentTrial, logicVersion: CHECKLIST_TRIAL_LOGIC_VERSION };
    put('tender_item_trials', key, currentReport);
    assert.deepEqual(checklistTrialSummaries(saved.draft.items), { [legacyItem.id]: currentTrial });
    put('tender_item_trials', legacyItem.id, currentReport);
    const published = publishChecklistDraft(admin, { draftRev: second.draftRev });
    assert.equal(published.forced, undefined);
    assert.deepEqual(getRules(), JSON.parse(JSON.stringify(published)));
    const persisted = JSON.parse(JSON.stringify({ ...published, legacyTrialItemIds: [] }));
    assert.deepEqual(get('tender_rules', 'active'), persisted);
    assert.deepEqual(get('tender_rules_history', 'v' + published.version), persisted);
    assert.deepEqual(checklistLegacyTrialItemIds(getRules()), []);
    assert.deepEqual(checklistUnverifiedItems(getRules()), {});
    assert.deepEqual(checklistTrialSummaries(getRules().items), { [legacyItem.id]: currentTrial });
    const changed = { ...expectedItem, ask: expectedItem.ask + ' 核对测试边界。' };
    assert.deepEqual(checklistTrialSummaries([changed]), {});
  } finally {
    for (const slot of [legacyItem.id, trialReportKey(legacyItem.id, checklistItemHash(expectedItem))]) {
      db.prepare('DELETE FROM documents WHERE collection = ? AND id = ?').run('tender_item_trials', slot);
    }
    put('tender_rules', 'active', activeBefore);
    put('tender_rules', 'draft', draftBefore);
  }
});


test('已清理的旧发布版本和只有草稿带有旧归属的审查项都要重新试跑', async () => {
  const legacyItem: ReviewItem = JSON.parse(readFileSync(new URL('../fixtures/p9/legacy-checklist-item.json', import.meta.url), 'utf8'));
  const activeBefore = get('tender_rules', 'active');
  const draftBefore = get('tender_rules', 'draft');
  const oldReport = get('tender_item_trials', legacyItem.id);
  const secondItem = { ...legacyItem, id: 'legacy-draft-only', name: '仅草稿仍有旧归属' };
  const rules = upgrade({ ...DEFAULT_RULES, version: 901, updatedAt: '', updatedBy: '旧维护者', items: [legacyItem, secondItem] });
  const [first, second] = rules.items;
  const historical = { ...rules, version: 900, items: [legacyItem, second] };
  try {
    put('tender_rules', 'active', rules);
    put('tender_rules_history', 'v900', historical);
    put('tender_rules', 'draft', { draft: { ...rules, items: [first, secondItem] }, draftRev: 3 });
    db.prepare('DELETE FROM documents WHERE collection = ? AND id = ?').run('tender_item_trials', legacyItem.id);
    assert.deepEqual(checklistLegacyTrialItemIds(getRules()), [first.id, second.id]);
    const saved = await saveChecklistDraft(admin, { baseVersion: 901, draftRev: 3, rules: getChecklistDraft().draft });
    assert.deepEqual(checklistLegacyTrialItemIds(getRules(), saved.draft), [first.id, second.id]);
    assert.throws(() => publishChecklistDraft(admin, { draftRev: saved.draftRev }), (error: unknown) => {
      assert.ok(error instanceof ChecklistTrialConflict);
      assert.deepEqual(error.trials.missing, [first.id, second.id]);
      return true;
    });
    const system = publishRules('系统', '更新关键词', (current) => current);
    assert.deepEqual(checklistLegacyTrialItemIds(system), [first.id]);
    assert.deepEqual(get('tender_rules_history', 'v900'), JSON.parse(JSON.stringify(historical)));
  } finally {
    put('tender_rules', 'active', activeBefore);
    put('tender_rules', 'draft', draftBefore);
    if (oldReport) put('tender_item_trials', legacyItem.id, oldReport);
  }
});
