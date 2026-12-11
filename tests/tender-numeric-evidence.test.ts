import assert from 'node:assert/strict';
import { test } from 'node:test';
import { testDirectory } from './helpers/temp.ts';
import type { ReviewItem } from '../packages/contracts/tender.ts';
import type { Candidate } from '../apps/server/src/tender/judge.ts';

process.env.DATABASE_PATH = testDirectory('tender-numeric-evidence') + '/test.sqlite';
process.env.TENDER_JUDGE_RETRY_MS = '0';
delete process.env.MODEL_NAME;

const { DEFAULT_RULES } = await import('../apps/server/src/tender/default-rules.ts');
const { DEFAULT_CHECKLIST } = await import('../apps/server/src/tender/default-checklist.ts');
const { makeJudge, parseVerdicts } = await import('../apps/server/src/tender/judge.ts');
const { programChecks, scopedChecklistEvidence } = await import('../apps/server/src/tender/checks.ts');
const { parsePackage } = await import('../apps/server/src/tender/pipeline.ts');

const target: ReviewItem = {
  id: 'ri-evidence-warranty', moduleId: 'technical', name: '设备质保', ask: '核对设备质保期',
  terms: ['设备质保'], enabled: true, supporters: [], typicalResponses: [],
  redLines: [
    { id: 'missing-warranty', text: '未写明质保期', level: 'veto',
      compiled: { mode: 'check', field: '质保期', op: 'missing', unit: '年' } },
    { id: 'short-warranty', text: '质保期低于 5 年', level: 'veto',
      compiled: { mode: 'check', field: '质保期', op: '<', unit: '年', value: 5 } },
  ],
};

test('整条和子项均区分数值缺省、无效和明确空数组', () => {
  const example: Candidate = {
    key: 'evidence-state', text: '投标人必须提供设备质保协议',
    fileName: 'RFP.txt', fileRole: 'technical_spec', section: '', hint: { risks: [] },
  };
  const states = [
    { input: {}, expected: undefined },
    { input: { values: null }, expected: null },
    { input: { values: {} }, expected: null },
    { input: { values: [{ field: '质保期', value: 2, unit: '年', evidence: null }] }, expected: null },
    { input: { values: [] }, expected: [] },
  ];
  for (const { input, expected } of states) {
    const { ok, bad } = parseVerdicts(JSON.stringify([{
      key: example.key, isRequirement: true, category: 'technical', reviewItem: target.id, quote: example.text, confidence: 1,
      ...input, requirements: [{ text: example.text, reviewItem: target.id, ...input }],
    }]), [example]);
    assert.deepEqual(bad, []);
    assert.deepEqual(ok.get(example.key)?.values, expected);
    assert.deepEqual(ok.get(example.key)?.requirements?.[0]?.values, expected);
  }
});

test('整条数值缺省或格式错误在正式分解中待复核，明确空数组按缺数红线处理', async () => {
  const rules = structuredClone({ ...DEFAULT_RULES, ...DEFAULT_CHECKLIST, version: 1, updatedAt: '', updatedBy: 'test' });
  rules.items = [target];
  rules.options.minCharsPerPage = 8;
  rules.options.clauseMinLength = 8;
  const text = '第四章 技术要求\n投标人必须提供设备质保协议及书面质量承诺，并在正式投标响应文件中提交。';
  const file = { name: 'RFP.txt', path: 'RFP.txt', bytes: Buffer.from(text) };
  const scenarios = [
    { name: 'omitted', expectedReason: /整条数值未返回/ },
    { name: 'malformed', values: [{ field: '质保期', value: 2, evidence: null }], expectedReason: /整条数值格式无效/ },
    { name: 'explicit-empty', values: [] },
  ];
  for (const { name, values, expectedReason } of scenarios) {
    const judge = makeJudge(async (_system, prompt) => JSON.stringify(JSON.parse(prompt).map(({ key, text }: Candidate) => ({
      key, isRequirement: true, party: 'bidder', category: target.moduleId, strength: 'required', quote: text.slice(0, 16),
      reviewItem: target.id, confidence: 1, values,
    }))), 'model', 'numeric-evidence-' + name);
    const run = await parsePackage(rules, '设备质保', [file], 'upload', { judge });
    const row = run.items.find((item) => item.reviewItem === target.id);
    assert.ok(row, name);
    if (expectedReason) {
      assert.equal(row.incompleteNumericEvidence, true, name);
      assert.equal(row.needsReview, true, name);
      assert.match(row.reviewReasons?.join(' ') ?? '', expectedReason);
      assert.equal(row.strength, 'required', name);
      assert.ok(!row.checks?.some(({ hit }) => hit));
    } else {
      assert.equal(row.incompleteNumericEvidence, undefined);
      assert.equal(row.strength, 'prohibited');
      assert.ok(row.checks?.some(({ detail, hit }) => hit && detail.includes('没有写明质保期')));
    }
  }
});

test('复合时长只报一个端点或截断到该端点时待复核，单独的两年仍可比较', () => {
  const cases = [
    { source: '质保期为 2 年半', endpoint: '2 年', value: 2, unit: '年' },
    { source: '质保期为 2 年零6个月', endpoint: '2 年', value: 2, unit: '年' },
    { source: '质保期为 2 年零6个月', endpoint: '6个月', value: 6, unit: '个月' },
    { source: '质保期为 2 年零六个月', endpoint: '2 年', value: 2, unit: '年' },
    { source: '质保期为 2 年六个月', endpoint: '2 年', value: 2, unit: '年' },
    { source: '质保期为 2 年加6个月', endpoint: '2 年', value: 2, unit: '年' },
    { source: '质保期为 2 年加6个月', endpoint: '6个月', value: 6, unit: '个月' },
    { source: '质保期为 两年零6个月', endpoint: '6个月', value: 6, unit: '个月' },
    { source: '质保期为 2 年半后到期', endpoint: '2 年', value: 2, unit: '年' },
    { source: 'Warranty is 2 years and a half', endpoint: '2 years', value: 2, unit: 'years' },
    { source: 'Warranty is 2 years and 6 months', endpoint: '2 years', value: 2, unit: 'years' },
    { source: 'Warranty is 2 years and 6 months', endpoint: '6 months', value: 6, unit: 'months' },
    { source: 'Warranty is 2 years & 6 months', endpoint: '2 years', value: 2, unit: 'years' },
    { source: 'Warranty is 2 years & 6 months', endpoint: '6 months', value: 6, unit: 'months' },
    { source: 'Warranty is 2 years, 6 months', endpoint: '6 months', value: 6, unit: 'months' },
  ];
  for (const { source, endpoint, value, unit } of cases) {
    const values = [{ field: '质保期', value, unit, evidence: endpoint }];
    for (const [text, legacyWhole] of [[source, true], [endpoint, false]] as const) {
      const result = scopedChecklistEvidence(text, target, values, [], [], legacyWhole, source);
      assert.equal(result.complete, false, source + ' / ' + text);
      assert.deepEqual(result.values, []);
      assert.match(result.reasons.join(' '), /原文依据/);
    }
    assert.equal(programChecks(source, target, values, []).incompleteNumeric, true);
  }
  for (const [text, unit] of [
    ['质保期为 2 年', '年'],
    ['质保期为2年 半导体质保另计', '年'],
    ['Warranty is 2 years', 'years'],
  ]) {
    const result = scopedChecklistEvidence(text, target, [{ field: '质保期', value: 2, unit }], [], [], true);
    assert.equal(result.complete, true, text);
    assert.ok(programChecks(text, target, result.values, []).checks.some(({ hit }) => hit));
  }
});
