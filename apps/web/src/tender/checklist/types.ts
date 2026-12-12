/**
 * 审查清单（新版规则配置）前端类型。
 * 和交接文档 002-v2 第 3、7、8 节的后端合同一致；后端把这些类型落进 packages/contracts/tender.ts 后，
 * 这里改为从合同重新导出即可，页面代码不用动。
 */
/** 角色是可配置的字典（rules.roles），代码只存角色代码。后端还没下发字典时用这份默认值 */
export type Role = string;
export interface RoleDef { code: string; label: string }
export const DEFAULT_ROLES: RoleDef[] = [
  { code: 'BSPD', label: '投标管理（投标管理专员）' }, { code: 'SLS', label: '销售' }, { code: 'SC', label: '解决方案中心 / 技术' },
  { code: 'PM', label: '项目管理与交付' }, { code: 'QA', label: '质量' }, { code: 'AMD', label: '售后' },
  { code: 'DM', label: '' }, { code: 'PMC', label: '' }, { code: 'FNC', label: '财务' }, { code: 'LIP', label: '法务' },
  { code: 'OPS', label: '' }, { code: 'OPS-CM', label: '' }, { code: 'OPS-CCM', label: '' }, { code: 'OPS-OM', label: '' },
  { code: 'CMD', label: '' }, { code: 'SRC', label: '供应链' }, { code: 'SRC-E', label: '' }, { code: 'ESTC', label: '' },
  { code: 'IAD', label: '' }, { code: 'EHS', label: '' }, { code: 'BMS', label: '电池管理部门' },
  { code: 'IT/Cybersecurity', label: '网络安全' }, { code: '全员', label: '所有参与方（仅用于支持人）' },
];
/** 后端还没升级到角色字典时只认这 6 个（BSD 就是 BSPD） */
export const LEGACY_ROLES: RoleDef[] = [
  { code: 'SLS', label: '销售' }, { code: 'PM', label: '项目管理与交付' }, { code: 'SC', label: '解决方案中心 / 技术' },
  { code: 'QA', label: '质量' }, { code: 'AMD', label: '售后' }, { code: 'BSD', label: '投标管理（即 BSPD）' },
];
/** 旧角色代码 → 新代码（BSD 就是 BSPD） */
export const ROLE_ALIAS: Record<string, string> = { BSD: 'BSPD' };
/** 兼容旧引用 */
export const ROLES: string[] = DEFAULT_ROLES.map((r) => r.code);
export const ROLE_NAME: Record<string, string> = Object.fromEntries(DEFAULT_ROLES.map((r) => [r.code, r.label ? `${r.code} ${r.label}` : r.code]));
export const roleText = (code: string, roles: RoleDef[]) => { const r = roles.find((x) => x.code === code); return r?.label ? `${code} · ${r.label}` : code; };

/** 适用项目类型：拆解时标书的项目类型不在范围内，审查项默认判「不适用」 */
export const APPLICABILITY = ['全部', 'EPC', '仅供货', '纯设备', 'LTSA·运维'] as const;
export type Applicability = (typeof APPLICABILITY)[number];

export const BUILTIN_MODULES = ['technical', 'delivery', 'price', 'commercial', 'quality', 'aftersales'] as const;

export type RiskLevel = 'veto' | 'high' | 'medium' | 'low';
export const LEVEL_LABEL: Record<RiskLevel, string> = { veto: '否决', high: '高风险', medium: '中风险', low: '低风险' };
/** 页面下拉只给高 / 中 / 低；已有的否决红线照常显示 */
export const LEVEL_OPTIONS: RiskLevel[] = ['high', 'medium', 'low'];

export interface RedLine {
  id: string; text: string; level: RiskLevel;
  /** 后端生成，页面不展示，原样带回 */
  compiled?: unknown; compiledText?: string;
}
export type DeliverableMode = 'carry' | 'always' | 'when-related';
export const MODE_LABEL: Record<DeliverableMode, string> = { carry: '承接', always: '总是带出', 'when-related': '有相关要求时带出' };
export const MODE_HINT: Record<DeliverableMode, string> = {
  carry: '本模块挂不上交付物的零散要求都挂到这里（每个模块有且只有一个）',
  always: '不管标书写没写都生成',
  'when-related': '本模块有客户要求、但客户没单列时补上',
};
export interface GeneralDeliverable { id: string; name: string; mode: DeliverableMode; owner: Role }
export interface ModuleDefaults { owner: Role; supporters: Role[]; reviewer: Role; dueOffsetDays: number }
export interface ChecklistModule {
  id: string; name: string; order: number; builtin: boolean;
  defaults: ModuleDefaults;
  subcategories: { id: string; name: string }[];
  deliverables: GeneralDeliverable[];
}
export interface CkItem {
  id: string; moduleId: string; subcategoryId?: string;
  name: string; ask: string;
  owner?: Role; supporters: Role[];
  typicalResponses: string[];
  redLines: RedLine[];
  terms: string[];
  enabled: boolean;
  /** 缺省视为「全部」 */
  applicability?: Applicability[];
  /** 审查要点：把一大段审查要求拆成逐条要点，AI 逐点核对（后端 014）；旧数据没有时只有 ask */
  points?: string[];
  /** 默认风险等级：命中红线之外，这个审查项没有别的依据时的影响等级；缺省由 AI 判 */
  defaultLevel?: RiskLevel;
  /** 首轮必审：收到标书后先审这些，列表里排最前 */
  firstRound?: boolean;
}
export interface StandardEntry { id: string; code: string; status: 'have' | 'missing' | 'version'; expires?: string; note?: string }
/** 页面编辑的那部分规则；其余字段（系统设置里的）原样带回，不在这里改 */
export interface Checklist { modules: ChecklistModule[]; items: CkItem[]; standards: StandardEntry[]; roles: RoleDef[]; bidderAliases?: string[] }

// ---------- 试跑 ----------
export type Outcome = 'none' | 'normal' | RiskLevel;
export const OUTCOME_LABEL: Record<Outcome, string> = { none: '没找到', normal: '一般要求', ...LEVEL_LABEL };
export type RowKind = 'same' | 'extra' | 'missing' | 'wrong';
export const KIND_LABEL: Record<RowKind, string> = { same: '一致', extra: '多了', missing: '少了', wrong: '判错' };
export interface TrialRow { kind: RowKind; clauseKey: string; ref: string; excerpt: string; fileId: string; page: number; gold: Outcome; now: Outcome; reason?: string }
export interface TrialBid { bidId: string; name: string; counts: Record<RowKind, number>; summary: string; rows: TrialRow[]; pending?: number }
export interface TrialSuggestion { id: string; text: string; ops: ChecklistOp[] }
export interface TrialReport {
  itemId: string; itemHash: string; at: string; durationMs: number;
  mode: 'compare' | 'label'; bids: TrialBid[]; suggestions: TrialSuggestion[];
  passed: boolean; noSample?: boolean; blockers: string[];
}
export interface TrialBidOption { bidId: string; name: string; approvedAt: string; runId: string; estimatedCandidates?: number }

// ---------- 改动指令（规则助理、导入、试跑建议共用） ----------
export type ChecklistOp =
  | { op: 'addModule'; module: { name: string } }
  | { op: 'addSubcategory'; moduleId: string; name: string }
  | { op: 'addItem'; item: Omit<CkItem, 'id'> }
  | { op: 'updateItem'; itemId: string; patch: Partial<Omit<CkItem, 'id' | 'redLines'>> }
  | { op: 'addRedLine'; itemId: string; text: string; level: RiskLevel }
  | { op: 'updateRedLine'; itemId: string; redLineId: string; text?: string; level?: RiskLevel }
  | { op: 'removeRedLine'; itemId: string; redLineId: string }
  | { op: 'setTerms'; itemId: string; terms: string[] };

export type ChatMsg = { role: 'user' | 'assistant'; content: string; ops?: ChecklistOp[]; applied?: boolean };
