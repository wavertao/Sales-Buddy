/**
 * 审查清单（新版规则配置）前端类型。
 * 和交接文档 002-v2 第 3、7、8 节的后端合同一致；后端把这些类型落进 packages/contracts/tender.ts 后，
 * 这里改为从合同重新导出即可，页面代码不用动。
 */
export const ROLES = ['SLS', 'PM', 'SC', 'QA', 'AMD', 'BSD'] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_NAME: Record<Role, string> = { SLS: 'SLS 销售', PM: 'PM 项目经理', SC: 'SC 方案', QA: 'QA 质量', AMD: 'AMD 商务', BSD: 'BSD 投标支持' };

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
}
export interface StandardEntry { id: string; code: string; status: 'have' | 'missing' | 'version'; expires?: string; note?: string }
/** 页面编辑的那部分规则；其余字段（系统设置里的）原样带回，不在这里改 */
export interface Checklist { modules: ChecklistModule[]; items: CkItem[]; standards: StandardEntry[] }

// ---------- 试跑 ----------
export type Outcome = 'none' | 'normal' | RiskLevel;
export const OUTCOME_LABEL: Record<Outcome, string> = { none: '没找到', normal: '一般要求', ...LEVEL_LABEL };
export type RowKind = 'same' | 'extra' | 'missing' | 'wrong';
export const KIND_LABEL: Record<RowKind, string> = { same: '一致', extra: '多了', missing: '少了', wrong: '判错' };
export interface TrialRow { kind: RowKind; clauseKey: string; ref: string; excerpt: string; fileId: string; page: number; gold: Outcome; now: Outcome; reason?: string }
export interface TrialBid { bidId: string; name: string; counts: Record<RowKind, number>; summary: string; rows: TrialRow[] }
export interface TrialSuggestion { id: string; text: string; ops: ChecklistOp[] }
export interface TrialReport {
  itemId: string; itemHash: string; at: string; durationMs: number;
  mode: 'compare' | 'label'; bids: TrialBid[]; suggestions: TrialSuggestion[];
  passed: boolean; blockers: string[];
}
export interface TrialBidOption { bidId: string; name: string; approvedAt: string; runId: string }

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
