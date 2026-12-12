import { board, deliveryRoutes } from './deliveries.ts';
import { bidFileFolders, bidFileRows, createBidFileFolder, readBidFile, uploadBidFile } from './bid-files.ts';
import { FOLDER_ROOTS, safeName } from '../../../../packages/contracts/delivery-folders.ts';
import { AppError } from '../../../../packages/contracts/index.ts';
import { assertRoundWritable } from './store.ts';
import express from 'express';
import multer from 'multer';
import { z } from 'zod';
import { TENDER_PROJECT_TYPES } from '../../../../packages/contracts/tender.ts';
import {
  bafoRoundSchema, chatSchema, clarificationSchema, clarificationUpdateSchema,
  closeSchema, commentSchema, completeTodoSchema, createBidSchema, createRoundSchema, docSchema, meetingSchema, nodeTransitionSchema, patchRoundSchema,
  planItemSchema, regenerateSchema, rescheduleSchema, reviewSchema, rollbackRoundSchema, roundNoSchema, strategySchema, submitSchema, todoSchema,
} from '../../../../packages/contracts/p9.ts';
import * as S from './service.ts';
import { assigneeIdSchema, getRoleOwners, listTenderAssignees, roleOwnersSchema, tenderAssignmentTeam, updateRoleOwners } from './delivery-assignment.ts';
import { tenderMultipartSources } from '../tender/service.ts';

/**
 * P9 路由：挂载方式（由协调人统一接线，本文件不改 index.ts）：
 *   import { p9Routes } from './p9/routes.ts';
 *   app.use('/api', p9Routes);   // 须放在 index.ts 现有鉴权中间件之后（res.locals.user 已注入）
 * 鉴权沿用仓库现有 Bearer 链；本路由只读 res.locals.user，不自建鉴权。
 * 错误格式沿用 index.ts 末尾统一处理（AppError → {error, message}，Zod → 中文分号串）。
 */
export const p9Routes = express.Router();
const r = p9Routes;
r.use(deliveryRoutes);
const u = (_req: express.Request, res: express.Response) => res.locals.user;
const q = (req: express.Request) => req.query as Record<string, string>;
const upload = multer({ storage: multer.memoryStorage(), preservePath: true, limits: { fileSize: 120 * 1024 * 1024, files: 60, fields: 4 } });
const parse = <T>(schema: z.ZodType<T>, body: unknown): T => schema.parse(body);

const assignmentScope = z.object({ bidId: z.string({ error: '投标编号无效' }).trim().min(1, '投标编号不能为空').max(100, '投标编号过长').optional() });
const assignmentTeam = (req: express.Request, res: express.Response) =>
  tenderAssignmentTeam(u(req, res), assignmentScope.parse(req.query).bidId);
r.get('/tender/assignees', (req, res) => res.json(listTenderAssignees(assignmentTeam(req, res))));
r.get('/tender/settings/role-owners', (req, res) => res.json(getRoleOwners(assignmentTeam(req, res))));
r.put('/tender/settings/role-owners', (req, res) => {
  const parsed = roleOwnersSchema.safeParse(req.body);
  if (!parsed.success) throw new AppError('INVALID_ARGUMENT', '请提供有效的部门及负责人，清除时传空值', 400);
  res.json(updateRoleOwners(u(req, res), assignmentTeam(req, res), parsed.data.owners));
});

r.get('/bids', (req, res) => res.json(S.listBids(u(req, res), q(req))));
r.get('/bids/:id', (req, res) => res.json(S.bidDetail(u(req, res), req.params.id)));
r.post('/bids', async (req, res) => res.status(201).json(await S.createBid(u(req, res), parse(createBidSchema, req.body) as unknown as Record<string, unknown>)));

r.post('/bids/:id/node', (req, res) => res.json(S.transitionBidNode(u(req, res), req.params.id, parse(nodeTransitionSchema, req.body))));

r.get('/bids/:id/strategy', (req, res) => res.json(S.getStrategy(u(req, res), req.params.id)));
r.put('/bids/:id/strategy', (req, res) => res.json(S.putStrategy(u(req, res), req.params.id, parse(strategySchema, req.body) as unknown as Record<string, unknown>)));
r.post('/bids/:id/strategy/regenerate', async (req, res) => res.json(await S.regenerateStrategy(u(req, res), req.params.id, parse(regenerateSchema, req.body) as unknown as Record<string, unknown>)));

r.get('/bids/:id/plan', (req, res) => res.json(S.getPlan(u(req, res), req.params.id)));
r.post('/bids/:id/plan/items', (req, res) => res.status(201).json(S.addPlanItem(u(req, res), req.params.id, parse(planItemSchema, req.body) as unknown as Record<string, unknown>)));
const pathSegment = z.string({ error: '目录名称必须为文字' }).trim()
  .refine(value => value === safeName(value), '目录名称不能为空，不能包含特殊字符或超过 140 字');
const namingPatch = z.object({
  customerFolder: z.string({ error: '客户目录必须为文字' }).trim().max(1400, '客户目录过长')
    .refine(path => !path || path.split('/').every(part => part === safeName(part)), '客户目录必须是以 / 分隔的相对路径').optional(),
  customerFileName: z.string({ error: '客户文件名必须为文字' }).trim()
    .refine(name => !name || name === safeName(name), '客户文件名含特殊字符或超过 140 字').optional(),
}, { error: '请填写需要修改的交付物目录或文件名' })
  .refine(patch => patch.customerFolder !== undefined || patch.customerFileName !== undefined, '请填写需要修改的交付物目录或文件名');
r.patch('/bids/:id/plan/items/:itemId', (req, res) => res.json(S.patchDeliverableNaming(u(req, res), req.params.id, req.params.itemId, parse(namingPatch, req.body))));
r.patch('/bids/:id/delivery/:task', (req, res) => {
  const user = u(req, res);
  const { id, task } = req.params;
  const delivery = board(user, id).stages.flatMap(stage => stage.tasks).find(item => item.id === task);
  if (!delivery) throw new AppError('NOT_FOUND', '交付物不存在', 404);
  assertRoundWritable(id, delivery.roundNo);
  res.json(S.patchDeliverableNaming(user, id, delivery.bidItemId ?? delivery.recordId ?? task, parse(namingPatch, req.body)));
});
r.post('/bids/:id/plan/items/:itemId/reschedule', (req, res) => res.json(S.reschedulePlanItem(u(req, res), req.params.id, req.params.itemId, parse(rescheduleSchema, req.body))));
r.post('/bids/:id/plan/items/:itemId/reopen', (req, res) => res.json(S.reopenPlanItem(u(req, res), req.params.id, req.params.itemId)));

r.get('/bids/:id/documents', (req, res) => res.json(S.listDocs(u(req, res), req.params.id)));
r.post('/bids/:id/documents', (req, res) => res.status(201).json(S.addDoc(u(req, res), req.params.id, parse(docSchema, req.body) as unknown as Record<string, unknown>)));
r.post('/bids/:id/documents/:docId/parse', async (req, res) => res.json(await S.parseDoc(u(req, res), req.params.id, req.params.docId)));

r.get('/bids/:id/meetings', (req, res) => res.json(S.listMeetings(u(req, res), req.params.id)));
r.post('/bids/:id/meetings', (req, res) => res.status(201).json(S.addMeeting(u(req, res), req.params.id, parse(meetingSchema, req.body) as unknown as Record<string, unknown>)));
const filePath = z.array(pathSegment, { error: '目录必须为路径数组' }).min(1, '请选择文件夹')
  .max(20, '目录层级不能超过 20 级')
  .refine(path => FOLDER_ROOTS.some(root => root === path[0]), '请选择有效的根目录');
const multipartPath = z.preprocess(value => {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
}, filePath);
const manualUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 1 } }).single('file');
r.get('/bids/:id/files', (req, res) => res.json(bidFileRows(u(req, res), req.params.id)));
r.get('/bids/:id/files/folders', (req, res) => res.json(bidFileFolders(u(req, res), req.params.id)));
r.post('/bids/:id/files/folders', (req, res) => {
  const { path } = parse(z.object({ path: filePath }, { error: '请填写文件夹路径' }), req.body);
  res.status(201).json(createBidFileFolder(u(req, res), req.params.id, path));
});
r.post('/bids/:id/files', (req, res, next) => {
  manualUpload(req, res, error => {
    if (error) return next(new AppError('INVALID_ARGUMENT', '请上传 20 MB 以内的单个文件并填写目录', 400));
    try {
      const path = parse(multipartPath, req.body?.path);
      if (!req.file?.size) throw new AppError('INVALID_ARGUMENT', '请选择非空文件', 400);
      const name = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
      res.status(201).json(uploadBidFile(u(req, res), String(req.params.id), path, name, req.file.buffer));
    } catch (uploadError) {
      next(uploadError);
    }
  });
});

r.get('/bids/:id/todos', (req, res) => res.json(S.listTodos(u(req, res), req.params.id, q(req))));
r.post('/bids/:id/todos', (req, res) => res.status(201).json(S.addTodo(u(req, res), req.params.id, parse(todoSchema, req.body) as unknown as Record<string, unknown>)));
r.post('/bids/:id/todos/:todoId/complete', (req, res) => res.json(S.completeTodo(u(req, res), req.params.id, req.params.todoId, parse(completeTodoSchema, req.body))));
r.post('/bids/:id/todos/:todoId/comments', (req, res) => res.json(S.commentTodo(u(req, res), req.params.id, req.params.todoId, parse(commentSchema, req.body).text)));
r.post('/bids/:id/todos/:todoId/reopen', (req, res) => res.json(S.reopenTodo(u(req, res), req.params.id, req.params.todoId)));

r.get('/bids/:id/clarifications', (req, res) => res.json(S.listClarifications(u(req, res), req.params.id, q(req))));
r.post('/bids/:id/clarifications', (req, res) => res.status(201).json(S.addClarification(u(req, res), req.params.id, parse(clarificationSchema, req.body) as unknown as Record<string, unknown>)));
// 契约外补充：澄清状态流转口（§3 只列 GET/POST，见最终汇报说明）
r.post('/bids/:id/clarifications/:clarId/status', (req, res) => res.json(S.updateClarification(u(req, res), req.params.id, req.params.clarId, parse(clarificationUpdateSchema, req.body) as unknown as Record<string, unknown>)));

r.get('/bids/:id/checks', (req, res) => res.json(S.getChecks(u(req, res), req.params.id)));
// 契约外补充：checklist 实例完成口（见最终汇报说明）
r.post('/bids/:id/checklist/:itemId/done', (req, res) => res.json(S.completeChecklistItem(u(req, res), req.params.id, req.params.itemId, (req.body as { evidence?: string } | undefined)?.evidence)));
r.post('/bids/:id/submit-review', (req, res) => res.json(S.submitReview(u(req, res), req.params.id, parse(reviewSchema, req.body))));
r.post('/bids/:id/submit', (req, res) => res.json(S.submitBid(u(req, res), req.params.id, parse(submitSchema, req.body) as unknown as Record<string, unknown>)));

r.post('/bids/:id/rounds', (req, res) => res.status(201).json(S.createRound(u(req, res), req.params.id, parse(createRoundSchema, req.body))));
r.patch('/bids/:id/rounds/:roundNo', (req, res) => res.json(S.patchRound(u(req, res), req.params.id, parse(roundNoSchema, Number(req.params.roundNo)), parse(patchRoundSchema, req.body))));
r.post('/bids/:id/rounds/rollback', (req, res) => res.json(S.rollbackRound(u(req, res), req.params.id, parse(rollbackRoundSchema, req.body))));

r.get('/bids/:id/bafo', (req, res) => res.json(S.getBafo(u(req, res), req.params.id)));
r.post('/bids/:id/bafo/rounds', (req, res) => res.status(201).json(S.createBafoRound(u(req, res), req.params.id, parse(bafoRoundSchema, req.body))));

r.post('/bids/:id/close', (req, res) => res.json(S.closeBid(u(req, res), req.params.id, parse(closeSchema, req.body))));
r.post('/bids/:id/group', (req, res) => res.json(S.createGroup(u(req, res), req.params.id)));

r.get('/bids/:id/quote-versions', (req, res) => res.json(S.listQuoteVersions(u(req, res), req.params.id)));
r.get('/bids/:id/quote-visibility', (req, res) => res.json(S.quoteVisibility(u(req, res), req.params.id)));

r.post('/bids/:id/assistant/chat', async (req, res) => res.json(await S.assistantChat(u(req, res), req.params.id, parse(chatSchema, req.body).question)));

// ---- AI 协管主链路（§8 补充接口）----
r.post('/bids/:id/ai/plan', async (req, res) => res.json(await S.aiPlanRoute(u(req, res), req.params.id)));
// 招标文件解析：选样本（JSON {sample}）或上传整包（multipart files）→ 后台跑标书解析流水线 → 写回分解条目；这两个接口返回任务，进度查 /tender/jobs/:id
r.get('/bids/:id/tender', (req, res) => res.json(S.readTenderForBid(u(req, res), req.params.id)));
r.post('/bids/:id/tender/parse', (req, res) => res.json(S.startTenderJobForBid(u(req, res), req.params.id, z.object({ sample: z.string().min(1).max(400), projectType: z.enum(TENDER_PROJECT_TYPES).optional(), roundNo: roundNoSchema.optional() }).parse(req.body))));
r.post('/bids/:id/tender/upload', upload.array('files', 60), (req, res) => {
  const files = tenderMultipartSources((req.files as Express.Multer.File[]) || []);
  const { name, projectType, roundNo } = z.object({
    name: z.string().optional(), projectType: z.enum(TENDER_PROJECT_TYPES).optional(),
    roundNo: z.preprocess((value) => typeof value === 'string' ? Number(value) : value, roundNoSchema).optional(),
  }).parse(req.body ?? {});
  res.json(S.startTenderJobForBid(u(req, res), String(req.params.id), { projectType, roundNo, upload: { name: name || '', files } }));
});
// 人工复核：改判、确认、排除和捞回共用同一接口。
const requirementStrength = z.enum(['prohibited', 'mandatory', 'required', 'recommended'], { error: '请选择有效的要求强度' });
const refinedRequirement = z.string({ error: '整理后的要求必须是文字' }).max(1000, '整理后的要求不能超过 1000 字');
const clauseReviewSchema = z.object({
  isRequirement: z.boolean({ error: '请确认是否属于客户需求' }),
  applicable: z.boolean({ error: '请确认是否适用' }).optional(),
  category: z.string({ error: '请选择交付物类别' }).trim().min(1, '请选择交付物类别').max(80, '交付物类别不能超过 80 字').optional(),
  strength: requirementStrength.optional(),
  note: z.string({ error: '备注必须是文字' }).max(300, '备注不能超过 300 字').optional(),
  party: z.enum(['bidder', 'owner', 'other'], { error: '请选择有效的责任方' }).optional(),
  workItemKey: z.string({ error: '交付物编号无效' }).max(200, '交付物编号过长').optional(),
  validity: z.enum(['valid', 'na', 'tbc'], { error: '请选择有效的需求状态' }).optional(),
  naReason: z.enum(['not_requirement', 'owner', 'other_contractor', 'superseded', 'out_of_scope'], { error: '请选择有效的不适用原因' }).optional(),
  refined: refinedRequirement.optional(),
}, { error: '请填写需求复核信息' }).refine(body => body.validity !== 'na' || body.naReason !== undefined, {
  path: ['naReason'], message: '请选择不适用原因',
});
const manualRequirementSchema = z.object({
  workItemKey: z.string({ error: '请选择交付物' }).trim().min(1, '请选择交付物').max(200, '交付物编号过长'),
  fileName: z.string({ error: '请填写来源文件名' }).trim().min(1, '请填写来源文件名').max(400, '来源文件名不能超过 400 字'),
  page: z.number({ error: '请填写来源页码' }).int('页码必须是正整数').positive('页码必须是正整数'),
  section: z.string({ error: '章节必须是文字' }).trim().max(400, '章节不能超过 400 字').optional(),
  text: z.string({ error: '请填写需求原文' }).max(4000, '需求原文不能超过 4000 字').refine(text => !!text.trim(), '请填写需求原文'),
  refined: refinedRequirement.optional(),
  strength: requirementStrength.optional(),
}, { error: '请填写人工新增需求的信息' });
r.get(['/bids/:id/tender/files/:fileId', '/bids/:id/files/:fileId'], async (req, res) => {
  const f = await readBidFile(u(req, res), String(req.params.id), String(req.params.fileId));
  res.setHeader('Content-Type', f.mime);
  res.setHeader('Content-Disposition', `${f.inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(Buffer.from(f.bytes));
});
const tenderActionSchema = z.strictObject({});
function validateTenderAction(body: unknown) {
  if (!tenderActionSchema.safeParse(body === undefined ? {} : body).success) {
    throw new AppError('INVALID_ARGUMENT', '请求体必须为空对象', 400);
  }
}
const dispatchSchema = z.strictObject({
  assignments: z.record(z.string().min(1, '交付物编号不能为空').max(300, '交付物编号过长'), assigneeIdSchema, { error: '请选择各交付物的负责人' }).optional(),
}, { error: '请填写分发信息' });
r.post('/bids/:id/tender/dispatch', (req, res) => {
  const parsed = dispatchSchema.safeParse(req.body === undefined ? {} : req.body);
  if (!parsed.success) throw new AppError('INVALID_ARGUMENT', '请提供有效的交付物编号和负责人', 400);
  res.json(S.dispatchTender(u(req, res), req.params.id, parsed.data.assignments));
});
r.post('/bids/:id/tender/regroup', async (req, res) => {
  validateTenderAction(req.body);
  res.json(await S.regroupTender(u(req, res), req.params.id));
});
r.get('/bids/:id/tender/excluded', (req, res) => res.json(S.tenderExcluded(u(req, res), req.params.id)));
r.patch('/bids/:id/tender/clauses/:key', (req, res) => res.json(S.reviewTenderClause(u(req, res), req.params.id, req.params.key, parse(clauseReviewSchema, req.body))));
r.post('/bids/:id/tender/requirements', (req, res) => res.status(201).json(S.addManualRequirement(u(req, res), req.params.id, parse(manualRequirementSchema, req.body))));
r.post('/bids/:id/ai/decompose', async (req, res) => res.json(await S.aiDecomposeRoute(u(req, res), req.params.id, ((req.body as { documentId?: string } | undefined)?.documentId) || undefined)));
r.post('/bids/:id/ai/dispatch', (req, res) => res.json(S.aiDispatch(u(req, res), req.params.id)));
r.get('/bids/:id/ai/status', (req, res) => res.json(S.aiStatus(u(req, res), req.params.id)));
r.post('/bids/:id/ai/check', (req, res) => res.json(S.aiCheck(u(req, res), req.params.id)));

export default p9Routes;
