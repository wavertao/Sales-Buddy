import type {
  Applicability, ChatMsg, Checklist, ChecklistModule, ChecklistOp, CkItem, DeliverableMode, ModuleDefaults, RedLine, RiskLevel, Role,
  StandardEntry, TrialBidOption, TrialReport, TrialRow,
} from './types';
import { DEFAULT_ROLES, LEGACY_ROLES, ROLE_ALIAS } from './types';
import { checklistTrialInput, DEFAULT_BIDDER_ALIASES, type ForcedChecklistPublication, type FullTrialJob, type FullTrialScope, type FullTrialSummary } from '../../../../../packages/contracts/tender';

type Api = (path: string, options?: Record<string, unknown>) => Promise<any>;
type Any = any;

export function classifyFullTrialIssues(issues: FullTrialSummary['issues'] = []) {
  return {
    differences: issues.filter(({ extra, missing, wrong }) => extra > 0 || missing > 0 || wrong > 0),
    pending: issues.filter(({ pending }) => (pending ?? 0) > 0),
  };
}

export const uid = (p: string) => `${p}-${Math.random().toString(36).slice(2, 8)}`;
const clone = <T,>(v: T): T => structuredClone(v);

/** 和后端约定的审查项指纹：只算影响解析结果的字段，改主责人、支持人、典型应答不需要重新试跑 */
export async function itemHash(i: CkItem): Promise<string> {
  const raw = JSON.stringify(checklistTrialInput(i));
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 12);
}

/** 校验：每个模块恰好一个承接交付物、模块内审查项不重名。返回给人看的问题列表 */
export function validate(cl: Checklist): string[] {
  const out: string[] = [];
  for (const m of cl.modules) {
    const carry = m.deliverables.filter((d) => d.mode === 'carry').length;
    if (carry !== 1) out.push(`「${m.name}」的一般交付物需要恰好一个「承接」，现在有 ${carry} 个`);
    if (m.deliverables.some((d) => !d.name.trim())) out.push(`「${m.name}」有一般交付物没写名称`);
    const names = cl.items.filter((i) => i.moduleId === m.id).map((i) => i.name.trim());
    const dup = names.find((n, k) => n && names.indexOf(n) !== k);
    if (dup) out.push(`「${m.name}」里有两个审查项都叫「${dup}」`);
    if (names.some((n) => !n)) out.push(`「${m.name}」有审查项没写名称`);
  }
  for (const i of cl.items) if (i.redLines.some((r) => !r.text.trim())) out.push(`「${i.name}」有红线没写内容`);
  const codes = cl.roles.map((r) => r.code.trim());
  if (codes.some((c) => !c)) out.push('角色字典里有角色没写代码');
  const dupRole = codes.find((c, k) => c && codes.indexOf(c) !== k);
  if (dupRole) out.push(`角色字典里「${dupRole}」重复了`);
  const unknown = [...new Set(rolesInUse(cl).filter((c) => !codes.includes(c)))];
  if (unknown.length) out.push(`这些角色不在角色字典里：${unknown.join('、')}`);
  return out;
}

/** 清单里所有被引用的角色代码（审查项主责 / 支持、模块默认分工、一般交付物） */
export function rolesInUse(cl: Pick<Checklist, 'modules' | 'items'>): string[] {
  const out: string[] = [];
  for (const m of cl.modules) {
    out.push(m.defaults.owner, m.defaults.reviewer, ...m.defaults.supporters, ...m.deliverables.map((d) => d.owner));
  }
  for (const i of cl.items) { if (i.owner) out.push(i.owner); out.push(...i.supporters); }
  return out.filter(Boolean);
}
/** 某个角色被哪些地方引用，用于删除角色前提示 */
export function roleUsage(cl: Checklist, code: string): number { return rolesInUse(cl).filter((c) => c === code).length; }

/**
 * 旧代码改成新代码（BSD → BSPD），并保证字典里有被引用的角色。
 * legacy：后端还没有角色字典，只认 6 个固定角色，此时不改代码、字典固定。
 */
export function normalizeRoles(cl: Checklist, legacy = false): Checklist {
  if (legacy) return { ...cl, roles: LEGACY_ROLES };
  const fix = (c: string) => ROLE_ALIAS[c] || c;
  const fixList = (l: string[]) => [...new Set(l.map(fix))];
  const next: Checklist = {
    ...cl,
    modules: cl.modules.map((m) => ({
      ...m,
      defaults: { ...m.defaults, owner: fix(m.defaults.owner), reviewer: fix(m.defaults.reviewer), supporters: fixList(m.defaults.supporters) },
      deliverables: m.deliverables.map((d) => ({ ...d, owner: fix(d.owner) })),
    })),
    items: cl.items.map((i) => ({ ...i, owner: i.owner ? fix(i.owner) : i.owner, supporters: fixList(i.supporters) })),
    roles: (cl.roles?.length ? cl.roles : DEFAULT_ROLES).filter((r) => !ROLE_ALIAS[r.code]),
  };
  const known = new Set(next.roles.map((r) => r.code));
  for (const c of rolesInUse(next)) if (!known.has(c)) { next.roles = [...next.roles, { code: c, label: '' }]; known.add(c); }
  return next;
}

/** 把改动指令应用到清单上；引用不存在的编号的指令跳过并说明原因 */
export function applyOps(cl: Checklist, ops: ChecklistOp[]): { next: Checklist; skipped: string[] } {
  const next = clone(cl);
  const skipped: string[] = [];
  const item = (id: string) => next.items.find((i) => i.id === id);
  for (const o of ops) {
    switch (o.op) {
      case 'addModule': {
        const name = o.module.name.trim();
        if (!name || next.modules.some((m) => m.name === name)) { skipped.push(`模块「${name}」已存在`); break; }
        next.modules.push(newModule(name, next.modules.length));
        break;
      }
      case 'addSubcategory': {
        const m = next.modules.find((x) => x.id === o.moduleId);
        if (!m) { skipped.push('找不到要加子类别的模块'); break; }
        if (!m.subcategories.some((s) => s.name === o.name)) m.subcategories.push({ id: uid('sc'), name: o.name });
        break;
      }
      case 'addItem': {
        if (!next.modules.some((m) => m.id === o.item.moduleId)) { skipped.push(`审查项「${o.item.name}」的模块不存在`); break; }
        next.items.push({ ...emptyItem(o.item.moduleId), ...o.item, id: uid('ri'), redLines: (o.item.redLines || []).map((r) => ({ ...r, id: r.id || uid('rl') })) });
        break;
      }
      case 'updateItem': {
        const i = item(o.itemId);
        if (!i) { skipped.push('找不到要修改的审查项'); break; }
        Object.assign(i, o.patch);
        break;
      }
      case 'addRedLine': {
        const i = item(o.itemId);
        if (!i) { skipped.push('找不到要加红线的审查项'); break; }
        i.redLines.push({ id: uid('rl'), text: o.text, level: o.level });
        break;
      }
      case 'updateRedLine': {
        const r = item(o.itemId)?.redLines.find((x) => x.id === o.redLineId);
        if (!r) { skipped.push('找不到要修改的红线'); break; }
        if (o.text !== undefined) r.text = o.text;
        if (o.level) r.level = o.level;
        break;
      }
      case 'removeRedLine': {
        const i = item(o.itemId);
        if (!i?.redLines.some((x) => x.id === o.redLineId)) { skipped.push('找不到要删除的红线'); break; }
        i.redLines = i.redLines.filter((x) => x.id !== o.redLineId);
        break;
      }
      case 'setTerms': {
        const i = item(o.itemId);
        if (!i) { skipped.push('找不到要改检索词的审查项'); break; }
        i.terms = [...new Set(o.terms.map((t) => t.trim()).filter(Boolean))];
        break;
      }
    }
  }
  return { next, skipped };
}

/** 给人看的改动说明，用在助理和导入的改动卡上 */
export function describeOp(o: ChecklistOp, cl: Checklist): [string, string] {
  const name = (id: string) => cl.items.find((i) => i.id === id)?.name || '审查项';
  const lv: Record<RiskLevel, string> = { veto: '否决', high: '高风险', medium: '中风险', low: '低风险' };
  switch (o.op) {
    case 'addModule': return ['新增模块', o.module.name];
    case 'addSubcategory': return ['新增子类别', `${cl.modules.find((m) => m.id === o.moduleId)?.name || ''} / ${o.name}`];
    case 'addItem': return ['新增审查项', o.item.name];
    case 'updateItem': return ['修改审查项', `${name(o.itemId)}：${Object.keys(o.patch).map((k) => FIELD_NAME[k] || k).join('、')}`];
    case 'addRedLine': return ['新增红线', `${name(o.itemId)}：${o.text} → ${lv[o.level]}`];
    case 'updateRedLine': return ['修改红线', `${name(o.itemId)}：${o.text ?? ''}${o.level ? ` → ${lv[o.level]}` : ''}`];
    case 'removeRedLine': return ['删除红线', name(o.itemId)];
    case 'setTerms': return ['检索词', `${name(o.itemId)}：${o.terms.slice(0, 6).join('、')}${o.terms.length > 6 ? ' …' : ''}`];
  }
}
const FIELD_NAME: Record<string, string> = { name: '名称', ask: '要审什么', owner: '建议主责人', supporters: '支持人', typicalResponses: '典型所需应答', terms: '检索词', points: '审查要点', defaultLevel: '默认风险等级', firstRound: '首轮必审', enabled: '启用', moduleId: '模块', subcategoryId: '子类别' };

export function newModule(name: string, order: number, defaults?: Partial<ModuleDefaults>): ChecklistModule {
  return {
    id: uid('m'), name, order, builtin: false,
    defaults: { owner: 'SC', supporters: [], reviewer: 'PM', dueOffsetDays: 5, ...defaults },
    subcategories: [],
    deliverables: [{ id: uid('dl'), name: `${name}响应表`, mode: 'carry', owner: defaults?.owner || 'SC' }],
  };
}
/**
 * 推荐补充的审查项（来自 RFQ 技术审查清单对照）：Retrofit / Repowering / 光储专项、并网仿真模型、控制权限。
 * 走草稿 → 试跑 → 发布，页面上点「补充推荐专项」加进当前模块，加完都能改。
 */
export const PRESET_ITEMS: { name: string; ask: string; points: string[]; applicability?: Applicability[]; firstRound?: boolean; defaultLevel?: RiskLevel; owner: Role; terms: string[] }[] = [
  { name: 'Retrofit / Repowering 既有设备兼容', ask: '改造或增容项目中，新设备与既有设备、既有并网点的兼容性', owner: 'SC', defaultLevel: 'high',
    points: ['既有 PCS / 变压器 / 开关设备的型号、容量和剩余寿命是否有资料', '新旧系统的通信协议和控制接口是否兼容', '既有设备的责任边界：谁负责检测、改造和保证', '改造期间既有设备停机和并网点容量限制'],
    terms: ['retrofit', 'repowering', 'existing equipment', 'existing plant', 'brownfield', '既有设备', '改造', '增容'] },
  { name: '光储项目共享变压器与联合控制', ask: '光储一体项目中储能与光伏共用变压器、并网点时的容量分配和联合控制', owner: 'SC', defaultLevel: 'high',
    points: ['共享变压器和并网点的容量上限，储能与光伏谁优先', '光伏限电 / 储能充电的联合控制策略和责任方', '联合并网性能要求（功率因数、爬坡率、FRT）按谁计量', '光伏与储能的计量点和分摊损耗'],
    terms: ['co-located', 'hybrid', 'solar plus storage', 'PV + BESS', 'shared transformer', 'shared POI', '光储', '共享变压器', '联合控制'] },
  { name: '并网仿真模型（PSCAD / PSS/E）', ask: '客户或电网要求提供的并网仿真模型、交付节点和验证要求', owner: 'SC', defaultLevel: 'high', firstRound: true,
    points: ['要求的模型类型：PSCAD / PSS/E / PowerFactory / DIgSILENT', '模型交付时间节点和版本（投标 / 合同后 / 并网前）', '模型是否需要经电网认可或现场测试验证', '模型保密和 IP 要求'],
    terms: ['PSCAD', 'PSS/E', 'PowerFactory', 'DIgSILENT', 'simulation model', 'dynamic model', 'EMT model', 'RMS model', '仿真模型', '并网模型'] },
  { name: '控制权限与控制层级', ask: '谁拥有对储能的调度控制权：业主 EMS、EPC 的 PPC、电网调度', owner: 'SC', defaultLevel: 'medium',
    points: ['控制层级：电网调度 → 业主 EMS → PPC → 储能系统，各层谁说了算', '本地 / 远程控制权限切换和优先级', '调度指令的响应时间和接口协议', '网络安全对远程控制权限的要求'],
    terms: ['control authority', 'control hierarchy', 'dispatch', 'PPC', 'power plant controller', 'EMS', 'remote control', '控制权限', '调度控制'] },
];
/** 补充欧洲叫法和「第 N 年可用容量」的检索词，按审查项名称里的关键词匹配 */
export const PRESET_TERMS: { match: string; terms: string[] }[] = [
  { match: '并网规范', terms: ['grid code', 'RfG', 'Requirements for Generators', 'G99', 'G98', 'NC RfG', 'VDE-AR-N 4110', 'VDE-AR-N 4120'] },
  { match: '可用能量容量', terms: ['POI', 'Year N', 'end of life', 'EOL', 'usable energy at POI', 'guaranteed capacity at year'] },
];
/** 把推荐项加进指定模块（已有同名的跳过），并给匹配的审查项补检索词；返回新清单和说明 */
export function applyPresets(cl: Checklist, moduleId: string): { next: Checklist; added: string[]; termsAdded: string[] } {
  const added: string[] = [], termsAdded: string[] = [];
  const items = cl.items.map((i) => {
    const p = PRESET_TERMS.find((x) => i.name.includes(x.match));
    const fresh = p ? p.terms.filter((t) => !i.terms.some((o) => o.toLowerCase() === t.toLowerCase())) : [];
    if (!fresh.length) return i;
    termsAdded.push(`${i.name}（+${fresh.length}）`);
    return { ...i, terms: [...i.terms, ...fresh] };
  });
  for (const p of PRESET_ITEMS) {
    if (items.some((i) => i.name === p.name)) continue;
    items.push({ ...emptyItem(moduleId), name: p.name, ask: p.ask, points: p.points, applicability: p.applicability, firstRound: p.firstRound, defaultLevel: p.defaultLevel, owner: p.owner, terms: p.terms });
    added.push(p.name);
  }
  return { next: { ...cl, items }, added, termsAdded };
}
export const emptyItem = (moduleId: string, subcategoryId?: string): CkItem => ({
  id: uid('ri'), moduleId, subcategoryId, name: '新审查项', ask: '', supporters: [], typicalResponses: [], redLines: [], terms: [], enabled: true,
});

// ---------- 预览模式：后端还是旧结构时，在前端按交接文档第 4 节做同样的迁移 ----------
const MODULE_SEED: [string, string, Role, Role, number, string[], [string, DeliverableMode, Role][]][] = [
  ['technical', '技术', 'SC', 'PM', 7, ['性能保证', '认证与安全', '并网与控制'], [['技术响应 / 偏差表', 'carry', 'SC'], ['技术方案', 'when-related', 'SC'], ['设备配置清单', 'always', 'SC']]],
  ['delivery', '交付', 'PM', 'SLS', 6, ['工期与里程碑'], [['交付响应表', 'carry', 'PM'], ['项目实施计划', 'when-related', 'PM']]],
  ['price', '价格', 'SLS', 'BSPD', 4, ['报价与调价', '付款'], [['报价响应表', 'carry', 'SLS'], ['报价单', 'always', 'SLS'], ['成本测算', 'always', 'SLS']]],
  ['commercial', '商务', 'SLS', 'BSPD', 5, ['保函与保证金', '合同责任', '合规', '投标递交与资格'], [['商务响应 / 偏差表', 'carry', 'SLS'], ['合同风险评审', 'always', 'SLS']]],
  ['quality', '质量', 'QA', 'PM', 5, ['检验与验收', '质量体系'], [['质量响应表', 'carry', 'QA'], ['质量计划 / ITP', 'when-related', 'QA']]],
  ['aftersales', '售后', 'AMD', 'PM', 5, ['运维与 LTSA', '质保'], [['售后响应表', 'carry', 'AMD'], ['质保与服务方案', 'when-related', 'AMD']]],
];
/** 审查项编号 → [模块, 子类别] */
const PLACE: Record<string, [string, string]> = {
  'ri-perf': ['technical', '性能保证'], 'ri-cert': ['technical', '认证与安全'], 'ri-fire': ['technical', '认证与安全'],
  'ri-grid': ['technical', '并网与控制'], 'ri-scada': ['technical', '并网与控制'], 'ri-schedule': ['delivery', '工期与里程碑'],
  'ri-price-form': ['price', '报价与调价'], 'ri-price-adjust': ['price', '报价与调价'], 'ri-payment': ['price', '付款'],
  'ri-bond': ['commercial', '保函与保证金'], 'ri-security': ['commercial', '保函与保证金'], 'ri-ld': ['commercial', '合同责任'],
  'ri-liability': ['commercial', '合同责任'], 'ri-termination': ['commercial', '合同责任'], 'ri-local': ['commercial', '合规'],
  'ri-submission': ['commercial', '投标递交与资格'], 'ri-test': ['quality', '检验与验收'], 'ri-om': ['aftersales', '运维与 LTSA'],
  'ri-warranty': ['aftersales', '质保'],
};
const TYPICAL: Record<string, string[]> = { 'ri-perf': ['性能保证承诺函', '容量衰减曲线', '可用率计算书', '增容方案说明'] };
const OP_WORD: Record<string, string> = { '>': '超过', '>=': '不低于', '<': '低于', '<=': '不超过' };
const LEGACY_LEVEL: Record<string, RiskLevel> = { prohibited: 'veto', high: 'high', review: 'medium' };

export function migrateLegacy(rules: Any): Checklist {
  const modules: ChecklistModule[] = MODULE_SEED.map(([id, name, owner, reviewer, days, subs, dls], order) => {
    const old = (rules.owners || []).find((o: Any) => o.category === id);
    return {
      id, name, order, builtin: true,
      defaults: { owner: old?.role || owner, supporters: [], reviewer: old?.reviewer || reviewer, dueOffsetDays: old?.dueOffsetDays ?? days },
      subcategories: subs.map((s, k) => ({ id: `${id}-s${k + 1}`, name: s })),
      deliverables: dls.map(([n, mode, o], k) => ({ id: `${id}-d${k + 1}`, name: n, mode, owner: o })),
    };
  });
  const sub = (mod: string, name?: string) => modules.find((m) => m.id === mod)?.subcategories.find((s) => s.name === name)?.id;
  const items: CkItem[] = [];
  for (const o of rules.items || []) {
    if (o.id === 'ri-deviation') continue;
    const [mod, subName] = PLACE[o.id] || [o.category === 'deviation' ? 'commercial' : o.category, undefined];
    const redLines: RedLine[] = [
      ...(o.checks || []).map((c: Any): RedLine => {
        const field = String(c.field || '').replace(/[（(][^）)]*[）)]\s*$/, '');
        const text = c.op === 'missing' ? `没写明${field}` : `${field}${OP_WORD[c.op] || c.op} ${c.value}${c.unit === '%' ? '%' : c.unit ? ` ${c.unit}` : ''}`;
        return { id: c.id || uid('rl'), text, level: LEGACY_LEVEL[c.result] || 'medium', compiled: { mode: 'check', ...c }, compiledText: text };
      }),
      ...(o.levels || []).map((l: Any): RedLine => ({ id: uid('rl'), text: l.when, level: LEGACY_LEVEL[l.level] || 'medium', compiled: { mode: 'judge' }, compiledText: l.when })),
    ];
    items.push({
      id: o.id, moduleId: mod, subcategoryId: sub(mod, subName), name: o.name,
      ask: [o.ask, ...(o.focus || [])].filter(Boolean).join(''), owner: o.owner, supporters: [],
      typicalResponses: TYPICAL[o.id] || [], redLines, terms: o.terms || [], enabled: o.enabled !== false,
    });
  }
  if (!items.some((i) => i.id === 'ri-qms')) items.push({
    id: 'ri-qms', moduleId: 'quality', subcategoryId: sub('quality', '质量体系'), name: '质量体系与 ITP',
    ask: '对质量管理体系认证、检验与试验计划（ITP）、质量记录和第三方检验的要求。注意 ITP 是否要求投标时提交，以及停检点由谁见证。',
    owner: 'QA', supporters: [], typicalResponses: ['ISO 9001 证书', 'ITP 检验与试验计划', '质量计划'], redLines: [],
    terms: ['ISO 9001', 'quality management system', 'ITP', 'inspection and test plan', 'quality plan', '质量管理体系', '检验与试验计划', '质量计划'], enabled: true,
  });
  return normalizeRoles({ modules, items, standards: rules.guards?.standards || [], roles: rules.roles || [] }, !Array.isArray(rules.roles));
}

// ---------- 数据源 ----------
export type Loaded = {
  mode: 'live' | 'preview';
  published: Checklist; draft: Checklist | null; draftRev: number;
  version: number; updatedAt: string; updatedBy: string;
  canEdit: boolean; isAdmin: boolean; model: string | null;
  trials: Record<string, { itemHash: string; passed: boolean; at: string; noSample?: boolean }>;
  forced?: ForcedChecklistPublication;
  unverified: Record<string, number>;
  legacyTrialItemIds: string[];
  raw: Any;
};
/** The server summary is scoped to the saved draft. Prefer a report for the currently edited item. */
export function currentTrialSummaries(fetched: Loaded['trials'], local: Loaded['trials'], hashes: Record<string, string>): Loaded['trials'] {
  const trials = { ...fetched };
  for (const [id, report] of Object.entries(local)) {
    const remote = fetched[id];
    if (!remote) {
      trials[id] = report;
      continue;
    }
    const localMatches = report.itemHash === hashes[id];
    const remoteMatches = remote.itemHash === hashes[id];
    if (localMatches === remoteMatches ? report.at >= remote.at : localMatches) trials[id] = report;
  }
  return trials;
}

const PREVIEW_KEY = 'sb-checklist-preview-draft';
const PREVIEW_TRIALS = 'sb-checklist-preview-trials';
const fromRules = (r: Any): Checklist => normalizeRoles({ modules: r.modules, items: r.items, bidderAliases: r.bidderAliases ?? [...DEFAULT_BIDDER_ALIASES], standards: r.guards?.standards || [], roles: r.roles || [] }, !Array.isArray(r.roles));
const toRules = (raw: Any, cl: Checklist) => ({ ...raw, modules: cl.modules, items: cl.items, bidderAliases: cl.bidderAliases, ...(Array.isArray(raw.roles) ? { roles: cl.roles } : {}), guards: { ...(raw.guards || {}), standards: cl.standards } });
const read = <T,>(k: string, d: T): T => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } };
const write = (k: string, v: unknown) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch { /* 浏览器存储不可用时只是不保留草稿 */ } };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const token = () => { try { return localStorage.getItem('sb-token') || ''; } catch { return ''; } };

export type PublishOverride = { reason: string; acceptUntrialed?: boolean };
export class PublishTrialConflict extends Error {
  constructor(message: string, readonly missing: string[], readonly failed: string[]) { super(message); }
}

export function makeSource(api: Api) {
  let mode: 'live' | 'preview' = 'live';
  let raw: Any = null;
  /** 后端是否已升级到角色字典（同批上线的还有导入方式、适用项目类型） */
  const roleDict = () => Array.isArray(raw?.roles);

  async function load(): Promise<Loaded> {
    const j = await api('/tender/rules');
    raw = j.rules;
    mode = Array.isArray(j.rules?.modules) ? 'live' : 'preview';
    const published = mode === 'live' ? fromRules(j.rules) : migrateLegacy(j.rules);
    const draft = mode === 'live' ? (j.draft ? fromRules(j.draft) : null) : (() => { const d = read<Checklist | null>(PREVIEW_KEY, null); return d && normalizeRoles(d, !Array.isArray(j.rules?.roles)); })();
    return {
      mode, published, draft, draftRev: j.draftRev || 0,
      version: j.rules.version, updatedAt: j.rules.updatedAt, updatedBy: j.rules.updatedBy,
      canEdit: !!j.canEdit, isAdmin: !!j.isAdmin, model: j.model || null,
      trials: mode === 'live' ? j.trials || {} : read(PREVIEW_TRIALS, {}),
      forced: j.rules.forced,
      unverified: j.unverified || {},
      legacyTrialItemIds: j.legacyTrialItemIds || [],
      raw,
    };
  }

  async function saveDraft(cl: Checklist, baseVersion: number, draftRev: number): Promise<number> {
    if (mode === 'preview') { write(PREVIEW_KEY, cl); return draftRev + 1; }
    const r = await api('/tender/rules/draft', { method: 'PUT', body: { baseVersion, draftRev, rules: toRules(raw, cl) } });
    return r.draftRev;
  }
  async function discardDraft() {
    if (mode === 'preview') { write(PREVIEW_KEY, null); return; }
    await api('/tender/rules/draft', { method: 'DELETE' });
  }
  async function publish(draftRev: number, note: string, override?: PublishOverride) {
    if (mode === 'preview') throw new Error('后端还没升级到新的审查清单结构，暂时不能发布。改动已暂存在本机浏览器');
    const response = await fetch('/api/tender/rules/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token() },
      body: JSON.stringify({ draftRev, note, override }),
    });
    const data = await response.json();
    if (response.status === 409 && Array.isArray(data.missing) && Array.isArray(data.failed)) {
      throw new PublishTrialConflict(data.message || data.error, data.missing, data.failed);
    }
    if (!response.ok) throw new Error(data.message || data.error || '发布失败');
    return data;
  }

  const fullTrialPath = '/tender/rules/trial/full';
  const latestFullTrial = (): Promise<FullTrialJob | null> => api(fullTrialPath + '/latest');
  const startFullTrial = (draftRev: number, bidIds: string[], scope: FullTrialScope): Promise<{ jobId: string; items: number; bids: number; estimatedCalls: number }> =>
    api(fullTrialPath, { method: 'POST', body: { draftRev, bidIds, scope } });
  const fullTrial = (id: string): Promise<FullTrialJob> => api(fullTrialPath + '/' + encodeURIComponent(id));
  const cancelFullTrial = (id: string): Promise<FullTrialJob> => api(fullTrialPath + '/' + encodeURIComponent(id) + '/cancel', { method: 'POST' });

  async function trialBids(): Promise<TrialBidOption[]> {
    if (mode === 'preview') return PREVIEW_BIDS;
    return api('/tender/rules/trial/bids');
  }
  async function runTrial(item: CkItem, bidIds: string[], onProgress: (text: string) => void): Promise<TrialReport> {
    if (mode === 'preview') {
      onProgress('正在用历史投标试跑（示例数据）…');
      await wait(900);
      const rep = await previewReport(item, bidIds);
      write(PREVIEW_TRIALS, { ...read(PREVIEW_TRIALS, {}), [item.id]: { itemHash: rep.itemHash, passed: rep.passed, at: rep.at } });
      write(`${PREVIEW_TRIALS}:${item.id}`, rep);
      return rep;
    }
    const job = await api(`/tender/rules/items/${encodeURIComponent(item.id)}/trial`, { method: 'POST', body: { bidIds, item } });
    for (;;) {
      const j = await api(`/tender/jobs/${job.id}`);
      onProgress(j.progress?.message || '正在试跑…');
      if (j.status === 'failed') throw new Error(j.error || '试跑失败');
      if (j.status === 'done') break;
      await wait(1500);
    }
    return api(`/tender/rules/items/${encodeURIComponent(item.id)}/trial`);
  }
  async function lastTrial(itemId: string): Promise<TrialReport | null> {
    if (mode === 'preview') return read<TrialReport | null>(`${PREVIEW_TRIALS}:${itemId}`, null);
    try { return await api(`/tender/rules/items/${encodeURIComponent(itemId)}/trial`); } catch { return null; }
  }
  async function answer(itemId: string, bidId: string, clauseKey: string, correct: boolean) {
    if (mode === 'preview') return;
    await api(`/tender/rules/items/${encodeURIComponent(itemId)}/answers`, { method: 'POST', body: { bidId, clauseKey, correct } });
  }

  async function regenTerms(item: CkItem, moduleName: string): Promise<string[]> {
    const r = await api('/tender/rules/terms', { method: 'POST', body: { name: item.name, ask: item.ask.slice(0, 600), moduleName, category: item.moduleId } });
    return r.terms;
  }

  async function assistant(messages: ChatMsg[], cl: Checklist, focus: { moduleId?: string; itemId?: string }): Promise<{ reply: string; ops: ChecklistOp[] }> {
    if (mode === 'preview') return { reply: '规则助理要等后端升级后才能用。现在可以直接在左边的表格里改，改动会暂存在本机浏览器。', ops: [] };
    return api('/tender/rules/assistant', { method: 'POST', body: { messages: messages.map(({ role, content }) => ({ role, content })), draft: { modules: cl.modules, items: cl.items }, roles: cl.roles, focus } });
  }

  async function importFile(file: File, draftRev: number, importMode: 'merge' | 'replace' = 'merge'): Promise<{ summary: string; draft: Checklist; draftRev: number; changes: string[] }> {
    if (mode === 'preview') throw new Error('导入审查清单要等后端升级后才能用');
    const body = new FormData();
    body.append('file', file);
    body.append('draftRev', String(draftRev));
    if (roleDict()) body.append('mode', importMode); // 旧后端只收 draftRev 一个字段
    const r = await fetch('/api/tender/rules/checklist/import', { method: 'POST', headers: { Authorization: 'Bearer ' + token() }, body });
    const j = await r.json();
    if (!r.ok) throw new Error(j.message || j.error || '导入失败');
    let res = j;
    if (j.id && j.status) { // 后台任务
      for (;;) { const s = await api(`/tender/jobs/${j.id}`); if (s.status === 'failed') throw new Error(s.error || '导入失败'); if (s.status === 'done') break; await wait(1500); }
      res = await api(`/tender/rules/checklist/import/${j.id}`);
    }
    return { summary: res.summary, draft: fromRules(res.draft), draftRev: res.draftRev, changes: res.changes || [] };
  }

  async function exportFile(cl: Checklist) {
    if (mode === 'live') {
      const r = await fetch('/api/tender/rules/checklist.xlsx', { headers: { Authorization: 'Bearer ' + token() } });
      if (r.ok) return download(await r.blob(), `审查清单-${new Date().toISOString().slice(0, 10)}.xlsx`);
    }
    download(new Blob(['﻿' + checklistCsv(cl)], { type: 'text/csv;charset=utf-8' }), `审查清单-${new Date().toISOString().slice(0, 10)}.csv`);
  }

  return { load, saveDraft, discardDraft, publish, latestFullTrial, startFullTrial, fullTrial, cancelFullTrial, trialBids, runTrial, lastTrial, answer, regenTerms, assistant, importFile, exportFile, get mode() { return mode; }, get roleDict() { return roleDict(); } };
}
export type Source = ReturnType<typeof makeSource>;

function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function checklistCsv(cl: Checklist) {
  const q = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const lv: Record<RiskLevel, string> = { veto: '否决', high: '高风险', medium: '中风险', low: '低风险' };
  const rows = [['模块', '子类别', '审查项', '要审什么', '红线', '检索词', '建议主责人', '支持人', '典型所需应答', '启用', '适用项目类型']];
  const ref = (id?: string) => { const t = cl.items.find((x) => x.id === id); const m = cl.modules.find((x) => x.id === t?.moduleId); return t ? `${m?.name.slice(0, 2) || ''} ${t.name}` : ''; };
  for (const m of cl.modules) for (const i of cl.items.filter((x) => x.moduleId === m.id)) rows.push([
    m.name, m.subcategories.find((s) => s.id === i.subcategoryId)?.name || '', i.name, i.ask,
    i.redLines.map((r) => `${r.text}｜${lv[r.level]}`).join('\n'), i.terms.join('、'), i.owner || '', i.supporters.join('、'), i.typicalResponses.join('、'), i.enabled ? '是' : '否',
    (i.applicability || ['全部']).join('、'),
  ]);
  return rows.map((r) => r.map(q).join(',')).join('\r\n');
}

// ---------- 预览模式的示例试跑结果（页面会标明是示例） ----------
const PREVIEW_BIDS: TrialBidOption[] = [
  { bidId: 'demo-1', name: '示例 · Bungaban BESS', approvedAt: '2026-11-12', runId: 'demo' },
  { bidId: 'demo-2', name: '示例 · SECI DC 包', approvedAt: '2026-11-05', runId: 'demo' },
  { bidId: 'demo-3', name: '示例 · 衢州 80MW/160MWh EPC', approvedAt: '2026-10-28', runId: 'demo' },
  { bidId: 'demo-4', name: '示例 · 斯里兰卡 CEB', approvedAt: '2026-10-15', runId: 'demo' },
];
async function previewReport(item: CkItem, bidIds: string[]): Promise<TrialReport> {
  const bids = PREVIEW_BIDS.filter((b) => bidIds.includes(b.bidId));
  const lv = item.redLines[0]?.level || 'high';
  const same = (n: number, tag: string): TrialRow[] => Array.from({ length: n }, (_, k) => ({ kind: 'same', clauseKey: `${tag}-${k}`, ref: `第 ${k + 3}.${k % 4 + 1} 条`, excerpt: `${item.name}相关条款（示例 ${k + 1}）`, fileId: '', page: k + 1, gold: k % 3 ? 'normal' : lv, now: k % 3 ? 'normal' : lv }));
  const rows: TrialRow[][] = bids.map((b, k) => k === 0 ? [
    { kind: 'missing', clauseKey: 'd1', ref: '第 4.2 条', excerpt: 'Defects Liability Period 20 年', fileId: '', page: 12, gold: 'high', now: 'none', reason: '原文写的是 Defects Liability Period，检索词里没有这个说法' },
    { kind: 'wrong', clauseKey: 'd2', ref: '第 6.3 条', excerpt: '往返效率不低于 88%（直流侧）', fileId: '', page: 18, gold: 'normal', now: 'medium', reason: '88% 是直流侧效率，红线比的是 POI 侧，不该拿来比' },
    ...same(21, b.bidId),
  ] : k === 1 ? same(11, b.bidId) : []);
  const report: TrialReport = {
    itemId: item.id, itemHash: await itemHash(item), at: new Date().toISOString(), durationMs: 900, mode: 'compare',
    bids: bids.map((b, k) => {
      const r = rows[k];
      const counts = { same: 0, extra: 0, missing: 0, wrong: 0 };
      for (const x of r) counts[x.kind]++;
      const diff = counts.extra + counts.missing + counts.wrong;
      return { bidId: b.bidId, name: b.name, counts, rows: r, summary: !r.length ? '这份标书没有相关条款' : diff ? `有 ${diff} 处和历史不一样` : '和历史完全一致' };
    }),
    suggestions: bids.length ? [
      { id: 's1', text: '检索词加上「Defects Liability Period」「DLP」，避免漏掉质保条款', ops: [{ op: 'setTerms', itemId: item.id, terms: [...item.terms, 'Defects Liability Period', 'DLP'] }] },
      { id: 's2', text: '「要审什么」补一句：效率只比较 POI 侧，直流侧效率不套用红线', ops: [{ op: 'updateItem', itemId: item.id, patch: { ask: `${item.ask}效率只比较 POI 侧，直流侧效率不套用红线。` } }] },
    ] : [],
    passed: false, blockers: [],
  };
  report.passed = !report.bids.some((b) => b.rows.some((r) => r.kind === 'missing' && (r.gold === 'high' || r.gold === 'veto')));
  if (!report.passed) report.blockers = ['有历史判为高风险的条款这次没找到，建议先采纳优化建议再试跑'];
  return report;
}

export function sameChecklist(a: Checklist | null, b: Checklist | null) { return JSON.stringify(a) === JSON.stringify(b); }
export type { StandardEntry };
