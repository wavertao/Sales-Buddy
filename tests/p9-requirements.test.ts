import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import express, { type ErrorRequestHandler } from 'express';
import JSZip from 'jszip';
import { AppError, type User } from '../packages/contracts/index.ts';
import type { DeliveryBoard } from '../packages/contracts/bid-delivery.ts';
import type { DeliverySource } from '../packages/contracts/delivery-source.ts';
import type { BidDoc, BidItem, BidTask, Clarification, P9Bid } from '../packages/contracts/p9.ts';
import type { DecompItem, ExcludedClause, TenderJob, TenderParseResult } from '../packages/contracts/tender.ts';

const temp = mkdtempSync(join(tmpdir(), 'data-test-p9-requirements-'));
process.env.DATABASE_PATH = join(temp, 'test.sqlite');
process.env.SALES_BUDDY_TEST_MODE = '1';
process.env.MODEL_API_KEY = '';
const { db, get, put, record, saveRecord } = await import('../apps/server/src/db.ts');
const { p9Routes } = await import('../apps/server/src/p9/routes.ts');
const { tenderRoutes } = await import('../apps/server/src/tender/routes.ts');
const admin: User = { id: 'requirements-admin', name: '需求管理员', role: 'admin', teamId: 'requirements' };
const sales: User = { id: 'requirements-sales', name: '交付物主责', role: 'sales', teamId: 'requirements' };
const assignee: User = { id: 'requirements-assignee', name: '同团队成员', role: 'sales', teamId: 'requirements' };
const alternate: User = { id: 'requirements-alternate', name: '新负责人', role: 'sales', teamId: 'requirements' };
const outsider: User = { id: 'requirements-outsider', name: '其他团队成员', role: 'manager', teamId: 'other' };
const globalAdmin: User = { id: 'requirements-global-admin', name: '跨团队管理员', role: 'admin', teamId: 'global' };
const directory = [admin, sales, assignee, alternate, outsider, globalAdmin];
const customerId = 'requirements-customer';
const app = express();
app.use(express.json());
app.use((req, res, next) => {
  res.locals.user = directory.find(person => person.id === req.get('X-Test-User')) ?? (req.get('X-Test-Sales') ? sales : admin);
  next();
});
app.use('/api', p9Routes, tenderRoutes);
const handleError: ErrorRequestHandler = (err, _req, res, _next) => {
  res.status(err instanceof AppError ? err.http : err.name === 'ZodError' ? 400 : 500).json({ message: err.message });
};
app.use(handleError);

let server: ReturnType<typeof app.listen>;
let origin: string;
before(async () => {
  for (const person of directory) db.prepare('INSERT INTO users VALUES (?, ?, ?, ?)').run(person.id, person.name, person.role, person.teamId);
  saveRecord({ id: customerId, customerId, type: 'customer', name: '需求验收客户', ownerId: sales.id });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  origin = 'http://127.0.0.1:' + address.port + '/api';
});
after(async () => {
  if (server?.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  db.close();
  rmSync(temp, { recursive: true, force: true });
});

async function request<T = unknown>(path: string, status = 200, init?: RequestInit): Promise<T> {
  const response = await fetch(origin + path, init);
  const body = await response.text();
  assert.equal(response.status, status, path + ': ' + body);
  return JSON.parse(body) as T;
}
function write<T = unknown>(path: string, body: unknown, method = 'POST', status = 200, asSales = false) {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (asSales) headers.set('X-Test-Sales', '1');
  return request<T>(path, status, { method, headers, body: JSON.stringify(body) });
}

type Bundle = {
  doc: BidDoc; result: TenderParseResult; items: BidItem[];
  canEdit: boolean; canDispatch: boolean; canReview: boolean; canBsd: boolean; readOnlyReason?: string;
  dispatch: { at: string; by: string; dispatched: number; total: number; pending: number } | null;
};
const salesHeaders = { 'X-Test-Sales': '1' };
const bundle = (bid: string) => request<Bundle>(bid + '/tender');
const excluded = (bid: string) => request<ExcludedClause[]>(bid + '/tender/excluded');
const clarifications = async (bid: string, key?: string) => (await request<Clarification[]>(bid + '/clarifications'))
  .filter(row => row.source === 'compliance' && (!key || row.clauseKey === key));
const board = async (bid: string) => (await request<DeliveryBoard>(bid + '/delivery')).stages.flatMap(stage => stage.tasks);
const deliveryPath = (bid: string, id: string) => bid + '/delivery/' + encodeURIComponent(id);
const sourcePath = (bid: string, task: string) => deliveryPath(bid, task) + '/sources';
const writeCompliance = <T = DeliverySource[]>(bid: string, task: string, source: string, body: unknown, status = 200, asSales = false) =>
  write<T>(sourcePath(bid, task) + '/' + encodeURIComponent(source) + '/compliance', body, 'PATCH', status, asSales);
const review = (bid: string, clause: DecompItem, changes: object, status = 200, asSales = false) => write<Bundle>(
  bid + '/tender/clauses/' + encodeURIComponent(clause.clauseKey!), { isRequirement: true, category: clause.category, strength: clause.strength, ...changes }, 'PATCH', status, asSales);
const counts = (item: BidItem) => [item.validCount, item.tbcCount, item.complianceDone, item.deviationCount, item.clarifyCount];

const original = '投标人必须提供 UL9540A 大规模燃烧测试报告，否则按无效投标处理。';
const tenderText = `第一章 招标公告
项目规模 200MW/400MWh，投标截止时间：2027年3月20日 10:00。
第四章 技术要求
4.1 ★${original}
第五章 商务条款
5.1 投标人须提交投标保证金 500000 元，未提交的否决其投标。`;
async function uploadTender(bid: string, version = '初版', text = tenderText) {
  const data = new FormData();
  data.set('name', version);
  data.append('files', new Blob([text], { type: 'text/plain' }), '招标文件正文.txt');
  return uploadTenderForm(bid, data);
}
async function uploadTenderForm(bid: string, data: FormData) {
  const job = await request<TenderJob>(bid + '/tender/upload', 200, { method: 'POST', body: data });
  for (let attempt = 0; attempt < 100; attempt++) {
    const latest = await request<TenderJob>('/tender/jobs/' + job.id);
    assert.notEqual(latest.status, 'failed', latest.error);
    if (latest.status === 'done') {
      const current = await bundle(bid);
      assert.equal(current.result.id, latest.runId);
      return current;
    }
    await delay(15);
  }
  throw new Error('招标文件解析超时');
}
async function createBid(projectName: string) {
  const result = await write<P9Bid>('/bids', { customerId, projectName, tenderSide: 'AC', deadlineAt: '2027-03-30T14:00:00+08:00' }, 'POST', 201);
  return '/bids/' + result.id;
}
test('整包同文招标文件按上传路径分别确认并回读，同路径同内容只解析一次', async () => {
  const bid = await createBid('独立文件来源');
  const fileName = '招标文件正文.txt';
  const loosePaths = [`A/${fileName}`, `B/${fileName}`];
  const zipPaths = ['A/附件.zip', 'B/附件.zip'];
  const innerPath = `合同/${fileName}`;
  const text = new Blob([tenderText], { type: 'text/plain' });
  const zip = new JSZip();
  zip.file(innerPath, tenderText);
  const archive = new Blob([await zip.generateAsync({ type: 'arraybuffer' })], { type: 'application/zip' });
  const data = new FormData();
  for (const path of [...loosePaths, loosePaths[0]]) data.append('files', text, path);
  for (const path of [...zipPaths, zipPaths[0]]) data.append('files', archive, path);
  const current = await uploadTenderForm(bid, data);
  const paths = [...loosePaths, ...zipPaths.map((path) => path + '/' + innerPath)];
  assert.deepEqual(current.result.files.map(({ path }) => path), paths);
  assert.equal(current.result.duplicateFiles, 2);
  const ids = current.result.files.map(({ id }) => id);
  assert.equal(new Set(ids).size, paths.length);
  const clauses = current.result.items.filter(({ text }) => text.includes('UL9540A'));
  assert.deepEqual(clauses.map(({ fileId }) => fileId), ids);
  assert.equal(new Set(clauses.map(({ clauseKey }) => clauseKey)).size, paths.length);

  const confirmed = await review(bid, clauses[0], { validity: 'valid', refined: '确认 A 目录的消防条款' });
  assert.deepEqual(confirmed.result.items.filter(({ refined }) => refined === '确认 A 目录的消防条款').map(({ fileId }) => fileId), [ids[0]]);
  for (const id of ids) {
    const response = await fetch(origin + bid + '/tender/files/' + encodeURIComponent(id));
    assert.equal(response.status, 200);
    assert.equal(await response.text(), tenderText);
  }

  const item = itemFor(confirmed, clauses[0]);
  const task = await taskFor(bid, item);
  const confirmedSource = await sourceFor(bid, task.id, clauses[0].clauseKey!);
  saveRecord({ ...record(item.id), assigneeId: sales.id });
  await writeCompliance(bid, task.id, confirmedSource.id, { compliance: 'comply' }, 200, true);

  const clausesByPath = new Map(paths.map((path, index) => [path, clauses[index]]));
  const assertReupload = async (uploadPaths: string[]) => {
    const form = new FormData();
    for (const path of uploadPaths) form.append('files', text, path);
    const { result } = await uploadTenderForm(bid, form);
    for (const file of result.files) {
      const clause = result.items.find((row) => row.fileId === file.id && row.text.includes('UL9540A'));
      const original = clausesByPath.get(file.path);
      assert.ok(clause && original);
      assert.equal(clause.clauseKey, original.clauseKey);
      if (file.path === loosePaths[0]) {
        assert.equal(clause.refined, '确认 A 目录的消防条款');
        assert.equal(clause.compliance, 'comply');
      } else {
        assert.equal(clause.refined, undefined);
        assert.notEqual(clause.validity, 'valid');
        assert.equal(clause.compliance, undefined);
      }
    }
  };
  await assertReupload(loosePaths.slice().reverse());
  await assertReupload([loosePaths[1]]);

  const rejected = new FormData();
  rejected.append('files', text, '../' + fileName);
  await request(bid + '/tender/upload', 400, { method: 'POST', body: rejected });
  const conflicting = new FormData();
  conflicting.append('files', text, loosePaths[0]);
  conflicting.append('files', new Blob(['不同内容']), loosePaths[0].toLowerCase());
  await request(bid + '/tender/upload', 400, { method: 'POST', body: conflicting });
});

function fireClause(current: Bundle) {
  const clause = current.result.items.find(row => row.text.includes('UL9540A'));
  assert.ok(clause?.clauseKey, '正文应解析出消防测试条款');
  return clause;
}
function itemFor(current: Bundle, clause: DecompItem) {
  const item = current.items.find(row => Array.isArray(row.requirementIds) && row.requirementIds.includes(clause.id));
  assert.ok(item?.tenderKey, '消防条款应归入交付物');
  return item;
}
async function taskFor(bid: string, recorded: BidItem | BidTask) {
  const task = (await board(bid)).find(row => row.recordId === recorded.id);
  assert.ok(task, '看板应显示 ' + recorded.id);
  return task;
}
async function sourceFor(bid: string, task: string, key: string) {
  const source = (await request<DeliverySource[]>(sourcePath(bid, task))).find(row => row.clauseKey === key);
  assert.ok(source, '需求来源中应有 ' + key);
  return source;
}
const uploadFile = (bid: string, task: string, status: number) => request<{ message: string }>(deliveryPath(bid, task) + '/file', status, {
  method: 'POST', body: '已处理的交付文件',
  headers: { 'Content-Type': 'application/octet-stream', 'X-Delivery-Filename': 'response.txt', 'X-Delivery-Revision': '0' },
});

test('012.1–2 有效性和整理内容刷新、重传后仍生效，排除与捞回保留原文', async () => {
  const bid = await createBid('拆标有效性');
  const first = await uploadTender(bid);
  const initial = fireClause(first);
  const refined = '提交消防测试报告';
  const show = (current: Bundle) => {
    const row = fireClause(current);
    assert.deepEqual([row.clauseKey, row.validity, row.text, row.refined, row.validityBy, row.refinedBy],
      [initial.clauseKey, 'valid', initial.text, refined, admin.name, admin.name]);
    assert.ok(Number.isFinite(Date.parse(row.validityAt!)));
    assert.equal(itemFor(current, row).validCount, 1);
  };
  show(await review(bid, initial, { validity: 'valid', refined, text: '不得覆盖原文' }));
  show(await bundle(bid));
  const next = await uploadTender(bid, '加一条新版内容', tenderText + '\n6.1 投标人必须提供运行维护手册。');
  assert.notEqual(next.result.id, first.result.id);
  show(next);

  const removed = await review(bid, fireClause(next), { validity: 'na', party: 'owner', naReason: 'owner' });
  assert.ok(!removed.result.items.some(row => row.clauseKey === initial.clauseKey));
  const inExcluded = (await excluded(bid)).find(row => row.clauseKey === initial.clauseKey);
  assert.equal(inExcluded?.naReason, 'owner');
  assert.equal(inExcluded.text, initial.text);
  const rescued = await review(bid, initial, { party: 'bidder' });
  show(rescued);
  assert.ok(!(await excluded(bid)).some(row => row.clauseKey === initial.clauseKey));
  const cleared = await review(bid, fireClause(rescued), { refined: '' });
  assert.equal(fireClause(cleared).refined || '', '');
});

test('012.3 人工新增必须提供正整数页码和有效交付物，重传后同组保留，分发后仍可新增', async () => {
  const bid = await createBid('人工新增');
  const current = await uploadTender(bid);
  const initial = fireClause(current);
  const item = itemFor(current, initial);
  const path = bid + '/tender/requirements';
  const draft = { workItemKey: item.tenderKey, fileName: initial.fileName, text: '配置额外的可燃气体探测器', refined: '加配探测器', section: '第四章' };
  await write(path, draft, 'POST', 400);
  await write(path, { ...draft, page: 0 }, 'POST', 400);
  await write(path, { ...draft, page: 3, workItemKey: '不存在的交付物' }, 'POST', 400);
  const add = await write<Bundle>(path, { ...draft, page: 3 }, 'POST', 201);
  const manual = add.result.items.find(row => row.manual);
  assert.ok(manual);
  assert.match(manual.clauseKey!, /^manual:/);
  assert.deepEqual([manual.source, manual.validity, manual.fileId, manual.fileName, manual.page, manual.section, manual.text, manual.refined, manual.category],
    ['human', 'tbc', initial.fileId, draft.fileName, 3, draft.section, draft.text, draft.refined, initial.category]);
  assert.equal(itemFor(add, manual).tenderKey, item.tenderKey);
  assert.equal(itemFor(add, manual).tbcCount, 1);
  const next = await uploadTender(bid, '人工新增后的新版');
  const retained = next.result.items.find(row => row.clauseKey === manual.clauseKey);
  assert.ok(retained?.manual);
  assert.equal(itemFor(next, retained).tenderKey, item.tenderKey);
  await write(bid + '/tender/dispatch', {});
  const afterDispatch = await write<Bundle>(path, { ...draft, page: 4 }, 'POST', 201);
  assert.ok(afterDispatch.result.items.some(row => row.manual && row.page === 4));
});

test('012.4、6 主责评估、导出偏差、重传共享状态，待评估阻止上传', async () => {
  const bid = await createBid('能否达成');
  const current = await uploadTender(bid);
  const clause = fireClause(current);
  const checked = await review(bid, clause, { validity: 'valid', refined: '提交消防测试正式报告' });
  const item = itemFor(checked, clause);
  const task = await taskFor(bid, item);
  const source = await sourceFor(bid, task.id, clause.clauseKey!);
  assert.deepEqual([source.text, source.refined], [clause.text, '提交消防测试正式报告']);
  await writeCompliance(bid, task.id, source.id, { compliance: 'comply' }, 403, true);
  saveRecord({ ...record(item.id), assigneeId: sales.id });

  const initialUpload = await uploadFile(bid, task.id, 409);
  assert.match(initialUpload.message, /还有 1 条需求待评估或待验证/);
  for (const compliance of ['not_comply', 'partial', 'clarify']) {
    await writeCompliance(bid, task.id, source.id, { compliance }, 400, true);
  }
  const deviation = '已完成小规模测试，尚未取得大规模报告';
  const sources = await writeCompliance(bid, task.id, source.id, { compliance: 'not_comply', deviation }, 200, true);
  const savedSource = sources.find(row => row.id === source.id);
  assert.deepEqual([savedSource?.compliance, savedSource?.deviation, savedSource?.complianceBy],
    ['not_comply', deviation, sales.id]);
  assert.ok(Number.isFinite(Date.parse(savedSource!.complianceAt!)));
  const newest = await bundle(bid);
  assert.deepEqual(counts(itemFor(newest, clause)), [1, 0, 1, 1, 0]);

  // 在 Node 中直接验证真实导出函数组装的表格，样式文件由浏览器入口加载。
  const styles = registerHooks({
    load(url, context, nextLoad) {
      if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
      return nextLoad(url, context);
    },
  });
  try {
    const { breakdownSheets } = await import('../apps/web/src/tender/export-xlsx.ts');
    const sheet = breakdownSheets(newest.result, newest.items, await excluded(bid)).find(row => row.name === '偏差表');
    assert.ok(sheet?.rows.some(row => row.cells.includes(deviation) && row.cells.includes(clause.text)));
  } finally {
    styles.deregister();
  }

  const reuploaded = await uploadTender(bid, '评估后的新版');
  const latestClause = fireClause(reuploaded);
  assert.deepEqual([latestClause.compliance, latestClause.deviation], ['not_comply', deviation]);
  const latest = await taskFor(bid, itemFor(reuploaded, latestClause));
  const latestSource = await sourceFor(bid, latest.id, latestClause.clauseKey!);
  assert.deepEqual([latestSource.compliance, latestSource.deviation], ['not_comply', deviation]);
  await writeCompliance(bid, latest.id, latestSource.id, { compliance: 'pending' });
  assert.match((await uploadFile(bid, latest.id, 409)).message, /还有 1 条需求待评估或待验证/);
  await writeCompliance(bid, latest.id, latestSource.id, { compliance: 'comply' });
  await uploadFile(bid, latest.id, 200);
  await write(deliveryPath(bid, latest.id) + '/review', { action: 'approve', revision: 1 });
  await writeCompliance(bid, latest.id, latestSource.id, { compliance: 'pending' }, 409);
});

test('012.5 与轮次联动：澄清不重复，归任务轮，回退保留，复制共享符合性', async () => {
  const bid = await createBid('轮次联动需求');
  const current = await uploadTender(bid);
  const clause = fireClause(current);
  const confirmed = await review(bid, clause, { validity: 'valid' });
  const item = itemFor(confirmed, clause);
  const firstTask = await taskFor(bid, item);
  const key = clause.clauseKey!;
  const source = await sourceFor(bid, firstTask.id, key);
  await writeCompliance(bid, firstTask.id, source.id, { compliance: 'partial', deviation: '报告尚待盖章' });

  const second = await write<{ copiedTasks: BidTask[] }>(bid + '/rounds', { name: '复制一轮', carryDeliveryTaskIds: [firstTask.id], lockPrevious: true }, 'POST', 201);
  assert.equal(second.copiedTasks.length, 1);
  const lockedEdit = await writeCompliance<{ message: string }>(bid, firstTask.id, source.id, { compliance: 'comply' }, 409);
  assert.match(lockedEdit.message, /R1 已锁定/);

  const copied = await taskFor(bid, second.copiedTasks[0]);
  assert.equal(copied.roundNo, 2);
  const copiedSource = await sourceFor(bid, copied.id, key);
  assert.deepEqual([copiedSource.compliance, copiedSource.deviation], ['partial', '报告尚待盖章']);
  await writeCompliance(bid, copied.id, copiedSource.id, { compliance: 'pending' });
  assert.match((await uploadFile(bid, firstTask.id, 409)).message, /R1 已锁定/);
  await write(bid + '/rounds', { name: '现在的第三轮' }, 'POST', 201);
  const question = '能否接受分阶段提交测试报告？';
  await writeCompliance(bid, copied.id, copiedSource.id, { compliance: 'clarify', clarification: question });
  const [created] = await clarifications(bid, key);
  assert.ok(created);
  assert.equal(created.roundNo, 2);
  assert.ok(created.question.includes(question));
  assert.match(created.question, /UL9540A|燃烧测试报告/);
  assert.equal((await sourceFor(bid, firstTask.id, key)).compliance, 'clarify');

  const changed = '正式报告能否在交标后补交？';
  await writeCompliance(bid, copied.id, copiedSource.id, { compliance: 'clarify', clarification: changed });
  const updated = await clarifications(bid, key);
  assert.equal(updated.length, 1);
  assert.equal(updated[0].id, created.id);
  assert.equal(updated[0].roundNo, 2);
  assert.ok(updated[0].question.includes(changed));
  assert.deepEqual(counts(itemFor(await bundle(bid), clause)), [1, 0, 1, 0, 1]);

  await write(bid + '/rounds/rollback', { toRoundNo: 1, reason: '退回首轮复核' });
  assert.deepEqual(await clarifications(bid, key), updated);
  assert.ok(!(await board(bid)).some(row => row.recordId === second.copiedTasks[0].id));
});

test('012.5 改为其他符合性时取消未发送的澄清，保留已经答复的澄清', async () => {
  const bid = await createBid('澄清状态');
  const current = await uploadTender(bid);
  const clause = fireClause(current);
  const confirmed = await review(bid, clause, { validity: 'valid' });
  const task = await taskFor(bid, itemFor(confirmed, clause));
  const source = await sourceFor(bid, task.id, clause.clauseKey!);
  const ask = () => writeCompliance(bid, task.id, source.id, { compliance: 'clarify', clarification: '能否延后提交报告？' });
  const resolve = () => writeCompliance(bid, task.id, source.id, { compliance: 'comply' });
  await ask();
  const [unsent] = await clarifications(bid, clause.clauseKey);
  assert.ok(unsent);
  await resolve();
  assert.equal((await clarifications(bid, clause.clauseKey)).length, 0);
  assert.equal(record(unsent.id).status, 'cancelled');

  await ask();
  const [sent] = await clarifications(bid, clause.clauseKey);
  assert.equal(sent.id, unsent.id);
  await write(bid + '/clarifications/' + sent.id + '/status', { status: 'answered', answer: '可以延期一天。' });
  await resolve();
  const [retained] = await clarifications(bid, clause.clauseKey);
  assert.deepEqual([retained?.id, retained?.status, retained?.answer], [sent.id, 'answered', '可以延期一天。']);
});


test('014 交付端联动风险、待验证门禁、偏差报表和跨版本审查进度', async () => {
  const bid = await createBid('014 风险联动验收');
  const initial = await uploadTender(bid);
  const legacy = get<TenderParseResult>('tender_runs', initial.result.id)!;
  const clause = fireClause({ ...initial, result: legacy });
  // Simulate an old parse with an impact-only risk and a classified review item.
  clause.strength = 'mandatory';
  clause.validity = 'valid';
  clause.risks = [{ severity: 'high', label: '核心性能', advice: '人工核对' }];
  clause.checks = [];
  clause.reviewItem = 'test-risk-review-item';
  clause.firstRound = true;
  clause.missingPoints = ['核对容量'];
  delete clause.riskBase;
  put('tender_runs', legacy.id, legacy);

  const item = itemFor(initial, clause);
  const task = await taskFor(bid, item);
  const source = await sourceFor(bid, task.id, clause.clauseKey!);
  assert.deepEqual([source.riskBase, source.riskLevel, source.reviewProgress, source.reviewItem, source.firstRound, source.missingPoints],
    ['high', 'high', 'todo', clause.reviewItem, true, ['核对容量']]);
  assert.ok(!fireClause({ ...initial, result: get<TenderParseResult>('tender_runs', legacy.id)! }).riskBase);
  assert.equal(itemFor(await bundle(bid), clause).highRiskCount, 1);

  const update = async (body: object) => (await writeCompliance(bid, task.id, source.id, body)).find(row => row.id === source.id)!;
  const missing = await writeCompliance<{ message: string }>(bid, task.id, source.id, { compliance: 'conditional' }, 400);
  assert.match(missing.message, /请写明满足的前提或假设/);
  const deviation = '满足的前提是客户确认消防方案';
  const basis = '型式试验报告 TR-2025-031';
  await update({ compliance: 'conditional', deviation });
  const assessed = await update({ compliance: 'conditional', deviation, basis });
  const progress = await update({ compliance: 'conditional', reviewProgress: 'wait_customer' });
  assert.deepEqual([progress.complianceBy, progress.complianceAt, progress.deviation, progress.basis, progress.reviewProgress],
    [assessed.complianceBy, assessed.complianceAt, deviation, basis, 'wait_customer']);
  await writeCompliance(bid, task.id, source.id, { compliance: 'conditional', deviation: '' }, 400);
  assert.equal(itemFor(await bundle(bid), clause).deviationCount, 1);

  const reportResponse = await fetch(origin + bid + '/files/report%3Adeviations');
  assert.equal(reportResponse.status, 200);
  const xlsx = await JSZip.loadAsync(await reportResponse.arrayBuffer());
  const xml = await xlsx.file('xl/worksheets/sheet1.xml')!.async('string');
  assert.match(xml, /r="F1"[^>]*><is><t[^>]*>类型</);
  assert.match(xml, /r="F2"[^>]*><is><t[^>]*>有条件满足</);
  assert.ok(xml.includes(deviation));
  const checks = await request<{ report: { gaps: string[] } }>(bid + '/checks');
  assert.ok(checks.report.gaps.some(gap => gap.includes('客户要求偏差') && gap.includes(clause.title)));

  await update({ compliance: 'unverified', basis });
  assert.equal((await sourceFor(bid, task.id, clause.clauseKey!)).basis, undefined);
  assert.match((await uploadFile(bid, task.id, 409)).message, /还有 1 条需求待评估或待验证/);
  assert.equal(itemFor(await bundle(bid), clause).complianceDone, 0);

  const comply = await update({ compliance: 'comply', basis, reviewProgress: 'reviewing' });
  assert.deepEqual([comply.riskBase, comply.riskLevel, comply.riskAdjust], ['high', 'medium', '已满足，降一档']);
  const current = await bundle(bid);
  const reviewed = fireClause(current);
  assert.deepEqual([reviewed.riskBase, reviewed.riskLevel, reviewed.riskAdjust], ['high', 'medium', '已满足，降一档']);
  assert.equal(itemFor(current, clause).highRiskCount, 0);
  const next = await uploadTender(bid, '带审查进度的新版');
  const retained = fireClause(next);
  assert.deepEqual([retained.clauseKey, retained.compliance, retained.basis, retained.reviewProgress],
    [clause.clauseKey, 'comply', basis, 'reviewing']);
});

test('014 人工改判覆盖解析风险，实际风险与汇总随之更新', async () => {
  const bid = await createBid('人工风险改判');
  const initial = await uploadTender(bid);
  const run = get<TenderParseResult>('tender_runs', initial.result.id)!;
  const clause = fireClause({ ...initial, result: run });
  clause.reviewItem = 'test-risk-review-item';
  clause.validity = 'valid';
  clause.riskBase = 'veto';
  put('tender_runs', run.id, run);
  // Trial evaluation uses historically approved documents as reference data.
  saveRecord({ ...record(initial.doc.id), bsd: { status: 'approved', reviewedAt: '2027-01-12T08:00:00.000Z' } });
  const item = itemFor(await bundle(bid), clause);
  const task = (await board(bid)).find(row => row.bidItemId === item.id);
  assert.ok(task);
  assert.equal((await sourceFor(bid, task.id, clause.clauseKey!)).riskLevel, 'veto');

  await write('/tender/rules/items/' + clause.reviewItem + '/answers', {
    bidId: bid.slice('/bids/'.length), clauseKey: clause.clauseKey, correct: true, level: 'low',
  });
  const source = await sourceFor(bid, task.id, clause.clauseKey!);
  assert.deepEqual([source.riskBase, source.riskLevel], ['low', 'low']);
  assert.equal(itemFor(await bundle(bid), clause).highRiskCount, 0);
});

test('015.4 投标负责人可编辑和分发，非负责人仅可查看', async () => {
  const bid = await createBid('按投标负责人授权');
  const first = await uploadTender(bid);
  const clause = fireClause(first);
  const path = bid + '/tender';
  const getAsSales = () => request<Bundle>(path, 200, { headers: salesHeaders });
  const readOnly = await getAsSales();
  assert.deepEqual([readOnly.canEdit, readOnly.canDispatch, readOnly.canReview, readOnly.canBsd], [false, false, false, false]);
  assert.equal(readOnly.readOnlyReason, '你不是这个投标的负责人，只能查看');
  await review(bid, clause, { validity: 'valid' }, 403, true);
  await write(path + '/dispatch', {}, 'POST', 403, true);

  const recordId = bid.split('/').at(-1)!;
  saveRecord({ ...record(recordId), ownerId: sales.id });
  const editable = await getAsSales();
  assert.deepEqual([editable.canEdit, editable.canDispatch, editable.canReview, editable.canBsd], [true, true, true, true]);
  const to = first.items.find(item => item.tenderKey !== itemFor(first, clause).tenderKey);
  assert.ok(to);
  const updated = await review(bid, clause, { validity: 'valid', refined: '消防测试要求', workItemKey: to.tenderKey }, 200, true);
  assert.deepEqual([fireClause(updated).validity, fireClause(updated).refined, itemFor(updated, clause).id], ['valid', '消防测试要求', to.id]);
  await write(path + '/dispatch', { notes: '多余参数' }, 'POST', 400, true);
  const sent = await write<Bundle>(path + '/dispatch', {}, 'POST', 200, true);
  assert.equal(sent.dispatch?.by, sales.name);
  assert.equal(sent.canEdit, true);
});

test('015.5 分发后转移需求更新双向计数，只分发新交付物', async () => {
  const bid = await createBid('分发后调整');
  const first = await uploadTender(bid);
  const clause = fireClause(first);
  const from = itemFor(first, clause);
  const to = first.items.find(item => item.id !== from.id);
  assert.ok(to && Number(from.requirementCount) === 1);
  const { children } = await import('../apps/server/src/p9/store.ts');
  const bidId = first.doc.bidId;
  const tasks = () => children<BidTask>(bidId, 'bid_task').filter(task => task.source === 'tender-dispatch');
  const action = bid + '/tender/dispatch';
  const sent = await write<Bundle>(action, {});
  assert.deepEqual([sent.dispatch?.dispatched, sent.dispatch?.total, sent.dispatch?.pending], [first.items.length, first.items.length, 0]);
  const previous = tasks();
  assert.equal(previous.length, first.items.length);

  const moved = await review(bid, clause, { workItemKey: to.tenderKey });
  const oldState = moved.items.find(item => item.id === from.id)!;
  const newState = moved.items.find(item => item.id === to.id)!;
  assert.deepEqual([oldState.requirementIds, oldState.requirementCount, oldState.mandatoryCount], [[], 0, 0]);
  assert.deepEqual([oldState.title, oldState.status, oldState.assigneeId, oldState.end], [from.title, 'dispatched', from.assigneeId, from.end]);
  assert.equal(newState.requirementCount, Number(to.requirementCount) + 1);
  assert.ok((newState.requirementIds as string[]).includes(clause.id));
  const emptiedTask = tasks().find(task => task.bidItemId === from.id)!;
  const comment = '这个交付物下的需求已全部改到其他交付物，请确认是否还需要';
  assert.equal(emptiedTask.comments.filter(entry => entry.text === comment).length, 1);
  assert.equal(emptiedTask.status, 'todo');
  await review(bid, clause, { workItemKey: to.tenderKey, refined: '继续整理' });
  assert.equal(tasks().find(task => task.id === emptiedTask.id)!.comments.filter(entry => entry.text === comment).length, 1);
  const none = await write<{ message: string }>(action, {}, 'POST', 409);
  assert.equal(none.message, '没有需要分发的交付物');

  // Reclassify the requirement without a work item override to place it in a new group.
  const newCategory = moved.result.modules!.find(module => !moved.result.items.some(item => item.category === module.id))!;
  const added = await review(bid, clause, { category: newCategory.id });
  assert.equal(added.dispatch?.pending, 1);
  const again = await write<Bundle>(action, {});
  assert.deepEqual([again.dispatch?.dispatched, again.dispatch?.total, again.dispatch?.pending], [1, previous.length + 1, 0]);
  assert.equal(tasks().length, previous.length + 1);
  assert.ok(previous.every(old => tasks().some(task => task.id === old.id)));
});

test('015.6 删除审核接口，兼容旧审批并一次性取消遗留待办', async () => {
  const bid = await createBid('保留历史审批结果');
  const first = await uploadTender(bid);
  const path = bid + '/tender';
  for (const url of ['/bsd/submit', '/bsd/review']) {
    const response = await fetch(origin + path + url, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
    assert.equal(response.status, 404);
  }
  const reviewedAt = '2027-01-12T08:00:00.000Z';
  saveRecord({ ...record(first.doc.id), bsd: { status: 'approved', reviewedAt, reviewedBy: admin.name, dispatched: 2 } });
  for (const source of ['tender-bsd', 'tender-bsd-rework']) {
    saveRecord({ id: source, name: source, type: 'bid_task', entityId: first.doc.bidId,
      bidId: first.doc.bidId, customerId, source, status: 'todo', comments: [] });
  }
  const current = await bundle(bid);
  assert.deepEqual(current.dispatch, { at: reviewedAt, by: admin.name, dispatched: 2, total: 2, pending: first.items.length });
  assert.ok(!('bsd' in current) && !('bsd' in current.doc));
  await bundle(bid);
  for (const source of ['tender-bsd', 'tender-bsd-rework']) {
    const task = record(source) as BidTask;
    assert.equal(task.status, 'cancelled');
    assert.equal(task.result?.note, '流程调整：拆解后直接分发，不再审核');
    assert.equal(task.comments.length, 1);
  }
});

test('投标上传忽略文件夹与 ZIP 的系统文件，并为两条上传路由返回中文超限原因', async () => {
  const data = new FormData();
  const archive = new JSZip();
  archive.file('资料/技术要求.txt', tenderText + '补充技术要求。');
  archive.file('__MACOSX/垃圾.txt', tenderText);
  archive.file('资料/.DS_Store', '系统文件');
  data.append('files', new Blob([Buffer.from(await archive.generateAsync({ type: 'uint8array' }))]), '招标包/资料.zip');
  data.append('files', new Blob(['系统文件']), '招标包/Thumbs.db');
  data.append('files', new Blob(['系统文件']), '招标包/.DS_Store');
  data.append('files', new Blob([tenderText]), '招标包/商务要求.txt');
  const parsed = await request<TenderParseResult>('/tender/upload', 200, { method: 'POST', body: data });
  assert.deepEqual(parsed.files.map(({ path }) => path).sort(), ['招标包/商务要求.txt', '招标包/资料.zip/资料/技术要求.txt'].sort());

  for (const path of ['/tender/upload', '/bids/any/tender/upload']) {
    const empty = new FormData();
    empty.append('files', new Blob(['系统文件']), '资料/.DS_Store');
    empty.append('files', new Blob([]), '资料/空文件.txt');
    const noFiles = await request<{ message: string }>(path, 400, { method: 'POST', body: empty });
    assert.match(noFiles.message, /请至少上传一个非空文件/);
    const overflow = new FormData();
    for (let i = 0; i < 61; i++) overflow.append('files', new Blob(['内容']), `资料/${i}.txt`);
    const rejected = await request<{ message: string }>(path, 413, { method: 'POST', body: overflow });
    assert.match(rejected.message, /最多上传 60 个文件/);
  }
});


test('016 同团队部门负责人配置隔离，按投标团队取名单', async () => {
  const bid = await createBid('部门默认负责人');
  const as = (user: User) => ({ headers: { 'X-Test-User': user.id } });
  const scope = '?bidId=' + encodeURIComponent(bid.split('/').at(-1)!);
  const people = await request<User[]>('/tender/assignees' + scope, 200, as(globalAdmin));
  assert.deepEqual((await request<User[]>('/tender/assignees', 200, as(globalAdmin))).map(person => person.id), [globalAdmin.id]);
  assert.deepEqual(new Set(people.map(person => person.id)), new Set(directory.filter(person => person.teamId === sales.teamId).map(person => person.id)));
  await request('/tender/assignees' + scope, 403, as(outsider));
  const settings = '/tender/settings/role-owners';
  const save = (user: User, owners: Record<string, string | null>, expected = 200) =>
    request<{ owners: Record<string, string> }>(settings, expected, { method: 'PUT', body: JSON.stringify({ owners }),
      headers: { 'X-Test-User': user.id, 'Content-Type': 'application/json' } });
  await save(sales, { SLS: assignee.id }, 403);
  await save(admin, { SLS: outsider.id }, 400);
  assert.deepEqual(await save(admin, { SLS: assignee.id }), { owners: { SLS: assignee.id } });
  assert.deepEqual(await request(settings, 200, as(sales)), { owners: { SLS: assignee.id } });
  assert.deepEqual(await request(settings + scope, 200, as(globalAdmin)), { owners: { SLS: assignee.id } });
  assert.deepEqual(await request(settings, 200, as(globalAdmin)), { owners: {} });
  assert.deepEqual(await request(settings, 200, as(outsider)), { owners: {} });
  assert.deepEqual(await save(admin, { SLS: null }), { owners: {} });
});

test('016 分发、评估、退回和跨轮保留：分配成员只见自己的交付物与待办', async () => {
  const bid = await createBid('交付物指派评估');
  const current = await uploadTender(bid);
  const clause = fireClause(current);
  const checked = await review(bid, clause, { validity: 'valid' });
  const primary = itemFor(checked, clause);
  const other = checked.items.find(item => item.id !== primary.id);
  assert.ok(other);
  const as = (user: User) => ({ headers: { 'X-Test-User': user.id } });
  const send = <T = unknown>(user: User, path: string, method: string, body: unknown, expected = 200) =>
    request<T>(path, expected, { method, body: JSON.stringify(body), headers: { 'X-Test-User': user.id, 'Content-Type': 'application/json' } });
  const dispatch = bid + '/tender/dispatch';
  await send(admin, dispatch, 'POST', { assignments: { [primary.id]: outsider.id } }, 400);
  await send(admin, dispatch, 'POST', { assignments: { nonexistent: assignee.id } }, 400);
  await send(admin, dispatch, 'POST', { assignments: { [primary.id]: assignee.id } });
  const tasks = await board(bid);
  const target = tasks.find(task => task.bidItemId === primary.id);
  const pending = tasks.find(task => task.bidItemId === other.id);
  assert.ok(target?.recordId && pending?.recordId);
  assert.equal(pending.assigneeId, null);
  assert.equal(pending.assigned, false);
  const scoped = await request<DeliveryBoard>(bid + '/delivery', 200, as(assignee));
  assert.deepEqual(scoped.stages.flatMap(stage => stage.tasks).map(task => task.id), [target.id]);
  assert.deepEqual((await request<BidTask[]>(bid + '/todos', 200, as(assignee))).map(task => task.id), [target.recordId]);
  assert.equal((await request<{ deliveryOnly: boolean }>(bid, 200, as(assignee))).deliveryOnly, true);
  const listing = await request<{ records: { id: string; hasMyPendingDeliveries: boolean }[] }>('/bids', 200, as(assignee));
  assert.equal(listing.records.find(row => '/bids/' + row.id === bid)?.hasMyPendingDeliveries, true);
  for (const path of ['/files', '/quote-versions', '/tender', '/clarifications']) await request(bid + path, 403, as(assignee));
  await request(bid + '/delivery', 403, as(outsider));
  const path = deliveryPath(bid, target.id);
  const assessment = (user: User, verdict: string, note: string, status = 200) => send(user, path + '/assessment', 'POST', { verdict, note }, status);
  await assessment(admin, 'ok', '', 403);
  await assessment(assignee, 'ok', '', 409);
  await assessment(assignee, 'risk', '', 400);
  const upload = (status: number) => request(path + '/file', status, {
    method: 'POST', body: '交付文件', headers: {
      'X-Test-User': assignee.id, 'Content-Type': 'application/octet-stream',
      'X-Delivery-Filename': 'delivered.txt', 'X-Delivery-Revision': '0',
    },
  });
  assert.match((await upload(409) as { message: string }).message, /请先提交交付物整体评估/);
  await send(admin, bid + '/todos/' + target.recordId + '/complete', 'POST', { outcome: 'completed', note: '跳过交付审核' }, 409);
  await request(path + '/source-options', 403, as(assignee));
  const source = await sourceFor(bid, target.id, clause.clauseKey!);
  const itemSource = path + '/sources/' + encodeURIComponent(source.id);
  await request(itemSource + '/file', 403, as(assignee));
  await request(itemSource + '/passage', 403, as(assignee));
  const compliancePath = itemSource + '/compliance';
  await send(assignee, compliancePath, 'PATCH', { compliance: 'unverified' });
  await assessment(assignee, 'risk', '等待外部验证');
  assert.match((await upload(409) as { message: string }).message, /需求待评估或待验证/);
  const currentTask = async () => (await board(bid)).find(task => task.id === target.id)!;
  assert.equal((await currentTask()).assessment?.note, '等待外部验证');
  await assessment(assignee, 'reassign', '改由技术同事处理');
  assert.equal((await currentTask()).assigneeId, null);
  assert.equal((await currentTask()).assessment?.verdict, 'reassign');
  await request(bid + '/delivery', 403, as(assignee));
  await send(admin, path + '/assignee', 'PATCH', { assigneeId: alternate.id });
  assert.equal((await currentTask()).assessment, null);
  assert.equal((await sourceFor(bid, target.id, clause.clauseKey!)).compliance, 'unverified');
  const beforePlanReopen = record(primary.id);
  await send(admin, bid + '/plan/items/' + primary.id + '/reopen', 'POST', {}, 409);
  assert.deepEqual(record(primary.id), beforePlanReopen);
  const [newTodo] = await request<BidTask[]>(bid + '/todos', 200, as(alternate));
  assert.equal(newTodo.id, target.recordId);
  assert.ok(newTodo.comments.some(comment => comment.text.includes('改由技术同事处理')));
  const second = await write<{ copiedTasks: BidTask[] }>(bid + '/rounds', { name: '下一轮', carryDeliveryTaskIds: [target.id], lockPrevious: true }, 'POST', 201);
  assert.equal(second.copiedTasks[0].assigneeId, alternate.id);
  const secondBoard = await request<DeliveryBoard>(bid + '/delivery', 200, as(alternate));
  const carried = secondBoard.stages.flatMap(stage => stage.tasks).find(task => task.recordId === second.copiedTasks[0].id);
  assert.ok(carried?.assessmentRequired && !carried.assessment);
  await assessment(alternate, 'ok', '', 409);
  await send(admin, path + '/assignee', 'PATCH', { assigneeId: assignee.id }, 409);
  const carriedPath = deliveryPath(bid, carried.id);
  await send(alternate, carriedPath + '/sources/' + encodeURIComponent(source.id) + '/compliance', 'PATCH', { compliance: 'comply' });
  await send(alternate, carriedPath + '/assessment', 'POST', { verdict: 'ok' });
  await request(carriedPath + '/file', 200, {
    method: 'POST', body: '最终交付物', headers: {
      'X-Test-User': alternate.id, 'Content-Type': 'application/octet-stream',
      'X-Delivery-Filename': 'delivered.txt', 'X-Delivery-Revision': '0',
    },
  });
  const attachment = await fetch(origin + carriedPath + '/file', as(alternate));
  assert.equal(attachment.status, 200);
  assert.equal(await attachment.text(), '最终交付物');
  const carriedCompliance = carriedPath + '/sources/' + encodeURIComponent(source.id) + '/compliance';
  await send(alternate, carriedCompliance, 'PATCH', { compliance: 'unverified' }, 409);
  await send(admin, carriedPath + '/sources', 'POST', { id: source.id }, 409);
  await send(alternate, carriedPath + '/review', 'POST', { action: 'approve', revision: 1 }, 403);

  // 另开一轮复制同一交付物。该轮修改共享条款，待审核的前一轮必须重新校验。
  const third = await write<{ copiedTasks: BidTask[] }>(bid + '/rounds', { name: '第三轮', carryDeliveryTaskIds: [carried.id] }, 'POST', 201);
  const thirdTask = await taskFor(bid, third.copiedTasks[0]);
  await writeCompliance(bid, thirdTask.id, source.id, { compliance: 'unverified' });
  const rejectedApproval = await send<{ message: string }>(admin, carriedPath + '/review', 'POST', { action: 'approve', revision: 1 }, 409);
  assert.match(rejectedApproval.message, /需求待评估或待验证/);
  await send(admin, carriedPath + '/review', 'POST', { action: 'reject', revision: 1, reason: '共享需求仍待验证' });
  await send(alternate, carriedCompliance, 'PATCH', { compliance: 'comply' });
  await request(carriedPath + '/file', 200, {
    method: 'POST', body: '验证完成后的交付物', headers: {
      'X-Test-User': alternate.id, 'Content-Type': 'application/octet-stream',
      'X-Delivery-Filename': 'delivered.txt', 'X-Delivery-Revision': '2',
    },
  });
  await send(admin, carriedPath + '/review', 'POST', { action: 'approve', revision: 3 });
  const doneBoard = await request<DeliveryBoard>(bid + '/delivery', 200, as(alternate));
  assert.equal(doneBoard.stages.flatMap(stage => stage.tasks).find(task => task.id === carried.id)?.state, '已完成');
  const relatedTodos = await request<BidTask[]>(bid + '/todos', 200, as(alternate));
  assert.equal(relatedTodos.find(todo => todo.id === carried.recordId)?.status, 'done');
  const beforeTodoReopen = record(carried.recordId!);
  await send(admin, bid + '/todos/' + carried.recordId + '/reopen', 'POST', {}, 409);
  assert.deepEqual(record(carried.recordId!), beforeTodoReopen);
  const afterReopen = (await board(bid)).find(task => task.id === carried.id);
  assert.deepEqual([afterReopen?.state, afterReopen?.revision], ['已完成', 4]);
});


test('016 改派里程碑待办无需招标交付物评估', async () => {
  const bid = await createBid('里程碑待办指派');
  const todo = await write<BidTask>(bid + '/todos', { title: '同步里程碑准备状态', node: 3 }, 'POST', 201);
  const task = await taskFor(bid, todo);
  const reassigned = await write<{ assessmentRequired: boolean }>(deliveryPath(bid, task.id) + '/assignee', { assigneeId: sales.id }, 'PATCH');
  assert.equal(reassigned.assessmentRequired, false);
  assert.equal(record(todo.id).assessmentRequired, false);
  const completed = await write<{ task: BidTask }>(bid + '/todos/' + todo.id + '/complete', { outcome: 'completed', note: '已同步' }, 'POST', 200, true);
  assert.equal(completed.task.status, 'done');
  const reopened = await write<BidTask>(bid + '/todos/' + todo.id + '/reopen', {}, 'POST', 200, true);
  assert.equal(reopened.status, 'todo');
  const planItem = await write<BidItem>(bid + '/plan/items', { title: '普通计划项' }, 'POST', 201);
  saveRecord({ ...record(planItem.id), status: 'done' });
  assert.equal((await write<BidItem>(bid + '/plan/items/' + planItem.id + '/reopen', {})).status, 'pending');
});
