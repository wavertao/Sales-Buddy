import type { DeliveryState } from '../../../../packages/contracts/bid-delivery.ts';
import type { TenderSide } from '../../../../packages/contracts/tender-milestones.ts';

type Sample = {
  id: string; side: TenderSide; title: string; requirement: string;
  state: Exclude<DeliveryState,'待上传'>; content: string; reason?: string;
};

const originalCommercialExamples: Sample[] = [
  {
    id:'sample-dc-payment', side:'DC', title:'商务付款条件响应表', state:'待审核',
    requirement:'逐项对照付款节点、验收条件和所需凭证，提交商务审核。',
    content:'预付款：按合同约定提交预付款保函。\n到货款：凭到货签收单申请。\n验收款：凭双方签署的验收报告申请。\n待确认事项：核对质保金释放条件。',
  },
  {
    id:'sample-dc-deviations', side:'DC', title:'商务偏差表', state:'审核驳回',
    requirement:'列出条款编号、招标要求、响应内容及偏差说明。',
    content:'条款 4.2　交货地点：项目指定仓库。响应：按要求执行。\n条款 6.3　质保期：见技术协议。响应：按我方标准执行。',
    reason:'第 6.3 条未写明承诺的质保期限。请补充具体期限，并说明与招标要求的差异后重新上传。',
  },
  {
    id:'sample-dc-validity', side:'DC', title:'商务报价有效期承诺函', state:'已完成',
    requirement:'确认有效期、起算日期及适用标段，经审核后纳入交标文件。',
    content:'适用范围：DC 侧储能设备标段。\n报价有效期：自投标截止日起 90 个自然日。\n审核记录：商务已核对起算日及适用范围，可纳入归档包。',
  },
  {
    id:'sample-dc-qualification', side:'DC', title:'商务资质文件清单', state:'已归档',
    requirement:'汇总已核对的资质材料名称、版本及归档记录。',
    content:'资质目录（定稿）\n01 营业执照副本\n02 质量管理体系证书\n03 授权委托书\n归档记录：上述材料已核对有效期，本清单已归入 DC 侧商务文件。',
  },
  {
    id:'sample-ac-supply', side:'AC', title:'商务供货边界确认单', state:'已完成',
    requirement:'核对 AC 侧供货范围、现场服务范围及责任分工。',
    content:'供货范围：交流配电设备及随机交付资料。\n服务范围：现场安装指导、联调配合。\n接口分工：设备接线端子为供货分界。\n审核记录：商务与方案负责人已确认，可纳入归档包。',
  },
];

// The two scopes use distinct file IDs even where the acceptance criteria are shared.
export const commercialDeliveryExamples: Sample[] = [
  ...originalCommercialExamples,
  ...originalCommercialExamples.filter(s=>s.side==='DC' && s.state!=='已完成').map(s=>({
    ...s, side:'AC' as const, id:s.id.replace('sample-dc-','sample-ac-'), content:s.content.replaceAll('DC 侧','AC 侧'),
  })),
];

export const milestoneFileExamples = [
  {key:'release',name:'发布记录',state:'待审核',content:'已登记本标段的招标公告和接收记录，待复核发布版本。'},
  {key:'stage-2',name:'招标文件拆解表',state:'已完成',content:'已逐项核对招标要求、责任人和应交材料，审核通过。'},
  {key:'stage-3',name:'投标启动会纪要',state:'已归档',content:'启动会已确认责任分工、交付期限和评审安排，纪要已归档。'},
  {key:'stage-4',name:'澄清问题及书面答复',state:'审核驳回',content:'问题一：请确认技术参数适用条件。当前材料仅附问题清单。',reason:'请补充招标方的书面答复，并注明对应的澄清编号。'},
] as const;

// Only these bundled projects receive demonstration records on install or upgrade.
export const demoBidSides: ReadonlyMap<string, TenderSide> = new Map([
  ['BID-20261010-003', 'DC'], ['BID-20261008-002', 'DC'],
  ['BID-20260928-007', 'AC'], ['BID-20260922-005', 'AC'],
  ['BID-20261014-004', 'DC'], ['BID-20251205-011', 'DC'],
  ['BID-20260912-011', 'AC'], ['BID-20260820-004', 'DC'],
]);
