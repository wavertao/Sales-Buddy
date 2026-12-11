import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { testDirectory } from './helpers/temp.ts';
import { setTimeout as delay } from 'node:timers/promises';
import type { ReviewItem, TenderRuleSet } from '../packages/contracts/tender.ts';

process.env.DATABASE_PATH = join(testDirectory('tender-review-followup'), 'test.sqlite');
process.env.TENDER_JUDGE_RETRY_MS = '0';
delete process.env.MODEL_NAME;

const { DEFAULT_RULES } = await import('../apps/server/src/tender/default-rules.ts');
const { DEFAULT_CHECKLIST } = await import('../apps/server/src/tender/default-checklist.ts');
const { parsePackage, createTenderClauseAssessor } = await import('../apps/server/src/tender/pipeline.ts');
const { parseVerdicts, makeJudge } = await import('../apps/server/src/tender/judge.ts');
const { programChecks, missingChecks, scopedChecklistEvidence } = await import('../apps/server/src/tender/checks.ts');
const { compareItemTrial, getItemTrial, startItemTrial } = await import('../apps/server/src/tender/checklist-trial.ts');
const { startFullTrial, getFullTrial } = await import('../apps/server/src/tender/checklist-full-trial.ts');
const { getTrialReport } = await import('../apps/server/src/tender/checklist-trial-reports.ts');
const { getRules, publishChecklistDraft } = await import('../apps/server/src/tender/rules.ts');
const { parseUpload, getJob } = await import('../apps/server/src/tender/service.ts');
const { checklistItemHash } = await import('../apps/server/src/tender/checklist-redlines.ts');
const { saveRecord, put } = await import('../apps/server/src/db.ts');

const rules = (): TenderRuleSet => structuredClone({
  ...DEFAULT_RULES,
  ...DEFAULT_CHECKLIST,
  version: 1, updatedAt: '', updatedBy: 'test',
});
const txt = (name: string, text: string) => ({ name, path: name, bytes: new TextEncoder().encode(text) });
const admin = { id: 'fu-admin', name: '管理员', role: 'admin' as const, teamId: 'fu-team' };
const item = (patch: Partial<ReviewItem> = {}): ReviewItem => ({
  id: 'ri-followup', moduleId: 'technical', name: '质保期', ask: '核对质保期',
  supporters: [], typicalResponses: [], redLines: [], terms: ['质保'], enabled: true, ...patch,
});

test('模型子项逐项校验：坏子项不连累有效子项，并触发遗漏义务复核', async () => {
  const cfg = rules();
  cfg.options.minCharsPerPage = 8;
  cfg.options.clauseMinLength = 8;
  const target = item();
  cfg.items = [target];
  const covered = '投标人必须提交容量测试原始记录';
  const omitted = '并且必须提供 RTE 测试报告';
  const text = covered + omitted;
  const judge = makeJudge(async (_system, user) => JSON.stringify({
    results: (JSON.parse(user) as { key: string; text: string }[]).filter(({ text: source }) => source === text).map(({ key }) => ({
      key, isRequirement: true, party: 'bidder', category: target.moduleId, strength: 'mandatory', quote: text, confidence: .9,
      requirements: [{ text: covered, reviewItem: target.id }, { category: target.moduleId }],
    })),
  }), 'model', 'followup-malformed-requirement');
  const { items } = await parsePackage(cfg, '逐项解析', [txt('招标文件.txt', '第四章 技术要求\n' + text)], 'upload', { judge });
  assert.equal(items.length, 2);
  assert.equal(items.find(({ text: value }) => value === covered)?.source, 'model');
  const recovered = items.find(({ source }) => source === 'rule');
  assert.match(recovered?.text ?? '', /RTE 测试报告/);
  assert.ok(recovered?.needsReview);
  assert.ok(recovered?.reviewReasons?.some((reason) => reason.includes('遗漏义务') || reason.includes('未覆盖原文义务')));

  const { ok } = parseVerdicts(JSON.stringify({ results: [{
    key: 'structured', category: target.moduleId, reviewItem: target.id, requirements: [{ category: target.moduleId }],
  }] }), [{ key: 'structured', text, matchOnly: true, section: '', fileName: '要求.xlsx', fileRole: 'technical_spec', hint: { risks: [] } }]);
  const structured = ok.get('structured');
  assert.equal(structured?.requirementsRejected, 1);
  const assessment = createTenderClauseAssessor(cfg)(text, '', structured, { decision: { reason: '保留规则判定' } });
  assert.equal(assessment.rows.length, 1);
  assert.equal(assessment.rows[0].reviewItem?.id, target.id);
  assert.ok(assessment.rows[0].strength);
  assert.equal(assessment.rows[0].reason, '保留规则判定');
  assert.ok(assessment.rows[0].needsReview);
});

test('数值证据在整条原文中排除截断数字、分数和带单位范围的两个端点', () => {
  const threshold = {
    id: 'warranty', text: '质保期不得短于五年', level: 'high' as const,
    compiled: { mode: 'check' as const, field: '质保期', op: '<' as const, value: 5, unit: '年' },
  };
  const target = item({ redLines: [threshold] });
  const check = (text: string, evidence: string, value: number, unit = '年', parent = text) =>
    scopedChecklistEvidence(text, target, [{ field: '质保期', value, unit, evidence }], [], [], false, parent);
  for (const [text, evidence, value, unit, parent] of [
    ['质保期为 12 年', '2 年', 2],
    ['质保期为 1/2 年', '1/2 年', 2],
    ['质保期为 1/2 年', '2 年', 2],
    ['质保期为 .2 年', '2 年', 2],
    ['质保期为 -2 年', '2 年', 2],
    ['质保期为 ½ 年', '½ 年', 2],
    ['质保期为 1⁄2 年', '1⁄2 年', 2],
    ['质保期为 2 年至 3 年', '2 年', 2],
    ['质保期为 2 年至 3 年', '3 年', 3],
    ['Warranty is 2 years to 3 years', '2 years', 2, 'years'],
    ['Warranty is 2 years to 3 years', '3 years', 3, 'years'],
    ['Warranty is between 2 years and 3 years', '3 years', 3, 'years'],
    ['质保期为 2 年', '2 年', 2, '年', '质保期为 2 年至 3 年，部件寿命为 2 年'],
    ['3 年质保', '3 年', 3, '年', '2 年至 3 年质保'],
    ['2 年质保', '2 年', 2, '年', '原厂 1/2 年质保，部件另有 2 年质保'],
  ] as const) {
    const result = check(text, evidence, value, unit, parent);
    assert.equal(result.values.length, 0, text + ' / ' + evidence);
    assert.equal(result.complete, false);
    assert.ok(result.reasons.some((reason) => reason.includes('原文依据')));
  }
  const supported = check('质保期为 24 个月', '24 个月', 24, '个月');
  assert.equal(supported.values.length, 1);
  assert.equal(supported.complete, true);
  assert.ok(programChecks('质保期为 24 个月', target, supported.values, []).checks.some(({ detail, hit }) => hit && detail.includes('2年')));
  const separate = check('部件寿命为 2 年', '2 年', 2, '年', '质保期为 2 年至 3 年，部件寿命为 2 年');
  assert.equal(separate.complete, true);
});

test('整条模型判定缺少引文时只比较可唯一定位的单值，歧义交复核且不判缺项', async () => {
  const cfg = rules();
  cfg.options.minCharsPerPage = 8;
  cfg.options.clauseMinLength = 8;
  const target = item({ redLines: [{
    id: 'warranty', text: '质保期不得短于五年', level: 'veto',
    compiled: { mode: 'check', field: '质保期', op: '<', value: 5, unit: '年' },
  }, {
    id: 'missing', text: '未写明质保期', level: 'veto',
    compiled: { mode: 'check', field: '质保期', op: 'missing' },
  }] });
  cfg.items = [target];
  const invalid = '投标人须明确承诺设备质保期为 1/2 年';
  const valid = '投标人须提供另一套设备的质保期 2 年';
  const judge = makeJudge(async (_system, user) => JSON.stringify(JSON.parse(user).map(({ key, text }: { key: string; text: string }) => ({
    key, isRequirement: true, party: 'bidder', category: target.moduleId, strength: 'required', quote: text, confidence: .9,
    reviewItem: target.id, values: [{ field: '质保期', unit: '年', value: 2 }],
  }))), 'model', 'followup-whole-numeric');
  const { items } = await parsePackage(cfg, '整条数值校验', [txt('招标文件.txt', ['第四章 技术要求', invalid + '。', valid + '。'].join('\n'))], 'upload', { judge });
  const pending = items.find(({ text }) => text.includes(invalid));
  assert.ok(pending?.incompleteNumericEvidence && pending.needsReview);
  assert.notEqual(pending.strength, 'prohibited');
  assert.equal(pending.checks, undefined);
  const checked = items.find(({ text }) => text.includes(valid));
  assert.equal(checked?.strength, 'prohibited');
  assert.equal(checked.incompleteNumericEvidence, undefined);
  assert.ok(checked.checks?.some(({ hit, detail }) => hit && detail.includes('2年')));
});

test('跨文件保留拆出与整条的同文义务，并区分不同文件的同文父条款', async () => {
  const cfg = rules();
  cfg.options.minCharsPerPage = 8;
  cfg.options.clauseMinLength = 8;
  const target = item();
  cfg.items = [target];
  const obligation = '投标人应提交设备质保协议并写明具体期限';
  const judge = makeJudge(async (_system, user) => JSON.stringify(JSON.parse(user)
    .filter(({ text }: { text: string }) => text.includes(obligation))
    .map(({ key, text, file }: { key: string; text: string; file: string }) => ({
      key, isRequirement: true, party: 'bidder', category: target.moduleId, strength: 'required', quote: text, confidence: .9,
      reviewItem: target.id, requirements: [{ text: obligation, reviewItem: target.id }],
      summary: file, reason: '',
    }))), 'model', 'followup-cross-file');
  const files = [
    txt('技术要求A.txt', '第四章 技术要求\n' + obligation + '，一并列明售后联系人'),
    txt('技术要求B.txt', '第五章 技术要求\n' + obligation),
    txt('技术要求C.txt', '第六章 技术要求\n' + obligation),
  ];
  const { items } = await parsePackage(cfg, '文件各自归因', files, 'upload', { judge });
  const retained = items.filter(({ text, reviewItem }) => text === obligation && reviewItem === target.id);
  assert.deepEqual(retained.map(({ fileName }) => fileName).sort(), files.map(({ name }) => name));
  assert.equal(new Set(retained.map(({ clauseKey }) => clauseKey)).size, 3);
  assert.equal(retained.find(({ fileName }) => fileName === files[2].name)?.summary, files[2].name);
});

test('整体质保期和部件质保期按精确字段绑定，模糊歧义交复核', () => {
  const overall = {
    id: 'overall', text: '整体质保期不足五年', level: 'high' as const,
    compiled: { mode: 'check' as const, field: '质保期', op: '<' as const, value: 5, unit: '年' },
  };
  const part = {
    id: 'part', text: '部件质保期不足两年', level: 'high' as const,
    compiled: { mode: 'check' as const, field: '部件质保期', op: '<' as const, value: 2, unit: '年' },
  };
  const missing = {
    id: 'missing', text: '未写明整体质保期', level: 'medium' as const,
    compiled: { mode: 'check' as const, field: '质保期', op: 'missing' as const },
  };
  const target = item({ redLines: [overall, part, missing] });
  const text = '整体质保期 10 年，部件质保期 3 年';
  const scoped = scopedChecklistEvidence(text, target,
    [{ field: '部件质保期', value: 3, unit: '年', evidence: '部件质保期 3 年' }], [], []);
  assert.deepEqual(scoped.values.map(({ field }) => field), ['部件质保期']);
  const checks = programChecks(text, target, scoped.values, []);
  assert.equal(checks.checks.some(({ hit }) => hit), false);

  let marked = false;
  missingChecks([{ reviewItem: target.id, strength: 'required', values: scoped.values,
    mark: () => { marked = true; } }], [target]);
  assert.equal(marked, true, '部件质保期不能顶替整体质保期的缺项判断');

  const ambiguous = scopedChecklistEvidence('质保 3 年', target,
    [{ field: '质保', value: 3, unit: '年', evidence: '质保 3 年' }], [], []);
  assert.equal(ambiguous.values.length, 0);
  assert.equal(ambiguous.complete, false);
  assert.ok(ambiguous.reasons.some((reason) => reason.includes('唯一')));
});

test('纯规则拆分补回完整废标条款后不再重复计否决', async () => {
  const cfg = rules();
  cfg.options.minCharsPerPage = 8;
  cfg.options.clauseMinLength = 8;
  const first = item({ id: 'ri-bid-bond', name: '保证金', terms: ['未提交'], redLines: [] });
  const second = item({ id: 'ri-invalid-bid', name: '无效投标', terms: ['视为无效'], redLines: [] });
  cfg.items = [first, second];
  cfg.mandatory.push({ id: 'followup-joint-veto', label: '联合否决', pattern: '未提交|视为无效', strength: 'prohibited', enabled: true });
  const condition = '未提交保证金的投标人必须补交';
  const consequence = '否则其投标必须视为无效。';
  const text = condition + '并且' + consequence;
  const { items } = await parsePackage(cfg, '纯规则否决去重', [txt('招标文件.txt', '第四章 技术要求\n' + text)], 'upload');
  assert.equal(items.length, 1);
  assert.equal(items[0].text, text);
  assert.equal(items[0].strength, 'prohibited');
  assert.equal(items[0].source, 'rule');
  assert.ok(items[0].needsReview);
  assert.equal(items[0].incompleteNumericEvidence, undefined);

  first.redLines = [{
    id: 'minimum-bond', text: '保证金少于 5 万元', level: 'veto',
    compiled: { mode: 'check', field: '保证金', op: '<', value: 5, unit: '万元' },
  }];
  const { rows } = createTenderClauseAssessor(cfg)(text, '技术要求');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].reviewItem?.id, first.id);
  assert.equal(rows[0].incompleteNumericEvidence, true);
  assert.deepEqual(rows[0].checks, []);
  const unsplit = createTenderClauseAssessor(cfg)(condition, '技术要求');
  assert.equal(unsplit.rows[0].incompleteNumericEvidence, false);
});

test('关闭模型或缺少判定时，单项试跑仍按规则识别文字否决', async () => {
  const target = item();
  const clause = (clauseKey: string, text: string) => ({
    clauseKey, text, fileId: 'f1', fileName: '标书.pdf', fileRole: 'technical_spec' as const,
    section: '', page: 1, reason: '', score: 0, amended: false,
  });
  const bid = { bidId: 'followup-bid', name: '历史投标', approvedAt: '2026-11-01', runId: 'r1' };
  const pool = [{ bid, clauses: [{ source: clause('guarded', '质保期不得少于五年'), gold: 'veto' as const, marked: false }] }];
  const noModel = await compareItemTrial(target, { ...rules(), items: [target] }, pool, () => {}, undefined);
  assert.equal(noModel.bids[0].rows[0]?.now, 'veto');
  assert.equal(noModel.bids[0].rows[0]?.kind, 'same');
  const missingVerdict = await compareItemTrial(target, { ...rules(), items: [target] }, pool, () => {}, async () => ({
    source: 'model', model: 'fake', batches: 1, failedBatches: 0, cached: 0, verdicts: new Map(),
  }));
  assert.equal(missingVerdict.bids[0].rows[0]?.now, 'veto');
});

async function approvedBid(id: string, text: string) {
  saveRecord({ id: `${id}-customer`, type: 'customer', name: '试跑客户', customerId: `${id}-customer` });
  saveRecord({ id, type: 'bid', name: '试跑标书', customerId: `${id}-customer` });
  const run = await parseUpload(admin.name, '试跑标书', [
    { name: 'RFP.txt', path: 'package/RFP.txt', bytes: Buffer.from(text) },
  ]);
  saveRecord({ id: `${id}-doc`, type: 'bid_doc', bidId: id, customerId: `${id}-customer`, name: '试跑标书',
    tenderRunId: run.id, bsd: { status: 'approved', reviewedAt: '2026-11-30' } });
  return { bidId: id, run };
}

async function waitItem(jobId: string) {
  for (let count = 0; count < 300; count++) {
    const job = getJob(jobId);
    if (job.status !== 'running') return job;
    await delay(10);
  }
  throw new Error('item trial timeout');
}

async function waitFull(jobId: string) {
  for (let count = 0; count < 300; count++) {
    const job = getFullTrial(admin, jobId);
    if (job.status !== 'running') return job;
    await delay(10);
  }
  throw new Error('full trial timeout');
}

test('全量试跑在数值证据待复核时不能判通过', async () => {
  const { bidId, run } = await approvedBid('fu6-bid', '第四章 技术要求\n投标人必须提供设备质保协议，质保期为 3 年，并提供完整的售后服务方案和备件清单。');
  const threshold = {
    id: 'fu6-threshold', text: '质保期不足五年', level: 'high' as const,
    compiled: { mode: 'check' as const, field: '质保期', op: '<' as const, value: 5, unit: '年' },
  };
  const target = item({ id: 'fu6-item', name: '质保期', redLines: [threshold] });
  put('tender_runs', run.id, { ...run, items: run.items.map((row) => ({ ...row, reviewItem: target.id, alsoInvolved: undefined, strength: 'required', risks: [] })) });
  const published = getRules();
  put('tender_rules', 'active', { ...published, items: [{ ...target, redLines: [] }] });
  put('tender_rules', 'draft', { draftRev: 61, draft: { ...published, items: [target], judge: { ...published.judge, enabled: true, batchSize: 64 } } });
  const modelCall = async (_system: string, prompt: string) => JSON.stringify(JSON.parse(prompt).map(({ key, text }: { key: string; text: string }) => ({
    key, quote: text, isRequirement: true, party: 'bidder', category: target.moduleId, strength: 'required',
    reviewItem: target.id, requirements: [{ text, reviewItem: target.id }], confidence: 1,
  })));
  const { jobId } = startFullTrial(admin, { draftRev: 61, bidIds: [bidId], scope: 'all' }, { modelCall });
  const job = await waitFull(jobId);
  assert.equal(job.status, 'done', job.error);
  const report = getTrialReport(target.id, checklistItemHash(target));
  assert.equal(job.summary?.totals.failed, 1);
  assert.equal(job.summary?.issues[0]?.pending, 1);
  assert.equal(report?.passed, false);
  assert.ok(report?.blockers.some((blocker) => blocker.includes('待复核')));
});

test('全量试跑不把主审查项的专属红线算到交叉引用项', async () => {
  const { bidId, run } = await approvedBid('fu7-bid', '第四章 技术要求\n投标人必须提供设备质保协议，质保期为 3 年，并提供完整的售后服务方案和备件清单。');
  const main = item({ id: 'fu7-main', name: '质保期', redLines: [{
    id: 'fu7-threshold', text: '质保期不足五年', level: 'veto' as const,
    compiled: { mode: 'check' as const, field: '质保期', op: '<' as const, value: 5, unit: '年' },
  }] });
  const related = item({ id: 'fu7-related', name: '质保关联', redLines: [] });
  put('tender_runs', run.id, { ...run, items: run.items.map((row) => ({ ...row, reviewItem: main.id, alsoInvolved: [related.id], strength: 'prohibited', risks: [], baseStrength: undefined, baseRisks: [] })) });
  const published = getRules();
  put('tender_rules', 'active', { ...published, items: [main, related] });
  put('tender_rules', 'draft', { draftRev: 62, draft: { ...published, items: [main, related], judge: { ...published.judge, enabled: true, batchSize: 64 } } });
  const { jobId } = startFullTrial(admin, { draftRev: 62, bidIds: [bidId], scope: 'all' }, {
    modelCall: async (_system, prompt) => JSON.stringify(JSON.parse(prompt).map(({ key, text }: { key: string; text: string }) => ({
      key, quote: text, isRequirement: true, party: 'bidder', category: main.moduleId, strength: 'required',
      reviewItem: main.id, values: [{ field: '质保期', value: 3, unit: '年', evidence: '质保期为 3 年' }],
      requirements: [{ text, reviewItem: main.id, alsoInvolved: [related.id], values: [{ field: '质保期', value: 3, unit: '年', evidence: '质保期为 3 年' }] }], confidence: 1,
    }))),
  });
  const job = await waitFull(jobId);
  assert.equal(job.status, 'done', job.error);
  const mainRow = getTrialReport(main.id, checklistItemHash(main))?.bids[0].rows[0];
  const relatedRow = getTrialReport(related.id, checklistItemHash(related))?.bids[0].rows[0];
  assert.deepEqual([mainRow?.gold, mainRow?.now], ['veto', 'veto']);
  assert.deepEqual([relatedRow?.gold, relatedRow?.now], ['normal', 'normal']);
});

test('全量试跑不覆盖任务开始前完成的未暂存单项报告，发布仍能找到', async () => {
  const { bidId, run } = await approvedBid('fu8-bid', '第四章 技术要求\n投标人必须提供设备质保协议，并提供完整的售后服务方案、备件清单和现场培训。');
  const published = getRules();
  const module = published.modules[0];
  const original = item({ id: 'fu8-item', moduleId: module.id, subcategoryId: module.subcategories[0]?.id });
  const h0 = { ...original, ask: '初始质保要求' };
  const h1 = { ...original, ask: '未暂存的质保要求' };
  const h2 = { ...original, ask: '已暂存的旧质保要求' };
  put('tender_runs', run.id, { ...run, items: run.items.map((row) => ({ ...row, reviewItem: h1.id, alsoInvolved: undefined, strength: 'mandatory', risks: [] })) });
  put('tender_rules', 'active', { ...published, items: [h0] });
  put('tender_rules', 'draft', { draftRev: 63, draft: { ...published, items: [h2], judge: { ...published.judge, enabled: true, batchSize: 64 } } });

  const single = startItemTrial(admin, h1.id, [bidId], h1);
  assert.equal((await waitItem(single.id)).status, 'done');
  const savedSingle = getTrialReport(h1.id, checklistItemHash(h1));
  assert.equal(savedSingle?.passed, true);
  assert.equal(savedSingle?.itemHash, checklistItemHash(h1));

  const { jobId } = startFullTrial(admin, { draftRev: 63, bidIds: [bidId], scope: 'all' }, {
    modelCall: async (_system, prompt) => JSON.stringify(JSON.parse(prompt).map(({ key, text }: { key: string; text: string }) => ({
      key, quote: text, isRequirement: true, party: 'bidder', category: h2.moduleId, strength: 'required',
      reviewItem: h2.id, requirements: [{ text, reviewItem: h2.id }], confidence: 1,
    }))),
  });
  const job = await waitFull(jobId);
  assert.equal(job.status, 'done', job.error);
  assert.equal(getTrialReport(h1.id, checklistItemHash(h1))?.itemHash, checklistItemHash(h1));
  assert.equal(getTrialReport(h2.id, checklistItemHash(h2))?.itemHash, checklistItemHash(h2));
  assert.equal(getItemTrial(admin, h1.id)?.itemHash, checklistItemHash(h1));
  assert.equal(getItemTrial(admin, h1.id, checklistItemHash(h1))?.itemHash, checklistItemHash(h1));
  assert.equal(getItemTrial(admin, h2.id, checklistItemHash(h2))?.itemHash, checklistItemHash(h2));

  put('tender_rules', 'draft', { draftRev: 64, draft: { ...published, items: [h1] } });
  const next = publishChecklistDraft(admin, { draftRev: 64 });
  assert.equal(next.items[0]?.ask, h1.ask);
});
