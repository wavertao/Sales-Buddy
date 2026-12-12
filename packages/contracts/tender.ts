/**
 * 标书解析（招标文件整包 → 拆标分解表）共享类型。
 *
 * 流水线五步：文件抽取 → 文件角色识别 → 章节切分 → 条款打标（分类 / 强制项 / 风险 / 字段）→ 包级汇总
 * （修订覆盖、字段矛盾、拆标分解表）。每一步用到的判定都来自 TenderRuleSet，规则在「规则配置」页维护。
 */

export const BUILTIN_MODULES = ['technical', 'delivery', 'price', 'commercial', 'quality', 'aftersales'] as const;
export type TenderCategory = string;
const MODULE_LABELS = ['技术', '交付', '价格', '商务', '质量', '售后'];
export const TENDER_CATEGORIES: { key: TenderCategory; label: string }[] = [
  ...BUILTIN_MODULES.map((key, index) => ({ key, label: MODULE_LABELS[index] })),
  { key: 'deviation', label: '偏差' },
  { key: 'unassigned', label: '未归类' },
];
export function tenderCategoryLabel(id: string, modules: ChecklistModule[] = []): string {
  return modules.find((module) => module.id === id)?.name
    ?? TENDER_CATEGORIES.find((module) => module.key === id)?.label
    ?? id;
}

/** 文件角色：决定文件在包内的效力顺序（澄清 > 修订 > 正文）以及是否参与条款抽取。 */
export type FileRole =
  | 'notice' | 'itb' | 'contract' | 'technical_spec' | 'amendment' | 'clarification'
  | 'boq' | 'drawing' | 'form' | 'integrity' | 'result' | 'reference' | 'other';

export type Severity = 'high' | 'medium' | 'low';
export type Strength = 'prohibited' | 'mandatory' | 'required' | 'recommended';
export type TeamRole = string;
export interface ChecklistRole { code: TeamRole; label: string }
export const TENDER_PROJECT_TYPES = ['EPC', '仅供货', '纯设备', 'LTSA·运维'] as const;
export type TenderProjectType = (typeof TENDER_PROJECT_TYPES)[number];
export type ChecklistApplicability = '全部' | TenderProjectType;

export interface FileRoleRule {
  id: string; role: FileRole; label: string;
  /** 文件名正则（不区分大小写），命中一次 +3 分 */
  namePatterns: string[];
  /** 前两页内容关键词，每命中一个 +1 分 */
  contentKeywords: string[];
  /** 效力顺序，数字越大越优先（同一条款被多个文件提到时，以高者为准） */
  precedence: number;
  /** 是否从该类文件抽取条款进入拆标分解表（图纸、廉洁协议等通常只登记不拆） */
  extractClauses: boolean;
  enabled: boolean;
}
export interface HeadingRule { id: string; label: string; pattern: string; level: number; enabled: boolean }
export interface CategoryRule { id: string; category: TenderCategory; label: string; keywords: string[]; weight: number; enabled: boolean }
/** 强制项 / 风险规则：日常只填关键词（keywords），正则（pattern）放在「高级」里；两者都填时任一命中即算命中 */
export interface MandatoryRule { id: string; label: string; pattern: string; keywords?: string[]; strength: Strength; enabled: boolean }
export interface FieldRule {
  id: string; key: string; label: string;
  /** 正则，第 1 个捕获组为值 */
  pattern: string;
  normalize: 'number' | 'date' | 'text';
  unit?: string;
  /** 字段值在不同文件间不一致时是否报矛盾 */
  checkConflict: boolean;
  enabled: boolean;
}
export interface RiskRule { id: string; label: string; pattern: string; keywords?: string[]; severity: Severity; category: TenderCategory; advice: string; enabled: boolean }

/**
 * 关键词转正则，给不会写正则的人用：特殊符号一律转义；空格匹配任意空白；
 * * 是通配，匹配最多 20 个字符（「不低于 *天」）；以英文字母开头 / 结尾的词加词边界（cell 不命中 cancellation）。
 * 页面上展示自动生成的正则，解析时用同一个函数。
 */
export function keywordsPattern(words: string[]): string {
  const one = (w: string) => {
    // 通配两边的空格不强求（「不低于 *天」也命中「不低于5天」）
    const body = w.trim().replace(/\s*\*\s*/g, '*').replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+').replace(/\*/g, '.{0,20}?');
    return (/^[A-Za-z0-9]/.test(w.trim()) ? '\\b' : '') + body + (/[A-Za-z0-9]$/.test(w.trim()) ? '\\b' : '');
  };
  const parts = words.map((w) => w.trim()).filter(Boolean).map(one);
  return parts.length ? `(?:${parts.join('|')})` : '';
}
/** 一条强制项 / 风险规则最终用来匹配的正则：关键词和高级正则合在一起 */
export const rulePattern = (r: { pattern: string; keywords?: string[] }) => [r.pattern.trim(), keywordsPattern(r.keywords || [])].filter(Boolean).join('|');
export interface OwnerRule { category: TenderCategory; role: TeamRole; reviewer: TeamRole; dueOffsetDays: number }
/** 模型判断的标注示例：模型照着这些判断同类条款。 */
export interface JudgeExample {
  id: string; text: string; isRequirement: boolean;
  category?: TenderCategory; strength?: Strength; note?: string; enabled: boolean;
}
/** 模型判断配置：和规则同一个版本，一起保存、试跑、回滚。 */
export interface JudgeConfig {
  enabled: boolean;
  prompt: string;
  /** 公司口径，每条一句，如「质保超过 10 年算高风险」 */
  policies: string[];
  examples: JudgeExample[];
  batchSize: number; concurrency: number;
  /** 置信度低于此值的结论标待确认 */
  minConfidence: number;
  /** 锁定段：安全约束、适用方、输出格式。程序依赖输出格式解析结果，只有管理员能改；{{风险名词表}} 处填入风险规则名 */
  locked?: string;
}
export interface TenderOptions {
  /** 每页可抽字符数低于该值视为扫描页 */
  minCharsPerPage: number;
  /** 单文件最多读取页数 */
  maxPagesPerFile: number;
  clauseMinLength: number;
  clauseMaxLength: number;
  /** 分类得分低于此值的条款不进分解表（强制项和风险项除外） */
  minCategoryScore: number;
}
/**
 * 审查项：规则配置的主体，用业务语言写「要审什么、关注什么、什么情况下出什么结论」。
 * AI 判断那半边注入提示词；程序校验那半边由 AI 抽数值、程序比阈值，结论冲突以程序为准。
 */
export type ItemLevel = 'prohibited' | 'high' | 'review';
export interface ProgramCheck {
  id: string;
  /** 要 AI 抽出来的数值名，如「累计上限（占合同价 %）」 */
  field: string; unit?: string;
  /** missing = 找到了这一项但没抽到这个数值 */
  op: '>' | '>=' | '<' | '<=' | 'missing';
  value?: number;
  result: ItemLevel;
}
export type RiskLevel = 'veto' | 'high' | 'medium' | 'low';
export interface RedLine {
  id: string;
  text: string;
  level: RiskLevel;
  compiled?: { mode: 'check'; field: string; unit?: string; op: ProgramCheck['op']; value?: number } | { mode: 'judge' };
  compiledText?: string;
}
export interface GeneralDeliverable { id: string; name: string; mode: 'carry' | 'always' | 'when-related'; owner: TeamRole }
export interface ChecklistModule {
  id: string; name: string; order: number; builtin: boolean;
  defaults: { owner: TeamRole; supporters: TeamRole[]; reviewer: TeamRole; dueOffsetDays: number };
  subcategories: { id: string; name: string }[];
  deliverables: GeneralDeliverable[];
}
export interface ReviewItem {
  applicability?: ChecklistApplicability[];
  points?: string[];
  defaultLevel?: RiskLevel;
  firstRound?: boolean;
  id: string; moduleId: string; subcategoryId?: string;
  name: string; ask: string; owner?: TeamRole; supporters: TeamRole[];
  typicalResponses: string[]; redLines: RedLine[]; terms: string[]; enabled: boolean;
}
export type ChecklistOp =
  | { op: 'addModule'; module: { name: string } }
  | { op: 'addSubcategory'; moduleId: string; name: string }
  | { op: 'addItem'; item: Omit<ReviewItem, 'id'> }
  | { op: 'updateItem'; itemId: string; patch: Partial<Omit<ReviewItem, 'id' | 'redLines'>> }
  | { op: 'addRedLine'; itemId: string; text: string; level: RiskLevel }
  | { op: 'updateRedLine'; itemId: string; redLineId: string; text?: string; level?: RiskLevel }
  | { op: 'removeRedLine'; itemId: string; redLineId: string }
  | { op: 'setTerms'; itemId: string; terms: string[] };

export type Outcome = 'none' | 'normal' | RiskLevel;
export interface TrialRow {
  kind: 'same' | 'extra' | 'missing' | 'wrong';
  clauseKey: string; ref: string; excerpt: string; fileId: string; page: number;
  gold: Outcome; now: Outcome; reason?: string;
}
export interface TrialBid {
  bidId: string; name: string;
  counts: Record<TrialRow['kind'], number>;
  summary: string; rows: TrialRow[];
  /** 本份标书里数值证据仍待人工复核的条款数；有值时不能直接算通过 */
  pending?: number;
}
export interface TrialSuggestion { id: string; text: string; ops: ChecklistOp[] }
export interface TrialReport {
  itemId: string; itemHash: string; at: string; durationMs: number;
  /** 缺省为移除旧归属逻辑前的报告。 */
  logicVersion?: number;
  mode: 'compare' | 'label'; bids: TrialBid[]; suggestions: TrialSuggestion[];
  passed: boolean; blockers: string[];
  noSample?: boolean;
}

export type TrialReportSummary = Pick<TrialReport, 'itemHash' | 'passed' | 'at' | 'noSample'> & { pending?: number };

export function summarizeTrialReport(report: Omit<TrialReportSummary, 'pending'> & {
  bids: readonly Pick<TrialBid, 'pending'>[];
}): TrialReportSummary {
  const pending = report.bids?.reduce((total, bid) => total + (bid.pending ?? 0), 0) ?? 0;
  return { itemHash: report.itemHash, passed: report.passed, at: report.at, noSample: report.noSample,
    ...(pending ? { pending } : {}) };
}

export function needsFullTrial({ enabled, itemHash, publishedHash, legacy, trial }: {
  enabled: boolean; itemHash: string; publishedHash?: string; legacy: boolean;
  trial?: Pick<TrialReportSummary, 'itemHash' | 'passed' | 'pending'>;
}): boolean {
  const current = trial?.itemHash === itemHash ? trial : undefined;
  if (enabled && (current?.pending ?? 0) > 0) return true;
  if (legacy) return !current?.passed;
  return itemHash !== publishedHash && !current;
}

export type FullTrialScope = 'needed' | 'all';
export interface FullTrialSummary {
  draftRev: number; at: string; by: string; bids: { id: string; name: string }[];
  totals: { items: number; passed: number; failed: number; noSample: number };
  byModule: { moduleId: string; name: string; passed: number; failed: number; noSample: number }[];
  issues: { itemId: string; name: string; moduleId: string; extra: number; missing: number; wrong: number; pending?: number }[];
  incompleteBids?: string[];
}
export interface FullTrialJob {
  id: string;
  status: 'running' | 'done' | 'failed' | 'cancelled';
  progress: { bidsDone: number; bidsTotal: number; message: string };
  summary?: FullTrialSummary;
  error?: string;
  actualCalls?: number;
  durationMs?: number;
}

export interface ForcedChecklistPublication {
  by: string; at: string; reason: string; untrialed: string[]; failed: string[];
}

/** 必查词：出现即必须送审，并至少标到指定档位 */
export interface MustWord { id: string; word: string; level: 'prohibited' | 'mandatory' | 'risk'; category?: TenderCategory; source?: string; enabled: boolean }
/** 标准与资质库：标书要求的标准号和我方证书比对 */
export function checklistTrialInput(item: Pick<ReviewItem, 'moduleId' | 'name' | 'ask' | 'terms' | 'enabled' | 'applicability' | 'points'> & { redLines: readonly Pick<RedLine, 'text' | 'level'>[] }) {
  const values: unknown[] = [item.moduleId, item.name, item.ask, item.redLines.map(({ text, level }) => [text, level]), item.terms, item.enabled];
  const scope = item.applicability;
  const types = scope && !scope.includes('全部') ? [...new Set(scope)].sort() : [];
  if (types.length) values.push(types, null);
  if (item.points?.length) values.push({ points: item.points });
  return values;
}

export interface StandardEntry { id: string; code: string; status: 'have' | 'missing' | 'version'; expires?: string; note?: string }
export interface Guards { mustWords: MustWord[]; standards: StandardEntry[] }

export const DEFAULT_BIDDER_ALIASES = ['BESS Supplier', 'BESS Contractor', 'BESS OEM', 'Supplier', 'Contractor（BESS）', 'Respondent', 'Tenderer'] as const;

export interface TenderRuleSet {
  bidderAliases?: string[];
  roles: ChecklistRole[];
  modules: ChecklistModule[];
  items: ReviewItem[];
  /** 程序兜底：必查词、标准库；数据一致性用 fields 里打开「查矛盾」的字段 */
  guards?: Guards;
  version: number; updatedAt: string; updatedBy: string;
  /** 这一版改了什么（采纳改进建议、回滚时写入；手工保存为空） */
  changeNote?: string;
  forced?: ForcedChecklistPublication;
  fileRoles: FileRoleRule[];
  headings: HeadingRule[];
  categories: CategoryRule[];
  mandatory: MandatoryRule[];
  fields: FieldRule[];
  risks: RiskRule[];
  options: TenderOptions;
  judge: JudgeConfig;
}

export type ExtractStatus = 'ok' | 'partial_scanned' | 'scanned' | 'unsupported' | 'error';
export interface ParsedFile {
  id: string; name: string; path: string; ext: string; size: number;
  status: ExtractStatus; note?: string;
  pages: number; textPages: number; chars: number;
  role: FileRole; roleLabel: string; roleScore: number; precedence: number;
  sections: number; clauses: number;
}
export interface FieldHit {
  key: string; label: string; value: string; normalized: string; unit?: string;
  fileId: string; fileName: string; page: number; snippet: string; precedence: number;
}
export interface FieldSummary {
  key: string; label: string; unit?: string;
  /** 按效力顺序取的采用值 */
  value: string; source: string;
  values: { normalized: string; value: string; files: string[] }[];
  status: 'single' | 'consistent' | 'multiple' | 'overridden' | 'conflict';
}
export interface OverrideLink {
  fileId: string; fileName: string; role: FileRole; page: number;
  ref: string; snippet: string;
  /** 被修订的原条款（能定位到时） */
  target?: { fileName: string; section: string; page: number };
}
/**
 * 客户需求的两项确认（参照海外 BESS DOR Master Checklist，做了简化）：
 * - 有效性：拆解阶段由 BSPD 确认。不适用要写原因（原来的「不是要求」「归他方」并到这里）。
 * - 符合性（能否达成）：执行阶段由交付物主责在待办里填。DOR 的 Not Applicable 由有效性承担。
 */
export type RequirementValidity = 'valid' | 'na' | 'tbc';
export const VALIDITY_LABEL: Record<RequirementValidity, string> = { valid: '有效', na: '不适用', tbc: '待确认' };
export type NaReason = 'not_requirement' | 'owner' | 'other_contractor' | 'superseded' | 'out_of_scope';
export const NA_REASON_LABEL: Record<NaReason, string> = {
  not_requirement: '不是要求', owner: '业主责任', other_contractor: '其他承包商', superseded: '已被修订 / 澄清作废', out_of_scope: '不在我方范围',
};
export type Compliance = 'comply' | 'conditional' | 'partial' | 'not_comply' | 'clarify' | 'unverified' | 'pending';
export const COMPLIANCE_LABEL: Record<Compliance, string> = {
  comply: '满足', conditional: '有条件满足', partial: '部分满足', not_comply: '不满足', clarify: '需澄清', unverified: '待验证', pending: '待评估',
};
/** 页面上给交付物主责选的顺序 */
export const COMPLIANCE_OPTIONS: Compliance[] = ['comply', 'conditional', 'partial', 'not_comply', 'clarify', 'unverified', 'pending'];
/** 有条件满足 / 部分满足 / 不满足写偏差说明（有条件满足写前提）；需澄清写澄清问题 */
export const complianceNeedsNote = (c?: Compliance) => (c === 'partial' || c === 'not_comply' || c === 'conditional' ? 'deviation' : c === 'clarify' ? 'clarification' : null);
/** 进偏差表的：有条件满足按偏差项算 */
export const isDeviation = (c?: Compliance) => c === 'conditional' || c === 'partial' || c === 'not_comply';
/** 审查进度由人填写，与能否达成独立 */
export type ReviewProgress = 'todo' | 'reviewing' | 'wait_customer' | 'wait_internal' | 'closed';
export const PROGRESS_LABEL: Record<ReviewProgress, string> = { todo: '未开始', reviewing: '审查中', wait_customer: '等客户', wait_internal: '等内部', closed: '已关闭' };
/** 历史参考：其他投标里同一审查项判过满足 / 有条件满足的记录，GET /tender/history/compliance */
export interface ComplianceHistory { bidId: string; bidName: string; clauseKey: string; refined?: string; compliance: Compliance; deviation?: string; basis?: string; complianceBy?: string; complianceAt?: string }
/** 风险判定标准（014）：AI 只按影响面判，不判我方能不能做到 */
export const RISK_CRITERIA: Record<RiskLevel, string> = {
  veto: '不满足即废标、不予评审、取消资格（红线否决级，或否决条款）',
  high: '影响核心性能指标（容量 / 寿命 / 效率 / 功率 / 可用率）、技术可行性、并网准入，或带来重大成本（违约金、无上限责任、长期担保）或交期风险',
  medium: '影响配置、成本或进度，但属于常规可处理的要求（一般技术参数、常规认证、文件交付、常规商务条款）',
  low: '一般性、程序性要求，对方案和报价影响小',
};
const RISK_ORDER = ['none', 'low', 'medium', 'high', 'veto'] as const;
type BaseRisk = typeof RISK_ORDER[number];

/** 命中否决红线或原文规定否决时优先，否则用审查项默认等级或已有判定的最高等级。 */
export function baseRisk(item: Pick<DecompItem, 'risks' | 'checks'> & Partial<Pick<DecompItem, 'strength'>>, defaultLevel?: RiskLevel): BaseRisk {
  const hits = (item.checks || []).filter((check) => check.hit);
  if (item.strength === 'prohibited' || hits.some((check) => check.level === 'veto')) return 'veto';
  if (defaultLevel) return defaultLevel;
  const levels = [...item.risks.map((risk) => risk.severity), ...hits.map((check) => check.level)];
  return RISK_ORDER.findLast((level) => levels.some((candidate) => candidate === level)) ?? 'none';
}

/** 满足时降低已有风险一档，最低为低；不满足时风险至少为高。 */
export function effectiveRisk(base: BaseRisk, compliance?: Compliance): BaseRisk {
  if (compliance === 'not_comply') return base === 'veto' ? 'veto' : 'high';
  if (base !== 'none' && compliance === 'comply') return RISK_ORDER[Math.max(1, RISK_ORDER.indexOf(base) - 1)];
  return base;
}
/** 没确认过的旧数据：applicable=false 或归他方视为不适用，待确认视为待确认，其余按有效 */
export function validityOf(it: { validity?: RequirementValidity; applicable?: boolean; party?: string; needsReview?: boolean }): RequirementValidity {
  if (it.validity) return it.validity;
  if (it.applicable === false || it.party === 'owner' || it.party === 'other') return 'na';
  return it.needsReview ? 'tbc' : 'valid';
}
/** 每条需求上的确认信息；后端 012 落库 */
export interface RequirementConfirm {
  validity?: RequirementValidity; naReason?: NaReason; validityBy?: string; validityAt?: string;
  compliance?: Compliance; deviation?: string; clarification?: string; complianceBy?: string; complianceAt?: string;
  /** 选填依据、审查进度、风险基准与调整结果 */
  basis?: string; reviewProgress?: ReviewProgress; riskBase?: RiskLevel | 'none'; riskLevel?: RiskLevel | 'none'; riskAdjust?: string;
  /** 整理后的要求：人可改，原文 text 永远不改；没有时用模型的中文要点 */
  refined?: string; refinedBy?: string;
  /** 人工新增的需求（不是从文件解析出来的），出处必填 */
  manual?: boolean;
}
/** 人工新增一条需求：出处必填 */
export interface ManualRequirement {
  workItemKey: string; fileName: string; page: number; section?: string; text: string; refined?: string; strength?: Strength;
}

export const TENDER_REQUIREMENT_TYPE_LABEL = { confirmation: '要求确认', fill: '填报', attachment: '附件' } as const;

interface ClauseTableDetails {
  location?: string;
  /** 完整父条款；仅当保存的条款正文不完整时记录。 */
  sourceClause?: string;
  evidence?: string;
  tags?: string[];
  party?: 'bidder' | 'owner' | 'other';
}

export interface DecompItem extends ClauseTableDetails, RequirementConfirm {
  requirementType?: keyof typeof TENDER_REQUIREMENT_TYPE_LABEL;
  applicable?: boolean;
  alsoInvolved?: string[];
  supporters?: TeamRole[];
  id: string; no: number; category: TenderCategory; title: string; text: string;
  strength?: Strength; risks: { label: string; severity: Severity; advice: string }[];
  fileId: string; fileName: string; fileRole: FileRole; section: string; page: number;
  owner: TeamRole; reviewer: TeamRole; dueDate?: string; score: number;
  /** 本条所在章节被修订 / 澄清文件引用过 */
  amended: boolean;
  /** 由条款正文算出的稳定编号，重传新版后仍能对上 */
  clauseKey?: string;
  /** 归到哪个审查项（审查项 id） */
  reviewItem?: string;
  firstRound?: boolean;
  missingPoints?: string[];
  /** 程序校验和兜底的结果，和 AI 结论并排展示 */
  checks?: { label: string; hit: boolean; level?: RiskLevel | ItemLevel; detail: string }[];
  /** 结论来源：模型、规则，或测试用的确定性判断 */
  source?: JudgeSource;
  /** 模型给出的中文摘要、原文引用、理由、置信度（0–1） */
  summary?: string; quote?: string; reason?: string; confidence?: number;
  needsReview?: boolean; reviewReasons?: string[];
  /** 规则原本的判断，模型改过时用来对照 */
  ruleCategory?: TenderCategory; ruleStrength?: Strength;
  /** 程序校验前的结论，交叉引用项只能用自己的这部分证据 */
  baseStrength?: Strength; baseRisks?: { label: string; severity: Severity; advice: string }[];
  /** 数值证据缺失或无法确认归属，发布前必须人工复核 */
  incompleteNumericEvidence?: boolean;
  /** 人工指定的所属工作项，优先于模型归纳 */
  workItemKey?: string;
}
export type JudgeSource = 'model' | 'rule' | 'mock' | 'human';
export interface CustomerDeliverable {
  id: string;
  name: string;
  source: 'schedule' | 'template' | 'folder' | 'itb';
  fileName?: string;
  section?: string;
  customerFolder?: string;
  customerFileName?: string;
}

/** 工作项：一组服务于同一交付物的要求。model = 模型归纳，fallback = 按「类别 + 文件」兜底分组 */
export interface TenderWorkItem {
  customerDeliverableId?: string;
  key: string; category: TenderCategory; title: string; deliverable: string; owner?: TeamRole;
  suggestedOwner?: TeamRole; ownerReason?: string;
  /** 包含的要求，按 clauseKey 记，改判、重排编号后仍能对上 */
  requirementKeys: string[]; source: 'model' | 'fallback';
  customerFolder?: string; customerFileName?: string;
}
/** 人工改判：同一投标下按 clauseKey 记一条，重传新版后继续生效；也是后续自进化的标准答案。 */
export interface ClauseReview {
  applicable?: boolean;
  isRequirement: boolean; category?: TenderCategory; strength?: Strength; note?: string;
  /** 归他方：业主或其他承包商的责任，移出我方分解表 */
  party?: 'bidder' | 'owner' | 'other';
  /** 移到指定工作项（工作项的 key，即分解条目的 tenderKey） */
  workItemKey?: string;  /** 有效性确认（BSPD）和整理后的要求；validity=na 时等同排除 */
  validity?: RequirementValidity; naReason?: NaReason; refined?: string;
}
export interface TenderFeedback extends ClauseReview {
  bidId: string; clauseKey: string; text: string; fileName: string; section: string;
  before: { isRequirement: boolean; category?: TenderCategory; strength?: Strength; source?: JudgeSource };
  by: string; at: string;
  validityBy?: string; validityAt?: string; refinedBy?: string;
  /** 改判时那次解析用的规则版本和解析编号，按版本统计改判率用；早期记录没有 */
  ruleVersion?: number; runId?: string;
}
export interface JudgeSummary {
  mode: JudgeSource; model?: string | null; candidates: number; batches: number; failedBatches: number;
  cached: number; unverified: number; excluded: number; needsReview: number; note?: string;
}
/** 没进分解表的条款（模型判定不是要求、规则没选中、人工排除），留着供核对和捞回。 */
export interface ExcludedClause extends ClauseTableDetails, RequirementConfirm {
  workItemKey?: string;
  clauseKey: string; text: string; fileId: string; fileName: string; fileRole: FileRole; section: string; page: number; reason: string;
  score: number; amended: boolean; ruleCategory?: TenderCategory; ruleStrength?: Strength;
}
export interface TenderProgress { stage: 'extract' | 'judge' | 'summary'; done: number; total: number; message: string }
export interface TenderJob {
  result?: unknown;
  byUserId?: string;
  id: string; status: 'running' | 'done' | 'failed'; bidId?: string; by: string; packageName: string;
  progress: TenderProgress; runId?: string; error?: string; createdAt: string;
}
export interface TenderParseTiming {
  extractMs: number; splitMs: number; judgeMs: number; groupMs: number; otherMs: number;
}

export interface TenderModelUsage {
  calls: number; retries: number; failedCalls: number;
  inputTokens: number | null; outputTokens: number | null; cachedInputTokens?: number | null;
  usageCoveredCalls?: number; missingUsageCalls?: number; missingCachedInputCalls?: number;
  reasoningTokens?: number | null; missingReasoningCalls?: number;
  reasoningContentCalls?: number; noThinkingRequestedCalls?: number;
  latencyMs: { p50: number; p95: number; max: number };
  promptChars: { avg: number; max: number };
}

export interface TenderSubmission {
  root: string;
  folders: string[];
  templates: { path: string; fileName: string }[];
  evidence?: string;
}

export interface TenderParseResult {
  customerDeliverables?: CustomerDeliverable[];
  submission?: TenderSubmission;
  modules?: { id: string; name: string; order: number }[];
  timing?: TenderParseTiming;
  modelUsage?: TenderModelUsage;
  id: string; packageName: string; source: 'sample' | 'upload'; createdAt: string; durationMs: number;
  ruleVersion: number;
  files: ParsedFile[];
  fields: FieldSummary[];
  overrides: OverrideLink[];
  items: DecompItem[];
  stats: {
    files: number; pages: number; scannedFiles: number; unsupportedFiles: number;
    items: number; mandatory: number; risks: Record<Severity, number>;
    byCategory: Record<TenderCategory, number>; conflicts: number;
  };
  warnings: string[];
  /** 新结果固定为 false，历史结果可为 true，表示当时的分解表已截断。 */
  truncated: boolean;
  /** 旧解析记录没有这一项，视同纯规则 */
  judge?: JudgeSummary;
  /** 应答表（Returnable Schedules）里列出的要交付项，归纳工作项时当骨架 */
  schedules?: string[];
  /** 工作项分组；没有时按「类别 + 文件」分组 */
  workItems?: TenderWorkItem[];
  /** 解析时用的审查项快照（名称、大类），审查结论按它汇总 */
  reviewItems?: { id: string; name: string; category: TenderCategory; owner?: TeamRole }[];
  /** 内容和别的文件完全相同、只解析一次的文件数（多为压缩包里和包外的同一文件） */
  duplicateFiles?: number;
  /** 来自样本库时的样本编号，用来打开原文件；上传的原文件另存在数据目录 */
  sampleId?: string;
}

/** 规则试跑：贴一段文字，看每条规则命中了什么。 */
export interface RulePreviewClause {
  text: string; section: string; category?: TenderCategory; score: number;
  scores: Record<TenderCategory, number>; strength?: Strength; mandatoryRule?: string;
  risks: string[]; fields: { label: string; value: string }[];
}
