import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { db, get, list, now, put } from '../db.ts';
import { AppError } from '../../../../packages/contracts/index.ts';
import type { User } from '../../../../packages/contracts/index.ts';
import { checklistApplicabilitySchema, checklistItemFields, checklistRoleEntrySchema, checklistRoleSchema, checklistRolesInUse } from '../../../../packages/contracts/checklist-ops.ts';
import { DEFAULT_BIDDER_ALIASES, summarizeTrialReport } from '../../../../packages/contracts/tender.ts';
import type { ChecklistModule, OwnerRule, ReviewItem, TenderRuleSet } from '../../../../packages/contracts/tender.ts';
import { DEFAULT_RULES } from './default-rules.ts';
import { DEFAULT_GUARDS, LEGACY_DEFAULT_ITEMS } from './default-checklist.ts';
import { DEFAULT_LOCKED, type ModelCall } from './judge.ts';
import { defaultModules, legacyCheckText, upgradeChecklist, upgradeSubcategoryIds, type LegacyItem } from './checklist-migration.ts';
import { checklistItemHash, compileChecklistItem, compiledRedLineSchema, riskLevelSchema } from './checklist-redlines.ts';
import { getTrialReport, requiresCurrentTrialLogic } from './checklist-trial-reports.ts';

/** 规则存储：documents 表 tender_rules/active 存当前版本，tender_rules_history/v{n} 留每次保存的快照。 */
const ACTIVE = 'active';

const id = z.string().min(1).max(60);
const label = z.string().min(1, '名称不能为空').max(80);
const words = z.array(z.string().min(1).max(120)).max(200);
const category = id;
const role = checklistRoleSchema;
const regex = z.string().min(1, '正则不能为空').max(600).superRefine((s, ctx) => {
  try { new RegExp(s, 'iu'); } catch (e) { ctx.addIssue({ code: 'custom', message: `正则无效：${s}（${(e as Error).message}）` }); }
});

/** 强制项和风险规则可以只填关键词，正则留空 */
const optionalRegex = z.string().max(600).superRefine((s, ctx) => {
  if (!s) return;
  try { new RegExp(s, 'iu'); } catch (e) { ctx.addIssue({ code: 'custom', message: `正则无效：${s}（${(e as Error).message}）` }); }
});
const needsMatcher = (r: { label: string; pattern: string; keywords?: string[] }, ctx: z.RefinementCtx) => {
  if (!r.pattern.trim() && !(r.keywords || []).some((k) => k.trim())) ctx.addIssue({ code: 'custom', message: `规则「${r.label}」至少要填一个关键词` });
};

export const reviewItemSchema = z.object({
  id, moduleId: id, subcategoryId: id.optional(), name: label, ask: z.string().max(4000),
  owner: role.optional(), supporters: z.array(role).max(10), typicalResponses: words, terms: words, enabled: z.boolean(),
  applicability: checklistApplicabilitySchema.optional(),
  ...checklistItemFields.pick({ points: true, defaultLevel: true, firstRound: true }).shape,
  redLines: z.array(z.object({ id, text: z.string().min(1).max(600).refine((text) => Boolean(text.trim()), '红线描述不能为空'), level: riskLevelSchema,
    compiled: compiledRedLineSchema.optional(), compiledText: z.string().max(600).optional() })).max(50),
});

export const ruleSetSchema = z.object({
  roles: z.array(checklistRoleEntrySchema).max(200).optional(),
  bidderAliases: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
  version: z.number().int().min(0),
  fileRoles: z.array(z.object({
    id, label, enabled: z.boolean(), precedence: z.number().min(0).max(100), extractClauses: z.boolean(),
    role: z.enum(['notice', 'itb', 'contract', 'technical_spec', 'amendment', 'clarification', 'boq', 'drawing', 'form', 'integrity', 'result', 'reference', 'other']),
    namePatterns: z.array(regex).max(50), contentKeywords: words,
  })),
  headings: z.array(z.object({ id, label, pattern: regex, level: z.number().int().min(1).max(4), enabled: z.boolean() })),
  categories: z.array(z.object({ id, label, category, keywords: words, weight: z.number().min(0).max(10), enabled: z.boolean() })),
  mandatory: z.array(z.object({ id, label, pattern: optionalRegex, keywords: words.optional(), strength: z.enum(['prohibited', 'mandatory', 'required', 'recommended']), enabled: z.boolean() }).superRefine(needsMatcher)),
  fields: z.array(z.object({
    id, label, key: z.string().regex(/^[a-z][a-z0-9_]*$/, '字段 key 只能用小写字母、数字、下划线'), pattern: regex,
    normalize: z.enum(['number', 'date', 'text']), unit: z.string().max(20).optional(), checkConflict: z.boolean(), enabled: z.boolean(),
  }).superRefine((f, ctx) => {
    if (!/\((?!\?)/.test(f.pattern)) ctx.addIssue({ code: 'custom', message: `字段「${f.label}」的正则需要一个捕获组 (...) 作为取值` });
  })),
  risks: z.array(z.object({ id, label, pattern: optionalRegex, keywords: words.optional(), severity: z.enum(['high', 'medium', 'low']), category, advice: z.string().max(300), enabled: z.boolean() }).superRefine(needsMatcher)),
  options: z.object({
    minCharsPerPage: z.number().int().min(0).max(2000),
    maxPagesPerFile: z.number().int().min(1).max(2000),
    clauseMinLength: z.number().int().min(4).max(400),
    clauseMaxLength: z.number().int().min(80).max(4000),
    minCategoryScore: z.number().min(0).max(50),
  }),
  judge: z.object({
    enabled: z.boolean(),
    prompt: z.string().min(1, '提示词不能为空').max(8000),
    policies: z.array(z.string().min(1).max(300)).max(100),
    examples: z.array(z.object({
      id, text: z.string().min(1, '示例原文不能为空').max(1200), isRequirement: z.boolean(), category: category.optional(),
      strength: z.enum(['prohibited', 'mandatory', 'required', 'recommended']).optional(), note: z.string().max(300).optional(), enabled: z.boolean(),
    })).max(200),
    batchSize: z.number().int().min(1).max(100),
    concurrency: z.number().int().min(1).max(20),
    minConfidence: z.number().min(0).max(1),
    locked: z.string().min(1, '锁定段不能为空').max(8000).refine((s) => s.includes('"results"'), '锁定段的输出格式里必须保留 "results" 结构，程序靠它解析结果').optional(),
  }),
  modules: z.array(z.object({
    id, name: label, order: z.number().int().min(0), builtin: z.boolean(),
    defaults: z.object({ owner: role, supporters: z.array(role).max(10), reviewer: role, dueOffsetDays: z.number().int().min(0).max(365) }),
    subcategories: z.array(z.object({ id, name: label })).max(200),
    deliverables: z.array(z.object({ id, name: label, mode: z.enum(['carry', 'always', 'when-related']), owner: role })).max(200),
  })).max(200),
  items: z.array(reviewItemSchema).max(200),
  guards: z.object({
    mustWords: z.array(z.object({ id, word: z.string().min(2, '必查词至少 2 个字').max(60), level: z.enum(['prohibited', 'mandatory', 'risk']), category: category.optional(), source: z.string().max(80).optional(), enabled: z.boolean() })).max(300),
    standards: z.array(z.object({ id, code: z.string().min(2).max(40), status: z.enum(['have', 'missing', 'version']), expires: z.string().max(20).optional(), note: z.string().max(200).optional() })).max(300),
  }).optional(),
});

type StoredRules = Omit<TenderRuleSet, 'modules' | 'items' | 'roles'> & {
  roles?: TenderRuleSet['roles']; legacyTrialItemIds?: string[];
  owners?: OwnerRule[]; modules?: ChecklistModule[]; items?: ReviewItem[] | LegacyItem[];
};

export function upgrade(rules: StoredRules): TenderRuleSet {
  const { owners, modules, items, roles, legacyTrialItemIds: _legacy, ...rest } = rules;
  const checklist = modules && items ? items as ReviewItem[] : upgradeChecklist((items as LegacyItem[]) ?? LEGACY_DEFAULT_ITEMS);
  const rename = (code: string) => code === 'BSD' ? 'BSPD' : code;
  const checklistModules = (modules ?? defaultModules(owners)).map((module) => ({
    ...module,
    defaults: { ...module.defaults, owner: rename(module.defaults.owner), reviewer: rename(module.defaults.reviewer), supporters: [...new Set(module.defaults.supporters.map(rename))] },
    deliverables: module.deliverables.map((item) => ({ ...item, owner: rename(item.owner) })),
  }));
  const checklistItems = checklist.map((item) => {
    // 读取旧快照时只保留当前支持的字段，避免用新版校验拒绝已存数据。
    const fields = Object.fromEntries(Object.entries(item).filter(([key]) => Object.hasOwn(reviewItemSchema.shape, key))) as ReviewItem;
    return { ...fields, owner: item.owner === undefined ? undefined : rename(item.owner), supporters: [...new Set(item.supporters.map(rename))] };
  });
  const activeRoles = new Map((roles ?? DEFAULT_RULES.roles.filter(({ code }) => ['SLS', 'PM', 'SC', 'QA', 'AMD', 'BSPD'].includes(code)))
    .map((role) => [rename(role.code), { ...role, code: rename(role.code) }]));
  for (const code of checklistRolesInUse({ modules: checklistModules, items: checklistItems })) {
    if (!activeRoles.has(code)) activeRoles.set(code, { code, label: '' });
  }
  const publicationField = DEFAULT_RULES.fields.find((field) => field.key === 'published');
  const fields = publicationField && !rest.fields.some((field) => field.key === 'published')
    ? [...rest.fields, structuredClone(publicationField)]
    : rest.fields;
  return {
    ...rest, fields, ...upgradeSubcategoryIds({ modules: checklistModules, items: checklistItems }), roles: [...activeRoles.values()],
    judge: rules.judge ? { ...rules.judge, locked: rules.judge.locked || DEFAULT_LOCKED } : structuredClone(DEFAULT_RULES.judge),
    guards: rules.guards ?? structuredClone(DEFAULT_GUARDS),
    bidderAliases: rules.bidderAliases ?? [...DEFAULT_BIDDER_ALIASES],
  };
}

function seedDefault(): TenderRuleSet {
  return structuredClone({ ...DEFAULT_RULES, guards: DEFAULT_GUARDS, bidderAliases: [...DEFAULT_BIDDER_ALIASES], version: 1, updatedAt: now(), updatedBy: '系统默认' });
}

const defaultChecks = new Map(LEGACY_DEFAULT_ITEMS.map((item) => [item.id, new Map(item.checks.map((check) => [check.id, legacyCheckText(check)]))]));
const defaultItems = new Map(upgradeChecklist(LEGACY_DEFAULT_ITEMS).map((item) => [item.id, item]));
function refreshDefaultRedLineText(rules: TenderRuleSet, baseline: TenderRuleSet = rules): TenderRuleSet {
  const baselineItems = new Map(baseline.items.map((item) => [item.id, item]));
  return { ...rules, items: rules.items.map((item) => {
    const previous = baselineItems.get(item.id);
    const defaults = defaultItems.get(item.id);
    if (!previous || !defaults) return item;
    return { ...item, redLines: item.redLines.map((line) => {
      const oldText = defaultChecks.get(item.id)?.get(line.id);
      const factory = defaults.redLines.find((entry) => entry.id === line.id);
      const original = previous.redLines.find((entry) => entry.id === line.id);
      if (!oldText || !factory?.compiled || !original || line.text !== oldText || line.compiledText !== oldText ||
        original.text !== oldText || original.compiledText !== oldText || original.level !== factory.level) return line;
      const compiled = JSON.parse(JSON.stringify(factory.compiled));
      if (!isDeepStrictEqual(original.compiled, compiled) || !isDeepStrictEqual(line.compiled, compiled)) return line;
      return { ...line, text: factory.text, compiledText: factory.text };
    }) };
  }) };
}

export function getRules(): TenderRuleSet {
  const cur = get<StoredRules>('tender_rules', ACTIVE);
  if (cur) {
    const rules = upgrade(cur);
    return cur.version === 1 && cur.updatedBy === '系统默认' ? refreshDefaultRedLineText(rules) : rules;
  }
  const seeded = seedDefault();
  writeVersion(seeded);
  return seeded;
}

type DraftState = { draft: TenderRuleSet | null; draftRev: number; replacedItemIds?: string[] };
type StoredDraftState = Omit<DraftState, 'draft'> & { draft: StoredRules | null; legacyDraftItemIds?: string[] };

function readChecklistDraft(): StoredDraftState {
  return get<StoredDraftState>('tender_rules', 'draft') ?? { draft: null, draftRev: 0 };
}

function rawLegacyItemIds(rules: StoredRules | null | undefined): string[] {
  if (!rules?.modules) return [];
  return (rules.items ?? []).filter((item) => 'dedupe' in item && item.dedupe != null).map(({ id }) => id);
}

function storedLegacyTrialItemIds(stored: StoredRules | undefined, rules: TenderRuleSet): string[] {
  if (!stored) return [];
  if (stored.legacyTrialItemIds) return stored.legacyTrialItemIds;
  const ids = new Set(rawLegacyItemIds(stored));
  // A deployed reader could already have published a cleaned copy. Recover only
  // contiguous, identical items so a deleted or reused ID cannot inherit a marker.
  const unchanged = new Map(rules.items.map((item) => [item.id, checklistItemHash(item)]));
  for (let version = stored.version - 1; unchanged.size && version > 0; version--) {
    const previous = get<StoredRules>('tender_rules_history', `v${version}`);
    if (!previous || previous.legacyTrialItemIds) break;
    const historical = new Map(upgrade(previous).items.map((item) => [item.id, checklistItemHash(item)]));
    for (const [id, hash] of unchanged) {
      if (historical.get(id) !== hash) unchanged.delete(id);
    }
    for (const id of rawLegacyItemIds(previous)) {
      if (unchanged.has(id)) ids.add(id);
    }
  }
  return [...ids];
}

function activeLegacyTrialItemIds(active: TenderRuleSet): string[] {
  return storedLegacyTrialItemIds(get<StoredRules>('tender_rules', ACTIVE), active);
}

function draftLegacyItemIds(state: StoredDraftState): string[] {
  return [...new Set([...(state.legacyDraftItemIds ?? []), ...rawLegacyItemIds(state.draft)])];
}

export function checklistLegacyTrialItemIds(active: TenderRuleSet, draft: { items: readonly ReviewItem[] } = active): string[] {
  const state = readChecklistDraft();
  const ids = new Set([
    ...activeLegacyTrialItemIds(active),
    ...(state.draft?.version === active.version ? draftLegacyItemIds(state) : []),
  ]);
  return draft.items.filter(({ id }) => ids.has(id)).map(({ id }) => id);
}

export function getChecklistDraft(): DraftState {
  const { draft: stored, legacyDraftItemIds: _legacy, ...state } = readChecklistDraft();
  if (!stored) return { ...state, draft: null };
  const active = get<StoredRules>('tender_rules', ACTIVE);
  const draft = upgrade(stored);
  if (active?.updatedBy !== '系统默认' || active.version !== 1 || draft.version !== active.version) return { ...state, draft };
  return { ...state, draft: refreshDefaultRedLineText(draft, upgrade(active)) };
}
export function checklistTrialSummaries(items: readonly ReviewItem[]) {
  const active = getRules();
  const legacyIds = new Set(checklistLegacyTrialItemIds(active, { items }));
  return Object.fromEntries(items.flatMap((item) => {
    const report = getTrialReport(item.id, checklistItemHash(item), requiresCurrentTrialLogic(item, legacyIds));
    return report ? [[item.id, summarizeTrialReport(report)] as const] : [];
  }));
}

export function checklistUnverifiedItems(active: TenderRuleSet): Record<string, number> {
  const legacyIds = new Set(activeLegacyTrialItemIds(active));
  const versions = [active, ...list<TenderRuleSet>('tender_rules_history')
    .filter((version) => version.forced && version.version < active.version)
    .sort((a, b) => b.version - a.version)];
  const pending = new Map(active.items.filter((item) => item.enabled).map((item) => [item.id, item]));
  const result = new Map<string, number>();
  for (const version of versions) {
    if (!version.forced) continue;
    const unverified = new Set([...version.forced.untrialed, ...version.forced.failed]);
    for (const item of version.items) {
      if (!unverified.has(item.id)) continue;
      const current = pending.get(item.id);
      const hash = checklistItemHash(item);
      if (!current || hash !== checklistItemHash(current)) continue;
      pending.delete(item.id);
      const trial = getTrialReport(item.id, hash, requiresCurrentTrialLogic(current, legacyIds));
      if (trial?.itemHash !== hash || !trial.passed) result.set(item.id, version.version);
    }
  }
  return Object.fromEntries(result);
}

const invalid = (message: string) => new AppError('INVALID_ARGUMENT', message, 400);
const conflict = (message: string) => new AppError('CONFLICT', message, 409);
function requireDraftRev(revision: number) {
  const state = getChecklistDraft();
  if (state.draftRev !== revision) throw conflict('草稿已被别人改过，请刷新');
  return state;
}

function validateRules(rules: TenderRuleSet, forPublish = false) {
  const unique = (ids: string[], message: string) => {
    if (new Set(ids).size !== ids.length) throw invalid(message);
  };
  unique([rules.fileRoles, rules.headings, rules.categories, rules.mandatory, rules.fields, rules.risks].flatMap((group) => group.map((r) => r.id)), '规则编号重复，请检查后保存');
  if (rules.options.clauseMinLength >= rules.options.clauseMaxLength) throw invalid('条款最短长度必须小于最长长度');
  const modules = new Map(rules.modules.map((m) => [m.id, m]));
  const codes = rules.roles.map(({ code }) => code);
  unique(codes, '角色代码重复，请检查后保存');
  const unknown = checklistRolesInUse(rules).find((code) => !codes.includes(code));
  if (unknown) throw invalid(`角色「${unknown}」仍被审查项或模块引用，不能移除`);
  unique(rules.modules.map((m) => m.id), '模块编号重复，请检查后保存');
  unique(rules.items.map((i) => i.id), '审查项编号重复，请检查后保存');
  unique(rules.modules.flatMap((m) => m.subcategories.map((s) => s.id)), '子类别编号重复，请检查后保存');
  for (const m of rules.modules) {
    unique(m.deliverables.map((d) => d.id), `「${m.name}」里有重复的交付物编号`);
    if (!forPublish) continue;
    if (m.deliverables.filter((d) => d.mode === 'carry').length !== 1) throw invalid(`「${m.name}」需要且只能有一个承接交付物`);
    const names = rules.items.filter((i) => i.moduleId === m.id).map((i) => i.name.trim().normalize('NFKC').toLowerCase());
    unique(names, `「${m.name}」里有重名的审查项，请修改名称`);
  }
  for (const item of rules.items) {
    const module = modules.get(item.moduleId);
    if (!module || (item.subcategoryId && !module.subcategories.some((s) => s.id === item.subcategoryId))) throw invalid(`请选择「${item.name}」所属的模块和子类别`);
    unique(item.redLines.map((line) => line.id), `「${item.name}」有重复的红线编号`);
  }
}

function requireAliasAdmin(user: User, current: TenderRuleSet, next: Pick<TenderRuleSet, 'bidderAliases'>) {
  if (user.role !== 'admin' && !isDeepStrictEqual(current.bidderAliases ?? DEFAULT_BIDDER_ALIASES, next.bidderAliases ?? DEFAULT_BIDDER_ALIASES)) {
    throw new AppError('FORBIDDEN', '只有管理员可以修改我方在招标文件中的叫法', 403);
  }
}

export async function saveChecklistDraft(user: User, body: { baseVersion: number; draftRev: number; rules: unknown }, call?: ModelCall, importMode?: 'merge' | 'replace'): Promise<DraftState & { draft: TenderRuleSet }> {
  const state = requireDraftRev(body.draftRev);
  const cur = getRules();
  if (body.baseVersion !== cur.version) throw conflict('已发布的规则有更新，请刷新后再保存');
  const parsed = ruleSetSchema.parse(body.rules);
  const priorRules = state.draft ?? cur;
  const priorRoles = priorRules.roles;
  const bidderAliases = parsed.bidderAliases === undefined ? priorRules.bidderAliases : [...new Set(parsed.bidderAliases)];
  requireAliasAdmin(user, priorRules, { bidderAliases });
  const draft: TenderRuleSet = { ...parsed, roles: parsed.roles ?? priorRoles, bidderAliases, version: cur.version, updatedAt: now(), updatedBy: user.name };
  const additionsOnly = importMode && priorRoles.every((role) => draft.roles.some((next) => isDeepStrictEqual(role, next)));
  if (!isDeepStrictEqual(draft.roles, priorRoles) && user.role !== 'admin' && !additionsOnly)
    throw new AppError('FORBIDDEN', '只有管理员可以编辑角色字典', 403);
  if ((draft.judge.locked ?? '') !== (cur.judge.locked ?? '') && user.role !== 'admin') throw new AppError('FORBIDDEN', '安全约束、适用方、输出格式只有管理员能改', 403);
  validateRules(draft);
  const prior = new Map((state.draft?.items ?? cur.items).map((item) => [item.id, item]));
  draft.items = await Promise.all(draft.items.map((item) => compileChecklistItem(item, prior.get(item.id), call)));
  requireDraftRev(body.draftRev);
  if (getRules().version !== cur.version) throw conflict('已发布的规则有更新，请刷新后再保存');
  const draftIds = new Set(draft.items.map(({ id }) => id));
  const priorReplacedIds = state.draft?.version === cur.version ? state.replacedItemIds ?? [] : [];
  const replacedItemIds = (importMode === 'replace' ? cur.items.map(({ id }) => id) : priorReplacedIds)
    .filter((id) => !draftIds.has(id));
  const next = { draft, draftRev: state.draftRev + 1, ...(replacedItemIds.length ? { replacedItemIds } : {}) };
  const stored = readChecklistDraft();
  const legacyDraftItemIds = stored.draft?.version === cur.version ? draftLegacyItemIds(stored).filter((id) => draftIds.has(id)) : [];
  put('tender_rules', 'draft', { ...next, ...(legacyDraftItemIds.length ? { legacyDraftItemIds } : {}) });
  return next;
}

export function discardChecklistDraft(revision?: number) {
  const state = revision === undefined ? getChecklistDraft() : requireDraftRev(revision);
  const next = { draft: null, draftRev: state.draftRev + 1 };
  put('tender_rules', 'draft', next);
  return next;
}

function validateItemRemoval(cur: TenderRuleSet, draft: TenderRuleSet, replacedItemIds: readonly string[]) {
  const nextIds = new Set(draft.items.map((item) => item.id));
  const removed = cur.items.filter((item) => !nextIds.has(item.id) && !replacedItemIds.includes(item.id));
  if (removed.length) throw invalid(`请停用审查项以保留历史记录：${removed.map((item) => item.name).join('、')}`);
}

function validateTrials(cur: TenderRuleSet, draft: TenderRuleSet, legacyIds: ReadonlySet<string>) {
  const before = new Map(cur.items.map((item) => [item.id, checklistItemHash(item)]));
  const missing: string[] = [], failed: string[] = [], noSample: string[] = [];
  for (const item of draft.items) {
    const hash = checklistItemHash(item);
    if (before.get(item.id) === hash && !legacyIds.has(item.id)) continue;
    const trial = getTrialReport(item.id, hash, requiresCurrentTrialLogic(item, legacyIds));
    if (trial?.itemHash !== hash) missing.push(item.id);
    else if (!trial.passed) failed.push(item.id);
    else if (trial.noSample) noSample.push(item.id);
  }
  return { missing, failed, noSample };
}

export class ChecklistTrialConflict extends AppError {
  constructor(message: string, public readonly trials: ReturnType<typeof validateTrials>) {
    super('CONFLICT', message, 409);
  }
}

function writeVersion(next: TenderRuleSet, clearDraftRev?: number, legacyTrialItemIds: string[] = []) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const stored = { ...next, legacyTrialItemIds };
    put('tender_rules', ACTIVE, stored);
    put('tender_rules_history', `v${next.version}`, stored);
    if (clearDraftRev !== undefined) put('tender_rules', 'draft', { draft: null, draftRev: clearDraftRev });
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function publishChecklistDraft(user: User, body: { draftRev: number; note?: string; override?: { reason: string; acceptUntrialed?: boolean } }) {
  const { draft, draftRev, replacedItemIds } = requireDraftRev(body.draftRev);
  if (!draft) throw conflict('当前没有草稿，请先暂存');
  const cur = getRules();
  if (draft.version !== cur.version) throw conflict('已发布的规则有更新，请刷新后再保存草稿');
  requireAliasAdmin(user, cur, draft);
  if ((draft.judge.locked ?? '') !== (cur.judge.locked ?? '') && user.role !== 'admin') throw new AppError('FORBIDDEN', '安全约束、适用方、输出格式只有管理员能改', 403);
  validateRules(draft, true);
  validateItemRemoval(cur, draft, replacedItemIds ?? []);
  const legacyIds = new Set(checklistLegacyTrialItemIds(cur, draft));
  const trials = validateTrials(cur, draft, legacyIds);
  const { missing, failed } = trials;
  const reason = body.override?.reason.trim() ?? '';
  if (missing.length) {
    if (user.role !== 'admin' || body.override?.acceptUntrialed !== true) {
      throw new ChecklistTrialConflict('请先试跑这些审查项的当前草稿，或由管理员确认强制发布', trials);
    }
    if (Array.from(reason).length < 10) throw new ChecklistTrialConflict('强制发布理由至少填写 10 个字', trials);
  } else if (failed.length && !reason) {
    throw new ChecklistTrialConflict('以下审查项的试跑未通过，请填写发布理由', trials);
  }
  const at = now();
  const forced = missing.length || failed.length
    ? { by: user.name, at, reason, untrialed: missing, failed }
    : undefined;
  const reasonLabel = missing.length ? '强制发布理由' : '试跑未通过的发布理由';
  const changeNote = [body.note?.trim(), forced && `${reasonLabel}：${reason}`].filter(Boolean).join('\n');
  const next: TenderRuleSet = { ...draft, version: cur.version + 1, updatedAt: at, updatedBy: user.name, changeNote, forced };
  writeVersion(next, draftRev + 1, [...missing, ...failed].filter((id) => legacyIds.has(id)));
  return next;
}

export async function saveRules(user: User, body: unknown) {
  const cur = getRules();
  const version = z.object({ version: z.number().int().min(1) }).parse(body).version;
  if (version !== cur.version) throw conflict(`规则已被他人更新到 v${cur.version}，请刷新后再改`);
  const state = getChecklistDraft();
  if (state.draft) throw conflict('已有暂存草稿，请刷新后继续编辑');
  const input = body as StoredRules;
  const rules = input.modules ? input : { ...cur, ...input, ...upgrade(input) };
  const saved = await saveChecklistDraft(user, { baseVersion: version, draftRev: state.draftRev, rules });
  return publishChecklistDraft(user, { draftRev: saved.draftRev });
}

export function resetRules(user: User): TenderRuleSet {
  const cur = getRules();
  if (user.role !== 'admin' && cur.judge.locked !== DEFAULT_LOCKED) throw new AppError('FORBIDDEN', '当前安全约束由管理员修改过，请由管理员恢复默认', 403);
  const next = { ...seedDefault(), version: cur.version + 1, updatedBy: `${user.name}（恢复默认）` };
  requireAliasAdmin(user, cur, next);
  if (user.role !== 'admin' && !isDeepStrictEqual(cur.roles, next.roles)) throw new AppError('FORBIDDEN', '只有管理员可以恢复含不同角色字典的版本', 403);
  const pendingIds = new Set(activeLegacyTrialItemIds(cur));
  writeVersion(next, undefined, next.items.filter(({ id }) => pendingIds.has(id)).map(({ id }) => id));
  return next;
}

/** 自进化仅发布系统规则。清单内容通过草稿和试跑发布。 */
export function publishRules(by: string, note: string, mutate: (r: TenderRuleSet) => TenderRuleSet): TenderRuleSet {
  const cur = getRules();
  const next = { ...mutate(structuredClone(cur)), version: cur.version + 1, updatedAt: now(), updatedBy: by, changeNote: note };
  delete next.forced;
  if (JSON.stringify([cur.modules, cur.items, cur.roles]) !== JSON.stringify([next.modules, next.items, next.roles])) throw conflict('请将审查清单的改动暂存并试跑后发布');
  writeVersion(next, undefined, activeLegacyTrialItemIds(cur));
  return next;
}

/** 「从原文加词」：把选中的一段原文加进对应的关键词规则（没有就新建一条），直接发布成新版本 */
export type KeywordKind = 'prohibited' | 'mandatory' | 'required' | 'risk';
const KW_LABEL: Record<KeywordKind, string> = { prohibited: '从原文添加的否决词', mandatory: '从原文添加的强制词', required: '从原文添加的一般要求词', risk: '从原文添加的风险词' };
export function addKeyword(user: User, kind: KeywordKind, word: string): TenderRuleSet {
  const w = word.replace(/\s+/g, ' ').trim();
  if (w.length < 2 || w.length > 60) throw new AppError('INVALID_ARGUMENT', '关键词请选 2 到 60 个字', 400);
  const id = `kw-${kind}`;
  return publishRules(user.name, `从原文加词：「${w}」（${KW_LABEL[kind].replace('从原文添加的', '')}）`, (r) => {
    // 否决 / 强制 / 风险词进「兜底规则 · 必查词」；一般要求词仍是系统内部的强制项规则
    if (kind !== 'required') {
      const g = r.guards || structuredClone(DEFAULT_GUARDS);
      if (g.mustWords.some((m) => m.word === w && m.level === kind)) return r;
      return { ...r, guards: { ...g, mustWords: [...g.mustWords, { id: `mw-${Date.now().toString(36)}`, word: w, level: kind, source: `从原文添加 · ${user.name}`, enabled: true }] } };
    }
    const cur = r.mandatory.find((x) => x.id === id) || { id, label: KW_LABEL[kind], pattern: '', keywords: [], strength: kind, enabled: true };
    const next = { ...cur, enabled: true, keywords: [...new Set([...(cur.keywords || []), w])] };
    return { ...r, mandatory: r.mandatory.some((x) => x.id === id) ? r.mandatory.map((x) => (x.id === id ? next : x)) : [...r.mandatory, next] };
  });
}
export function ruleSnapshot(version: number) {
  const saved = get<StoredRules>('tender_rules_history', 'v' + version);
  return saved && upgrade(saved);
}

export function ruleHistory() {
  return list<TenderRuleSet>('tender_rules_history')
    .map((r) => ({ version: r.version, updatedAt: r.updatedAt, updatedBy: r.updatedBy, changeNote: r.changeNote || '', forced: r.forced, policies: r.judge?.policies.length ?? 0, examples: r.judge?.examples.filter((e) => e.enabled).length ?? 0,
      // 版本对比用：口径原文和几项判断参数
      policyList: r.judge?.policies ?? [], batchSize: r.judge?.batchSize, concurrency: r.judge?.concurrency, minConfidence: r.judge?.minConfidence, rules: r.mandatory.length + r.categories.length + r.risks.length + r.fields.length + r.headings.length + r.fileRoles.length }))
    .sort((a, b) => b.version - a.version)
    .slice(0, 30);
}

export function restoreRules(user: User, version: number): TenderRuleSet {
  const stored = get<StoredRules>('tender_rules_history', 'v' + version);
  if (!stored) throw new AppError('NOT_FOUND', `没有 v${version} 的规则快照`, 404);
  const old = upgrade(stored);
  const cur = getRules();
  if (user.role !== 'admin' && old.judge.locked !== cur.judge.locked) throw new AppError('FORBIDDEN', '只有管理员可以恢复含不同安全约束的版本', 403);
  requireAliasAdmin(user, cur, old);
  if (user.role !== 'admin' && !isDeepStrictEqual(cur.roles, old.roles)) throw new AppError('FORBIDDEN', '只有管理员可以恢复含不同角色字典的版本', 403);
  const next: TenderRuleSet = { ...structuredClone(old), forced: undefined, version: cur.version + 1, updatedAt: now(), updatedBy: `${user.name}（回滚到 v${version}）` };
  const pendingIds = new Set([...activeLegacyTrialItemIds(cur), ...storedLegacyTrialItemIds(stored, old)]);
  writeVersion(next, undefined, next.items.filter(({ id }) => pendingIds.has(id)).map(({ id }) => id));
  return next;
}
