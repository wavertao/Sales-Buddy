import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync } from 'node:fs';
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

test('助理建议和新旧清单模板保留审查要点、默认风险、首轮必审', async () => {
  const fields = { points: ['最低容量', '表明容量测量口径'], defaultLevel: 'high', firstRound: true } as const;
  const patch = { ...fields, points: [...fields.points] };
  const { next: draft } = applyOps(seed, setup);
  const result = await runChecklistAssistant({ draft, messages: [{ role: 'user', content: '增加要点' }] }, async (system) => {
    assert.match(system, /points.*defaultLevel.*firstRound/);
    return JSON.stringify({ reply: '拟新增要点并标记首轮必审。', ops: [
      { op: 'updateItem', itemId, patch },
      { op: 'addItem', item: { ...warranty, ...patch, name: '延保' } },
      { op: 'updateItem', itemId, patch: { points: Array(13).fill('要点') } },
    ] });
  });
  assert.equal(result.ops.length, 2);
  const updated = applyOps(draft, result.ops).next as TenderRuleSet;
  const imported = await importChecklist('清单.xlsx', await exportChecklist(updated), draft as TenderRuleSet, null);
  for (const { points, defaultLevel, firstRound } of imported.draft.items) {
    assert.deepEqual({ points, defaultLevel, firstRound }, patch);
  }
  const legacy = Buffer.from([
    '模块,子类别,审查项,要审什么,建议主责人,支持人,典型所需应答,红线,检索词,启用',
    '售后,服务,质保,检查年限,,,,,质保,是',
  ].join('\n'));
  const { draft: legacyDraft } = await importChecklist('旧清单.csv', legacy, updated, null);
  const { points, defaultLevel, firstRound } = legacyDraft.items[0]!;
  assert.deepEqual({ points, defaultLevel, firstRound }, patch);
});

test('旧版助手返回的审查项属性在新增和修改建议中都会被清理', () => {
  const { next: draft } = applyOps(seed, setup);
  const legacy: ReviewItem = JSON.parse(readFileSync(new URL('../fixtures/p9/legacy-checklist-item.json', import.meta.url), 'utf8'));
  const { id: _id, redLines: _lines, ...legacyPatch } = legacy;
  const { redLines: _currentLines, ...currentPatch } = warranty;
  const { owner, applicability } = legacy;
  const add = { ...warranty, owner, applicability, name: '延保' };
  const patch = { ...currentPatch, owner, applicability, ask: '核对质保条件' };
  const result = validateChecklistOps(draft, [
    { op: 'addItem', item: { ...legacyPatch, ...add } },
    { op: 'updateItem', itemId, patch: { ...legacyPatch, ...patch } },
  ]);
  assert.deepEqual(result.ops, [{ op: 'addItem', item: add }, { op: 'updateItem', itemId, patch }]);
  assert.equal(result.rejected, 0);
});

test('审查项补丁只兼容旧去重字段，拒绝拼错字段、红线和无实际修改的请求', async () => {
  const { next: draft } = applyOps(seed, setup);
  const dedupe = { role: 'primary' };
  const accepted = { op: 'updateItem', itemId, patch: { ask: '确认质保期' } } as const;
  const invalidPatches = [
    { dedupe, askk: '字段拼错', enabled: false },
    { dedupe, ask: '有合法字段也不能跳过红线', redLines: [{ id: redLineId, text: '不足 5 年', level: 'veto' }] },
    { dedupe, enabled: 'false' },
    { dedupe },
    {},
    { ask: warranty.ask, terms: [...warranty.terms] },
  ];
  const ops = invalidPatches.map((patch) => ({ op: 'updateItem', itemId, patch }));
  const validation = validateChecklistOps(draft, [...ops, { ...accepted, patch: { ...accepted.patch, dedupe } }]);
  assert.deepEqual(validation.ops, [accepted]);
  assert.equal(validation.rejected, ops.length);

  const result = await runChecklistAssistant(
    { draft, messages: [{ role: 'user', content: '调整这条审查项' }] },
    async () => JSON.stringify({ reply: '建议调整。', ops }),
  );
  assert.deepEqual(result.ops, []);
  assert.match(result.reply, /已略过/);
  assert.doesNotMatch(result.reply, /采纳后/);
  assert.deepEqual(draft.items[0], { ...warranty, id: itemId });
});

test('旧版 Excel 的去重归属列可填写任意内容并在导入时忽略', async () => {
  const draft = applyOps(seed, setup).next as TenderRuleSet;
  const archive = await JSZip.loadAsync(await exportChecklist(draft));
  const sheetPath = 'xl/worksheets/sheet1.xml';
  const sheet = await archive.file(sheetPath)!.async('string');
  const cell = (row: number, value: string) => '<c r="O' + row + '" t="inlineStr"><is><t>' + value + '</t></is></c>';
  archive.file(sheetPath, sheet
    .replace(/(<row r="1">.*?)(<\/row>)/u, (_row, start, end) => start + cell(1, '去重归属') + end)
    .replace(/(<row r="2">.*?)(<\/row>)/u, (_row, start, end) => start + cell(2, '任意旧值（含不存在的关联项）') + end)
    .replace('</sheetData>', '<row r="3">' + cell(3, '旧备注') + '</row></sheetData>'));
  const { draft: imported, changes } = await importChecklist('旧模板.xlsx', await archive.generateAsync({ type: 'nodebuffer' }), draft, null);
  assert.deepEqual(changes, { added: [], updated: [], disabled: [], deleted: [], addedRoles: [] });
  assert.deepEqual(imported.items, [{ ...draft.items[0], owner: undefined, applicability: ['全部'] }]);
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
  assert.match(sheet, /a &lt; b &amp; c｜否决/);
  assert.match(sheet, /=1\+2<\/t>/);
  assert.match(sheet, /否<\/t>/);
  assert.match(sheet, /适用项目类型<\/t>/);
  assert.doesNotMatch(sheet, /去重归属/);
});

test('标准模板按表头导入，不调用模型，保留原清单和编号', async () => {
  const draft = applyOps(seed, [...setup, {
    op: 'updateItem', itemId, patch: { ask: '核对"质保", 确认\n保留换行', terms: ['A、B'] },
  }, { op: 'addRedLine', itemId, text: '第一行\n第二行', level: 'high' }]).next as TenderRuleSet;
  const workbook = await exportChecklist(draft);
  const csv = '\uFEFF' + [
    ['模块', '子类别', '审查项', '要审什么', '红线', '检索词', '建议主责人', '支持人', '典型所需应答', '启用'],
    ['售后', '服务', '质保', draft.items[0]!.ask, '第一行\n第二行｜高风险', 'A、B', '', '', '', '是'],
  ].map((row) => row.map((cell) => '"' + cell.replace(/"/g, '""') + '"').join(',')).join('\r\n');
  for (const [name, bytes] of [['清单.xlsx', workbook], ['清单.csv', Buffer.from(csv)]] as const) {
    const result = await importChecklist(name, bytes, draft, null);
    assert.deepEqual(result.changes, { added: [], updated: [], disabled: [], deleted: [], addedRoles: [] });
    assert.deepEqual(result.draft.items.map((item) => item.id), [itemId]);
    assert.deepEqual(result.draft.items[0]?.redLines, draft.items[0]?.redLines);
  }
  const edited = await JSZip.loadAsync(workbook);
  const sheetPath = 'xl/worksheets/sheet1.xml';
  const xml = await edited.file(sheetPath)!.async('string');
  edited.file(sheetPath, xml
    .replace(/<c r="D2".*?<\/c>/s, '<c r="D2" t="s"><v>0</v></c>')
    .replace(/<c r="E2".*?<\/c>/s, '')
    .replace(/<c r="H2".*?<\/c>/s, '<c r="H2" t="s"><v>1</v></c>'));
  edited.file('xl/sharedStrings.xml', '<sst><si><r><t>确认第一行\n</t></r><r><t>也保留第二行</t></r></si><si><t>高：太短</t></si></sst>');
  const changed = await importChecklist('编辑后清单.xlsx', await edited.generateAsync({ type: 'nodebuffer' }), draft, null);
  assert.equal(changed.draft.items[0]?.id, itemId);
  assert.equal(changed.draft.items[0]?.ask, '确认第一行\n也保留第二行');
  assert.deepEqual(changed.draft.items[0]?.redLines.map(({ text, level }) => ({ text, level })), [{ text: '太短', level: 'high' }]);
  await assert.rejects(importChecklist('清单.txt', Buffer.from('售后：质保，检查年限'), draft, null),
    /这种格式需要配置模型才能导入。可以先导出 Excel 模板，按模板填好再导入。/);
  await assert.rejects(importChecklist('清单.txt', Buffer.from('售后：质保，检查年限'), draft,
    async () => JSON.stringify({ items: [] })), /未能整理出审查项/);
});

test('从真实下载接口取 Excel，未配置模型也能暂存且仅上传人可读取结果', async (t) => {
  const app = express();
  app.use((req, res, next) => {
    const id = req.get('x-test-user') ?? 'uploader';
    res.locals.user = { id, name: id, role: 'manager', teamId: 'test' };
    next();
  });
  const exchange = express.Router();
  registerChecklistExchangeRoutes(exchange, (res) => res.locals.user, () => null);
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
  const { getRules } = await import('../apps/server/src/tender/rules.ts');
  const expectedIds = getRules().items.map((item) => item.id);
  const download = await fetch(base + '/rules/checklist.xlsx');
  assert.equal(download.status, 200);
  const body = new FormData();
  body.set('file', await download.blob(), 'review.xlsx');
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
  assert.deepEqual(result.draft.items.map((item) => item.id), expectedIds);
  assert.ok(result.changes.every((change) => change.startsWith('更新：')));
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

test('DOR 工厂清单可全量往返，并阻止删除仍被引用的角色', async () => {
  const { DEFAULT_RULES } = await import('../apps/server/src/tender/default-rules.ts');
  const { LEGACY_DEFAULT_ITEMS } = await import('../apps/server/src/tender/default-checklist.ts');
  const { defaultModules, upgradeChecklist } = await import('../apps/server/src/tender/checklist-migration.ts');
  const { upgrade, getRules, saveChecklistDraft } = await import('../apps/server/src/tender/rules.ts');
  const factory: TenderRuleSet = { ...DEFAULT_RULES, version: 1, updatedAt: '', updatedBy: 'test' };
  const old = upgrade({ ...factory, roles: undefined, modules: defaultModules(), items: upgradeChecklist(LEGACY_DEFAULT_ITEMS) });
  assert.ok(old.roles.some(({ code }) => code === 'BSPD'));
  assert.ok(!JSON.stringify(old).includes('"BSD"'));
  assert.deepEqual([factory.items.length, factory.modules.length, factory.roles.length], [172, 12, 23]);
  const workbook = await exportChecklist(factory);
  const { draft, changes } = await importChecklist('dor.xlsx', workbook, old, null, 'replace');
  assert.deepEqual([draft.items.length, draft.modules.length, changes.added.length, changes.deleted.length, draft.roles.length], [172, 12, 172, 20, 23]);
  assert.ok(draft.roles.filter(({ code }) => changes.addedRoles.includes(code)).every(({ label }) => label === ''));
  const delay = draft.items.find(({ name }) => name === '延误违约金')!;
  assert.deepEqual([delay.owner, delay.supporters, delay.redLines.map(({ level }) => level)], ['OPS-CM', ['SLS', 'PM'], ['high', 'high', 'medium', 'medium']]);
  const foundation = draft.items.find(({ name }) => name === '基础与结构设计')!;
  assert.deepEqual(foundation.applicability, ['EPC']);
  const roundtrip = await importChecklist('dor.xlsx', await exportChecklist(draft), draft, null, 'replace');
  assert.deepEqual(roundtrip.changes, { added: [], updated: [], disabled: [], deleted: [], addedRoles: [] });

  const published = getRules();
  const state = getChecklistDraft();
  const current = state.draft ?? published;
  const admin = { id: '005-admin', name: '管理员', role: 'admin' as const, teamId: 'test' };
  const used = current.modules[0].defaults.owner;
  await assert.rejects(saveChecklistDraft(admin, { baseVersion: published.version, draftRev: state.draftRev,
    rules: { ...current, roles: current.roles.filter(({ code }) => code !== used) } }), /仍被审查项或模块引用/);
  const manager = { ...admin, role: 'manager' as const };
  await assert.rejects(saveChecklistDraft(manager, { baseVersion: published.version, draftRev: state.draftRev,
    rules: { ...current, roles: current.roles.map((entry, index) => index ? entry : { ...entry, label: entry.label + '变更' }) } }), /只有管理员可以编辑角色字典/);
  assert.equal(getChecklistDraft().draftRev, state.draftRev);
});

test('合并和替换导入生成全局唯一的子类别编号', async () => {
  const current = applyOps(seed, setup).next as TenderRuleSet;
  const csv = Buffer.from([
    '模块,子类别,审查项,要审什么,建议主责人,支持人,典型所需应答,红线,检索词,启用',
    '售后,服务,质保,,,,,,,是',
    '质量,服务,检验,,,,,,,是',
  ].join('\n'));
  for (const mode of ['merge', 'replace'] as const) {
    const { draft } = await importChecklist('清单.csv', csv, current, null, mode);
    const ids = draft.modules.flatMap((module) => module.subcategories.map((sub) => sub.id));
    assert.equal(ids.length, 2);
    assert.equal(new Set(ids).size, ids.length);
    for (const item of draft.items) {
      const module = draft.modules.find(({ id }) => id === item.moduleId);
      assert.equal(item.subcategoryId, module?.subcategories[0].id);
    }
    assert.equal(draft.items.find((item) => item.name === '质保')?.subcategoryId, warranty.subcategoryId);
  }
});
