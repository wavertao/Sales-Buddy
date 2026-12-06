import type { ChecklistModule, OwnerRule, ProgramCheck, RedLine, ReviewItem, TeamRole } from '../../../../packages/contracts/tender.ts';
import { BUILTIN_MODULES, tenderCategoryLabel } from '../../../../packages/contracts/tender.ts';

import { nextChecklistId, type ChecklistDraft } from '../../../../packages/contracts/checklist-ops.ts';

export interface LegacyItem {
  id: string; category: string; name: string; ask: string; focus: string[];
  levels: { level: ProgramCheck['result']; when: string }[];
  checks: ProgramCheck[]; terms: string[]; owner?: TeamRole; enabled: boolean;
}

const BLUEPRINTS = [
  { owner: 'SC', reviewer: 'PM', days: 7, subs: ['性能保证', '认证与安全', '并网与控制'],
    carry: '技术响应 / 偏差表', related: ['技术方案'], always: ['设备配置清单'] },
  { owner: 'PM', reviewer: 'SLS', days: 6, subs: ['工期与里程碑'],
    carry: '交付响应表', related: ['项目实施计划'], always: [] },
  { owner: 'SLS', reviewer: 'BSD', days: 4, subs: ['报价与调价', '付款'],
    carry: '报价响应表', related: [], always: ['报价单', '成本测算'] },
  { owner: 'SLS', reviewer: 'BSD', days: 5, subs: ['保函与保证金', '合同责任', '合规', '投标递交与资格'],
    carry: '商务响应 / 偏差表', related: [], always: ['合同风险评审'] },
  { owner: 'QA', reviewer: 'PM', days: 5, subs: ['检验与验收', '质量体系'],
    carry: '质量响应表', related: ['质量计划 / ITP'], always: [] },
  { owner: 'AMD', reviewer: 'PM', days: 5, subs: ['运维与 LTSA', '质保'],
    carry: '售后响应表', related: ['质保与服务方案'], always: [] },
] as const satisfies readonly { owner: TeamRole; reviewer: TeamRole; days: number; subs: readonly string[]; carry: string; related: readonly string[]; always: readonly string[] }[];

export function defaultModules(owners: OwnerRule[] = []): ChecklistModule[] {
  return BUILTIN_MODULES.map((id, order) => {
    const spec = BLUEPRINTS[order];
    const old = owners.find((o) => o.category === id);
    const owner = old?.role ?? spec.owner;
    return {
      id, order, name: tenderCategoryLabel(id), builtin: true,
      defaults: { owner, supporters: [], reviewer: old?.reviewer ?? spec.reviewer, dueOffsetDays: old?.dueOffsetDays ?? spec.days },
      subcategories: spec.subs.map((name, i) => ({ id: `${id}-${i + 1}`, name })),
      deliverables: [
        { id: `${id}-carry`, name: spec.carry, mode: 'carry', owner: spec.owner },
        ...spec.related.map((name, i) => ({ id: `${id}-related-${i + 1}`, name, mode: 'when-related' as const, owner: spec.owner })),
        ...spec.always.map((name, i) => ({ id: `${id}-always-${i + 1}`, name, mode: 'always' as const, owner: spec.owner })),
      ],
    };
  });
}

export function upgradeSubcategoryIds<T extends ChecklistDraft>(rules: T): T {
  const reserved = rules.modules.flatMap((module) => module.subcategories);
  const owners = new Map<string, string>();
  const replacements = new Map<string, Map<string, string>>();
  const modules = rules.modules.map((module) => {
    const changed = new Map<string, string>();
    const subcategories = module.subcategories.map((subcategory) => {
      const owner = owners.get(subcategory.id);
      if (owner === undefined || owner === module.id) {
        owners.set(subcategory.id, module.id);
        return subcategory;
      }
      let id = changed.get(subcategory.id);
      if (!id) {
        id = nextChecklistId('sub', reserved);
        reserved.push({ ...subcategory, id });
        changed.set(subcategory.id, id);
      }
      return { ...subcategory, id };
    });
    if (!changed.size) return module;
    replacements.set(module.id, changed);
    return { ...module, subcategories };
  });
  if (!replacements.size) return rules;
  const items = rules.items.map((item) => {
    const id = item.subcategoryId && replacements.get(item.moduleId)?.get(item.subcategoryId);
    return id ? { ...item, subcategoryId: id } : item;
  });
  return { ...rules, modules, items };
}

export const normalizeChecklistCategory = (category: string) => category === 'deviation' ? 'commercial' : category;
const placements: Record<string, string> = {
  'ri-perf': 'technical-1', 'ri-cert': 'technical-2', 'ri-fire': 'technical-2', 'ri-grid': 'technical-3', 'ri-scada': 'technical-3',
  'ri-schedule': 'delivery-1', 'ri-test': 'quality-1', 'ri-qms': 'quality-2',
  'ri-om': 'aftersales-1', 'ri-warranty': 'aftersales-2',
  'ri-price-form': 'price-1', 'ri-payment': 'price-2', 'ri-price-adjust': 'price-1',
  'ri-bond': 'commercial-1', 'ri-security': 'commercial-1', 'ri-ld': 'commercial-2',
  'ri-liability': 'commercial-2', 'ri-termination': 'commercial-2', 'ri-local': 'commercial-3', 'ri-submission': 'commercial-4',
};
const responses: Record<string, string[]> = {
  'ri-perf': ['性能保证承诺函', '容量衰减曲线', '可用率计算书', '增容方案说明'],
  'ri-cert': ['产品认证证书', '第三方测试报告'],
  'ri-fire': ['消防设计说明', '热失控测试报告'],
  'ri-grid': ['并网合规说明', '电网模型及验证报告'],
  'ri-scada': ['通信接口清单', '控制系统方案'],
  'ri-schedule': ['项目进度表', '关键里程碑承诺函'],
  'ri-test': ['验收方案', '出厂与现场测试计划'],
  'ri-om': ['长期服务方案', '备件与响应时限清单'],
  'ri-warranty': ['质保承诺函', '缺陷处理方案'],
  'ri-price-form': ['报价单', '税费及汇率说明'],
  'ri-payment': ['付款节点表', '付款条件偏差说明'],
  'ri-price-adjust': ['报价有效期承诺', '调价机制说明'],
  'ri-bond': ['保证金凭证', '投标保函'],
  'ri-security': ['履约保函样本', '保险证明'],
  'ri-ld': ['赔偿条款评审意见', '合同偏差说明'],
  'ri-liability': ['责任条款评审意见', '合同偏差说明'],
  'ri-termination': ['终止条款评审意见', '补偿条件说明'],
  'ri-local': ['本地化方案', '合规承诺函'],
  'ri-submission': ['投标递交清单', '资格证明材料'],
  'ri-qms': ['质量管理体系证书', '项目质量计划', '检验和试验计划'],
};
const supporter: Record<string, TeamRole> = { technical: 'QA', delivery: 'SC', price: 'BSD', commercial: 'PM', quality: 'SC', aftersales: 'PM' };
const level = { prohibited: 'veto', high: 'high', review: 'medium' } as const;
const comparators = { '>': '超过', '>=': '达到或超过', '<': '低于', '<=': '不超过' };
export function legacyCheckText({ field, op, value, unit }: ProgramCheck): string {
  return op === 'missing' ? `没有写明${field}` : `${field}${comparators[op]}${value}${unit ?? ''}`;
}

function oldCheck({ id, field, op, unit, value, result }: ProgramCheck): RedLine {
  const suffix = field.match(/[(（]([^()（）]+)[)）]$/)?.[1];
  const ratioBase = unit === '%' ? suffix?.match(/^占(.+?)\s*%$/)?.[1] : undefined;
  const label = suffix && (suffix === unit || ratioBase) ? field.slice(0, -(suffix.length + 2)) : field;
  const amount = value + (unit === '%' ? '%' : unit ? ' ' + unit : '');
  const text = op === 'missing'
    ? `没有写明${label}${ratioBase ? '占' + ratioBase + '的比例' : ''}`
    : `${label}${comparators[op]}${ratioBase ?? ''} ${amount}`;
  return { id, text, level: level[result], compiledText: text, compiled: { mode: 'check', field, op, unit, value } };
}

const qms: LegacyItem = {
  id: 'ri-qms', category: 'quality', name: '质量体系与 ITP / 检验计划',
  ask: '审查质量管理体系证书的适用范围和有效期，以及检验和试验计划中的见证点、停工待检点、抽样、验收标准与记录交付要求。',
  focus: [], checks: [], levels: [],
  terms: ['ISO 9001', 'quality management system', 'inspection and test plan', 'ITP', 'hold point', 'witness point', '质量管理体系', '检验和试验计划', '停工待检点'], enabled: true,
};
export function upgradeChecklist(items: LegacyItem[]): ReviewItem[] {
  const kept = items.filter((item) => item.id !== 'ri-deviation');
  return (kept.some((item) => item.id === qms.id) ? kept : [...kept, qms]).map((item) => {
    const subcategoryId = placements[item.id];
    const moduleId = subcategoryId?.split('-')[0] ?? normalizeChecklistCategory(item.category);
    return {
      id: item.id, moduleId, subcategoryId, name: item.name, owner: item.owner,
      ask: [item.ask, ...item.focus].filter(Boolean).join('\n'),
      supporters: responses[item.id] && supporter[moduleId] ? [supporter[moduleId]] : [],
      typicalResponses: responses[item.id] || [], terms: item.terms, enabled: item.enabled,
      redLines: [
        ...item.checks.map(oldCheck),
        ...item.levels.map(({ level: old, when }, i): RedLine => ({
          id: `${item.id}-level-${i + 1}`, level: level[old], text: when, compiledText: when, compiled: { mode: 'judge' },
        })),
      ],
    };
  });
}
