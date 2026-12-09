import { settingsForBid, persistSchedule } from './milestone-plan.ts';
import { archiveEntries, archiveFolders, archiveName } from '../../../../packages/contracts/delivery-archive.ts';
import { deliverableFileName } from '../../../../packages/contracts/delivery-folders.ts';
import { roundNoSchema } from '../../../../packages/contracts/p9.ts';
import { extractFile } from '../tender/extract.ts';
import { deliverySources, sourceOptions, linkSource, deliveryOriginal, pendingDeliveryRequirements, setDeliveryCompliance } from './delivery-source.ts';
import express from 'express';
import JSZip from 'jszip';
import { z } from 'zod';
import { complianceNeedsNote } from '../../../../packages/contracts/tender.ts';
import { db, get, put } from '../db.ts';
import { AppError, type User } from '../../../../packages/contracts/index.ts';
import { type BidItem, type BidTask } from '../../../../packages/contracts/p9.ts';
import { delivered, type DeliveryTask, type DeliveryBoard, type DeliveryStage } from '../../../../packages/contracts/bid-delivery.ts';
import { assertRoundWritable, children, loadBid, roundsForBid, saveChild } from './store.ts';
import { tenderPackages, packageDates, type TenderSide, validPlanDate } from '../../../../packages/contracts/tender-milestones.ts';
import { completeTodo, todayStr } from './service.ts';


type Evidence = Pick<DeliveryTask, 'filename' | 'fileSize' | 'revision' | 'reason' | 'state'> & {task: string};

export function board(user: User, id: string): DeliveryBoard {
  return buildBoard(user, id).data;
}

function buildBoard(user: User, id: string, includeAllEvidence = false) {
  const bid = loadBid(user, id);
  const settings = settingsForBid(bid);
  const plan = settings.selectedSide && !includeAllEvidence ? tenderPackages(bid.deadlineAt, settings) :
    (['DC','AC'] as const).flatMap(selectedSide=>tenderPackages(bid.deadlineAt,{...settings,selectedSide}));
  const stages: DeliveryStage[] = plan.map(s => ({...s, tasks: []}));
  const records = db.prepare('SELECT task,filename,length(content) AS fileSize,revision,reason,state FROM p9_delivery_file WHERE bid=?').all(id) as unknown as Evidence[];
  const evidence = new Map(records.map(f => [f.task, f]));
  const items = children<BidItem>(id, 'bid_item');
  const tasks = children<BidTask>(id, 'bid_task');
  const itemById = new Map(items.map(i => [i.id, i]));
  const linked = new Set(tasks.filter(t => t.source !== 'round-carry').map(t => t.bidItemId));
  const cancelledRounds = new Set(includeAllEvidence ? roundsForBid(id).filter(r => r.status === 'cancelled').map(r => r.roundNo) : []);
  const preserved = new Set<string>();

  function recordSide(title: string, item?: BidItem, task?: BidTask): TenderSide {
    const side = task?.tenderSide ?? item?.tenderSide;
    if (side === 'AC' || side === 'DC') return side;
    const match = (title + ' ' + (item?.title || '')).match(/(?:^|[^a-z])(DC|AC)\s*侧/i);
    return match ? match[1].toUpperCase() as TenderSide : settings.selectedSide ?? settings.side;
  }
  function add(node: number, key: string, title: string, task?: BidTask, item?: BidItem, standardKey?: string, side = recordSide(title,item,task), cancelled = false) {
    const roundNo = task ? task.roundNo : item?.roundNo;
    const preserve = includeAllEvidence && evidence.has(key) && (cancelled || cancelledRounds.has(roundNo ?? 1));
    if (cancelled && !preserve) return;
    if (settings.selectedSide && side !== settings.selectedSide && !(includeAllEvidence && evidence.has(key))) return;
    if (preserve) preserved.add(key);
    const standard = !task && !item;
    const specs = plan.filter(s => s.side === side);
    const text = [title, item?.category].join(' ');
    const preferred = standardKey || specs.find(s => s.name === title || s.planTitle === title)?.key ||
      (/ATB/i.test(text) ? 'atb' : node === 5 && /商务|报价|价格/.test(text) ? 'commercial' : undefined);
    const spec = specs.find(s => s.key === preferred) ?? specs.find(s => s.node === Math.max(1,node)) ?? specs[8];
    const stage = stages.find(s => s.side === side && s.key === spec.key)!;
    const ownerId = standard ? bid.ownerId : task?.assigneeId ?? item?.assigneeId;
    const carried = task?.source === 'round-carry';
    const scheduled = !carried && (!!standardKey || title === stage.name || title === spec.planTitle);
    const due = String(scheduled ? stage.end : task?.dueAt || item?.end || stage.end).slice(0, 10);
    const done = ['completed', 'done', '已完成'].includes(String(task?.status ?? item?.status));
    stage.tasks.push({
      side, id: key, recordId: task?.id ?? item?.id, bidItemId: task?.bidItemId ?? item?.id, roundNo, title, node, due, owner: String(task?.assigneeName || item?.assigneeName || (ownerId === user.id ? user.name : ownerId === bid.ownerId ? bid.ownerName || bid.ownerId : ownerId) || '待指派'),
      mine: ownerId === user.id, assigned: !!ownerId, output: String(item?.deliverable || (carried ? title : scheduled ? spec.output : title + '交付材料')),
      tenderDerived: item?.tenderKey ? true : undefined,
      customerFolder: typeof item?.customerFolder === 'string' ? item.customerFolder : undefined,
      customerFileName: typeof item?.customerFileName === 'string' ? item.customerFileName : undefined,
      requirement: String(item?.sourceClause || task?.result?.note || (standardKey ? spec.requirement : '提交与本任务对应的结果文件及支持凭证。')),
      category: String(item?.category || stage.name), delayed: task?.status === 'delayed', state: done ? '已完成' : '待上传',
      filename: '', reason: '', revision: 0, ...evidence.get(key),
    });
  }
  const assigned = new Set<string>();
  const recordsByTask = [
    ...tasks.map(task => ({ task, item: task.bidItemId ? itemById.get(task.bidItemId) : undefined, record: task })),
    ...items.filter(i => (!linked.has(i.id) && !(i.tenderKey && !i.requirementCount && i.status === 'pending' && !i.submissionSlot)) ||
      (includeAllEvidence && evidence.has(i.id)))
      .map(item => ({ task: undefined, item, record: item })),
  ].map(entry => ({ ...entry, cancelled: entry.record.status === 'cancelled' || (!entry.task && entry.item?.cancelled === true) }));
  for (const s of plan.filter(s => s.side === settings.selectedSide || (includeAllEvidence && evidence.has(s.taskKey)))) {
    const source = recordsByTask.find(({record, task, cancelled}) => !cancelled && !assigned.has(record.id)
      && (!includeAllEvidence || recordSide(record.title, itemById.get(task?.bidItemId || record.id), task) === s.side)
      && (record.roundNo ?? 1) === 1 && task?.source !== 'round-carry'
      && (record.title === s.planTitle || (s.side === settings.side && record.title === s.name)));
    if (!source) {
      add(s.node,s.taskKey,s.output,undefined,undefined,s.key,s.side);
      continue;
    }
    // Keep previously uploaded evidence addressable when a draft is dispatched.
    const key = evidence.has(source.record.id) ? source.record.id : s.taskKey;
    if (key !== s.taskKey && evidence.has(s.taskKey)) add(s.node,s.taskKey,s.output,undefined,undefined,s.key,s.side);
    add(s.node,key,s.output,source.task,source.item,s.key,s.side);
    assigned.add(source.record.id);
  }
  if ((settings.selectedSide === settings.side || includeAllEvidence) && evidence.has('stage-1')) {
    add(1, 'stage-1', '投标策略确认稿', undefined, undefined, 'release', settings.side);
  }
  for (const {record,task,item,cancelled} of recordsByTask) {
    if (!assigned.has(record.id)) add(record.node,record.id,record.title,task,item,undefined,undefined,cancelled);
  }
  const data: DeliveryBoard = { settings, today: todayStr(), deadline: bid.deadlineAt,
    submitted: !!bid.submission || ['submitted','awarded'].includes(bid.status),
    stages: stages.filter(s => s.side === settings.selectedSide || s.tasks.length) };
  return { data, preserved, cancelledRounds };
}

export function deliveryFileRows(user: User, bid: string) {
  const { data, preserved } = buildBoard(user, bid, true);
  const roundNames = new Map(roundsForBid(bid).map(round => [round.roundNo, round.name]));
  return data.stages.flatMap(stage => stage.tasks.filter(task => task.filename)
    .map(task => {
      const path = archiveFolders(stage.key, task, no => roundNames.get(no));
      return {
        id: 'delivery:' + task.id,
        filename: task.state === '已归档' || preserved.has(task.id) ? deliverableFileName(task) : task.filename,
        originalFilename: task.filename,
        category: path[0],
        version: 'r' + task.revision,
        size: task.fileSize === undefined ? '' : task.fileSize + ' B',
        status: preserved.has(task.id) ? '历史' : task.state === '已归档' ? '已归档' : '进行中',
        uploader: task.owner,
        roundNo: task.roundNo ?? 1,
        path,
        tenderFileId: 'delivery:' + task.id,
        delivery: { id: task.id, revision: task.revision },
      };
    }));
}

export function readDeliveryFile(user: User, bid: string, task: string, revision?: number) {
  loadBid(user, bid);
  const row = db.prepare('SELECT filename,content,revision FROM p9_delivery_file WHERE bid=? AND task=?').get(bid, task);
  if (!row) throw new AppError('NOT_FOUND','还没有上传文件',404);
  if (revision !== undefined && revision !== row.revision) throw new AppError('CONFLICT','送审版本已变化，请刷新查看',409);
  return { name: String(row.filename), bytes: Buffer.from(row.content as Uint8Array) };
}

function taskFor(user: User, bid: string, key: string) {
  const task = board(user, bid).stages.flatMap(s => s.tasks).find(t => t.id === key);
  if (!task) throw new AppError('NOT_FOUND', '任务不存在', 404);
  return task;
}

export const deliveryRoutes = express.Router();
const root = '/bids/:bid/delivery';
deliveryRoutes.get(root, (req,res) => res.json(board(res.locals.user, String(req.params.bid))));
type DeliveryComment = { who:string; time:string; text:string };
deliveryRoutes.get(root + '/:task/comments', (req,res) => {
  const bid=String(req.params.bid), task=taskFor(res.locals.user,bid,String(req.params.task));
  res.json(get<DeliveryComment[]>('delivery_comments',JSON.stringify([bid,task.id])) || []);
});
deliveryRoutes.post(root + '/:task/comments', (req,res) => {
  const user=res.locals.user, bid=String(req.params.bid), task=taskFor(user,bid,String(req.params.task));
  const text=String(req.body?.text || '').trim();
  if (!text || text.length>2000) throw new AppError('INVALID_ARGUMENT','请输入 1 至 2000 字的评论',400);
  const key=JSON.stringify([bid,task.id]);
  const rows=[{who:user.name,time:new Date().toLocaleString('zh-CN'),text},...(get<DeliveryComment[]>('delivery_comments',key) || [])];
  put('delivery_comments',key,rows);
  res.json(rows);
});
deliveryRoutes.get(root + '/:task/sources', (req,res) => {
  const bid=String(req.params.bid), task=taskFor(res.locals.user,bid,String(req.params.task));
  res.json(deliverySources(bid,task));
});
deliveryRoutes.get(root + '/:task/source-options', (req,res) => {
  const bid=String(req.params.bid);
  taskFor(res.locals.user,bid,String(req.params.task));
  res.json(sourceOptions(bid));
});
deliveryRoutes.post(root + '/:task/sources', (req,res) => {
  const bid=String(req.params.bid), task=taskFor(res.locals.user,bid,String(req.params.task));
  assertRoundWritable(bid, task.roundNo);
  linkSource(bid,task.id,String(req.body?.id || ''));
  res.json(deliverySources(bid,task));
});
const complianceSchema = z.object({
  compliance: z.enum(['comply', 'partial', 'not_comply', 'clarify', 'pending'], { error: '请选择有效的达成状态' }),
  deviation: z.string({ error: '偏差说明必须是文字' }).trim().max(2000, '偏差说明不能超过 2000 字').optional(),
  clarification: z.string({ error: '澄清问题必须是文字' }).trim().max(2000, '澄清问题不能超过 2000 字').optional(),
}, { error: '请填写能否达成的信息' }).superRefine((body, ctx) => {
  const required = complianceNeedsNote(body.compliance);
  if (required && !body[required]) {
    ctx.addIssue({ code: 'custom', path: [required], message: required === 'deviation' ? '请填写偏差说明' : '请填写澄清问题' });
  }
});

deliveryRoutes.patch(root + '/:task/sources/:source/compliance', (req, res) => {
  const user = res.locals.user as User;
  const bid = String(req.params.bid);
  const task = taskFor(user, bid, String(req.params.task));
  assertRoundWritable(bid, task.roundNo);
  if (!task.mine && user.role !== 'admin' && user.role !== 'manager') {
    throw new AppError('FORBIDDEN', '仅交付物主责、主管或管理员可修改能否达成', 403);
  }
  if (delivered(task)) throw new AppError('CONFLICT', '交付物已完成或已归档，不能修改能否达成', 409);
  res.json(setDeliveryCompliance(user, bid, task, String(req.params.source), complianceSchema.parse(req.body)));
});
deliveryRoutes.get(root + '/:task/sources/:source/file', async (req,res) => {
  const bid=String(req.params.bid), task=taskFor(res.locals.user,bid,String(req.params.task));
  const f=await deliveryOriginal(bid,task,String(req.params.source));
  res.attachment(f.name).type('application/octet-stream').send(Buffer.from(f.bytes));
});
deliveryRoutes.get(root + '/:task/sources/:source/passage', async (req,res) => {
  const bid=String(req.params.bid), task=taskFor(res.locals.user,bid,String(req.params.task));
  const id=String(req.params.source), source=deliverySources(bid,task).find(s=>s.id===id);
  const f=await deliveryOriginal(bid,task,id);
  const page=source?.page || 1;
  const [doc]=await extractFile({name:f.name,path:f.name,bytes:f.bytes},page,1);
  const passage=doc?.pages.find(p=>p.page===page);
  if (!passage) throw new AppError('NOT_FOUND','原文件中没有找到记录的段落',404);
  res.json({text:passage.text});
});
deliveryRoutes.put(root + '/settings', (req,res) => {
  const bid = loadBid(res.locals.user,String(req.params.bid));
  const settings = settingsForBid(bid);
  const {side,field,value} = req.body ?? {};
  if (field === 'selectedSide') {
    if (value !== 'AC' && value !== 'DC') throw new AppError('INVALID_ARGUMENT','请选择标侧',400);
    if (value !== settings.selectedSide) {
      settings.selectedSide=value;
      settings.sideSource='手动选择';
    }
  } else if (field==='publishedTime') {
    if (!settings.selectedSide || side!==settings.selectedSide || !packageDates(settings,side).published ||
        typeof value!=='string' || (value!=='' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)))
      throw new AppError('INVALID_ARGUMENT','请先填写发布日期并输入有效时间',400);
    settings.publishedTime=value;
    settings.dateSources={...settings.dateSources,published:'手动填写'};
    settings.publicationFile='';settings.publicationNotice='';
  } else {
    if (!settings.selectedSide || side !== settings.selectedSide) throw new AppError('CONFLICT','请先确认当前标侧',409);
    if (field !== 'published' && field !== 'deadline' && field !== 'feedback' && field !== 'bafo')
      throw new AppError('INVALID_ARGUMENT','日期类型无效',400);
    if (value !== '' && !validPlanDate(value)) throw new AppError('INVALID_ARGUMENT','请输入有效日期',400);
    const dates = {...packageDates(settings,side),[field]:value};
    if (dates.deadline && dates.published && dates.deadline < dates.published)
      throw new AppError('INVALID_ARGUMENT','投标截止日不能早于发布日期',400);
    settings.dates={...settings.dates,[field]:value};
    settings.dateSources={...settings.dateSources,[field]:value ? '手动填写' : undefined};
    if (field==='published') {settings.publicationFile='';settings.publicationNotice='';if (!value) settings.publishedTime='';}
  }
  persistSchedule(bid,settings);
  res.json(board(res.locals.user,bid.id));
});
deliveryRoutes.post(root + '/:task/file', express.raw({ type: 'application/octet-stream', limit: '20mb' }), (req,res) => {
  const bid = String(req.params.bid), task = String(req.params.task);
  const t = taskFor(res.locals.user, bid, task);
  assertRoundWritable(bid, t.roundNo);
  const pending = pendingDeliveryRequirements(bid, t);
  if (pending) throw new AppError('CONFLICT', `还有 ${pending} 条需求未填能否达成`, 409);
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new AppError('INVALID_ARGUMENT', '请选择非空文件', 400);
  if (Number(req.get('X-Delivery-Revision')) !== t.revision || (t.filename && t.state !== '审核驳回')) throw new AppError('CONFLICT','交付状态已变化，请刷新',409);
  db.prepare(`INSERT INTO p9_delivery_file VALUES (?,?,?,?,'待审核',?,'')
    ON CONFLICT(bid,task) DO UPDATE SET filename=excluded.filename,content=excluded.content,state=excluded.state,revision=excluded.revision,reason=''`)
    .run(bid,task,archiveName(decodeURIComponent(req.get('X-Delivery-Filename') || '交付文件')),req.body,t.revision + 1);
  res.json({ ok: true });
});
deliveryRoutes.get(root + '/:task/file', (req,res) => {
  const revision = req.query.revision === undefined ? undefined : Number(req.query.revision);
  const file = readDeliveryFile(res.locals.user, String(req.params.bid), String(req.params.task), revision);
  res.attachment(file.name).type('application/octet-stream').send(file.bytes);
});
deliveryRoutes.post(root + '/:task/review', (req,res) => {
  const bid = String(req.params.bid), task = String(req.params.task);
  const t = taskFor(res.locals.user,bid,task);
  assertRoundWritable(bid, t.roundNo);
  const pass = req.body.action === 'approve';
  const reason = String(req.body.reason || '').trim().slice(0,1000);
  if (!pass && (req.body.action !== 'reject' || !reason)) throw new AppError('INVALID_ARGUMENT','请填写驳回原因',400);
  if (t.state !== '待审核' || t.revision !== req.body.revision) throw new AppError('CONFLICT','请刷新后审核当前版本',409);
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE p9_delivery_file SET state=?,reason=?,revision=revision+1 WHERE bid=? AND task=?').run(pass ? '已完成' : '审核驳回',reason,bid,task);
    if (pass) {
      const todo = children<BidTask>(bid,'bid_task').find(x => x.id === (t.recordId ?? task));
      if (todo && todo.status !== 'done') completeTodo(res.locals.user,bid,todo.id,{ outcome:'completed',note:'交付物审核通过' });
      const item = children<BidItem>(bid,'bid_item').find(x => x.id === (t.recordId ?? task));
      if (item) saveChild({ ...item,status:'done' });
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  res.json({ok:true});
});
deliveryRoutes.post(root + '/archive', async (req,res) => {
  const bid = String(req.params.bid);
  const { data, preserved, cancelledRounds } = buildBoard(res.locals.user, bid, true);
  const rounds = roundsForBid(bid);
  const requestedRound = req.get('X-Delivery-Round');
  const roundNo = requestedRound === undefined ? undefined
    : roundNoSchema.parse(/^[1-9]\d*$/.test(requestedRound) ? Number(requestedRound) : NaN);
  if (roundNo !== undefined) {
    if (!rounds.some(round => round.roundNo === roundNo) && !(rounds.length === 0 && roundNo === 1)) {
      throw new AppError('INVALID_ARGUMENT','投标轮次不存在',400);
    }
    if (cancelledRounds.has(roundNo)) throw new AppError('INVALID_ARGUMENT', `R${roundNo} 已撤销，不能生成递交包`, 400);
    assertRoundWritable(bid, roundNo);
  }
  const zip = new JSZip();
  const included: DeliveryTask[] = [];
  const requested = req.get('X-Delivery-Task');
  const target = requested && decodeURIComponent(requested);
  const selected = data.stages.flatMap(s => s.tasks).find(task => task.id === target);
  if (target && !selected) throw new AppError('NOT_FOUND', '任务不存在', 404);
  if (selected && roundNo !== undefined && (selected.roundNo ?? 1) !== roundNo) {
    throw new AppError('INVALID_ARGUMENT', '交付物不属于指定轮次', 400);
  }
  if (selected && !cancelledRounds.has(selected.roundNo ?? 1)) assertRoundWritable(bid, selected.roundNo);
  // A cancelled task's file is eligible for download even if it never passed review.
  for (const stage of data.stages) {
    stage.tasks = stage.tasks.map(task => preserved.has(task.id) ? { ...task, state: '已归档' } : task);
  }
  const roundNames = new Map(rounds.map(round => [round.roundNo, round.name]));
  for (const {folders, name, task} of archiveEntries(data, { roundNo, roundName: no => roundNames.get(no) })) {
    if (target && task.id !== target) continue;
    if (!cancelledRounds.has(task.roundNo ?? 1)) assertRoundWritable(bid, task.roundNo);
    const row = db.prepare('SELECT content FROM p9_delivery_file WHERE bid=? AND task=?').get(bid,task.id)!;
    zip.file([...folders, name].join('/'), row.content as Uint8Array);
    included.push(task);
  }
  if (!included.length) throw new AppError('CONFLICT','暂无可归档的已审核文件',409);
  const buffer = await zip.generateAsync({type:'nodebuffer'});
  const currentEvidence = db.prepare('SELECT revision FROM p9_delivery_file WHERE bid=? AND task=?');
  const update = db.prepare("UPDATE p9_delivery_file SET state='已归档' WHERE bid=? AND task=? AND revision=? AND state='已完成'");
  db.exec('BEGIN');
  try {
    for (const task of included) {
      const current = currentEvidence.get(bid, task.id);
      if (current?.revision !== task.revision) throw new AppError('CONFLICT', '交付状态已变化，请刷新', 409);
      if (!preserved.has(task.id)) {
        assertRoundWritable(bid, task.roundNo);
        update.run(bid, task.id, task.revision);
      }
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  res.attachment('deliverables.zip').send(buffer);
});
