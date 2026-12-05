import type { Guards, TenderRuleSet } from '../../../../packages/contracts/tender.ts';
import dorChecklist from './dor-checklist-data.json' with { type: 'json' };

/**
 * 出厂审查清单：储能（BESS）投标常见的审查项，团队按需增删。
 * 每项用业务语言写「要审什么 / 关注点 / 结论档位」，数值类红线写成程序校验，由 AI 抽数、程序比较。
 * 检索词保证相关条款一定送审，中英文都给；新增审查项时由 AI 生成。
 */
import type { LegacyItem } from './checklist-migration.ts';
const item = (id: string, category: LegacyItem['category'], name: string, ask: string, focus: string[], levels: LegacyItem['levels'], terms: string[], checks: LegacyItem['checks'] = [], owner?: LegacyItem['owner']): LegacyItem =>
  ({ id, category, name, ask, focus, levels, checks, terms, owner, enabled: true });

export const LEGACY_DEFAULT_ITEMS: LegacyItem[] = [
  // 技术
  item('ri-cert', 'technical', '电芯与系统认证', '要求提供的产品认证和测试报告：UL 9540 / 9540A、IEC 62619、IEC 62933、UN 38.3 等，以及报告版本和出具机构。',
    ['只列标准号和要求的版本，是否具备由「标准与资质库」比对。', '要求「投标时提交」的，比「供货前提交」更紧。'],
    [{ level: 'prohibited', when: '明确写了不提交即废标或不予评审' }, { level: 'review', when: '要求的版本或机构写得不清楚' }],
    ['UL 9540A', 'UL 9540', 'IEC 62619', 'IEC 62933', 'UN 38.3', 'test report', 'certification', '认证', '型式试验', '检测报告']),
  item('ri-perf', 'technical', '容量与性能保证', '容量、往返效率、可用率、衰减曲线的保证值和考核方式，以及达不到时的补偿。',
    ['看保证年限和考核口径（POI 还是直流侧）。', '增容（augmentation）由谁出钱、何时触发要单独看。'],
    [{ level: 'high', when: '保证年限过长或考核口径对我方不利' }, { level: 'review', when: '考核方式没写清楚' }],
    ['capacity guarantee', 'performance guarantee', 'availability guarantee', 'round trip efficiency', 'degradation', 'augmentation', '容量保证', '性能保证', '可用率', '往返效率', '衰减', '增容'],
    [{ id: 'ck-perf-years', field: '保证年限（年）', unit: '年', op: '>', value: 15, result: 'high' }, { id: 'ck-rte', field: '要求往返效率（%）', unit: '%', op: '>', value: 90, result: 'review' }], 'SC'),
  item('ri-fire', 'technical', '消防与安全', '消防、热失控防护、间距、通风和防爆的设计与标准要求。',
    ['NFPA 855、UL 9540A 大规模燃烧测试常是硬门槛。', '和当地消防规范冲突时以当地为准。'],
    [{ level: 'high', when: '要求的测试或间距我方现有方案达不到' }],
    ['NFPA 855', 'fire', 'thermal runaway', 'deflagration', 'explosion', '消防', '热失控', '防爆', '间距'], [], 'SC'),
  item('ri-grid', 'technical', '并网与电网合规', '并网性能要求（GPS、FRT、无功、谐波）、建模和电网公司审批的责任分工。',
    ['分清我方、业主、EBOP 各自负责的部分。', '模型和测试由谁对 AEMO / NSP 负责。'],
    [{ level: 'high', when: '并网审批不通过的后果由我方承担' }, { level: 'review', when: '责任分工矩阵没写清楚' }],
    ['GPS', 'grid connection', 'NER', 'AEMO', 'NSP', 'fault ride through', 'harmonic', 'reactive power', '并网', '谐波', '无功', '电网']),
  item('ri-scada', 'technical', '控制、SCADA 与通信', 'PPC / EMS / SCADA 的功能、接口协议、通信冗余和网络安全要求。',
    ['接口点表和协议（Modbus、DNP3、IEC 61850）。', '网络安全合规要求（如 AESCSF、IEC 62443）。'],
    [{ level: 'review', when: '接口或协议和我方标准产品不一致' }],
    ['SCADA', 'PPC', 'EMS', 'Modbus', 'DNP3', 'IEC 61850', 'cyber security', 'IEC 62443', '通信', '网络安全']),
  // 交付
  item('ri-schedule', 'delivery', '交付与工期', '交货期、安装调试期、关键里程碑和计划提交要求。',
    ['以合同生效或 NTP 为起点算。', '多个里程碑之间是否有缓冲。'],
    [{ level: 'high', when: '交货期明显短于我方标准周期' }, { level: 'review', when: '起算点不清楚' }],
    ['delivery', 'commissioning', 'milestone', 'schedule', 'completion', 'NTP', '交货', '工期', '里程碑', '调试', '竣工'],
    [{ id: 'ck-delivery', field: '交货期（周）', unit: '周', op: '<', value: 26, result: 'high' }], 'PM'),
  item('ri-test', 'delivery', '检验与验收测试', 'FAT、SAT、性能测试、见证点和验收标准。',
    ['测试不通过时的重测费用由谁承担。', '业主见证和停检点（hold point）。'],
    [{ level: 'review', when: '验收标准不清楚或重测费用全归我方' }],
    ['FAT', 'SAT', 'acceptance test', 'performance test', 'hold point', 'witness', '验收', '出厂试验', '见证']),
  item('ri-om', 'delivery', '运维与 LTSA', '长期服务协议的范围、响应时限、备件、可用率考核和费用。',
    ['可用率考核与扣款挂钩方式。', '服务期和续约条件。'],
    [{ level: 'high', when: '可用率考核扣款无上限' }],
    ['LTSA', 'O&M', 'maintenance', 'spare parts', 'response time', '运维', '备件', '响应时间']),
  // 价格
  item('ri-price-form', 'price', '报价方式与币种', '总价 / 单价方式、币种、汇率、税费和报价表要求。',
    ['汇率风险由谁承担。', '是否含税、含哪些税。'],
    [{ level: 'review', when: '币种或汇率基准不清楚' }],
    ['lump sum', 'fixed price', 'currency', 'exchange rate', 'GST', 'tax', '总价', '币种', '汇率', '税']),
  item('ri-payment', 'price', '付款条件', '预付款、到货款、验收款、质保金的比例和支付条件。',
    ['背靠背付款（业主收到才付）对我方不利。', '付款周期天数。'],
    [{ level: 'high', when: '背靠背付款或验收后才付大部分款项' }, { level: 'review', when: '支付周期超过 60 天' }],
    ['payment', 'advance payment', 'milestone payment', 'retention', 'back to back', '付款', '预付款', '质保金', '背靠背'],
    [{ id: 'ck-advance', field: '预付款比例（占合同价 %）', unit: '%', op: '<', value: 10, result: 'review' }], 'AMD'),
  item('ri-price-adjust', 'price', '调价与有效期', '报价有效期、价格调整机制（原材料、汇率）。',
    ['有效期内不能调价的风险。'],
    [{ level: 'review', when: '没有任何调价机制且有效期超过 120 天' }],
    ['validity', 'price adjustment', 'escalation', '有效期', '调价']),
  // 商务
  item('ri-bond', 'commercial', '投标保证金', '投标保证金的金额、形式、递交截止和退还条件。',
    ['未按要求提交通常直接废标。'],
    [{ level: 'prohibited', when: '未按要求提交即废标或不予评审' }],
    ['bid bond', 'bid security', 'earnest money', 'EMD', 'tender security', '投标保证金', '保证金'], [], 'AMD'),
  item('ri-ld', 'commercial', '违约金 / 延误赔偿', '违约金或误期赔偿的计算方式、每周或每日比例、累计上限、免责期，以及是否作为唯一救济。',
    ['上限按合同价计，没写上限的视为无上限。', '「作为业主唯一救济」对我方有利，单独标出。', '性能违约金和工期违约金分开看。'],
    [{ level: 'high', when: '没有累计上限，或违约金可与其他索赔叠加' }, { level: 'review', when: '计算方式不清楚，或与合同其他条款矛盾' }],
    ['liquidated damages', 'LDs', 'delay damages', 'per week of delay', '违约金', '误期赔偿', '延误损失'],
    [{ id: 'ck-ld-cap', field: '累计上限（占合同价 %）', unit: '%', op: '>', value: 10, result: 'high' }, { id: 'ck-ld-week', field: '每周比例（%）', unit: '%', op: '>', value: 0.5, result: 'review' }, { id: 'ck-ld-missing', field: '累计上限（占合同价 %）', unit: '%', op: 'missing', result: 'high' }], 'AMD'),
  item('ri-liability', 'commercial', '责任上限', '我方总责任是否封顶、上限多少、间接损失是否排除、哪些情形不受上限限制。',
    ['无上限或上限超过合同价 100% 都要重点看。'],
    [{ level: 'high', when: '没有责任上限，或间接损失未排除' }],
    ['limitation of liability', 'aggregate liability', 'consequential loss', 'indirect loss', 'unlimited liability', '责任上限', '间接损失', '无限责任'],
    [{ id: 'ck-liab-cap', field: '责任上限（占合同价 %）', unit: '%', op: '>', value: 100, result: 'high' }], 'AMD'),
  item('ri-warranty', 'commercial', '质保与缺陷责任', '质保期、缺陷责任期、延长条件和质保范围。',
    ['质保期过长或无限延长对我方不利。'],
    [{ level: 'high', when: '质保期可无限延长' }],
    ['warranty', 'defects liability', 'defects notification period', '质保', '缺陷责任'],
    [{ id: 'ck-warranty', field: '质保期（年）', unit: '年', op: '>', value: 10, result: 'high' }]),
  item('ri-security', 'commercial', '履约保函与保险', '履约保函、预付款保函、母公司担保的比例和期限，以及保险要求。',
    ['见索即付保函的风险。', '保函比例和退还时点。'],
    [{ level: 'review', when: '保函比例超过合同价 10% 或无明确退还时点' }],
    ['performance security', 'bank guarantee', 'parent company guarantee', 'insurance', '履约保函', '保函', '保险', '母公司担保'],
    [{ id: 'ck-perf-sec', field: '履约保函比例（占合同价 %）', unit: '%', op: '>', value: 10, result: 'review' }], 'AMD'),
  item('ri-local', 'commercial', '本地内容与合规', '本地内容、原产地、现代奴役、反腐败等合规要求。',
    ['原产地限制可能直接排除我方产品。'],
    [{ level: 'high', when: '原产地或本地化比例要求我方达不到' }],
    ['local content', 'domestic content', 'country of origin', 'modern slavery', 'anti-bribery', '本地内容', '原产地', '现代奴役', '反腐败']),
  item('ri-termination', 'commercial', '终止与暂停', '业主便利终止、违约终止、暂停的条件和补偿。',
    ['便利终止是否补偿已发生成本和合理利润。'],
    [{ level: 'high', when: '便利终止不补偿已发生成本' }],
    ['termination for convenience', 'termination', 'suspension', '终止', '暂停']),
  // 偏差
  item('ri-deviation', 'deviation', '偏差与澄清规则', '是否允许偏差、偏差表格式、澄清截止时间和方式。',
    ['不允许偏差的条款要逐条核对能否满足。'],
    [{ level: 'prohibited', when: '明确不接受任何偏差或有偏差即废标' }],
    ['deviation', 'departure', 'exception', 'clarification', '偏差', '偏离', '澄清']),
  item('ri-submission', 'deviation', '投标文件递交与资格', '递交方式、截止时间、文件格式、签字盖章和资格要求。',
    ['逾期、格式不符、缺签字通常直接废标。'],
    [{ level: 'prohibited', when: '不满足即废标或不予评审' }],
    ['submission', 'closing time', 'tender deadline', 'Aconex', 'eligibility', '递交', '截止时间', '资格', '签字', '盖章'], [], 'BSD'),
];

export const DEFAULT_GUARDS: Guards = {
  mustWords: [
    { id: 'mw-1', word: '废标', level: 'prohibited', source: '出厂', enabled: true },
    { id: 'mw-2', word: '作废标处理', level: 'prohibited', source: '出厂', enabled: true },
    { id: 'mw-3', word: '否决其投标', level: 'prohibited', source: '出厂', enabled: true },
    { id: 'mw-4', word: '视为无效', level: 'prohibited', source: '出厂', enabled: true },
    { id: 'mw-5', word: 'will be rejected', level: 'prohibited', source: '出厂', enabled: true },
    { id: 'mw-6', word: 'disqualified', level: 'prohibited', source: '出厂', enabled: true },
    { id: 'mw-7', word: 'non-responsive', level: 'prohibited', source: '出厂', enabled: true },
    { id: 'mw-8', word: 'no deviation', level: 'mandatory', category: 'deviation', source: '出厂', enabled: true },
    { id: 'mw-9', word: 'unlimited liability', level: 'risk', category: 'commercial', source: '出厂', enabled: true },
  ],
  standards: [
    { id: 'st-1', code: 'UL 9540A', status: 'have', expires: '2027-06', note: '2025 版测试报告' },
    { id: 'st-2', code: 'UL 9540', status: 'have', expires: '2027-06' },
    { id: 'st-3', code: 'IEC 62619', status: 'have', expires: '2028-01' },
    { id: 'st-4', code: 'IEC 62933', status: 'have', expires: '2027-11' },
    { id: 'st-5', code: 'UN 38.3', status: 'have' },
    { id: 'st-6', code: 'AS/NZS 5139', status: 'missing', note: '澳洲项目常见要求' },
    { id: 'st-7', code: 'NFPA 855', status: 'version', note: '设计符合 2023 版' },
  ],
};

export const DEFAULT_CHECKLIST = dorChecklist as Pick<TenderRuleSet, 'modules' | 'items' | 'roles'>;
