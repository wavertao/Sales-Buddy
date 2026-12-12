import express from 'express';
import multer from 'multer';
import { z } from 'zod';
import { TENDER_PROJECT_TYPES } from '../../../../packages/contracts/tender.ts';
import { AppError } from '../../../../packages/contracts/index.ts';
import type { User } from '../../../../packages/contracts/index.ts';
import { addKeyword, getRules, resetRules, restoreRules, ruleHistory, ruleSetSchema, saveRules, getChecklistDraft, saveChecklistDraft, discardChecklistDraft, publishChecklistDraft, ChecklistTrialConflict, checklistLegacyTrialItemIds, checklistTrialSummaries, checklistUnverifiedItems, reviewItemSchema, upgrade } from './rules.ts';
import { previewText } from './pipeline.ts';
import { getJob, getRunForDisplay, listRuns, listSamples, parseSample, parseUpload, tenderMultipartSources } from './service.ts';
import { generateSuggestions, library, publish, reject, replay, suggestions, versions } from './evolve.ts';
import { record } from '../db.ts';
import { modelStatus } from '../model.ts';
import { defaultModelCall } from './judge.ts';
import { riskLevelSchema } from './checklist-redlines.ts';
import { registerChecklistExchangeRoutes } from './checklist-exchange.ts';
import { listTrialBids, startItemTrial, getItemTrial, saveItemAnswer } from './checklist-trial.ts';
import { cancelFullTrial, getFullTrial, getLatestFullTrial, startFullTrial } from './checklist-full-trial.ts';
import { complianceHistory } from './compliance-history.ts';

/**
 * 标书解析接口（挂在 /api 下，沿用 index.ts 的 Bearer 鉴权）：
 *   规则：GET/PUT /tender/rules · POST /tender/rules/reset · GET /tender/rules/history · POST /tender/rules/restore · POST /tender/rules/preview
 *   自进化：GET /tender/evolve/library · GET /tender/evolve/suggestions · POST …/suggestions/generate · POST …/suggestions/:id/replay|publish|reject · GET /tender/evolve/versions
 *   解析：GET /tender/samples · POST /tender/parse（样本）· POST /tender/upload（上传整包）· GET /tender/runs · GET /tender/runs/:id
 * 改规则只给 manager / admin（对应方案里的 BSD 维护口径，待 Q3 确认）；所有人都能解析和试跑。
 */
export const tenderRoutes = express.Router();
const r = tenderRoutes;
const user = (res: express.Response) => res.locals.user as User;
const editor = (res: express.Response) => {
  const u = user(res);
  if (u.role !== 'admin' && u.role !== 'manager') throw new AppError('FORBIDDEN', '只有主管或管理员可以修改解析规则', 403);
  return u;
};
const upload = multer({ storage: multer.memoryStorage(), preservePath: true, limits: { fileSize: 120 * 1024 * 1024, files: 60, fields: 4 } });

const complianceHistoryQuery = z.object({ reviewItem: z.string().trim().min(1).max(60), exclude: z.string().trim().min(1).max(100).optional() });
r.get('/tender/history/compliance', (req, res) => {
  const query = complianceHistoryQuery.safeParse(req.query);
  if (!query.success) throw new AppError('INVALID_ARGUMENT', '请提供有效的审查项编号和投标编号', 400);
  res.json(complianceHistory(user(res), query.data.reviewItem, query.data.exclude));
});

r.get('/tender/rules', (_req, res) => {
  const rules = getRules();
  const draftState = getChecklistDraft();
  const draft = draftState.draft ?? rules;
  res.json({ rules, ...draftState, trials: checklistTrialSummaries(draft.items), unverified: checklistUnverifiedItems(rules),
    legacyTrialItemIds: checklistLegacyTrialItemIds(rules, draft),
    canEdit: ['admin', 'manager'].includes(user(res).role), model: modelStatus().configured ? modelStatus().model : null, isAdmin: user(res).role === 'admin' });
});
/**
 * 审查项的检索词由 AI 生成：中英文同义说法、缩写、常见写法，保证相关条款一定送审。
 * 没配模型时退回用名称和「要审什么」里的词。只发审查项的名称和说明，不发标书内容。
 */
r.post('/tender/rules/terms', async (req, res) => {
  editor(res);
  const b = z.object({ name: z.string().min(1).max(80), ask: z.string().max(600).default(''), moduleName: z.string().max(80).default('') }).parse(req.body);
  const fallback = [...new Set([b.name, ...b.name.split(/[\s/、，,（）()]+/)].map((s) => s.trim()).filter((s) => s.length >= 2))].slice(0, 8);
  if (!modelStatus().configured) return res.json({ terms: fallback, source: 'fallback' });
  try {
    const raw = await defaultModelCall('你在帮储能投标团队整理招标文件审查项的检索词。给出这个审查项在中英文招标文件里常见的说法、同义词、缩写，10 到 16 个，每个不超过 6 个词，不要解释。只回 JSON：{"terms":["…"]}', JSON.stringify(b));
    const got = z.object({ terms: z.array(z.string().min(2).max(60)).min(1).max(24) }).parse(JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim()));
    res.json({ terms: [...new Set(got.terms.map((t) => t.trim()))], source: 'model' });
  } catch { res.json({ terms: fallback, source: 'fallback' }); }
});
const draftRevSchema = z.number().int().min(0);
r.put('/tender/rules', async (req, res) => res.json(await saveRules(editor(res), req.body)));
r.put('/tender/rules/draft', async (req, res) => {
  const u = editor(res);
  const body = z.object({ baseVersion: z.number().int().min(1), draftRev: draftRevSchema, rules: z.unknown() }).parse(req.body);
  const { draftRev } = await saveChecklistDraft(u, body);
  res.json({ draftRev });
});
r.delete('/tender/rules/draft', (req, res) => {
  editor(res);
  const { draftRev } = z.object({ draftRev: draftRevSchema.optional() }).parse(req.body ?? {});
  res.json(discardChecklistDraft(draftRev));
});
r.post('/tender/rules/publish', (req, res) => {
  const u = editor(res);
  const body = z.object({
    draftRev: draftRevSchema, note: z.string().trim().max(1000).optional(),
    override: z.object({ reason: z.string().trim().max(1000).default(''), acceptUntrialed: z.boolean().optional() }).optional(),
  }).parse(req.body);
  try { res.json(publishChecklistDraft(u, body)); }
  catch (error) {
    if (!(error instanceof ChecklistTrialConflict)) throw error;
    res.status(error.http).json({ error: error.code, message: error.message, ...error.trials });
  }
});
r.post('/tender/rules/trial/full', (req, res) => {
  const u = editor(res);
  const body = z.object({
    draftRev: draftRevSchema, bidIds: z.array(z.string().min(1).max(100)).min(1).max(5), scope: z.enum(['needed', 'all']),
  }).parse(req.body);
  try { res.json(startFullTrial(u, body)); }
  catch (error) {
    if (!(error instanceof AppError) || !('jobId' in error) || typeof error.jobId !== 'string') throw error;
    res.status(error.http).json({ error: error.code, message: error.message, jobId: error.jobId });
  }
});
r.get('/tender/rules/trial/full/latest', (_req, res) => res.json(getLatestFullTrial(editor(res))));
r.get('/tender/rules/trial/full/:jobId', (req, res) => res.json(getFullTrial(editor(res), req.params.jobId)));
r.post('/tender/rules/trial/full/:jobId/cancel', (req, res) => res.json(cancelFullTrial(editor(res), req.params.jobId)));
r.get('/tender/rules/trial/bids', (_req, res) => res.json(listTrialBids(user(res))));
r.get('/tender/rules/items/:itemId/trial', (req, res) => {
  const itemHash = z.string().regex(/^[a-f0-9]{12}$/).optional().parse(req.query.itemHash);
  res.json(getItemTrial(user(res), req.params.itemId, itemHash));
});
r.post('/tender/rules/items/:itemId/trial', (req, res) => {
  const u = editor(res);
  const body = z.object({ bidIds: z.array(z.string().min(1).max(100)).min(1).max(5), item: reviewItemSchema }).parse(req.body);
  res.json(startItemTrial(u, req.params.itemId, body.bidIds, body.item));
});
r.post('/tender/rules/items/:itemId/answers', (req, res) => {
  const u = editor(res);
  const body = z.object({ bidId: z.string().min(1).max(100), clauseKey: z.string().min(1).max(100), correct: z.boolean(), level: z.union([riskLevelSchema, z.literal('normal')]).optional() }).parse(req.body);
  res.json(saveItemAnswer(u, req.params.itemId, body));
});
registerChecklistExchangeRoutes(r, editor);
r.post('/tender/rules/reset', (_req, res) => res.json(resetRules(editor(res))));
r.get('/tender/rules/history', (_req, res) => res.json(ruleHistory()));
r.post('/tender/rules/restore', (req, res) => res.json(restoreRules(editor(res), z.object({ version: z.number().int().min(1) }).parse(req.body).version)));
r.post('/tender/rules/keyword', (req, res) => { const b = z.object({ kind: z.enum(['prohibited', 'mandatory', 'required', 'risk']), word: z.string().max(200) }).parse(req.body); res.json(addKeyword(editor(res), b.kind, b.word)); });
r.post('/tender/rules/preview', (req, res) => {
  const body = z.object({ text: z.string().min(1, '请贴一段文字').max(120000), rules: z.unknown().optional() }).parse(req.body);
  // 试跑可用页面上尚未保存的草稿规则；不传就用当前生效规则
  const current = getRules();
  const input = body.rules as Parameters<typeof upgrade>[0] | undefined;
  const proposal = input ? (input.modules ? input : { ...current, ...upgrade(input) }) : current;
  const rules = { ...current, ...ruleSetSchema.parse(proposal) };
  res.json(previewText(rules, body.text));
});

// 自进化：看谁都能看，生成、回放、发布、驳回只给主管和管理员
const bidName = (id: string) => { const b = record(id); return b ? String(b.name || b.number || id).replace(/^.*?·\s*/, '') : id; };
r.get('/tender/evolve/library', (_req, res) => res.json(library(bidName)));
r.get('/tender/evolve/suggestions', (_req, res) => res.json(suggestions()));
r.post('/tender/evolve/suggestions/generate', async (_req, res) => res.json(await generateSuggestions(editor(res).name)));
r.post('/tender/evolve/suggestions/:id/replay', async (req, res) => { editor(res); res.json(await replay(req.params.id)); });
r.post('/tender/evolve/suggestions/:id/publish', (req, res) => res.json(publish(req.params.id, editor(res).name)));
r.post('/tender/evolve/suggestions/:id/reject', (req, res) => res.json(reject(req.params.id, editor(res).name, z.object({ note: z.string().max(300).optional() }).parse(req.body || {}).note)));
r.get('/tender/evolve/versions', (_req, res) => res.json(versions()));
r.get('/tender/samples', (_req, res) => res.json(listSamples()));
r.post('/tender/parse', async (req, res) => {
  const { sample, projectType } = z.object({ sample: z.string().min(1).max(400), projectType: z.enum(TENDER_PROJECT_TYPES).optional() }).parse(req.body);
  res.json(await parseSample(user(res).name, sample, undefined, projectType));
});
const uploadTenderFiles = upload.array('files', 60);
r.post('/tender/upload', (req, res, next) => {
  uploadTenderFiles(req, res, (error: unknown) => {
    if (!(error instanceof multer.MulterError)) return next(error);
    if (error.code === 'LIMIT_FILE_SIZE') return next(new AppError('INVALID_ARGUMENT', '单个文件超过 120 MB', 413));
    if (error.code === 'LIMIT_FILE_COUNT') return next(new AppError('INVALID_ARGUMENT', '最多上传 60 个文件', 413));
    return next(new AppError('INVALID_ARGUMENT', '上传表单超出限制或包含意外字段', 400));
  });
}, async (req, res) => {
  const files = tenderMultipartSources((req.files as Express.Multer.File[]) || []);
  const { name, projectType } = z.object({ name: z.string().optional(), projectType: z.enum(TENDER_PROJECT_TYPES).optional() }).parse(req.body ?? {});
  res.json(await parseUpload(user(res).name, name || '', files, undefined, projectType));
});
r.get('/tender/jobs/:id', (req, res) => {
  const job = getJob(req.params.id);
  if (job.byUserId && job.byUserId !== user(res).id) throw new AppError('NOT_FOUND', '任务不存在', 404);
  res.json(job);
});
r.get('/tender/runs', (_req, res) => res.json(listRuns()));
r.get('/tender/runs/:id', (req, res) => res.json(getRunForDisplay(req.params.id)));

export default tenderRoutes;
