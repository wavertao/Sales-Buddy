import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { testDirectory } from './helpers/temp.ts';
import type { ReviewItem, TrialReport, TrialRow } from '../packages/contracts/tender.ts';

process.env.DATABASE_PATH = testDirectory('tender-full-trial') + '/test.sqlite';
process.env.TENDER_JUDGE_RETRY_MS = '0';
delete process.env.MODEL_NAME;

const { startFullTrial, getFullTrial, getLatestFullTrial, cancelFullTrial } = await import('../apps/server/src/tender/checklist-full-trial.ts');
const { put, get, saveRecord, list } = await import('../apps/server/src/db.ts');
const { parseUpload, loadRunSources } = await import('../apps/server/src/tender/service.ts');
const { checklistTrialSummaries, ChecklistTrialConflict, getRules, publishChecklistDraft } = await import('../apps/server/src/tender/rules.ts');
const { compareItemTrial, getItemTrial, listTrialBids, startItemTrial } = await import('../apps/server/src/tender/checklist-trial.ts');
const { CHECKLIST_TRIAL_LOGIC_VERSION, getTrialReport, saveTrialReport, trialReportKey } = await import('../apps/server/src/tender/checklist-trial-reports.ts');
const { checklistItemHash } = await import('../apps/server/src/tender/checklist-redlines.ts');

const admin = { id: 'full-admin', name: '全量管理员', role: 'admin' as const, teamId: 'full-team' };
const published = getRules();
const moduleId = published.modules[0].id;
const main: ReviewItem = { id: 'full-main', moduleId, name: '质保', terms: ['质保'],
  ask: '核对质保', enabled: true, redLines: [], supporters: [], typicalResponses: [] };
const related = { ...main, id: 'full-related', name: '质保关联' };
const unused = { ...main, id: 'full-unused', name: '出口许可', terms: ['出口许可'] };
const items = [main, related, unused];
const bidIds = ['full-first', 'full-second', 'full-third'];
const report = (id: string) => get<TrialReport>('tender_item_trials', id);
const draft = { ...published, items, judge: { ...published.judge, enabled: true, batchSize: 64 } };
const saveDraft = (draftRev: number, versionItems = items) => put('tender_rules', 'draft', { draftRev, draft: { ...draft, items: versionItems } });
const modelAnswer = (prompt: string) => JSON.stringify(JSON.parse(prompt).map(({ key, text }: { key: string; text: string }) => ({
  key, quote: text, isRequirement: true, party: 'bidder', category: moduleId, strength: 'mandatory',
  reviewItem: main.id, requirements: [{ text, reviewItem: main.id, alsoInvolved: [related.id] }], confidence: 1,
})));

async function settled(jobId: string) {
  for (let count = 0; count < 200; count++) {
    const job = getFullTrial(admin, jobId);
    if (job.status !== 'running') return job;
    await delay(10);
  }
  assert.fail('Full trial did not settle');
}

test('全量试跑复用完整的历史原件，按每份标书一次解析，使用启动指纹且关联项不计多了', async () => {
  saveRecord({ id: 'full-customer', type: 'customer', name: '测试客户', customerId: 'full-customer' });
  for (const [index, id] of bidIds.entries()) {
    const name = '历史标书 ' + (index + 1);
    saveRecord({ id, type: 'bid', name, customerId: 'full-customer' });
    const text = '投标人必须提供设备全生命周期质保协议。本项目质保承诺专用编号 ZB' + index + '，并随响应文件一同提交。';
    const files = [{ name: 'RFP.txt', path: 'package/RFP.txt', bytes: Buffer.from(text) },
      { name: 'readme.bin', path: 'package/readme.bin', bytes: Buffer.from([1, 2, 3]) }];
    const run = await parseUpload(admin.name, name, files);
    assert.deepEqual(loadRunSources(run).files, files);
    put('tender_runs', run.id, { ...run, items: run.items.map((row) => ({ ...row, reviewItem: main.id, alsoInvolved: index === 0 ? [related.id] : undefined, risks: [] })) });
    saveRecord({ id: id + '-doc', type: 'bid_doc', bidId: id, customerId: 'full-customer', tenderRunId: run.id,
      name, bsd: { status: 'approved', reviewedAt: '2026-11-30' } });
  }
  saveDraft(10);
  const changed = { ...main, ask: '补充验收后的质保要求' };
  let calls = 0;
  const before = list('tender_runs').length;
  const { jobId, items: count, estimatedCalls } = startFullTrial(admin, { draftRev: 10, bidIds, scope: 'needed' }, {
    modelCall: async (system, prompt) => {
      assert.match(system, /full-main/);
      if (++calls === 1) saveDraft(11, [changed, related, unused]);
      return modelAnswer(prompt);
    },
  });
  assert.equal(count, 3);
  assert.equal(estimatedCalls, 3);
  assert.throws(() => startFullTrial(admin, { draftRev: 10, bidIds, scope: 'all' }), (error) =>
    (error as { http: number; jobId: string }).http === 409 && (error as { jobId: string }).jobId === jobId);
  const job = await settled(jobId);
  assert.equal(job.status, 'done', job.error);
  assert.equal(job.actualCalls, 3);
  assert.equal(calls, 3);
  assert.equal(list('tender_runs').length, before);
  assert.equal(report(main.id)?.itemHash, checklistItemHash(main));
  assert.notEqual(report(main.id)?.itemHash, checklistItemHash(changed));
  assert.ok(report(main.id)?.bids.every((bid) => bid.rows.length > 0));
  assert.equal(report(related.id)?.noSample, false);
  const relatedBids = report(related.id)?.bids;
  assert.ok(relatedBids?.[0].rows.some((row) => row.kind === 'same' && row.gold === 'normal' && row.now === 'normal'));
  assert.ok(relatedBids?.slice(1).every((bid) => bid.rows.some((row) => row.kind === 'same' && row.reason?.includes('也涉及'))));
  assert.equal(report(unused.id)?.passed, true);
  assert.equal(report(unused.id)?.noSample, true);
  assert.equal(job.summary?.totals.items, 3);
  assert.equal(job.summary?.totals.noSample, 1);
  assert.equal(job.summary?.issues.some(({ itemId }) => itemId === related.id), false);
  assert.deepEqual(getLatestFullTrial(admin), job);
});

test('范围 all 含已验证项，取消和部分失败都不覆盖上一次试跑记录', async () => {
  const prior = report(main.id);
  let enteredSecond!: () => void;
  let releaseSecond!: () => void;
  const secondStarted = new Promise<void>((resolve) => { enteredSecond = resolve; });
  const secondCanFinish = new Promise<void>((resolve) => { releaseSecond = resolve; });
  let calls = 0;
  const { jobId: cancelledId, items: scheduled } = startFullTrial(admin, { draftRev: 11, bidIds, scope: 'all' }, {
    modelCall: async (_system, prompt) => {
      if (++calls === 2) {
        enteredSecond();
        await secondCanFinish;
      }
      return modelAnswer(prompt);
    },
  });
  assert.equal(scheduled, 3);
  await secondStarted;
  assert.equal(getFullTrial(admin, cancelledId).progress.bidsDone, 1);
  assert.equal(cancelFullTrial(admin, cancelledId).status, 'cancelled');
  releaseSecond();
  await delay(10);
  assert.equal(getLatestFullTrial(admin)?.status, 'cancelled');
  assert.deepEqual(report(main.id), prior);

  const missingId = 'full-missing';
  saveRecord({ id: missingId, type: 'bid', name: '丢失文件的标书', customerId: 'full-customer' });
  const doc = { id: missingId + '-doc', bidId: missingId, type: 'bid_doc', name: '标书', customerId: 'full-customer',
    tenderRunId: 'missing-run', bsd: { status: 'approved', reviewedAt: '2026-12-01' } };
  saveRecord(doc);
  put('tender_runs', 'missing-run', { id: 'missing-run', source: 'upload', packageName: '丢失文件的标书', files: [], items: [] });
  const { jobId, items: needed } = startFullTrial(admin, { draftRev: 11, bidIds: [...bidIds, missingId], scope: 'needed' },
    { modelCall: async (_system, prompt) => modelAnswer(prompt) });
  assert.equal(needed, 1);
  const job = await settled(jobId);
  assert.equal(job.status, 'failed');
  assert.equal(job.progress.bidsDone, 3);
  assert.deepEqual(job.summary?.incompleteBids, [missingId]);
  assert.equal(job.summary?.totals.items, 1);
  assert.deepEqual(report(main.id), prior);
});

test('模型批次重试失败标记标书未完成', async () => {

  put('tender_rules', 'draft', { draftRev: 12, draft: { ...draft, judge: { ...draft.judge, prompt: '专项测试模型超时' } } });
  const next = startFullTrial(admin, { draftRev: 12, bidIds: [bidIds[0]], scope: 'all' }, {
    modelCall: async () => { throw new Error('test model timeout'); },
  });
  const job = await settled(next.jobId);
  assert.equal(job.status, 'failed');
  assert.equal(job.actualCalls, 2);
  assert.deepEqual(job.summary?.incompleteBids, [bidIds[0]]);
  assert.match(job.error ?? '', /test model timeout/);
});

test('全量试跑优先使用人工标注和审核前反馈，并恢复已排除条款的正例', async () => {
  const bidId = 'full-labeled';
  const name = '人工校准的历史标书';
  saveRecord({ id: bidId, type: 'bid', name, customerId: 'full-customer' });
  const run = await parseUpload(admin.name, name, [{ name: 'RFP.txt', path: 'package/RFP.txt', bytes: Buffer.from(
    '投标人必须提供设备全生命周期质保协议。本项目质保承诺专用编号 ZB99，并随响应文件一同提交。',
  ) }]);
  const [first, ...rest] = run.items;
  assert.ok(first?.clauseKey);
  const historical = { ...first, reviewItem: main.id, alsoInvolved: undefined, source: 'rule', risks: [] };
  put('tender_runs', run.id, { ...run, items: [historical, ...rest,
    { ...historical, clauseKey: 'before-cutoff' }, { ...historical, clauseKey: 'at-cutoff' },
  ] });
  put('tender_excluded', run.id, [{ ...first, clauseKey: 'excluded-label', reason: '试跑前已排除' }]);
  saveRecord({ id: bidId + '-doc', type: 'bid_doc', bidId, customerId: 'full-customer', tenderRunId: run.id,
    name, bsd: { status: 'approved', reviewedAt: '2026-11-30' } });
  put('tender_item_answers', main.id + ':' + bidId + ':' + first.clauseKey,
    { bidId, clauseKey: first.clauseKey, correct: false });
  put('tender_item_answers', related.id + ':' + bidId + ':excluded-label',
    { bidId, clauseKey: 'excluded-label', correct: true, level: 'high' });
  for (const [clauseKey, at] of [['before-cutoff', '2026-11-29'], ['at-cutoff', '2026-11-30']]) {
    put('tender_feedback', bidId + ':' + clauseKey, { bidId, clauseKey, at, isRequirement: false, party: 'owner' });
  }
  saveDraft(13);
  const { jobId } = startFullTrial(admin, { draftRev: 13, bidIds: [bidId], scope: 'all' },
    { modelCall: async (_system, prompt) => modelAnswer(prompt) });
  const job = await settled(jobId);
  assert.equal(job.status, 'done', job.error);
  const mainRows = new Map(report(main.id)?.bids[0].rows.map((row) => [row.clauseKey, row]));
  assert.equal(mainRows.get(first.clauseKey)?.kind, 'extra');
  assert.equal(mainRows.get(first.clauseKey)?.gold, 'none');
  assert.equal(mainRows.get('before-cutoff')?.gold, 'none');
  assert.equal(mainRows.get('at-cutoff')?.kind, 'missing');
  const restored = report(related.id)?.bids[0].rows.find(({ clauseKey }) => clauseKey === 'excluded-label');
  assert.equal(restored?.gold, 'high');
  assert.equal(restored?.kind, 'missing');
  assert.equal(restored?.fileId, run.id + ':' + first.fileId);
});

test('全量试跑按同一原文将历史父条款对齐多条子需求，重复片段仍可单独计为新增', async () => {
  const bidId = 'full-split';
  const name = '拆条对齐的历史标书';
  saveRecord({ id: bidId, type: 'bid', name, customerId: 'full-customer' });
  const warranty = '提供设备质保协议';
  const duration = '提交五年质保承诺';
  const service = '配置质保专用服务台';
  const newWarranty = '提供设备质保协议及公证副本';
  const run = await parseUpload(admin.name, name, [{ name: 'RFP.txt', path: 'package/RFP.txt', bytes: Buffer.from(
    `投标人必须${warranty}，并${duration}，同时${service}。\n\n投标人须${newWarranty}，并提交与本标书配套的独立投标资料。`,
  ) }]);
  const parent = run.items.find(({ text }) => text.includes(duration));
  assert.ok(parent?.clauseKey);
  const { clauseKey } = await import('../apps/server/src/tender/judge.ts');
  const exactKey = parent.clauseKey + ':req:' + clauseKey(main.id + ':' + service);
  const historicalSection = '旧版识别标题 · 质保要求';
  put('tender_runs', run.id, { ...run, items: [
    { ...parent, section: historicalSection, reviewItem: main.id, alsoInvolved: undefined, risks: [] },
    { ...parent, section: historicalSection, clauseKey: exactKey, text: service, reviewItem: main.id, alsoInvolved: undefined, risks: [] },
  ] });
  put('tender_item_answers', main.id + ':' + bidId + ':' + parent.clauseKey,
    { bidId, clauseKey: parent.clauseKey, correct: true, level: 'high' });
  saveRecord({ id: bidId + '-doc', type: 'bid_doc', bidId, customerId: 'full-customer', tenderRunId: run.id,
    name, bsd: { status: 'approved', reviewedAt: '2026-11-30' } });
  for (const retained of [true, false]) {
    const draftRev = retained ? 14 : 17;
    put('tender_rules', 'draft', { draftRev, draft: { ...draft, judge: { ...draft.judge, prompt: '拆分风险回归 ' + draftRev } } });
    const { jobId } = startFullTrial(admin, { draftRev, bidIds: [bidId], scope: 'all' }, {
      modelCall: async (_system, prompt) => JSON.stringify(JSON.parse(prompt).map(({ key, text }: { key: string; text: string }) => ({
        key, quote: text, isRequirement: true, party: 'bidder', category: moduleId, strength: 'mandatory',
        reviewItem: main.id,
        requirements: text.includes(duration)
          ? [warranty, duration, service].map((fragment) => ({ text: fragment, reviewItem: main.id,
            risks: retained && fragment === duration ? [{ label: '质保高风险', severity: 'high' }] : [] }))
          : [{ text: newWarranty, reviewItem: main.id }, { text: '提交与本标书配套的独立投标资料', reviewItem: unused.id }],
        confidence: 1,
      }))),
    });
    const job = await settled(jobId);
    assert.equal(job.status, 'done', job.error);
    const comparison = report(main.id)?.bids[0];
    assert.deepEqual(comparison?.counts, { same: retained ? 2 : 1, extra: 1, missing: 0, wrong: retained ? 0 : 1 });
    assert.equal(comparison?.rows.find((row) => row.clauseKey === exactKey)?.kind, 'same');
    const aggregate: TrialRow | undefined = comparison?.rows.find((row) => row.clauseKey === parent.clauseKey);
    assert.equal(aggregate?.gold, 'high');
    assert.equal(aggregate?.now, retained ? 'high' : 'normal');
    assert.equal(aggregate?.fileId, run.id + ':' + parent.fileId);
    assert.match(aggregate?.reason ?? '', /拆分.*最高风险/);
    const extra = comparison?.rows.filter(({ kind }) => kind === 'extra');
    assert.deepEqual(extra?.map(({ excerpt }) => excerpt), [newWarranty]);
    assert.notEqual(extra?.[0].clauseKey, parent.clauseKey);
  }
});

test('同源历史子条款合并为整句时按最高风险比较，异源子条款仍然计为缺失', async () => {
  const bidId = 'full-merged';
  const name = '合并对齐的历史标书';
  saveRecord({ id: bidId, type: 'bid', name, customerId: 'full-customer' });
  const warranty = '提供设备质保协议';
  const duration = '提交五年质保承诺';
  const run = await parseUpload(admin.name, name, [
    { name: 'RFP.txt', path: 'package/RFP.txt', bytes: Buffer.from(`本项目的投标人必须${warranty}，并且${duration}，随正式投标文件一同提交。`) },
    { name: 'readme.bin', path: 'package/readme.bin', bytes: Buffer.from([1, 2, 3]) },
  ]);
  const parent = run.items.find(({ text }) => text.includes(duration));
  assert.ok(parent?.clauseKey);
  const otherFile = run.files.find(({ id }) => id !== parent.fileId);
  assert.ok(otherFile);
  const keyOf = (suffix: string) => parent.clauseKey + ':req:' + suffix;
  const highKey = parent.clauseKey + ':rule:0:' + parent.text.length;
  const otherKey = keyOf('other-file');
  const fragment = (text: string, clauseKey: string) => ({ ...parent, section: '旧版识别标题 · 质保要求', text, clauseKey, reviewItem: main.id, alsoInvolved: undefined, risks: [] });
  put('tender_item_answers', main.id + ':' + bidId + ':' + highKey,
    { bidId, clauseKey: highKey, correct: true, level: 'high' });
  saveRecord({ id: bidId + '-doc', type: 'bid_doc', bidId, customerId: 'full-customer', tenderRunId: run.id,
    name, bsd: { status: 'approved', reviewedAt: '2026-11-30' } });
  saveDraft(16);
  for (const warrantyKey of [keyOf('warranty'), parent.clauseKey]) {
    put('tender_runs', run.id, { ...run, items: [
      fragment(warranty, warrantyKey),
      fragment(parent.text, highKey),
      { ...fragment(duration, otherKey), fileId: otherFile.id, fileName: otherFile.name },
    ] });
    const { jobId } = startFullTrial(admin, { draftRev: 16, bidIds: [bidId], scope: 'all' }, {
      modelCall: async (_system, prompt) => JSON.stringify(JSON.parse(prompt).map(({ key, text }: { key: string; text: string }) => ({
        key, quote: text, isRequirement: true, party: 'bidder', category: moduleId, strength: 'mandatory',
        reviewItem: main.id, risks: [{ label: '质保高风险', severity: 'high' }], confidence: 1,
      }))),
    });
    const job = await settled(jobId);
    assert.equal(job.status, 'done', job.error);
    const comparison = report(main.id)?.bids[0];
    assert.deepEqual(comparison?.counts, { same: 1, extra: 0, missing: 1, wrong: 0 });
    const aggregate: TrialRow | undefined = comparison?.rows.find((row) => row.clauseKey === parent.clauseKey);
    assert.equal(aggregate?.gold, 'high');
    assert.equal(aggregate?.now, 'high');
    assert.match(aggregate?.reason ?? '', /合并.*最高风险/);
    const foreign = comparison?.rows.find((row) => row.clauseKey === otherKey);
    assert.equal(foreign?.kind, 'missing');
    assert.equal(foreign?.fileId, run.id + ':' + otherFile.id);
  }
});

test('同源整句否决兜底与普通子条款一起对齐历史整条', async () => {
  const bidId = 'full-recovered-guard';
  const name = '有整句否决兜底的历史标书';
  saveRecord({ id: bidId, type: 'bid', name, customerId: 'full-customer' });
  const independent = '投标人必须提交五年质保承诺及质保技术协议';
  const consequence = '其投标视为无效。';
  const text = independent + '并且未提交投标保证金的，' + consequence;
  const run = await parseUpload(admin.name, name, [
    { name: 'RFP.txt', path: 'package/RFP.txt', bytes: Buffer.from(text) },
  ]);
  const parent = run.items.find((row) => row.text === text);
  assert.ok(parent?.clauseKey);
  put('tender_runs', run.id, { ...run, items: [
    { ...parent, reviewItem: main.id, alsoInvolved: undefined, strength: 'prohibited' },
  ] });
  saveRecord({ id: bidId + '-doc', type: 'bid_doc', bidId, customerId: 'full-customer', tenderRunId: run.id,
    name, bsd: { status: 'approved', reviewedAt: '2026-11-30' } });
  saveDraft(18);
  const { jobId } = startFullTrial(admin, { draftRev: 18, bidIds: [bidId], scope: 'all' }, {
    modelCall: async (_system, prompt) => JSON.stringify(JSON.parse(prompt).map(({ key, text }: { key: string; text: string }) => ({
      key, quote: text, isRequirement: true, party: 'bidder', category: moduleId, strength: 'mandatory', reviewItem: main.id,
      requirements: [independent, consequence].map((fragment) => ({ text: fragment, reviewItem: main.id })),
      confidence: 1,
    }))),
  });
  const job = await settled(jobId);
  assert.equal(job.status, 'done', job.error);
  const comparison = report(main.id)?.bids[0];
  assert.deepEqual(comparison?.counts, { same: 1, extra: 0, missing: 0, wrong: 0 });
  assert.equal(comparison?.rows[0]?.clauseKey, parent.clauseKey);
  assert.equal(comparison?.rows[0]?.now, 'veto');
  assert.match(comparison?.rows[0]?.reason ?? '', /拆分.*最高风险/);
});

test('同键的两个独立单条需求分别计为历史缺失和本次新增', async () => {
  const bidId = 'full-reused-parent-key';
  const name = '同一原文下的不同单条需求';
  const previous = '提供设备质保协议';
  const replacement = '提交五年质保承诺';
  const text = `本项目的投标人应${previous}，并且${replacement}，随正式投标文件一同提交。`;
  const files = [{ name: 'RFP.txt', path: 'package/RFP.txt', bytes: Buffer.from(text) }];
  const modelAnswerFor = (fragment: string) => async (_system: string, prompt: string) =>
    JSON.stringify(JSON.parse(prompt).map(({ key, text }: { key: string; text: string }) => ({
      key, quote: text, isRequirement: true, party: 'bidder', category: moduleId, strength: 'required', reviewItem: main.id,
      requirements: [{ text: fragment, reviewItem: main.id }], confidence: 1,
    })));
  saveRecord({ id: bidId, type: 'bid', name, customerId: 'full-customer' });
  const run = await parseUpload(admin.name, name, files);
  const { clauseKey, makeJudge } = await import('../apps/server/src/tender/judge.ts');
  const { parsePackage } = await import('../apps/server/src/tender/pipeline.ts');
  const historical = await parsePackage(draft, name, files, 'upload', {
    judge: makeJudge(modelAnswerFor(previous), 'model', 'historical-test'),
  });
  const [parent] = historical.items;
  assert.equal(parent?.text, previous);
  assert.equal(parent.clauseKey, clauseKey(text));
  put('tender_runs', run.id, { ...run, items: [{ ...parent, fileId: run.files[0].id }] });
  saveRecord({ id: bidId + '-doc', type: 'bid_doc', bidId, customerId: 'full-customer', tenderRunId: run.id,
    name, bsd: { status: 'approved', reviewedAt: '2026-11-30' } });
  saveDraft(19);
  const { jobId } = startFullTrial(admin, { draftRev: 19, bidIds: [bidId], scope: 'all' }, {
    modelCall: modelAnswerFor(replacement),
  });
  const job = await settled(jobId);
  assert.equal(job.status, 'done', job.error);
  const comparison = report(main.id)?.bids[0];
  assert.deepEqual(comparison?.counts, { same: 0, extra: 1, missing: 1, wrong: 0 });
  const rows = comparison?.rows ?? [];
  assert.equal(new Set(rows.map(({ clauseKey }) => clauseKey)).size, 2);
  assert.equal(rows.find(({ kind }) => kind === 'missing')?.clauseKey, parent.clauseKey);
  assert.deepEqual(rows.map(({ kind, excerpt, gold, now }) => ({ kind, excerpt, gold, now })),
    [{ kind: 'extra', excerpt: replacement, gold: 'none', now: 'normal' },
      { kind: 'missing', excerpt: previous, gold: 'normal', now: 'none' }]);

  for (const [draftRev, historicalSource, counts] of [
    [23, { section: '旧版识别标题 · 质保要求' }, { same: 1, extra: 0, missing: 0, wrong: 0 }],
    [24, { location: '表格第 2 行' }, { same: 0, extra: 1, missing: 1, wrong: 0 }],
  ] as const) {
    put('tender_runs', run.id, { ...run, items: [{ ...parent, ...historicalSource, fileId: run.files[0].id }] });
    const item = { ...main, ask: '来源一致性核对 ' + draftRev };
    saveDraft(draftRev, [item]);
    const { jobId } = startFullTrial(admin, { draftRev, bidIds: [bidId], scope: 'all' }, { modelCall: modelAnswerFor(previous) });
    const result = await settled(jobId);
    assert.equal(result.status, 'done', result.error);
    assert.deepEqual(getTrialReport(item.id, checklistItemHash(item))?.bids[0]?.counts, counts);
  }

  for (const [draftRev, historicalText, currentText, alignment] of [
    [21, text, replacement, '拆分'],
    [22, previous, text, '合并'],
  ] as const) {
    put('tender_runs', run.id, { ...run, items: [{ ...parent, text: historicalText, fileId: run.files[0].id }] });
    put('tender_rules', 'draft', { draftRev, draft: { ...draft, judge: { ...draft.judge, prompt: '整条与单子条款对齐 ' + draftRev } } });
    const aligned = startFullTrial(admin, { draftRev, bidIds: [bidId], scope: 'all' }, {
      modelCall: modelAnswerFor(currentText),
    });
    const result = await settled(aligned.jobId);
    assert.equal(result.status, 'done', result.error);
    const bid = report(main.id)?.bids[0];
    assert.deepEqual(bid?.counts, { same: 1, extra: 0, missing: 0, wrong: 0 });
    assert.equal(bid?.rows[0].clauseKey, parent.clauseKey);
    assert.ok(bid?.rows[0].reason?.includes(alignment));
  }
});

test('全量试跑保留执行期间针对未保存编辑完成的单项试跑', async () => {
  const edited = { ...main, ask: '核对采购合同中的设备质保' };
  const draftRev = 20;
  put('tender_rules', 'draft', { draftRev, draft: { ...draft, judge: { ...draft.judge, prompt: '并发试跑回归' } } });
  let singleTrial: TrialReport | undefined;
  const { jobId } = startFullTrial(admin, { draftRev, bidIds: [bidIds[0]], scope: 'all' }, {
    modelCall: async (_system, prompt) => {
      startItemTrial(admin, main.id, [bidIds[0]], edited);
      for (let attempt = 0; attempt < 100; attempt++) {
        singleTrial = report(main.id);
        if (singleTrial?.itemHash === checklistItemHash(edited)) break;
        await delay(10);
      }
      assert.equal(singleTrial?.itemHash, checklistItemHash(edited));
      return modelAnswer(prompt);
    },
  });
  const job = await settled(jobId);
  assert.equal(job.status, 'done', job.error);
  assert.equal(job.summary?.totals.items, items.length);
  assert.deepEqual(report(main.id), singleTrial);
});

test('只跑需要的会补跑移除归属后仍未通过的未编辑项', async () => {
  const legacy = { ...main, dedupe: { role: 'related', primaryItemId: related.id } };
  put('tender_rules', 'active', { ...draft, items: [legacy, related] });
  saveDraft(15, [main, related]);
  for (const item of [main, related]) {
    const oldReport = { itemId: item.id, itemHash: checklistItemHash(item), passed: true };
    put('tender_item_trials', item.id, oldReport);
    put('tender_item_trials', trialReportKey(item.id, oldReport.itemHash), oldReport);
  }
  const { jobId, items: scheduled } = startFullTrial(admin, { draftRev: 15, bidIds: [bidIds[0]], scope: 'needed' },
    { modelCall: async (_system, prompt) => modelAnswer(prompt) });
  assert.equal(scheduled, 1);
  const job = await settled(jobId);
  assert.equal(job.status, 'done', job.error);
  assert.equal(report(main.id)?.passed, true);
  assert.equal(report(main.id)?.logicVersion, CHECKLIST_TRIAL_LOGIC_VERSION);
  assert.equal(report(related.id)?.logicVersion, undefined);
  assert.equal(report(related.id)?.passed, true);
  const repeat = startFullTrial(admin, { draftRev: 15, bidIds: [bidIds[0]], scope: 'needed' });
  assert.equal(repeat.items, 0);
  assert.equal((await settled(repeat.jobId)).status, 'done');
});


test('整条判定没有原文证据的分数数值即使风险相同也阻止全量试跑通过', async () => {
  const bidId = 'full-whole-unverified-number';
  const name = '历史标书包含分数质保期';
  const text = '投标人承诺的设备质保期为 1/2 年，并须在正式投标响应文件中提交书面质保承诺及设备质保技术协议。';
  const target: ReviewItem = { ...main, redLines: [{
    id: 'full-whole-veto', text: '质保期（年） < 5 年', level: 'veto',
    compiled: { mode: 'check', field: '质保期', unit: '年', op: '<', value: 5 },
  }] };
  saveRecord({ id: bidId, type: 'bid', name, customerId: 'full-customer' });
  const files = [{ name: 'RFP.txt', path: 'package/RFP.txt', bytes: Buffer.from(text) }];
  const run = await parseUpload(admin.name, name, files);
  const { makeJudge } = await import('../apps/server/src/tender/judge.ts');
  const { parsePackage } = await import('../apps/server/src/tender/pipeline.ts');
  const answer = (values?: { field: string; value: number; unit: string; evidence: null }[]) => async (_system: string, prompt: string) =>
    JSON.stringify(JSON.parse(prompt).map(({ key, text }: { key: string; text: string }) => ({
      key, quote: text.slice(0, 10), isRequirement: true, party: 'bidder', category: moduleId, strength: 'required', reviewItem: main.id, values, confidence: 1,
    })));
  const historical = await parsePackage(draft, name, files, 'upload', { judge: makeJudge(answer(), 'model', 'historical-test') });
  const parent = historical.items.find((row) => row.text.includes('1/2'));
  assert.ok(parent?.clauseKey);
  assert.equal(parent.text, text);
  put('tender_runs', run.id, { ...run, items: [{ ...parent, fileId: run.files[0].id }] });
  saveRecord({ id: bidId + '-doc', type: 'bid_doc', bidId, customerId: 'full-customer', tenderRunId: run.id,
    name, bsd: { status: 'approved', reviewedAt: '2026-11-30' } });
  saveDraft(21, [target]);
  const { jobId } = startFullTrial(admin, { draftRev: 21, bidIds: [bidId], scope: 'all' }, {
    modelCall: answer([{ field: '质保期', value: 10, unit: '年', evidence: null }]),
  });
  const job = await settled(jobId);
  assert.equal(job.status, 'done', job.error);
  const result = getTrialReport(target.id, checklistItemHash(target));
  assert.equal(result?.passed, false);
  assert.equal(job.actualCalls, 1);
  assert.deepEqual(result.bids[0]?.counts, { same: 1, extra: 0, missing: 0, wrong: 0 });
  assert.equal(result.bids[0]?.pending, 1);
  assert.equal(result.bids[0]?.rows[0]?.clauseKey, parent.clauseKey);
  assert.match(result.bids[0]?.rows[0]?.reason ?? '', /数值证据/);
  assert.equal(job.summary?.issues.find(({ itemId }) => itemId === target.id)?.pending, 1);
  assert.equal(result.bids[0]?.rows[0]?.gold, 'normal');
  assert.equal(result.bids[0]?.rows[0]?.now, 'normal');
  assert.match(result.blockers.join(''), /数值证据待复核/);
  const rerun = startFullTrial(admin, { draftRev: 21, bidIds: [bidId], scope: 'all' }, {
    modelCall: async () => '[]',
  });
  const completed = await settled(rerun.jobId);
  assert.equal(completed.status, 'done', completed.error);
  assert.equal(completed.actualCalls, 2);
  const omitted = getTrialReport(target.id, checklistItemHash(target));
  assert.equal(omitted?.passed, false);
  assert.equal(omitted?.bids[0]?.pending, 1);
});


for (const split of ['paraphrased', 'omitted', 'unverified'] as const) {
  test(`恢复条款数值待复核阻止发布，补全证据后同配置复跑可发布（${split}）`, async () => {
    const bidId = 'full-numeric-logic-upgrade-' + split;
    const name = '可核验的质保期 ' + split;
    const validChild = '必须承诺主设备质保期为 10 年';
    const omitted = '投标人必须承诺备用设备质保期为 12 年并在最终商务投标响应文件中提交完整的书面承诺及质保协议 ' + split + '。';
    const text = '投标人' + validChild + '并且' + omitted;
    const line = {
      id: 'full-publish-warranty', text: '质保期（年） < 5 年', level: 'veto' as const,
      compiled: { mode: 'check' as const, field: '质保期', unit: '年', op: '<' as const, value: 5 },
      compiledText: '质保期（年） < 5 年',
    };
    const original = { ...main, redLines: [line] };
    const edited = { ...original, ask: '核对质保及书面技术协议' };
    const ordinary = { ...related, ask: '核对相关说明' };
    put('tender_rules', 'active', { ...draft, items: [original, related] });

    saveDraft(25, [original, related]);
    assert.equal(publishChecklistDraft(admin, { draftRev: 25 }).forced, undefined);
    const active = getRules();
    put('tender_rules', 'draft', { draftRev: 27, draft: { ...active, items: [edited, ordinary] } });

    saveRecord({ id: 'full-customer', type: 'customer', name: '测试客户', customerId: 'full-customer' });
    saveRecord({ id: bidId, type: 'bid', name, customerId: 'full-customer' });
    const files = [{ name: 'RFP.txt', path: 'package/RFP.txt', bytes: Buffer.from(text) }];
    const run = await parseUpload(admin.name, name, files);
    const { makeJudge } = await import('../apps/server/src/tender/judge.ts');
    const { parsePackage } = await import('../apps/server/src/tender/pipeline.ts');
    const historical = await parsePackage(draft, name, files, 'upload', {
      judge: makeJudge(async (_system, prompt) => modelAnswer(prompt), 'model', 'historical-numeric-logic-test'),
    });
    const source = historical.items.find((item) => item.text === text);
    assert.ok(source?.clauseKey, JSON.stringify({ items: historical.items.map((item) => item.text), judge: historical.judge }));
    put('tender_runs', run.id, { ...run, items: [{ ...source, fileId: run.files[0].id, risks: [] }] });
    saveRecord({ id: bidId + '-doc', type: 'bid_doc', bidId, customerId: 'full-customer', tenderRunId: run.id,
      name, bsd: { status: 'approved', reviewedAt: '2026-11-30' } });

    const oldReport = (item: ReviewItem): TrialReport => ({
      itemId: item.id, itemHash: checklistItemHash(item), logicVersion: 3, at: '2026-11-30T01:00:00Z',
      durationMs: 10, mode: 'compare', bids: [], suggestions: [], passed: true, blockers: [],
    });
    const stale = oldReport(edited);
    const unaffected = oldReport(ordinary);
    for (const trial of [stale, unaffected]) {
      put('tender_item_trials', trial.itemId, trial);
      put('tender_item_trials', trialReportKey(trial.itemId, trial.itemHash), trial);
    }
    const before = checklistTrialSummaries([edited, ordinary]);
    assert.equal(before[edited.id], undefined);
    assert.equal(before[ordinary.id]?.passed, true);
    assert.equal(getItemTrial(admin, stale.itemId, stale.itemHash), null);
    assert.deepEqual(getItemTrial(admin, unaffected.itemId, unaffected.itemHash), unaffected);
    assert.throws(() => publishChecklistDraft(admin, { draftRev: 27 }), (error: unknown) => {
      assert.ok(error instanceof ChecklistTrialConflict);
      assert.deepEqual(error.trials.missing, [edited.id]);
      return true;
    });
    const judge = (response: typeof split | 'complete') => async (_system: string, prompt: string) =>
      JSON.stringify(JSON.parse(prompt).map(({ key, text }: { key: string; text: string }) => ({
        key, quote: text, isRequirement: true, party: 'bidder', category: moduleId, strength: 'mandatory', reviewItem: main.id,
        values: [{ field: '质保期', value: 10, unit: '年', evidence: '主设备质保期为 10 年' }], confidence: 1,
        requirements: [
          { text: validChild, reviewItem: main.id, alsoInvolved: [ordinary.id], values: [{ field: '质保期', value: 10, unit: '年', evidence: '主设备质保期为 10 年' }] },
          ...(response === 'omitted' ? [] : [{
            text: response === 'paraphrased' ? '备用设备需要提供十二年保修' : omitted, reviewItem: main.id, alsoInvolved: [ordinary.id],
            values: [{ field: '质保期', value: 12, unit: '年', evidence: response === 'unverified' ? '主设备质保期为 10 年' : '备用设备质保期为 12 年' }],
          }]),
        ],
      })));
    const parsed = await parsePackage({ ...draft, items: [edited, ordinary] }, name, files, 'upload', {
      judge: makeJudge(judge(split), 'model', 'partial-split-numeric-test'),
    });
    const recovered = parsed.items.find((row) => row.text === omitted);
    assert.ok(recovered?.needsReview && recovered.incompleteNumericEvidence);
    assert.equal(recovered.reviewItem, edited.id);
    assert.equal(recovered.source, split === 'unverified' ? 'model' : 'rule');
    assert.equal(recovered.checks, undefined);
    const valid = parsed.items.find((row) => row.text === validChild);
    assert.ok(valid);
    assert.ok(valid.checks?.some(({ hit }) => !hit));
    assert.equal(valid.incompleteNumericEvidence, undefined);

    const job = startFullTrial(admin, { draftRev: 27, bidIds: [bidId], scope: 'needed' }, { modelCall: judge(split) });
    assert.equal(job.items, 1);
    const settledJob = await settled(job.jobId);
    assert.equal(settledJob.status, 'done', settledJob.error);
    const fresh = getItemTrial(admin, stale.itemId, stale.itemHash);
    assert.equal(fresh?.logicVersion, CHECKLIST_TRIAL_LOGIC_VERSION);
    assert.equal(fresh.passed, false);
    const bid = fresh.bids[0];
    assert.deepEqual(bid?.counts, { same: 1, extra: 0, missing: 0, wrong: 0 });
    assert.equal(bid?.rows[0]?.gold, 'normal');
    assert.equal(bid?.rows[0]?.now, 'normal');
    assert.equal(bid?.pending, 1);
    assert.match(fresh.blockers.join(''), /数值证据待复核/);
    const summary = checklistTrialSummaries([edited, ordinary])[edited.id];
    assert.equal(summary?.passed, false);
    assert.equal(summary?.pending, 1);
    assert.throws(() => publishChecklistDraft(admin, { draftRev: 27 }), (error: unknown) => {
      assert.ok(error instanceof ChecklistTrialConflict);
      assert.deepEqual(error.trials.failed, [edited.id]);
      assert.deepEqual(error.trials.missing, []);
      return true;
    });

    if (split === 'unverified') {
      const sample = listTrialBids(admin).find((option) => option.bidId === bidId)!;
      const single = await compareItemTrial(edited, { ...active, items: [edited, ordinary] }, [
        { bid: sample, clauses: [{ source, gold: 'normal', marked: false }] },
      ], () => {}, makeJudge(judge(split), 'model', 'single-numeric-logic-test'));
      assert.equal(single.itemHash, stale.itemHash);
      assert.equal(single.passed, false);
      assert.equal(single.bids[0]?.pending, 1);
      saveTrialReport(single, 'force');
      assert.equal(checklistTrialSummaries([edited, ordinary])[edited.id]?.pending, 1);
    }

    const retry = startFullTrial(admin, { draftRev: 27, bidIds: [bidId], scope: 'needed' }, { modelCall: judge('complete') });
    assert.equal(retry.items, 1);
    assert.equal(retry.estimatedCalls, 1);
    const retried = await settled(retry.jobId);
    assert.equal(retried.status, 'done', retried.error);
    assert.equal(retried.actualCalls, 1);
    const corrected = getItemTrial(admin, stale.itemId, stale.itemHash);
    assert.equal(corrected?.passed, true, JSON.stringify(corrected));
    assert.equal(corrected.bids[0]?.pending, undefined);
    assert.equal(checklistTrialSummaries([edited, ordinary])[edited.id]?.pending, undefined);
    assert.equal(publishChecklistDraft(admin, { draftRev: 27 }).forced, undefined);
  });
}
