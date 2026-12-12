import { z } from 'zod';
import type { ChecklistModule, ChecklistOp, ChecklistRole, ReviewItem } from './tender.ts';

export type ChecklistDraft = { modules: ChecklistModule[]; items: ReviewItem[]; roles?: ChecklistRole[] };

const name = z.string().trim().min(1).max(120);
const id = z.string().trim().min(1).max(80);
export const checklistRoleSchema = z.string().trim().min(1).max(80).transform((code) => code === 'BSD' ? 'BSPD' : code);
export const checklistRoleEntrySchema = z.object({ code: checklistRoleSchema, label: z.string().trim().max(120) });
export const checklistApplicabilitySchema = z.array(z.enum(['全部', 'EPC', '仅供货', '纯设备', 'LTSA·运维'])).min(1).max(5);
export const checklistRiskSchema = z.enum(['veto', 'high', 'medium', 'low']);
const list = z.array(z.string().trim().min(1).max(150)).max(100);
const lineText = z.string().trim().min(1).max(2000);
const reviewPoint = z.string().max(200).refine((point) => point.trim().length > 0 && !/[\r\n]/.test(point), '每条审查要点须单独填写一行');
export const checklistItemFields = z.object({
  name, ask: z.string().trim().max(12000), owner: checklistRoleSchema.optional(),
  supporters: z.array(checklistRoleSchema).max(10), typicalResponses: list,
  applicability: checklistApplicabilitySchema.optional(),
  points: z.array(reviewPoint).max(12).optional(), defaultLevel: checklistRiskSchema.optional(), firstRound: z.boolean().optional(),
  redLines: z.array(z.object({ id, text: lineText, level: checklistRiskSchema })).max(100),
  terms: list, enabled: z.boolean(),
});
const item = checklistItemFields.extend({ moduleId: id, subcategoryId: id.optional() });
const itemPatch = item.omit({ redLines: true }).partial().extend({ dedupe: z.unknown().optional() }).strict()
  .transform(({ dedupe: _legacyDedupe, ...patch }) => patch)
  .refine((patch) => Object.keys(patch).length > 0);
export const checklistOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('addModule'), module: z.object({ name }) }),
  z.object({ op: z.literal('addSubcategory'), moduleId: id, name }),
  z.object({ op: z.literal('addItem'), item }),
  z.object({ op: z.literal('updateItem'), itemId: id, patch: itemPatch }),
  z.object({ op: z.literal('addRedLine'), itemId: id, text: lineText, level: checklistRiskSchema }),
  z.object({ op: z.literal('updateRedLine'), itemId: id, redLineId: id, text: lineText.optional(), level: checklistRiskSchema.optional() }),
  z.object({ op: z.literal('removeRedLine'), itemId: id, redLineId: id }),
  z.object({ op: z.literal('setTerms'), itemId: id, terms: z.array(z.string().max(150)).max(100).transform((terms) => [...new Set(terms.map((term) => term.trim()).filter(Boolean))]) }),
]);

export const checklistNameKey = (value: string) => value.trim().normalize('NFKC').toLowerCase();

export function checklistRolesInUse(draft: ChecklistDraft): string[] {
  return [
    ...draft.modules.flatMap(({ defaults, deliverables }) => [
      defaults.owner, defaults.reviewer, ...defaults.supporters, ...deliverables.map(({ owner }) => owner),
    ]),
    ...draft.items.flatMap(({ owner, supporters }) => owner ? [owner, ...supporters] : supporters),
  ];
}

export function nextChecklistId(prefix: string, entries: readonly { id: string }[]): string {
  const reserved = new Set(entries.map((entry) => entry.id));
  let position = entries.length + 1;
  let candidate: string;
  do { candidate = prefix + '-' + (position++).toString(36).padStart(6, '0'); } while (reserved.has(candidate));
  return candidate;
}

function itemProblem(draft: ChecklistDraft, item: Omit<ReviewItem, 'id'>, exclude?: string) {
  const unknown = draft.roles && [item.owner, ...item.supporters].find((code) => code && !draft.roles?.some((role) => role.code === code));
  if (unknown) return '角色「' + unknown + '」不在字典中';
  const module = draft.modules.find((entry) => entry.id === item.moduleId);
  if (!module) return '审查项「' + item.name + '」的模块不存在';
  if (item.subcategoryId && !module.subcategories.some((sub) => sub.id === item.subcategoryId)) return '审查项「' + item.name + '」的子类别不存在';
  if (draft.items.some((entry) => entry.id !== exclude && entry.moduleId === item.moduleId
    && checklistNameKey(entry.name) === checklistNameKey(item.name))) return '当前模块已有审查项「' + item.name + '」';
  return null;
}

function applyOne(draft: ChecklistDraft, op: ChecklistOp): string | null {
  if (op.op === 'addModule') {
    if (draft.modules.some((module) => checklistNameKey(module.name) === checklistNameKey(op.module.name))) return '模块「' + op.module.name + '」已存在';
    const moduleId = nextChecklistId('m', draft.modules);
    const owner = draft.roles?.find(({ code }) => code === 'SC')?.code ?? draft.roles?.[0]?.code ?? 'SC';
    const reviewer = draft.roles?.find(({ code }) => code === 'PM')?.code ?? (draft.roles ? owner : 'PM');
    draft.modules.push({
      id: moduleId, name: op.module.name, order: Math.max(0, ...draft.modules.map((module) => module.order)) + 1,
      builtin: false, defaults: { owner, supporters: [], reviewer, dueOffsetDays: 5 },
      subcategories: [], deliverables: [{ id: moduleId + '-carry', name: op.module.name + '响应表', mode: 'carry', owner }],
    });
    return null;
  }
  if (op.op === 'addSubcategory') {
    const module = draft.modules.find((entry) => entry.id === op.moduleId);
    if (!module) return '找不到要加子类别的模块';
    if (module.subcategories.some((sub) => checklistNameKey(sub.name) === checklistNameKey(op.name))) return null;
    module.subcategories.push({ id: nextChecklistId('sub', draft.modules.flatMap((entry) => entry.subcategories)), name: op.name });
    return null;
  }
  if (op.op === 'addItem') {
    const problem = itemProblem(draft, op.item);
    if (problem) return problem;
    if (new Set(op.item.redLines.map((line) => line.id)).size !== op.item.redLines.length) return '审查项「' + op.item.name + '」有重复的红线编号';
    draft.items.push({ ...op.item, id: nextChecklistId('ri', draft.items) });
    return null;
  }
  const index = draft.items.findIndex((entry) => entry.id === op.itemId);
  const item = draft.items[index];
  if (!item) {
    return {
      updateItem: '找不到要修改的审查项', addRedLine: '找不到要加红线的审查项',
      updateRedLine: '找不到要修改的红线', removeRedLine: '找不到要删除的红线',
      setTerms: '找不到要改检索词的审查项',
    }[op.op];
  }
  if (op.op === 'updateItem') {
    const updated = { ...item, ...op.patch };
    if (updated.moduleId !== item.moduleId && !Object.hasOwn(op.patch, 'subcategoryId')) delete updated.subcategoryId;
    const problem = itemProblem(draft, updated, item.id);
    if (problem) return problem;
    const fields = Object.keys(op.patch) as (keyof typeof op.patch)[];
    if (fields.every((field) => JSON.stringify(item[field]) === JSON.stringify(updated[field]))) return '这项修改没有改变审查项';
    draft.items[index] = updated;
    return null;
  }
  if (op.op === 'setTerms') {
    item.terms = op.terms;
    return null;
  }
  if (op.op === 'addRedLine') {
    item.redLines.push({ id: nextChecklistId('rl', item.redLines), text: op.text, level: op.level });
    return null;
  }
  const lineIndex = item.redLines.findIndex((line) => line.id === op.redLineId);
  if (lineIndex < 0) return op.op === 'removeRedLine' ? '找不到要删除的红线' : '找不到要修改的红线';
  if (op.op === 'removeRedLine') item.redLines.splice(lineIndex, 1);
  else {
    if (op.text === undefined && op.level === undefined) return null;
    const line = item.redLines[lineIndex]!;
    const text = op.text ?? line.text;
    const level = op.level ?? line.level;
    item.redLines[lineIndex] = text === line.text ? { ...line, level } : { id: line.id, text, level };
  }
  return null;
}

function processOps<T extends ChecklistDraft>(draft: T, rawOps: readonly unknown[]) {
  const next = structuredClone(draft);
  const ops: ChecklistOp[] = [];
  const skipped: string[] = [];
  for (const raw of rawOps) {
    const parsed = checklistOpSchema.safeParse(raw);
    if (!parsed.success) {
      skipped.push('这项修改的内容不完整或格式有误');
      continue;
    }
    const problem = applyOne(next, parsed.data);
    if (problem) skipped.push(problem);
    else ops.push(parsed.data);
  }
  return { next, ops, skipped };
}

export function applyOps<T extends ChecklistDraft>(draft: T, ops: readonly ChecklistOp[]): { next: T; skipped: string[] } {
  const { next, skipped } = processOps(draft, ops);
  return { next, skipped };
}

export function validateChecklistOps(draft: ChecklistDraft, rawOps: readonly unknown[]) {
  const { ops, skipped } = processOps(draft, rawOps);
  return { ops, rejected: skipped.length, skipped };
}
