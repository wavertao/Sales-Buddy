import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import express, { type ErrorRequestHandler } from 'express';
import JSZip from 'jszip';
import { AppError, type User } from '../packages/contracts/index.ts';
import type { DeliveryBoard, DeliveryTask } from '../packages/contracts/bid-delivery.ts';
import type { DeliverySource } from '../packages/contracts/delivery-source.ts';
import { deliverableTitle, safeName } from '../packages/contracts/delivery-folders.ts';
import type { BidDoc, BidItem, BidTask, P9Bid } from '../packages/contracts/p9.ts';
import type { TenderJob, TenderParseResult } from '../packages/contracts/tender.ts';

const temp = mkdtempSync(join(tmpdir(), 'data-test-p9-file-dirs-'));
process.env.DATABASE_PATH = join(temp, 'test.sqlite');
process.env.SALES_BUDDY_TEST_MODE = '1';
process.env.MODEL_API_KEY = '';
const { db, saveRecord } = await import('../apps/server/src/db.ts');
const { p9Routes } = await import('../apps/server/src/p9/routes.ts');
const { tenderRoutes } = await import('../apps/server/src/tender/routes.ts');
const admin: User = { id: 'file-dirs-admin', name: '文件目录管理员', role: 'admin', teamId: 'file-dirs' };
const customerId = 'file-dirs-customer';
const app = express();
app.use(express.json());
app.use((_req, res, next) => { res.locals.user = admin; next(); });
app.use('/api', p9Routes, tenderRoutes);
const handleError: ErrorRequestHandler = (err, _req, res, _next) => {
  res.status(err instanceof AppError ? err.http : err.name === 'ZodError' ? 400 : 500).json({ message: err.message });
};
app.use(handleError);

let server: ReturnType<typeof app.listen>;
let origin: string;
before(async () => {
  saveRecord({ id: customerId, customerId, type: 'customer', name: '文件目录验收客户', ownerId: admin.id });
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

async function request(path: string, status = 200, init?: RequestInit) {
  const response = await fetch(origin + path, init);
  assert.equal(response.status, status, response.status === status ? undefined : path + ': ' + await response.text());
  return response;
}
async function json<T = unknown>(path: string, status = 200, init?: RequestInit): Promise<T> {
  return (await request(path, status, init)).json() as Promise<T>;
}
const write = <T = unknown>(path: string, body: unknown, status = 200, method = 'POST') => json<T>(path, status, {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

type Bundle = { doc: BidDoc; result: TenderParseResult; items: BidItem[] };
type FileRow = { id: string; filename: string; path: string[]; roundNo?: number; tenderFileId?: string; delivery?: { id: string; revision: number } };
const files = (bid: string) => json<FileRow[]>(bid + '/files');
const board = (bid: string) => json<DeliveryBoard>(bid + '/delivery');
const taskPath = (bid: string, task: string) => bid + '/delivery/' + encodeURIComponent(task);
const ROOT = 'Appendix B - Returnable Schedules';
const HSE = 'B.13 HSE';
const TECH = 'B.19 Technical Documents';
const ACK = 'B.0_BUNW_BESS_RFP_Acknowledgement_Form.xlsx';
const SCHEDULES = 'B.0_BUNW_BESS_RFP_Returnable_Schedules.xlsx';
const RFP = '招标文件正文.txt';
const rfp = `第一章 招标公告
项目规模 200MW/400MWh。
第四章 技术要求
4.1 ★投标人必须在 HSE 安全文件中提供 UL9540A 大规模燃烧测试报告，否则按无效投标处理。
第五章 商务条款
5.1 投标人须提交投标保证金 500000 元，未提交的否决其投标。`;

async function spreadsheet(sheet: string) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>');
  zip.file('xl/workbook.xml', '<workbook><sheets><sheet name="' + sheet + '" sheetId="1" r:id="rId1"/></sheets></workbook>');
  zip.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>');
  zip.file('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>填写栏</t></is></c></row></sheetData></worksheet>');
  return zip.generateAsync({ type: 'arraybuffer' });
}
async function customerFiles() {
  const zip = new JSZip();
  zip.folder(ROOT + '/' + HSE);
  zip.folder(ROOT + '/' + TECH);
  zip.folder('Appendix A - Company Supplied Information/Reference');
  zip.file(ROOT + '/' + ACK, await spreadsheet('Acknowledgement'));
  zip.file(ROOT + '/' + SCHEDULES, await spreadsheet('Sch 13. HSE'));
  return new Blob([await zip.generateAsync({ type: 'arraybuffer' })], { type: 'application/zip' });
}
async function createBid(projectName: string) {
  const result = await write<P9Bid>('/bids', { customerId, projectName, tenderSide: 'AC', deadlineAt: '2027-03-30T14:00:00+08:00' }, 201);
  return '/bids/' + result.id;
}
async function uploadTender(bid: string, options: { archive?: boolean; text?: string } = {}) {
  const data = new FormData();
  data.append('files', new Blob([options.text ?? rfp]), RFP);
  if (options.archive) data.append('files', await customerFiles(), 'Appendices.zip');
  const job = await json<TenderJob>(bid + '/tender/upload', 200, { method: 'POST', body: data });
  for (let attempt = 0; attempt < 200; attempt++) {
    const latest = await json<TenderJob>('/tender/jobs/' + job.id);
    assert.notEqual(latest.status, 'failed', latest.error);
    if (latest.status === 'done') {
      const bundle = await json<Bundle>(bid + '/tender');
      assert.equal(bundle.result.id, latest.runId);
      return bundle;
    }
    await delay(20);
  }
  throw new Error('招标文件解析超时');
}
function clauseFor(bundle: Bundle, text: string) {
  const clause = bundle.result.items.find(row => row.text.includes(text));
  assert.ok(clause?.clauseKey, '应解析出 ' + text);
  return clause;
}
function itemFor(bundle: Bundle, requirementId: string) {
  const item = bundle.items.find(row => Array.isArray(row.requirementIds) && row.requirementIds.includes(requirementId));
  assert.ok(item?.tenderKey, '需求应归入交付物');
  return item;
}
async function deliveryTask(bid: string, recordId: string): Promise<DeliveryTask> {
  const task = (await board(bid)).stages.flatMap(stage => stage.tasks).find(row => row.recordId === recordId);
  assert.ok(task, '看板缺少记录 ' + recordId);
  return task;
}
const advance = (bid: string, name: string, ids: string[]) =>
  write<{ copiedTasks: BidTask[] }>(bid + '/rounds', { name, carryDeliveryTaskIds: ids }, 201);
const upload = (bid: string, task: string, content: ArrayBuffer | string, filename = 'schedules-final.xlsx') =>
  request(taskPath(bid, task) + '/file', 200, {
    method: 'POST', body: content,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Delivery-Filename': filename, 'X-Delivery-Revision': '0' },
  });
const approve = (bid: string, task: string) => write(taskPath(bid, task) + '/review', { action: 'approve', revision: 1 });
async function archive(bid: string, round?: number, status = 200) {
  const response = await request(bid + '/delivery/archive', status, {
    method: 'POST', headers: round === undefined ? undefined : { 'X-Delivery-Round': String(round) },
  });
  return status === 200 ? JSZip.loadAsync(await response.arrayBuffer()) : undefined;
}
function filePaths(zip: JSZip) {
  return Object.values(zip.files).filter(entry => !entry.dir).map(entry => entry.name).sort();
}

test('013.1–3 ZIP 识别空目录和客户模板，生成交付物与招标文件路径', async () => {
  const bid = await createBid('客户 ZIP 目录');
  const bundle = await uploadTender(bid, { archive: true });
  const { submission } = bundle.result;
  assert.equal(submission?.root, ROOT);
  assert.deepEqual([...submission.folders].sort(), [HSE, TECH]);
  assert.deepEqual(submission.templates.map(template => template.fileName).sort(), [ACK, SCHEDULES]);
  assert.ok(submission.templates.every(template => template.path.endsWith(template.fileName)));
  assert.match(submission.evidence ?? '', /ZIP|目录|Appendix/i);

  const hse = bundle.items.find(row => row.customerFolder === ROOT + '/' + HSE);
  assert.equal(hse?.title, HSE);
  assert.ok(bundle.items.some(row => row.title === TECH && row.customerFolder === ROOT + '/' + TECH));
  const schedules = bundle.items.find(row => row.customerFileName === SCHEDULES);
  assert.equal(schedules?.customerFolder, ROOT);
  const state = await deliveryTask(bid, hse.id);
  assert.deepEqual([state.customerFolder, state.state, state.roundNo], [ROOT + '/' + HSE, '待上传', 1]);
  assert.deepEqual((await deliveryTask(bid, schedules.id)).customerFileName, SCHEDULES);

  const fileRows = await files(bid);
  const original = fileRows.find(row => row.filename === RFP);
  assert.deepEqual(original?.path, ['招标文件', 'R1 首轮']);
  assert.equal(original.roundNo, 1);
  const template = fileRows.find(row => row.filename === SCHEDULES);
  assert.equal(template?.path[0], '招标文件');
  assert.equal(template.path[1], 'R1 首轮');
  assert.ok(template.path.includes(ROOT));
});

test('013.4–5 使用客户文件名，按轮打包，回退保留原始路径及未审核文件', async () => {
  const bid = await createBid('打包和回退');
  const current = await uploadTender(bid, { archive: true });
  const template = current.items.find(row => row.customerFileName === SCHEDULES);
  assert.ok(template);
  const first = await deliveryTask(bid, template.id);
  const firstFile = await spreadsheet('R1');
  await upload(bid, first.id, firstFile);
  await approve(bid, first.id);
  const firstArchive = await archive(bid);
  assert.ok(firstArchive);
  assert.deepEqual(filePaths(firstArchive), [['投标文件', 'R1 首轮', ROOT, SCHEDULES].join('/')]);
  await write(bid + '/rounds/1', { name: '技术首版' }, 200, 'PATCH');
  const afterRename = (await files(bid)).find(row => row.delivery?.id === first.id);
  assert.deepEqual(afterRename?.path, ['投标文件', 'R1 技术首版', ROOT]);
  assert.equal(afterRename.filename, SCHEDULES);
  assert.equal(db.prepare('SELECT filename FROM p9_delivery_file WHERE bid=? AND task=?')
    .get(bid.slice('/bids/'.length), first.id)?.filename, 'schedules-final.xlsx');

  const round2 = await advance(bid, '客户复审', [first.id]);
  const second = await deliveryTask(bid, round2.copiedTasks[0].id);
  assert.deepEqual([second.roundNo, second.customerFolder, second.customerFileName, second.state], [2, ROOT, SCHEDULES, '待上传']);
  const secondFile = await spreadsheet('R2');
  await upload(bid, second.id, secondFile, 'revised.xlsx');
  await approve(bid, second.id);
  const onlySecond = await archive(bid, 2);
  assert.ok(onlySecond);
  assert.deepEqual(filePaths(onlySecond), [ROOT + '/' + SCHEDULES]);
  assert.deepEqual(await onlySecond.file(ROOT + '/' + SCHEDULES)?.async('nodebuffer'), Buffer.from(secondFile));

  const round3 = await advance(bid, '待确认轮', [second.id]);
  const third = await deliveryTask(bid, round3.copiedTasks[0].id);
  const thirdFile = await spreadsheet('R3');
  await upload(bid, third.id, thirdFile, 'unsent.xlsx');
  await write(bid + '/rounds/rollback', { toRoundNo: 1, reason: '恢复首轮内容' });
  await archive(bid, 2, 400);
  await archive(bid, 3, 400);
  await archive(bid, 99, 400);

  const docs = await files(bid);
  const retained = docs.find(row => row.delivery?.id === third.id);
  assert.deepEqual(retained?.path, ['投标文件', 'R3 待确认轮', ROOT]);
  assert.equal(retained.roundNo, 3);
  const downloaded = await request(taskPath(bid, third.id) + '/file?revision=1');
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), Buffer.from(thirdFile));
  const all = await archive(bid);
  assert.ok(all);
  for (const [folder, content] of [['R1 技术首版', firstFile], ['R2 客户复审', secondFile], ['R3 待确认轮', thirdFile]] as const) {
    const fullPath = ['投标文件', folder, ROOT, SCHEDULES].join('/');
    assert.deepEqual(await all.file(fullPath)?.async('nodebuffer'), Buffer.from(content), fullPath);
  }
});

test('013 无客户目录的技术交付物在投标文件中按轮归档，会议与澄清文件按原目录归档', async () => {
  const bid = await createBid('技术交付物归档');
  const bundle = await uploadTender(bid);
  const item = itemFor(bundle, clauseFor(bundle, 'UL9540A').id);
  assert.equal(item.customerFolder, undefined);
  assert.equal(item.customerFileName, undefined);
  const first = await deliveryTask(bid, item.id);
  const stages = (await board(bid)).stages;
  const kickoff = stages.find(stage => stage.key === 'stage-3');
  assert.ok(kickoff && kickoff.tasks.some(task => task.id === first.id));
  const meeting = kickoff.tasks.find(task => !task.recordId);
  const clarification = stages.find(stage => stage.key === 'stage-4')?.tasks.find(task => !task.recordId);
  assert.ok(meeting && clarification);
  const folderName = safeName(deliverableTitle(first));
  const expectedFolder = '投标文件/R1 首轮/' + folderName;
  const listed = await json<Folder[]>(bid + '/files/folders');
  assert.ok(listed.some(folder => folder.path.join('/') === expectedFolder && folder.tasks?.some(task => task.id === first.id)));

  const firstContent = '首轮技术响应';
  const secondContent = '复审技术响应';
  for (const source of await json<DeliverySource[]>(taskPath(bid, first.id) + '/sources')) {
    await write(taskPath(bid, first.id) + '/sources/' + encodeURIComponent(source.id) + '/compliance',
      { compliance: 'comply' }, 200, 'PATCH');
  }
  await upload(bid, first.id, firstContent, 'technical.txt');
  await approve(bid, first.id);
  await upload(bid, meeting.id, '启动会记录', 'meeting.txt');
  await approve(bid, meeting.id);
  await upload(bid, clarification.id, '书面答复', 'clarification.txt');
  await approve(bid, clarification.id);
  const paths = await files(bid);
  assert.equal(paths.find(row => row.delivery?.id === first.id)?.path.join('/'), expectedFolder);
  assert.deepEqual(paths.find(row => row.delivery?.id === meeting.id)?.path, ['会议纪要']);
  assert.deepEqual(paths.find(row => row.delivery?.id === clarification.id)?.path, ['澄清与偏差']);
  const r1 = await archive(bid, 1);
  assert.ok(r1);
  const submissionPath = folderName + '/technical.txt';
  assert.deepEqual(filePaths(r1), [submissionPath]);
  assert.equal(await r1.file(submissionPath)?.async('string'), firstContent);

  const next = await advance(bid, '客户复审', [first.id]);
  const second = await deliveryTask(bid, next.copiedTasks[0].id);
  await upload(bid, second.id, secondContent, 'technical.txt');
  await approve(bid, second.id);
  const r2 = await archive(bid, 2);
  assert.ok(r2);
  assert.deepEqual(filePaths(r2), [submissionPath]);
  assert.equal(await r2.file(submissionPath)?.async('string'), secondContent);

  await write(bid + '/rounds/rollback', { toRoundNo: 1, reason: '回退至首轮' });
  await archive(bid, 2, 400);
  const secondFolder = '投标文件/R2 客户复审/' + folderName;
  assert.equal((await files(bid)).find(row => row.delivery?.id === second.id)?.path.join('/'), secondFolder);
  const full = await archive(bid);
  assert.ok(full);
  assert.deepEqual(filePaths(full), [
    '会议纪要/meeting.txt', expectedFolder + '/technical.txt', secondFolder + '/technical.txt', '澄清与偏差/clarification.txt',
  ].sort());
  assert.equal(await full.file(secondFolder + '/technical.txt')?.async('string'), secondContent);
});

test('013 与 012 联动：客户目录重新归纳后人工需求保留，文件页自动生成澄清和偏差工作簿', async () => {
  const bid = await createBid('重分组及工作簿');
  const baseline = await uploadTender(bid);
  const original = clauseFor(baseline, 'UL9540A');
  const originalItem = itemFor(baseline, original.id);
  const manual = 'HSE 检查需补充防火保护措施';
  const prior = await write<Bundle>(bid + '/tender/requirements', { workItemKey: originalItem.tenderKey, fileName: RFP, page: 1, text: manual }, 201);
  const manualKey = prior.result.items.find(row => row.text === manual)?.clauseKey;
  assert.ok(manualKey);
  const grouped = await uploadTender(bid, { archive: true });
  assert.ok(!grouped.items.some(row => row.tenderKey === originalItem.tenderKey));
  const retained = grouped.result.items.filter(row => row.clauseKey === manualKey);
  assert.equal(retained.length, 1);
  assert.deepEqual([retained[0].manual, retained[0].text, retained[0].validity, retained[0].category],
    [true, manual, 'tbc', original.category]);
  const mapped = itemFor(grouped, retained[0].id);
  assert.notEqual(mapped.tenderKey, originalItem.tenderKey);
  assert.equal(mapped.customerFolder, ROOT + '/' + HSE);

  const warranty = clauseFor(grouped, 'UL9540A');
  const deposit = clauseFor(grouped, '500000');
  const update = (clause: typeof warranty) => write<Bundle>(bid + '/tender/clauses/' + encodeURIComponent(clause.clauseKey!),
    { isRequirement: true, strength: clause.strength, category: clause.category, validity: 'valid' }, 200, 'PATCH');
  await update(warranty);
  const ready = await update(deposit);
  const evidence = await deliveryTask(bid, itemFor(ready, warranty.id).id);
  const payment = await deliveryTask(bid, itemFor(ready, deposit.id).id);
  const evaluate = async (task: DeliveryTask, key: string, details: object) => {
    const source = (await json<DeliverySource[]>(taskPath(bid, task.id) + '/sources')).find(row => row.clauseKey === key);
    assert.ok(source);
    return write(taskPath(bid, task.id) + '/sources/' + encodeURIComponent(source.id) + '/compliance', details, 200, 'PATCH');
  };
  const deviation = '只能提供小规模燃烧测试报告';
  const clarification = '投标保证金是否支持保险保函？';
  await evaluate(evidence, warranty.clauseKey!, { compliance: 'not_comply', deviation });
  await evaluate(payment, deposit.clauseKey!, { compliance: 'clarify', clarification });

  const listing = await files(bid);
  for (const [name, text, quote] of [['偏差表.xlsx', deviation, 'UL9540A'], ['澄清清单.xlsx', clarification, '500000']] as const) {
    const report = listing.find(row => row.filename === name);
    assert.deepEqual(report?.path, ['澄清与偏差']);
    assert.ok(report.tenderFileId);
    const response = await request(bid + '/files/' + encodeURIComponent(report.tenderFileId));
    assert.match(response.headers.get('content-type') ?? '', /spreadsheetml/);
    const workbook = await JSZip.loadAsync(await response.arrayBuffer());
    assert.match(await workbook.file('xl/workbook.xml')!.async('string'), new RegExp(name.replace('.xlsx', '')));
    const xml = await Promise.all(workbook.file(/^xl\/(worksheets\/sheet\d+|sharedStrings)\.xml$/).map(file => file.async('string')));
    assert.ok(xml.join('').includes(text), name);
    assert.ok(xml.join('').includes(quote), name);
  }
});

type Folder = { path: string[]; roundNo?: number; tasks?: DeliveryTask[] };
test('013 文件接口列出未上传的自动目录，仅允许在「其他」下建目录并可上传下载', async () => {
  const bid = await createBid('文件夹和附件');
  const current = await uploadTender(bid, { archive: true });
  const item = current.items.find(row => row.customerFolder === ROOT + '/' + TECH);
  assert.ok(item);
  const folders = bid + '/files/folders';
  const currentFolders = await json<Folder[]>(folders);
  const pending = currentFolders.find(folder => folder.path.join('/') === ['投标文件', 'R1 首轮', ROOT, TECH].join('/'));
  assert.ok(pending?.tasks?.some(task => task.recordId === item.id && task.state === '待上传'));

  const automatic = ['投标文件', 'R1 首轮', '不允许手工创建'];
  await write(folders, { path: automatic }, 400);
  const path = ['其他', '往来', '备忘'];
  await write(folders, { path }, 201);
  assert.ok((await json<Folder[]>(folders)).some(folder => folder.path.join('/') === path.join('/')));

  const blob = '往来文件内容';
  const data = new FormData();
  data.set('path', JSON.stringify(path));
  data.set('file', new Blob([blob]), 'notes.txt');
  await request(bid + '/files', 201, { method: 'POST', body: data });
  const uploaded = (await files(bid)).find(row => row.filename === 'notes.txt');
  assert.deepEqual(uploaded?.path, path);
  assert.ok(uploaded.tenderFileId);
  assert.equal(await (await request(bid + '/files/' + encodeURIComponent(uploaded.tenderFileId))).text(), blob);

  const task = await deliveryTask(bid, item.id);
  await write(taskPath(bid, task.id), { customerFolder: ROOT + '/澄清调整目录', customerFileName: 'technical-response.xlsx' }, 200, 'PATCH');
  const changed = await deliveryTask(bid, item.id);
  assert.deepEqual([changed.customerFolder, changed.customerFileName], [ROOT + '/澄清调整目录', 'technical-response.xlsx']);
});

test('013 没有 ZIP 时从正文识别客户约定文件名并记录原文出处', async () => {
  const bid = await createBid('正文约定目录');
  const text = rfp + '\n6.1 投标文件命名为 "Official-HSE-Response.xlsx"，请用原文件名提交。';
  const current = await uploadTender(bid, { text });
  const { submission } = current.result;
  assert.ok(submission);
  assert.ok(submission.templates.some(template => template.fileName === 'Official-HSE-Response.xlsx'));
  assert.match(submission.evidence ?? '', /招标文件正文\.txt 第 1 页 §6\.1.*Official-HSE-Response\.xlsx/);
  assert.ok(current.items.some(row => row.customerFileName === 'Official-HSE-Response.xlsx'));
});

test('015 客户目录重分组后没有同类别交付物的人工需求归入同一待 BSPD 归类项', async () => {
  const bid = await createBid('人工需求无同类别');
  const baseline = await uploadTender(bid);
  const deposit = clauseFor(baseline, '500000');
  const item = itemFor(baseline, deposit.id);
  const added = await write<Bundle>(bid + '/tender/requirements',
    { workItemKey: item.tenderKey, fileName: RFP, page: 1, text: '核实是否需要追加保证金' }, 201);
  const key = added.result.items.find(row => row.manual)?.clauseKey;
  assert.ok(key);
  const regrouped = await uploadTender(bid, { archive: true, text: rfp.split('第五章 商务条款')[0] });
  const retained = regrouped.result.items.find(row => row.clauseKey === key);
  assert.ok(retained?.manual);
  const unmapped = itemFor(regrouped, retained.id);
  assert.equal(unmapped.title, '未对应客户交付物（待 BSPD 归类）');
  assert.equal(regrouped.items.filter(({ title }) => title === unmapped.title).length, 1);
});
