import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import express, { type ErrorRequestHandler } from 'express';
import JSZip from 'jszip';
import { AppError, type User } from '../packages/contracts/index.ts';
import type { DeliveryBoard, DeliveryTask } from '../packages/contracts/bid-delivery.ts';
import type { BidDoc, BidItem, BidMeeting, BidRound, BidTask, Clarification, P9Bid, QuoteVersion } from '../packages/contracts/p9.ts';

const temp = mkdtempSync(join(tmpdir(), 'data-test-p9-rounds-'));
process.env.DATABASE_PATH = join(temp, 'test.sqlite');
process.env.SALES_BUDDY_TEST_MODE = '1';
const { db, record, saveRecord } = await import('../apps/server/src/db.ts');
const { p9Routes } = await import('../apps/server/src/p9/routes.ts');
const { children, saveBid } = await import('../apps/server/src/p9/store.ts');

const user: User = { id: 'admin-rounds', name: '轮次测试管理员', role: 'admin', teamId: 'rounds' };
const customerId = 'customer-rounds';
const app = express();
app.use(express.json());
app.use((_req, res, next) => { res.locals.user = user; next(); });
app.use('/api', p9Routes);
const handleError: ErrorRequestHandler = (err, _req, res, _next) => {
  res.status(err instanceof AppError ? err.http : err.name === 'ZodError' ? 400 : 500)
    .json({ message: err.message });
};
app.use(handleError);

let server: ReturnType<typeof app.listen>;
let origin: string;
before(async () => {
  saveRecord({ id: customerId, type: 'customer', customerId, name: '轮次测试客户', ownerId: user.id });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  origin = 'http://127.0.0.1:' + address.port + '/api';
});
after(async () => {
  if (server?.listening) {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
  db.close();
  rmSync(temp, { recursive: true, force: true });
});

async function expectStatus(response: Response, status: number) {
  assert.equal(response.status, status, response.status === status ? undefined :
    response.url + ': ' + await response.text());
}
async function json<T = unknown>(path: string, status = 200, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(origin + path, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  await expectStatus(response, status);
  return response.json() as Promise<T>;
}
async function createBid(projectName: string) {
  const bid = await json<P9Bid>('/bids', 201, 'POST', { customerId, projectName, tenderSide: 'AC', deadlineAt: '2027-03-30T14:00:00+08:00' });
  return '/bids/' + bid.id;
}
const detail = (bid: string) => json<{ bid: P9Bid; rounds: BidRound[] }>(bid);
const todos = (bid: string) => json<BidTask[]>(bid + '/todos');
const quotes = (bid: string) => json<QuoteVersion[]>(bid + '/quote-versions');
const addTodo = (bid: string, title: string, roundNo?: number) => json<BidTask>(bid + '/todos', 201, 'POST', { title, roundNo });
const addItem = (bid: string, title: string, roundNo?: number) => json<BidItem>(bid + '/plan/items', 201, 'POST', { title, roundNo, assigneeId: user.id, deliverable: title + '材料' });
const complete = (bid: string, id: string, status = 200) => json<{ task: BidTask }>(bid + '/todos/' + id + '/complete', status, 'POST', { outcome: 'completed', note: '交付完成' });
const delivery = async (bid: string) => (await json<DeliveryBoard>(bid + '/delivery')).stages.flatMap(stage => stage.tasks);
const rounds = (bid: string) => bid + '/rounds';
const advance = (bid: string, name: string, extras: object = {}) => json<{
  round: BidRound; rounds: BidRound[]; quoteVersion: QuoteVersion; copiedTasks: BidTask[]; missingTaskIds: string[];
}>(rounds(bid), 201, 'POST', { name, ...extras });
const patch = (bid: string, no: number, body: unknown, status = 200) =>
  json<{ round: BidRound; rounds: BidRound[] }>(rounds(bid) + '/' + no, status, 'PATCH', body);
const rollback = (bid: string, toRoundNo: number, reason: string, status = 200) => json<{
  rounds: BidRound[]; cancelledTaskIds: string[]; cancelledItemIds: string[];
}>(rounds(bid) + '/rollback', status, 'POST', { toRoundNo, reason });
const deliveryPath = (bid: string, task: string) => bid + '/delivery/' + encodeURIComponent(task);

test('手动推进和回退持久化，保留轮次并拒绝过期节点与未满足的门禁', async () => {
  const bid = await createBid('节点操作联调');
  const current = (await detail(bid)).bid;
  saveBid({ ...current, currentNode: 1, strategy: { ...current.strategy, text: '' } });
  const initialRounds = (await detail(bid)).rounds;
  const endpoint = bid + '/node';
  const advance = { action: 'advance', fromNode: 1, reason: '策略已确认' };
  assert.match((await json<{ message: string }>(endpoint, 409, 'POST', advance)).message, /策略/);
  saveBid({ ...current, currentNode: 1, strategy: { ...current.strategy, text: '已确定响应范围' } });
  assert.deepEqual(await json(endpoint, 200, 'POST', advance), { currentNode: 2 });
  assert.equal((await detail(bid)).bid.currentNode, 2);
  assert.match((await json<{ message: string }>(endpoint, 409, 'POST', advance)).message, /当前节点已变化/);
  assert.deepEqual(await json(endpoint, 200, 'POST', { action: 'rollback', fromNode: 2, toNode: 1, reason: '重新评估策略' }), { currentNode: 1 });
  const after = await detail(bid);
  assert.equal(after.bid.currentNode, 1);
  assert.deepEqual(after.rounds, initialRounds);
  const history = db.prepare("SELECT data FROM documents WHERE collection='p9_node_history' AND object_id=? ORDER BY rowid").all(current.id);
  assert.deepEqual(history.map(row => JSON.parse(String(row.data)).reason), ['策略已确认', '重新评估策略']);
});

async function upload(bid: string, id: string, name: string, content: string, revision = 0, status = 200) {
  const response = await fetch(origin + deliveryPath(bid, id) + '/file', {
    method: 'POST', body: content,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Delivery-Filename': name, 'X-Delivery-Revision': String(revision) },
  });
  await expectStatus(response, status);
  return response.json();
}
async function archive(bid: string, status: number, id?: string) {
  const response = await fetch(origin + bid + '/delivery/archive', {
    method: 'POST', headers: id ? { 'X-Delivery-Task': encodeURIComponent(id) } : undefined,
  });
  await expectStatus(response, status);
  return response;
}
function taskFor(tasks: DeliveryTask[], recordId: string) {
  const task = tasks.find(row => row.recordId === recordId);
  assert.ok(task, '看板缺少记录 ' + recordId);
  return task;
}

test('011.1 新建投标与列表显示唯一的首轮', async () => {
  const bid = await createBid('首轮');
  const result = await detail(bid);
  assert.equal(result.rounds.length, 1);
  const [first] = result.rounds;
  assert.deepEqual([first.roundNo, first.label, first.name, first.status, first.locked, first.final, first.dueAt],
    [1, 'R1', '首轮', 'current', false, false, null]);
  assert.ok(Number.isFinite(Date.parse(first.startedAt)));
  const list = await json<{ records: Array<P9Bid & { currentRound: { roundNo: number; name: string } }> }>('/bids');
  assert.deepEqual(list.records.find(row => row.id === result.bid.id)?.currentRound, { roundNo: 1, name: '首轮' });
});

test('011.2 连续进入四轮，名称、报价和当前轮一致，节点保持不变', async () => {
  const bid = await createBid('连续多轮');
  const { bid: original } = await detail(bid);
  const [initialQuote] = await quotes(bid);
  const names = ['第二轮报价', '补充技术方案', '客户复审', '最终答复'];
  for (const [index, name] of names.entries()) {
    const result = await advance(bid, name, { dueAt: '2027-03-20', reason: '客户要求', final: index === 3 });
    assert.deepEqual([result.round.roundNo, result.round.label, result.round.name, result.round.status, result.round.dueAt, result.round.summary, result.round.final],
      [index + 2, 'R' + (index + 2), name, 'current', '2027-03-20', '客户要求', index === 3]);
    assert.equal(result.quoteVersion.roundNo, result.round.roundNo);
    assert.deepEqual(result.quoteVersion.fields, initialQuote.fields);
    assert.deepEqual(result.rounds.filter(row => row.status === 'current').map(row => row.roundNo), [index + 2]);
    assert.equal((await detail(bid)).bid.currentNode, original.currentNode);
  }
  const result = await detail(bid);
  assert.deepEqual(result.rounds.map(row => [row.roundNo, row.name, row.status]),
    [1, 2, 3, 4, 5].map((no, index) => [no, ['首轮', ...names][index], no === 5 ? 'current' : 'done']));
  const updated = await patch(bid, 5, { name: '终版复核', final: false, dueAt: '' });
  assert.deepEqual([updated.round.name, updated.round.label, updated.round.final, updated.round.dueAt], ['终版复核', 'R5', false, null]);
  await patch(bid, 5, { locked: true }, 400);
  const bafo = await json<{ rounds: BidRound[]; versions: { round: string; quote: QuoteVersion | null }[]; finalDefinition: string }>(bid + '/bafo');
  assert.deepEqual(bafo.rounds, updated.rounds);
  assert.deepEqual(bafo.versions.map(({ round, quote }) => [round, quote?.roundNo]), [
    ['R1', 1], ['R2', 2], ['R3', 3], ['R4', 4], ['R5', 5],
  ]);
  assert.match(bafo.finalDefinition, /报价单 v5（R5 · 终版复核，严格权限）/);
});

test('011.3 锁定上一轮后拦截办理、重开、改期、上传、审核和归档，仍可查看和评论', async () => {
  const bid = await createBid('轮次锁定');
  const open = await addTodo(bid, '锁定待办');
  const done = await addTodo(bid, '锁定已完成待办');
  await complete(bid, done.id);
  const item = await addItem(bid, '锁定计划');
  const uploadedItem = await addItem(bid, '待审核计划');
  const approvedItem = await addItem(bid, '已审核计划');
  const board = await delivery(bid);
  const empty = taskFor(board, item.id);
  const pending = taskFor(board, uploadedItem.id);
  const approved = taskFor(board, approvedItem.id);
  await upload(bid, pending.id, 'pending.txt', '待审核原文件');
  await upload(bid, approved.id, 'approved.txt', '已审核原文件');
  await json(deliveryPath(bid, approved.id) + '/review', 200, 'POST', { action: 'approve', revision: 1 });

  const entered = await advance(bid, '第二轮', { lockPrevious: true });
  assert.equal(entered.rounds[0].locked, true);
  const message = /R1 已锁定/;
  assert.match((await json<{ message: string }>(bid + '/todos/' + open.id + '/complete', 409, 'POST', { outcome: 'completed', note: '完成' })).message, message);
  assert.match((await json<{ message: string }>(bid + '/todos/' + done.id + '/reopen', 409, 'POST')).message, message);
  assert.match((await json<{ message: string }>(bid + '/plan/items/' + item.id + '/reschedule', 409, 'POST', { start: '2027-03-05', end: '2027-03-06' })).message, message);
  assert.match((await json<{ message: string }>(bid + '/plan/items/' + approvedItem.id + '/reopen', 409, 'POST')).message, message);
  assert.match((await upload(bid, empty.id, 'blocked.txt', '锁定', 0, 409)).message, message);
  for (const action of ['approve', 'reject']) {
    const result = await json<{ message: string }>(deliveryPath(bid, pending.id) + '/review', 409, 'POST', { action, revision: 1, reason: '审核备注' });
    assert.match(result.message, message);
  }
  assert.match((await (await archive(bid, 409, approved.id)).json()).message, message);
  const commented = await json<BidTask>(bid + '/todos/' + open.id + '/comments', 200, 'POST', { text: '锁定状态仍能评论' });
  assert.equal(commented.comments.at(-1)?.text, '锁定状态仍能评论');
  const deliveryComments = await json<{ text: string }[]>(deliveryPath(bid, pending.id) + '/comments', 200, 'POST', { text: '交付物仍可评论' });
  assert.equal(deliveryComments[0].text, '交付物仍可评论');
  assert.equal(await (await fetch(origin + deliveryPath(bid, pending.id) + '/file')).text(), '待审核原文件');
  assert.equal((await patch(bid, 1, { locked: false })).round.locked, false);
  assert.equal((await complete(bid, open.id)).task.status, 'done');
});

test('011.4 复制两项交付物为独立待上传任务，沿用客户目录且保留原附件和评论', async () => {
  const bid = await createBid('交付物复制');
  const initial = await delivery(bid);
  const standard = initial.find(task => task.recordId === undefined);
  assert.ok(standard);
  const item = await addItem(bid, '技术响应表');
  saveRecord({ ...record(item.id), customerFolder: '客户提供的模板', customerFileName: '技术响应.xlsx' });
  const original = taskFor(await delivery(bid), item.id);
  await upload(bid, original.id, 'response.txt', '原轮交付物');
  await upload(bid, standard.id, 'standard.txt', '原轮标准交付物');
  await json(deliveryPath(bid, original.id) + '/comments', 200, 'POST', { text: '原轮独有评论' });

  const result = await advance(bid, '再次递交', { dueAt: '2027-03-15', carryDeliveryTaskIds: [original.id, standard.id, '未知交付物', original.id] });
  assert.deepEqual(result.missingTaskIds, ['未知交付物']);
  assert.deepEqual(result.copiedTasks.map(task => task.carriedFrom).sort(), [original.id, standard.id].sort());
  const copiedItem = result.copiedTasks.find(task => task.carriedFrom === original.id);
  assert.ok(copiedItem);
  assert.deepEqual([copiedItem.title, copiedItem.assigneeId, copiedItem.bidItemId], [original.output, user.id, item.id]);
  const board = await delivery(bid);
  for (const copied of result.copiedTasks) {
    assert.deepEqual([copied.roundNo, copied.status, copied.source, copied.dueAt, copied.comments], [2, 'todo', 'round-carry', '2027-03-15', []]);
    const row = taskFor(board, copied.id);
    assert.deepEqual([row.roundNo, row.state, row.filename, row.due], [2, '待上传', '', '2027-03-15']);
    assert.deepEqual(await json(deliveryPath(bid, row.id) + '/comments'), []);
  }
  const carried = taskFor(board, copiedItem.id);
  assert.deepEqual([carried.customerFolder, carried.customerFileName], ['客户提供的模板', '技术响应.xlsx']);
  assert.equal(board.find(task => task.id === original.id)?.filename, 'response.txt');
  assert.equal(board.find(task => task.id === standard.id)?.filename, 'standard.txt');
  assert.equal(await (await fetch(origin + deliveryPath(bid, original.id) + '/file')).text(), '原轮交付物');
  assert.equal(await (await fetch(origin + deliveryPath(bid, standard.id) + '/file')).text(), '原轮标准交付物');
});

test('011.5 五类新记录默认挂当前轮，显式有效轮次覆盖并拒绝不存在或已撤销的轮次', async () => {
  const bid = await createBid('记录挂轮次');
  await advance(bid, '第二轮');
  const task = await addTodo(bid, '本轮待办');
  const item = await addItem(bid, '本轮计划');
  const clar = await json<Clarification>(bid + '/clarifications', 201, 'POST', { question: '本轮问题？' });
  const meeting = await json<BidMeeting>(bid + '/meetings', 201, 'POST', { title: '本轮会议', startsAt: '2027-03-05T11:00:00+08:00' });
  const doc = await json<BidDoc>(bid + '/documents', 201, 'POST', { filename: '本轮招标文件.pdf' });
  for (const row of [task, item, clar, meeting, doc]) assert.equal(row.roundNo, 2);
  assert.equal((await todos(bid)).find(row => row.id === task.id)?.roundNo, 2);
  assert.equal(taskFor(await delivery(bid), item.id).roundNo, 2);
  const routes = [
    ['/clarifications', clar.id, { question: '上一轮问题？' }],
    ['/meetings', meeting.id, { title: '上一轮会议', startsAt: '2027-03-01' }],
    ['/files', doc.id, { filename: '上一轮标书.pdf' }],
    ['/todos', task.id, { title: '上一轮待办' }],
    ['/plan/items', item.id, { title: '上一轮计划' }],
  ] as const;
  for (const [read, id, body] of routes) {
    if (read !== '/plan/items') {
      const rows = await json<{ id: string; roundNo?: number }[]>(bid + read);
      assert.equal(rows.find(row => row.id === id)?.roundNo, 2);
    }
    const write = bid + (read === '/files' ? '/documents' : read);
    assert.equal((await json<{ roundNo?: number }>(write, 201, 'POST', { ...body, roundNo: 1 })).roundNo, 1);
    await json(write, 400, 'POST', { ...body, roundNo: 90 });
  }
  await rollback(bid, 1, '恢复原轮');
  for (const [read, , body] of routes) {
    await json(bid + (read === '/files' ? '/documents' : read), 400, 'POST', { ...body, roundNo: 2 });
  }
});

test('011.6–8 从 R4 回退 R2 保留历史文件、报价、澄清和会议，再进入 R5 并拒绝非法回退', async () => {
  const bid = await createBid('任意轮次回退');
  await advance(bid, '指定回退目标');
  const keep = await addTodo(bid, '目标轮待办');
  await advance(bid, '第三轮留档', { lockPrevious: true });
  const cancelR3 = await addTodo(bid, '第三轮未完成待办');
  const done = await addTodo(bid, '第三轮已完成待办');
  await complete(bid, done.id);
  const item = await addItem(bid, '第三轮未完成计划');
  const fileTask = taskFor(await delivery(bid), cancelR3.id);
  await upload(bid, fileTask.id, 'r3-pending.txt', '第三轮原件');
  const [doc, clar, meeting] = await Promise.all([
    json<BidDoc>(bid + '/documents', 201, 'POST', { filename: '第三轮标书.pdf' }),
    json<Clarification>(bid + '/clarifications', 201, 'POST', { question: '第三轮澄清' }),
    json<BidMeeting>(bid + '/meetings', 201, 'POST', { title: '第三轮会议', startsAt: '2027-03-01' }),
  ]);

  await advance(bid, '第四轮', { lockPrevious: true });
  const cancelR4 = await addTodo(bid, '第四轮未完成待办');
  const before = await detail(bid);
  saveBid({ ...before.bid, currentNode: 7 });
  const beforeQuotes = await quotes(bid);
  const beforeTodos = await todos(bid);
  const beforeDoc = (await json<BidDoc[]>(bid + '/documents')).find(row => row.id === doc.id);
  assert.ok(beforeDoc);
  const reason = '客户调整要求';
  const changed = await rollback(bid, 2, reason);
  assert.deepEqual(changed.rounds.map(round => round.status), ['done', 'current', 'cancelled', 'cancelled']);
  assert.equal(changed.rounds[1].locked, false);
  assert.deepEqual(changed.rounds.slice(2).map(round => round.cancelledReason), [reason, reason]);
  assert.deepEqual(changed.cancelledTaskIds.sort(), [cancelR3.id, cancelR4.id].sort());
  assert.deepEqual(changed.cancelledItemIds, [item.id]);
  const currentTodos = await todos(bid);
  for (const id of changed.cancelledTaskIds) {
    const task = currentTodos.find(value => value.id === id);
    assert.equal(task?.status, 'cancelled');
    assert.equal(task.result?.outcome, 'cancelled');
    assert.equal(task.result.note, '轮次回退到 R2：' + reason);
    assert.equal(task.result.by, user.id);
    assert.equal(task.comments.at(-1)?.author, '系统');
    assert.ok(task.comments.at(-1)?.text.includes(reason));
  }
  assert.deepEqual(currentTodos.find(row => row.id === done.id), beforeTodos.find(row => row.id === done.id));
  assert.deepEqual(currentTodos.find(row => row.id === keep.id), beforeTodos.find(row => row.id === keep.id));
  assert.deepEqual(await quotes(bid), beforeQuotes);
  assert.equal((await detail(bid)).bid.currentNode, 7);
  assert.ok(!(await delivery(bid)).some(row => row.recordId === cancelR3.id || row.recordId === item.id));

  const files = await json<Array<BidDoc & { path: string[]; delivery?: { id: string; revision: number } }>>(bid + '/files');
  const retainedDoc = files.find(row => row.id === doc.id);
  assert.ok(retainedDoc);
  const { path: storedPath, ...storedDoc } = retainedDoc;
  assert.deepEqual(storedDoc, beforeDoc);
  assert.deepEqual(storedPath, ['招标文件', 'R3 第三轮留档']);
  const retained = files.find(row => row.delivery?.id === fileTask.id);
  assert.equal(retained?.filename, 'r3-pending.txt');
  assert.equal(retained.roundNo, 3);
  const response = await fetch(origin + deliveryPath(bid, fileTask.id) + '/file?revision=1');
  await expectStatus(response, 200);
  assert.equal(await response.text(), '第三轮原件');
  const zip = await JSZip.loadAsync(await (await archive(bid, 200)).arrayBuffer());
  const entry = Object.values(zip.files).find(row => !row.dir && row.name.endsWith('/r3-pending.txt'));
  assert.ok(entry);
  assert.equal(await entry.async('string'), '第三轮原件');
  assert.ok((await json<Clarification[]>(bid + '/clarifications')).some(row => row.id === clar.id && row.roundNo === 3));
  assert.ok((await json<BidMeeting[]>(bid + '/meetings')).some(row => row.id === meeting.id && row.roundNo === 3));
  assert.equal(children<BidDoc>(before.bid.id, 'bid_doc').length, 1);
  await patch(bid, 3, { name: '不可修改' }, 409);
  for (const invalid of [2, 3, 99]) await rollback(bid, invalid, reason, 400);
  await rollback(bid, 1, '', 400);
  await rollback(bid, 1, '   ', 400);
  assert.deepEqual((await detail(bid)).rounds, changed.rounds);

  const fifth = await advance(bid, '回退后新轮');
  assert.equal(fifth.round.roundNo, 5);
  assert.equal((await detail(bid)).bid.currentNode, 7);
  assert.deepEqual(fifth.rounds.map(row => row.status), ['done', 'done', 'cancelled', 'cancelled', 'current']);
  const compare = await json<{ rounds: BidRound[]; versions: { round: string; quote: QuoteVersion | null }[] }>(bid + '/bafo');
  assert.deepEqual(compare.rounds.map(row => row.status), fifth.rounds.map(row => row.status));
  assert.deepEqual(compare.versions.map(row => row.quote?.roundNo), [1, 2, 3, 4, 5]);
});

test('011.9 旧轮次在详情中推算状态和默认字段，数据库原文不变', async () => {
  const bid = await createBid('旧记录读取');
  const created = await detail(bid);
  const [first] = created.rounds;
  const old = {
    bidId: created.bid.id, customerId, entityId: created.bid.id, entityType: 'bid', type: 'bid_round',
    createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z',
  };
  const legacy = [
    { ...old, id: first.id, roundNo: 1, label: 'R1', name: '', status: 'pending' },
    { ...old, id: 'legacy-round-ten', roundNo: 10, label: 'R10', status: 'pending' },
    { ...old, id: 'legacy-round-eleven', roundNo: 11, label: 'R11' },
  ];
  const raw = (id: string) => db.prepare('SELECT data, updated_at FROM records WHERE id = ?').get(id);
  const insert = db.prepare('INSERT OR REPLACE INTO records VALUES (?,?,?,?,?,?,?,?)');
  for (const round of legacy) {
    insert.run(round.id, round.type, customerId, round.entityType, round.entityId, round.label, JSON.stringify(round), round.updatedAt);
  }
  const stored = legacy.map(round => raw(round.id));
  const { rounds: resolved } = await detail(bid);
  assert.deepEqual(resolved.map(row => [row.name, row.status]), [['首轮', 'done'], ['第十轮', 'done'], ['第11轮', 'current']]);
  for (const row of resolved) {
    assert.deepEqual([row.startedAt, row.dueAt, row.final, row.locked], [old.createdAt, null, false, false]);
  }
  assert.deepEqual(legacy.map(round => raw(round.id)), stored);
  assert.equal(Object.hasOwn(record('legacy-round-eleven'), 'name'), false);
  const previous = await addTodo(bid, '旧待办', 1);
  const { roundNo: _roundNo, ...legacyTodo } = record(previous.id);
  saveRecord(legacyTodo);
  await patch(bid, 1, { locked: true });
  assert.equal(Object.hasOwn((await todos(bid)).find(row => row.id === previous.id)!, 'roundNo'), false);
  const blocked = await json<{ message: string }>(bid + '/todos/' + previous.id + '/complete', 409, 'POST', { outcome: 'completed', note: '旧待办' });
  assert.match(blocked.message, /R1 已锁定/);
});

test('011.10 旧 BAFO 入口沿用新轮次逻辑、保留旧请求语义，且不推进节点', async () => {
  const bid = await createBid('旧 BAFO 入口');
  const { bid: created } = await detail(bid);
  saveBid({ ...created, currentNode: 7 });
  const result = await json<{ round: BidRound; quoteVersion: QuoteVersion }>(bid + '/bafo/rounds', 201, 'POST',
    { summary: '客户新口径', fields: { warrantyYears: '6 年' } });
  assert.deepEqual([result.round.roundNo, result.round.name, result.round.summary, result.quoteVersion.fields.warrantyYears],
    [2, '第二轮', '客户新口径', '6 年']);
  const updated = await detail(bid);
  assert.deepEqual(updated.rounds.map(round => [round.status, round.locked]), [['done', false], ['current', false]]);
  assert.equal(updated.bid.currentNode, 7);
});
