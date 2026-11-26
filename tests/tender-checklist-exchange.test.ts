import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express, { type ErrorRequestHandler } from 'express';
import JSZip from 'jszip';
import { applyOps, validateChecklistOps, type ChecklistDraft } from '../packages/contracts/checklist-ops.ts';
import type { ChecklistOp, DecompItem, ReviewItem, TenderRuleSet } from '../packages/contracts/tender.ts';
process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'tender-checklist-exchange-')), 'test.sqlite');
process.env.MODEL_API_KEY = '';
const { exportChecklist, importChecklist, registerChecklistExchangeRoutes, runChecklistAssistant } = await import('../apps/server/src/tender/checklist-exchange.ts');
const { tenderRoutes } = await import('../apps/server/src/tender/routes.ts');
const { getChecklistDraft } = await import('../apps/server/src/tender/rules.ts');

const seed: ChecklistDraft = { modules: [], items: [] };
const warranty: Omit<ReviewItem, 'id'> = {
  moduleId: 'm-000001', subcategoryId: 'sub-000001', name: '质保', ask: '检查年限',
  supporters: [], typicalResponses: [], redLines: [], terms: ['质保'], enabled: true,
};
const setup: ChecklistOp[] = [
  { op: 'addModule', module: { name: '售后' } },
  { op: 'addSubcategory', moduleId: 'm-000001', name: '服务' },
  { op: 'addItem', item: warranty },
];
const itemId = 'ri-000001';
const redLineId = 'rl-000001';

test('应用各类改动，忽略无效目标并保留原草稿', () => {
  const { next: original } = applyOps(seed, setup);
  const edits: ChecklistOp[] = [
    { op: 'updateItem', itemId, patch: { ask: '检查质保年限' } },
    { op: 'addRedLine', itemId, text: '不足 5 年', level: 'high' },
    { op: 'updateRedLine', itemId, redLineId, level: 'veto' },
    { op: 'setTerms', itemId, terms: ['warranty'] },
    { op: 'removeRedLine', itemId, redLineId: 'missing' },
  ];
  const { next: changed, skipped } = applyOps(original, edits);
  assert.deepEqual(skipped, ['找不到要删除的红线']);
  assert.equal(changed.modules[0]?.deliverables[0]?.mode, 'carry');
  assert.equal(changed.items[0]?.subcategoryId, 'sub-000001');
  assert.equal(changed.items[0]?.ask, '检查质保年限');
  assert.deepEqual(changed.items[0]?.terms, ['warranty']);
  assert.deepEqual(changed.items[0]?.redLines, [{ id: redLineId, text: '不足 5 年', level: 'veto' }]);
  assert.deepEqual(applyOps(changed, [{ op: 'removeRedLine', itemId, redLineId }]).next.items[0]?.redLines, []);
  assert.equal(validateChecklistOps(original, [edits[4], { op: 'unknown' }]).rejected, 2);
  assert.deepEqual(original.items[0]?.redLines, []);
  assert.deepEqual(seed, { modules: [], items: [] });
});

test('助理过滤无效编号，并在回复中提示暂存与试跑', async () => {
  const { next: draft } = applyOps(seed, setup);
  const input = { draft, messages: [{ role: 'user' as const, content: '增加质保检索词' }] };
  const result = await runChecklistAssistant(input, async () => JSON.stringify({
    reply: '建议加上英文检索词。',
    ops: [{ op: 'setTerms', itemId, terms: ['warranty'] }, { op: 'setTerms', itemId: 'wrong', terms: ['a'] }],
  }));
  assert.equal(result.ops.length, 1);
  assert.match(result.reply, /已略过.*试跑后再发布/);
  assert.deepEqual((await runChecklistAssistant(input, null)).ops, []);
});

test('导入用模块与名称匹配，保持编号、停用遗漏项并加入新模块', async () => {
  const current = applyOps(seed, [...setup, { op: 'addItem', item: { ...warranty, name: '运维' } }]).next as TenderRuleSet;
  const source = Buffer.from('售后,质保,新条件\n质量,检验,检查项目');
  const result = await importChecklist('清单.csv', source, current, async (_system, payload) => {
    assert.match(payload, /新条件/);
    return JSON.stringify({ items: [
      { moduleName: '售后', subcategoryName: '服务', name: '质保', ask: '新条件', redLines: [{ text: '不足 5 年', level: 'veto' }] },
      { moduleName: '质量', name: '检验', ask: '检查项目' },
    ] });
  });
  assert.equal(result.draft.items.find((item) => item.name === '质保')?.id, itemId);
  assert.equal(result.draft.items.find((item) => item.name === '运维')?.enabled, false);
  assert.equal(result.draft.modules.find((module) => module.name === '质量')?.deliverables[0]?.mode, 'carry');
  assert.equal(result.changes.updated[0]?.itemId, itemId);
  assert.equal(result.changes.disabled[0]?.reason, '导入清单里没有，已停用');
  assert.deepEqual(result.changes.added.map((change) => change.name), ['检验']);

  const invalid = async () => JSON.stringify({ items: [{ moduleName: '售后', name: '质保' }, { moduleName: '售后', name: '质保' }] });
  await assert.rejects(importChecklist('清单.csv', source, current, invalid), /重名/);
  assert.equal(current.items[1]?.enabled, true);
});

test('导出标准表格并保留禁用状态、否决红线和文本格式', async () => {
  const draft = applyOps(seed, [...setup,
    { op: 'addRedLine', itemId, text: 'a < b & c', level: 'veto' },
    { op: 'updateItem', itemId, patch: { enabled: false, ask: '=1+2' } },
  ]);
  const archive = await JSZip.loadAsync(await exportChecklist(draft.next));
  assert.ok(archive.file('[Content_Types].xml'));
  assert.ok(archive.file('xl/_rels/workbook.xml.rels'));
  const sheet = await archive.file('xl/worksheets/sheet1.xml')!.async('string');
  assert.match(sheet, /否决：a &lt; b &amp; c/);
  assert.match(sheet, /=1\+2<\/t>/);
  assert.match(sheet, /否<\/t>/);
});

test('导出的清单能由现有提取器读回，表格结果不全时拒绝导入', async () => {
  const draft = applyOps(seed, [...setup, { op: 'addItem', item: { ...warranty, name: '运维' } }]).next as TenderRuleSet;
  const workbook = await exportChecklist(draft);
  await assert.rejects(importChecklist('清单.xlsx', workbook, draft, async (_system, payload) => {
    assert.match(payload, /售后 \| 服务 \| 质保/);
    assert.match(payload, /售后 \| 服务 \| 运维/);
    return JSON.stringify({ items: [{ moduleName: '售后', name: '质保' }] });
  }), /没有覆盖表格/);
  await assert.rejects(importChecklist('清单.txt', Buffer.from('售后：质保，检查年限'), draft,
    async () => JSON.stringify({ items: [] })), /未能整理出审查项/);
});

test('仅上传人可以读取导入结果，改动说明为中文字符串', async (t) => {
  const app = express();
  app.use((req, res, next) => {
    const id = req.get('x-test-user') ?? 'uploader';
    res.locals.user = { id, name: id, role: 'manager', teamId: 'test' };
    next();
  });
  const exchange = express.Router();
  registerChecklistExchangeRoutes(exchange, (res) => res.locals.user, () => async () => JSON.stringify({
    items: [{ moduleName: '质量', name: '抽检要求', ask: '检查抽检比例' }],
  }));
  app.use(exchange);
  app.use(tenderRoutes);
  const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    res.status(error.http ?? 500).json({ message: error.message });
  };
  app.use(handleError);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port + '/tender';
  const body = new FormData();
  body.set('file', new Blob(['售后：质保']), 'review.txt');
  body.set('draftRev', '0');
  const upload = await fetch(base + '/rules/checklist/import', { method: 'POST', body });
  assert.equal(upload.status, 200);
  const job = await upload.json() as { id: string };
  const jobUrl = base + '/jobs/' + job.id;
  let status: string | undefined;
  for (let attempt = 0; attempt < 20; attempt++) {
    const owner = await fetch(jobUrl);
    assert.equal(owner.status, 200);
    ({ status } = await owner.json() as { status: string });
    if (status !== 'running') break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(status, 'done');
  const resultUrl = base + '/rules/checklist/import/' + job.id;
  const completed = await fetch(resultUrl);
  assert.equal(completed.status, 200);
  const result = await completed.json() as { draftRev: number; draft: TenderRuleSet; changes: string[] };
  assert.equal(result.draftRev, 1);
  assert.equal(result.draftRev, getChecklistDraft().draftRev);
  assert.ok(result.draft.items.some((item) => item.name === '抽检要求'));
  assert.ok(result.changes.includes('新增：抽检要求'));
  assert.ok(result.changes.some((change) => change.startsWith('导入清单里没有，已停用：')));
  for (const url of [jobUrl, resultUrl]) {
    const stranger = await fetch(url, { headers: { 'x-test-user': 'another-manager' } });
    assert.equal(stranger.status, 404);
  }
});

test('工作项归纳保留自定义模块与历史偏差条款', async () => {
  const { fallbackGroups, makeGrouper } = await import('../apps/server/src/tender/workitems.ts');
  const modules = applyOps(seed, [{ op: 'addModule', module: { name: '并网合规' } }]).next.modules;
  const makeItem = (category: string): DecompItem => ({
    id: category, category, no: 1, title: '投标要求', text: '投标要求', risks: [],
    fileId: 'file', fileName: '投标文件.txt', fileRole: 'itb', section: '条款', page: 1,
    owner: 'SLS', reviewer: 'BSD', score: 1, amended: false,
  });
  const items = [makeItem('m-000001'), makeItem('deviation')];
  const fallback = fallbackGroups(items, modules);
  assert.deepEqual(fallback.map((group) => group.title), ['并网合规 · 投标文件', '偏差 · 投标文件']);
  const grouper = makeGrouper(async (system) => {
    if (!system.includes('并网合规')) throw new Error('模型不可用');
    return JSON.stringify({ workItems: [{ title: '编制并网响应', ids: ['r1'] }] });
  }, 'test-custom-module');
  const grouped = await grouper(items, [], () => undefined, modules);
  assert.deepEqual(grouped.map((group) => [group.category, group.source, group.requirementKeys]), [
    ['m-000001', 'model', ['m-000001']], ['deviation', 'fallback', ['deviation']],
  ]);
});
