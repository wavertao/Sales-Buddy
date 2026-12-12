import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { DecompItem, ExcludedClause, ReviewItem } from '../packages/contracts/tender.ts';

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'tender-checklist-trial-')), 'test.sqlite');

const { attributedTrialOutcome, classifyTrialRow, compareItemTrial, getItemTrial, listTrialBids, saveItemAnswer, startItemTrial } = await import('../apps/server/src/tender/checklist-trial.ts');
const { CHECKLIST_TRIAL_LOGIC_VERSION, trialReportKey } = await import('../apps/server/src/tender/checklist-trial-reports.ts');
const { checklistItemHash } = await import('../apps/server/src/tender/checklist-redlines.ts');
const { getRules } = await import('../apps/server/src/tender/rules.ts');
delete process.env.MODEL_NAME;

const item: ReviewItem = {
  id: 'ri-trial-test', moduleId: 'technical', name: '质保期限', ask: '核对质保期限',
  supporters: [], typicalResponses: [], redLines: [], terms: ['质保'], enabled: true,
};
const clause = (clauseKey: string, text: string): ExcludedClause => ({
  clauseKey, text, fileId: 'f1', fileName: '标书.pdf', fileRole: 'technical_spec', section: '', page: 1,
  reason: '', score: 0, amended: false,
});
const bid = { bidId: 'historical-bid', name: '历史投标', approvedAt: '2026-11-01', runId: 'r1' };
const progress = () => {};

test('试跑区分一致、多了、少了和判错', () => {
  assert.equal(classifyTrialRow('normal', 'normal'), 'same');
  assert.equal(classifyTrialRow('none', 'medium'), 'extra');
  assert.equal(classifyTrialRow('veto', 'none'), 'missing');
  assert.equal(classifyTrialRow('high', 'low'), 'wrong');
});

test('新审查项只列本次找到的条款，已标注的否定答案进入对比', async () => {
  const rules = getRules();
  const good = { source: clause('matched', '4.1 质保是五年'), gold: 'none' as const, marked: false };
  const unrelated = { source: clause('unmatched', '项目交付时间'), gold: 'none' as const, marked: false };
  const label = await compareItemTrial(item, rules, [{ bid, clauses: [good, unrelated] }], progress);
  assert.equal(label.mode, 'label');
  assert.equal(label.passed, true);
  assert.deepEqual(label.bids[0].rows.map(({ clauseKey, kind, ref }) => ({ clauseKey, kind, ref })),
    [{ clauseKey: 'matched', kind: 'extra', ref: '第 4.1 条' }]);
  const compared = await compareItemTrial(item, rules, [{ bid, clauses: [{ ...good, marked: true }] }], progress);
  assert.equal(compared.mode, 'compare');
});

test('历史重大条款即使没命中检索词也纳入试跑，模型只收到差异摘要来生成建议', async () => {
  const rules = { ...getRules(), items: [item] };
  const text = '长期服务承诺'.repeat(15);
  const history = { source: clause('veto', text), gold: 'veto' as const, marked: false };
  const report = await compareItemTrial(item, rules, [{ bid, clauses: [history] }], progress, async (candidates, _cfg, _progress, _risks, items) => {
    assert.deepEqual(candidates.map(({ key }) => key), ['veto']);
    assert.deepEqual(items, [item]);
    return { verdicts: new Map(), source: 'model', model: 'fake', batches: 1, failedBatches: 0, cached: 0 };
  }, async (_system, input) => {
    const excerpt = JSON.parse(input).differences[0].excerpt;
    assert.ok(excerpt.length <= 60);
    assert.match(excerpt, /…$/);
    assert.equal(input.includes(text), false);
    return JSON.stringify({ reasons: [{ clauseKey: 'veto', reason: '当前检索词没有覆盖长期服务承诺' }],
      suggestion: { text: '补充长期服务承诺', terms: ['长期服务承诺'] } });
  });
  assert.equal(report.passed, false);
  assert.equal(report.bids[0].rows[0].reason, '当前检索词没有覆盖长期服务承诺');
  assert.deepEqual(report.suggestions[0].ops, [{ op: 'setTerms', itemId: item.id, terms: ['质保', '长期服务承诺'] }]);
});

test('试跑保留原页码，长文件名缩写，有中文摘要时优先显示，英文按词截断', async () => {
  const text = 'The system supplier shall maintain performance under conditions listed below.';
  const source = { ...clause('words', text), fileName: '250730120758160MW_BESS_RFP_Volume_I.pdf', page: 18 };
  const report = await compareItemTrial(item, { ...getRules(), items: [item] }, [{ bid, clauses: [
    { source, gold: 'high', marked: false },
    { source: { ...source, clauseKey: 'summary', summary: '供货方须维持系统性能。' }, gold: 'high', marked: false },
  ] }], progress);
  assert.deepEqual(report.bids[0]?.rows.map(({ ref, excerpt, fileId, page }) => ({ ref, excerpt, fileId, page })), [
    { ref: '250730120758160MW_BE… 第 18 页', excerpt: 'The system supplier shall maintain performance under…', fileId: 'r1:f1', page: 18 },
    { ref: '250730120758160MW_BE… 第 18 页', excerpt: '供货方须维持系统性能。', fileId: 'r1:f1', page: 18 },
  ]);
});

test('未配置模型时，命中检索词的历史高风险条款会明确显示等级差异', async () => {
  const row = { source: clause('matched-risk', '质保期不得少于十二年'), gold: 'high' as const, marked: false };
  const report = await compareItemTrial(item, { ...getRules(), items: [item] }, [{ bid, clauses: [row] }], progress);
  assert.equal(report.passed, true);
  assert.equal(report.bids[0].rows[0].kind, 'wrong');
  assert.match(report.bids[0].rows[0].reason!, /没有经过模型判断/);
});

test('规则回退单独判断当前审查项，保留被其他审查项遮盖的历史命中和风险', async () => {
  const other = { ...item, id: 'ri-warranty-winner', name: '设备质保责任', terms: ['设备质保责任'] };
  const rules = getRules();
  const published = {
    ...rules,
    items: [other, item],
    mandatory: [{ id: 'warranty-veto', label: '质保否决', pattern: '质保否决示例', strength: 'prohibited' as const, enabled: true }],
    risks: [{ id: 'warranty-risk', label: '质保重大风险', pattern: '重大风险示例', severity: 'high' as const, category: item.moduleId, advice: '', enabled: true }],
  };
  const pools = [{ bid, clauses: [
    { source: clause('high', '设备质保责任：重大风险示例'), gold: 'high' as const, marked: false },
    { source: clause('veto', '设备质保责任：质保否决示例'), gold: 'veto' as const, marked: false },
    { source: clause('unrelated', '重大风险示例'), gold: 'none' as const, marked: false },
    { source: clause('unmatched-history', '旧版服务承诺'), gold: 'normal' as const, marked: true },
  ] }];
  for (const judge of [undefined, async () => ({
    source: 'model' as const, model: 'fake', batches: 1, failedBatches: 1, cached: 0, verdicts: new Map(),
  })]) {
    const report = await compareItemTrial(item, published, pools, progress, judge);
    assert.equal(report.passed, true);
    assert.deepEqual(report.bids[0].rows.map(({ clauseKey, kind, now }) => ({ clauseKey, kind, now })), [
      { clauseKey: 'unmatched-history', kind: 'missing', now: 'none' },
      { clauseKey: 'high', kind: 'same', now: 'high' },
      { clauseKey: 'veto', kind: 'same', now: 'veto' },
    ]);
  }
});

test('缺少模型判定时保留已确认的历史跨项关联，并按当前规则重算风险', async () => {
  const other = {
    ...item, id: 'ri-service', name: '长期服务承诺', terms: ['长期服务承诺'],
    redLines: [{ id: 'service-veto', text: '长期服务承诺不合格', level: 'veto' as const }],
  };
  const published = {
    ...getRules(), items: [other, item], mandatory: [],
    risks: [{ id: 'current-risk', label: '当前风险', pattern: '境外备品', severity: 'medium' as const, category: item.moduleId, advice: '', enabled: true }],
  };
  const historical = (key: string, text: string): DecompItem => ({
    ...clause(key, text), applicable: true, reviewItem: other.id, alsoInvolved: [item.id],
    strength: 'prohibited', baseStrength: 'required', baseRisks: [],
    risks: [{ label: '原主审查项风险', severity: 'high', advice: '' }],
  } as unknown as DecompItem);
  const historicalRows = [
    { source: historical('shared', '投标人须提交长期服务承诺'), gold: 'normal' as const, marked: false },
    { source: historical('current-risk', '投标人须提交长期服务承诺和境外备品'), gold: 'normal' as const, marked: false },
    { source: historical('negative-label', '投标人须提交质保和长期服务承诺'), gold: 'none' as const, marked: true },
    { source: historical('explicit-removal', '投标人须另行提交长期服务承诺'), gold: 'normal' as const, marked: false },
  ];
  const report = await compareItemTrial(item, published, [{ bid, clauses: historicalRows }], progress, async (candidates) => {
    const removal = candidates.find(({ key }) => key === 'explicit-removal')!;
    return {
      source: 'model', model: 'fake', batches: 2, failedBatches: 1, cached: 0,
      verdicts: new Map([[removal.key, {
        isRequirement: true, party: 'owner', category: other.moduleId, risks: [],
        quote: removal.text, summary: '', reason: '', confidence: 1, reviewItem: other.id,
      }]]),
    };
  });
  assert.deepEqual(report.bids[0].rows.map(({ clauseKey, kind, now }) => ({ clauseKey, kind, now })), [
    { clauseKey: 'current-risk', kind: 'wrong', now: 'medium' },
    { clauseKey: 'negative-label', kind: 'extra', now: 'normal' },
    { clauseKey: 'explicit-removal', kind: 'missing', now: 'none' },
    { clauseKey: 'shared', kind: 'same', now: 'normal' },
  ]);

  const disabled = await compareItemTrial({ ...item, enabled: false }, published, [{ bid, clauses: historicalRows }], progress);
  assert.ok(disabled.bids[0].rows.every(({ kind }) => kind === 'missing'));
});

test('跨项历史高风险和否决在规则回退时按当前依据重算并保持一致', async () => {
  const other = { ...item, id: 'ri-service', name: '交付服务', terms: ['交付服务'] };
  const published = {
    ...getRules(), items: [other, item],
    mandatory: [{ id: 'service-veto', label: '禁止分包', pattern: '禁止分包', strength: 'prohibited' as const, enabled: true }],
    risks: [{ id: 'service-high', label: '关键备品风险', pattern: '关键备品', severity: 'high' as const, category: item.moduleId, advice: '', enabled: true }],
  };
  const historical = (key: string, text: string, gold: 'high' | 'veto') => ({
    source: { ...clause(key, text), applicable: true, reviewItem: other.id, alsoInvolved: [item.id] } as unknown as DecompItem,
    gold, marked: false,
  });
  const pools = [{ bid, clauses: [
    historical('high', '交付服务：投标人须提供关键备品', 'high'),
    historical('veto', '交付服务：禁止分包', 'veto'),
  ] }];
  for (const judge of [undefined, async () => ({
    source: 'model' as const, model: 'fake', batches: 1, failedBatches: 1, cached: 0, verdicts: new Map(),
  })]) {
    const report = await compareItemTrial(item, published, pools, progress, judge);
    assert.equal(report.passed, true);
    assert.deepEqual(report.blockers, []);
    assert.deepEqual(report.bids[0].rows.map(({ clauseKey, kind, now }) => ({ clauseKey, kind, now })), [
      { clauseKey: 'high', kind: 'same', now: 'high' },
      { clauseKey: 'veto', kind: 'same', now: 'veto' },
    ]);
  }
});

test('试跑选已审核版本，晚于审核的新版改判不改历史答案，手动标注优先', async () => {
  const { put, saveRecord } = await import('../apps/server/src/db.ts');
  const { getJob } = await import('../apps/server/src/tender/service.ts');
  const { tenderFile } = await import('../apps/server/src/p9/service.ts');
  const admin = { id: 'trial-admin', name: '管理员', role: 'admin' as const, teamId: 'trial-team' };
  const customer = { id: 'trial-customer', type: 'customer', name: '试跑客户', customerId: 'trial-customer' };
  const historicalBid = { id: bid.bidId, type: 'bid', name: bid.name, customerId: customer.id };
  const doc = { type: 'bid_doc', bidId: bid.bidId, customerId: customer.id, name: '标书' };
  saveRecord(customer);
  saveRecord(historicalBid);
  saveRecord({ ...doc, id: 'trial-doc-approved', version: 'v1', tenderRunId: bid.runId, bsd: { status: 'approved', reviewedAt: bid.approvedAt } });
  saveRecord({ ...doc, id: 'trial-doc-pending', version: 'v2', tenderRunId: 'r2', bsd: { status: 'pending' } });
  saveRecord({ ...historicalBid, id: 'other-bid' });
  const history = clause('old', '长期服务承诺');
  const primaryCheck = { label: '质保商务：质保年限 2年', hit: true, level: 'veto' as const, detail: '质保年限 2年 < 5年 → 否决' };
  const historicalItem = { ...history, reviewItem: 'ri-other', alsoInvolved: [item.id],
    strength: 'prohibited', ruleStrength: 'required', risks: [], checks: [primaryCheck] } as unknown as DecompItem;
  assert.equal(attributedTrialOutcome(historicalItem, 'ri-other'), 'veto');
  assert.equal(attributedTrialOutcome(historicalItem, item.id), 'normal');
  const manualVeto = { ...historicalItem, source: 'human' as const, baseStrength: 'required' as const, baseRisks: [] };
  assert.equal(attributedTrialOutcome(manualVeto, item.id), 'veto');
  const manualDowngrade = { ...manualVeto, strength: 'required' as const, baseStrength: 'prohibited' as const };
  assert.equal(attributedTrialOutcome(manualDowngrade, item.id), 'normal');
  assert.equal(attributedTrialOutcome({ ...historicalItem, ruleStrength: 'prohibited' }, item.id), 'veto');
  const primaryGap = { label: '质保商务：缺少质保年限', level: 'high' as const, hit: true, detail: '整个「质保商务」都没有写明质保年限 → 高风险' };
  const qualification = { label: '资质缺口：ISO 9001', level: 'high' as const, hit: true, detail: '标书要求 ISO 9001，我方没有' };
  const primaryRisk = { label: '质保商务：未写明质保年限', severity: 'high' as const, advice: '' };
  const sharedRisk = { label: qualification.label, severity: 'high' as const, advice: '' };
  assert.equal(attributedTrialOutcome({ ...historicalItem, checks: [primaryCheck, primaryGap], risks: [primaryRisk] }, item.id), 'normal');
  assert.equal(attributedTrialOutcome({ ...historicalItem, checks: [primaryCheck, qualification], risks: [sharedRisk] }, item.id), 'high');
  assert.equal(attributedTrialOutcome({ ...historicalItem, baseRisks: [], baseStrength: 'required' }, item.id), 'normal');
  assert.equal(attributedTrialOutcome({ ...historicalItem, checks: undefined, reviewReasons: ['程序校验：' + primaryCheck.detail] }, item.id), 'normal');
  for (const runId of [bid.runId, 'r2']) {
    const folder = join(dirname(process.env.DATABASE_PATH!), 'tender-uploads', runId);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, '标书.txt'), runId);
    put('tender_runs', runId, {
      id: runId, source: 'upload', files: [{ id: history.fileId, name: '标书.txt', ext: 'txt' }],
      items: runId === bid.runId ? [historicalItem] : [],
    });
  }
  put('tender_feedback', `${bid.bidId}:old`, {
    bidId: bid.bidId, clauseKey: 'old', isRequirement: false, at: '2026-11-05', runId: bid.runId,
  });
  assert.deepEqual(listTrialBids(admin), [{ ...bid, estimatedCandidates: 1 }]);
  const trialItem = { ...item, enabled: false };
  const rules = getRules();
  put('tender_rules', 'active', { ...rules, items: [...rules.items, trialItem], legacyTrialItemIds: [item.id] });
  const itemHash = checklistItemHash(trialItem);
  const oldReport = { itemId: item.id, itemHash, passed: true, bids: [] };
  put('tender_item_trials', item.id, oldReport);
  put('tender_item_trials', trialReportKey(item.id, itemHash), oldReport);
  assert.equal(getItemTrial(admin, item.id, itemHash), null);
  assert.equal(getItemTrial(admin, item.id), null);
  const run = async () => {
    const initial = startItemTrial(admin, item.id, [bid.bidId], trialItem);
    for (let i = 0; i < 20 && getJob(initial.id).status === 'running'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal(getJob(initial.id).status, 'done');
    return getItemTrial(admin, item.id)!;
  };
  const current = await run();
  assert.equal(current.logicVersion, CHECKLIST_TRIAL_LOGIC_VERSION);
  assert.deepEqual(getItemTrial(admin, item.id, itemHash), current);
  const row = current.bids[0].rows[0];
  assert.equal(current.passed, true);
  assert.equal(row.gold, 'normal');
  assert.equal(row.fileId, `${bid.runId}:${history.fileId}`);
  assert.equal(new TextDecoder().decode((await tenderFile(admin, bid.bidId, row.fileId)).bytes), bid.runId);
  assert.equal(new TextDecoder().decode((await tenderFile(admin, bid.bidId, history.fileId)).bytes), 'r2');
  await assert.rejects(tenderFile(admin, bid.bidId, `r2:${history.fileId}`), { code: 'NOT_FOUND' });
  await assert.rejects(tenderFile(admin, 'other-bid', row.fileId), { code: 'NOT_FOUND' });
  put('tender_feedback', `${bid.bidId}:old`, {
    bidId: bid.bidId, clauseKey: 'old', isRequirement: false, at: bid.approvedAt, runId: bid.runId,
  });
  assert.equal((await run()).bids[0].rows[0].gold, 'normal');
  saveItemAnswer(admin, item.id, { bidId: bid.bidId, clauseKey: 'old', correct: true, level: 'low' });
  const marked = await run();
  assert.equal(marked.bids[0].rows[0].gold, 'low');
  assert.equal(marked.passed, true);
});

test('单项试跑只送当前审查项，并比较新判定的跨项命中', async () => {
  const other = { ...item, id: 'ri-other', name: '质保范围' };
  const current = { ...getRules(), items: [other, item] };
  const pools = [{ bid, clauses: [
    { source: clause('covered', '4.1 五年服务承诺'), gold: 'normal' as const, marked: false },
    { source: clause('covered-at-verdict', '4.9 质保覆盖备件'), gold: 'normal' as const, marked: false },
    { source: clause('cross-reference-only', '4.2 质保是五年'), gold: 'none' as const, marked: false },
    { source: clause('missing', '4.3 质保包含上门服务'), gold: 'normal' as const, marked: false },
    { source: clause('direct', '4.5 质保十年'), gold: 'none' as const, marked: false },
    { source: clause('parent-only', '4.6 质保含备件'), gold: 'normal' as const, marked: false },
    { source: clause('invalid-child', '4.7 质保含耗材'), gold: 'normal' as const, marked: false },
    { source: clause('invalid-child-fallback', '4.8 质保含维修'), gold: 'normal' as const, marked: false },
    { source: clause('owner', '4.4 质保验收方是业主'), gold: 'normal' as const, marked: false },
  ] }];
  const report = await compareItemTrial(item, current, pools, progress, async (candidates, _config, _progress, _risk, items) => {
    assert.deepEqual(items, [item]);
    assert.deepEqual(candidates.map(({ key }) => key), ['covered', 'covered-at-verdict', 'cross-reference-only', 'missing', 'direct', 'parent-only', 'invalid-child', 'invalid-child-fallback', 'owner']);
    return {
      source: 'model', model: 'fake', batches: 1, failedBatches: 0, cached: 0,
      verdicts: new Map(candidates.map(({ key, text }) => [key, {
        isRequirement: true, party: key === 'owner' ? 'owner' : 'bidder', category: item.moduleId, risks: [],
        quote: text, summary: '', reason: '', confidence: 1, reviewItem: key === 'parent-only' || key === 'invalid-child-fallback' ? item.id : other.id,
        alsoInvolved: key === 'covered-at-verdict' ? [item.id] : undefined,
        requirements: key === 'covered-at-verdict' ? undefined : [{
          ...(key === 'cross-reference-only' ? { strength: 'prohibited' as const } : {}),
          text: key.startsWith('invalid-child') ? '文档中不存在的质保要求' : text,
          reviewItem: key === 'direct' || key.startsWith('invalid-child') ? item.id : other.id,
          alsoInvolved: key === 'missing' || key === 'parent-only' ? [] : [item.id],
        }],
      }])),
    };
  });
  const comparison = report.bids[0];
  assert.deepEqual(comparison.counts, { same: 4, extra: 1, missing: 4, wrong: 0 });
  assert.deepEqual(Object.fromEntries(comparison.rows.map(({ clauseKey, kind }) => [clauseKey, kind])), {
    covered: 'same', 'covered-at-verdict': 'same', 'cross-reference-only': 'same', missing: 'missing', direct: 'extra', owner: 'missing',
    'parent-only': 'missing', 'invalid-child': 'missing', 'invalid-child-fallback': 'same',
  });
});

test('单项试跑用当前审查项可见子需求的最高风险与同一条历史记录比较', async () => {
  const { makeJudge } = await import('../apps/server/src/tender/judge.ts');
  const other = { ...item, id: 'ri-other', name: '交付记录', terms: ['交付记录'] };
  const ordinary = '需核对质保日期';
  const veto = '需提供质保条件说明';
  const risk = '需提供质保台账';
  const unrelated = '需提交交付记录';
  const current = { ...getRules(), items: [other, item] };
  const sources = [
    { source: clause('child-veto', ordinary + '，' + veto), gold: 'normal' as const, marked: false },
    { source: clause('child-risk', risk + '，' + unrelated), gold: 'normal' as const, marked: false },
    { source: clause('historical-cross', unrelated + '，' + ordinary), gold: 'normal' as const, marked: false },
  ];
  const childRisk = [{ label: '质保追溯风险', severity: 'medium', advice: '' }];
  const judge = makeJudge(async (_system, user) => {
    const batch = JSON.parse(user) as { key: string; text: string }[];
    return JSON.stringify({ results: batch.map(({ key, text }) => ({
      key, quote: text, category: item.moduleId, isRequirement: true, party: 'bidder', confidence: 1,
      reviewItem: item.id, strength: key === 'child-risk' ? 'prohibited' : 'recommended',
      risks: key === 'child-risk' ? [{ label: '整段风险', severity: 'high' }] : [],
      requirements: key === 'child-veto' ? [
        { text: ordinary, reviewItem: item.id },
        { text: veto, reviewItem: item.id, strength: 'prohibited', risks: childRisk },
      ] : key === 'child-risk' ? [
        { text: risk, reviewItem: item.id, strength: 'mandatory', risks: childRisk },
        { text: unrelated, reviewItem: other.id, strength: 'prohibited' },
      ] : [
        { text: unrelated, reviewItem: other.id, alsoInvolved: [item.id], strength: 'mandatory', risks: childRisk },
        { text: ordinary, reviewItem: item.id, strength: 'required' },
      ],
    })) });
  }, 'model', 'checklist-trial-subrequirements');
  const report = await compareItemTrial(item, current, [{ bid, clauses: sources }], progress, judge);
  assert.deepEqual(report.bids[0].rows.map(({ clauseKey, kind, gold, now, excerpt }) => ({ clauseKey, kind, gold, now, excerpt })), [
    { clauseKey: 'child-veto', kind: 'wrong', gold: 'normal', now: 'veto', excerpt: veto },
    { clauseKey: 'child-risk', kind: 'wrong', gold: 'normal', now: 'medium', excerpt: risk },
    { clauseKey: 'historical-cross', kind: 'wrong', gold: 'normal', now: 'medium', excerpt: unrelated },
  ]);
});

test('单项试跑只比较归于该子需求和审查项的范围红线证据', async () => {
  const { makeJudge } = await import('../apps/server/src/tender/judge.ts');
  const threshold = {
    id: 'warranty-minimum', text: '质保期限不得短于五年', level: 'high' as const,
    compiled: { mode: 'check' as const, field: '质保期', op: '<' as const, value: 5, unit: '年' },
  };
  const semantic = { id: 'warranty-exclusion', text: '质保不含备件', level: 'veto' as const };
  const missing = {
    id: 'warranty-missing', text: '未写明质保期', level: 'medium' as const,
    compiled: { mode: 'check' as const, field: '质保期', op: 'missing' as const },
  };
  const target = { ...item, redLines: [threshold, semantic, missing] };
  const other = { ...target, id: 'ri-other', name: '备件清单', terms: ['备件'] };
  const warranty = '质保期为 3 年';
  const parts = '质保不含备件';
  const unspecified = '质保期由双方另行确认';
  const text = warranty + '，' + parts;
  const values = [{ field: '质保期', value: 3, unit: '年' }];
  const sources = ['scoped', 'parent-only', 'cross-red-line'].map((key) => ({
    source: clause(key, text), gold: 'normal' as const, marked: false,
  }));
  const judge = makeJudge(async (_system, user) => {
    const batch = JSON.parse(user) as { key: string; text: string }[];
    return JSON.stringify({ results: batch.map(({ key, text }) => ({
      key, quote: text, category: item.moduleId, isRequirement: true, party: 'bidder', confidence: 1,
      reviewItem: target.id, values, redLines: [semantic.id],
      requirements: [
        { text: key === 'explicit-empty' ? unspecified : warranty, reviewItem: target.id, ...(key === 'explicit-empty' ? { values: [] } : key === 'scoped' ? { values: [{ ...values[0], evidence: '3 年' }] } : {}) },
        { text: parts, reviewItem: other.id, ...(key === 'cross-red-line' ? { alsoInvolved: [target.id], redLines: [semantic.id], redLineEvidence: [{ id: semantic.id, evidence: parts }] } : {}) },
      ],
    })) });
  }, 'model', 'checklist-trial-scoped-checks');
  const current = { ...getRules(), items: [target, other] };
  const compare = (clauses: typeof sources) => compareItemTrial(target, current, [{ bid, clauses }], progress, judge);
  const report = await compare(sources);
  assert.deepEqual(report.bids[0].rows.map(({ clauseKey, kind, now }) => ({ clauseKey, kind, now })), [
    { clauseKey: 'scoped', kind: 'wrong', now: 'high' },
    { clauseKey: 'parent-only', kind: 'same', now: 'normal' },
    { clauseKey: 'cross-red-line', kind: 'same', now: 'normal' },
  ]);
  const unverified = await compare([sources[1]]);
  assert.equal(unverified.bids[0].rows[0].now, 'normal');
  assert.equal(unverified.passed, false);
  assert.match(unverified.blockers[0], /红线数值证据待复核/);
  assert.match(unverified.bids[0].rows[0].reason!, /人工复核/);
  const absent = await compare([{ ...sources[1], source: clause('explicit-empty', unspecified + '，' + parts) }]);
  assert.equal(absent.bids[0].rows[0].now, 'medium');
  assert.equal(absent.passed, true);
});

test('单项试跑保留模型判为非需求的规则否决，其他排除照常', async () => {
  const { makeJudge } = await import('../apps/server/src/tender/judge.ts');
  const current = { ...getRules(), items: [item] };
  const guarded = clause('guarded-irrelevant', '质保期不得少于五年');
  const ordinary = clause('ordinary-irrelevant', '质保期的说明');
  const owner = clause('guarded-owner', '业主不得更改质保期');
  const judge = makeJudge(async (_system, user) => JSON.stringify({
    results: (JSON.parse(user) as { key: string; text: string }[]).map(({ key, text }) => ({
      key, quote: text, category: item.moduleId, confidence: 1,
      isRequirement: key === owner.clauseKey, party: key === owner.clauseKey ? 'owner' : 'bidder', reviewItem: item.id,
    })),
  }), 'model', 'single-trial-irrelevant-rule-guard');
  const report = await compareItemTrial(item, current, [{ bid, clauses: [
    { source: guarded, gold: 'veto', marked: false },
    { source: ordinary, gold: 'normal', marked: false },
  ] }], progress, judge);
  assert.equal(report.passed, true);
  assert.deepEqual(report.bids[0].rows.map(({ clauseKey, kind, now }) => ({ clauseKey, kind, now })), [
    { clauseKey: ordinary.clauseKey, kind: 'missing', now: 'none' },
    { clauseKey: guarded.clauseKey, kind: 'same', now: 'veto' },
  ]);
  const ownerReport = await compareItemTrial(item, current, [{ bid, clauses: [
    { source: owner, gold: 'none', marked: false },
  ] }], progress, judge);
  assert.equal(ownerReport.bids[0].rows[0].now, 'none');
});

test('单项试跑须以完整父条款核验历史子项的复合时长', async () => {
  const target: ReviewItem = { ...item, redLines: [{
    id: 'duration', text: '质保期低于 5 年', level: 'veto',
    compiled: { mode: 'check', field: '质保期', unit: '年', op: '<', value: 5 },
  }] };
  const text = '投标人须提供 2 年';
  const child = clause('parent:req:child', text);
  const judge = async () => ({
    verdicts: new Map([[child.clauseKey, {
      isRequirement: true, party: 'bidder' as const, reviewItem: target.id, category: target.moduleId,
      quote: text, summary: '', reason: '', confidence: 1, risks: [],
      values: [{ field: '质保期', value: 2, unit: '年', evidence: '2 年' }],
    }]]),
    source: 'model' as const, model: null, batches: 1, failedBatches: 0, cached: 0,
  });
  const rules = { ...getRules(), items: [target] };
  for (const sourceClause of [undefined, text + ' 3 个月的质保服务']) {
    const report = await compareItemTrial(target, rules, [{
      bid, clauses: [{ source: { ...child, sourceClause }, gold: 'normal', marked: false }],
    }], progress, judge);
    assert.equal(report.passed, false);
    assert.equal(report.bids[0].pending, 1);
    assert.equal(report.bids[0].rows[0].now, 'normal');
  }
  const valid = await compareItemTrial(target, rules, [{
    bid, clauses: [{ source: { ...child, sourceClause: text + '的质保服务' }, gold: 'veto', marked: false }],
  }], progress, judge);
  assert.equal(valid.bids[0].rows[0].now, 'veto');
  assert.equal(valid.bids[0].pending, undefined);
});

test('已分发的新流程标书可以用于试跑，但已撤销轮次不能成为历史样本', async () => {
  const { put, saveRecord } = await import('../apps/server/src/db.ts');
  const admin = { id: 'dispatch-trial-admin', name: '管理员', role: 'admin' as const, teamId: 'trial-team' };
  const customerId = 'dispatch-trial-customer';
  const bidId = 'dispatch-trial-bid';
  saveRecord({ id: customerId, type: 'customer', name: '客户', customerId });
  saveRecord({ id: bidId, type: 'bid', name: '投标', customerId });
  for (const roundNo of [1, 2]) {
    const id = bidId + '-' + roundNo;
    saveRecord({ id: id + '-round', name: id, type: 'bid_round', bidId, customerId, roundNo,
      status: roundNo === 2 ? 'cancelled' : 'current' });
    put('tender_runs', id, { id, files: [], items: [] });
    saveRecord({ id: id + '-doc', name: id, type: 'bid_doc', bidId, customerId, roundNo, tenderRunId: id,
      dispatch: { at: '2026-12-0' + roundNo } });
  }
  assert.equal(listTrialBids(admin).find((sample) => sample.bidId === bidId)?.runId, bidId + '-1');
});
