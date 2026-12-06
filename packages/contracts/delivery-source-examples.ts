import { tenderMilestones, type TenderSide } from './tender-milestones.ts';
import type { DeliverySource } from './delivery-source.ts';

// Each entry is one paragraph of the supplied demonstration RFP, keyed to its deliverable.
const clauses: [string,string,string,string][] = [
  ['release','1.1','标书发布','投标团队应登记本侧标段的招标文件、版本及发布通知，保留正式发布文件和接收记录。'],
  ['stage-2','1.2','要求拆解','请提交招标要求分解表，逐项列明原文位置、响应材料、责任人和截止日期。'],
  ['stage-3','1.3','启动会','投标启动会应形成书面纪要，明确本标段的职责、行动项及完成时间。'],
  ['stage-4','2.1','澄清答复','应汇总本标段的澄清问题、发出记录及招标方书面答复，列明受影响的响应项。'],
  ['stage-5','4.1','技术配置','技术文件应列明设备配置、关键参数和技术偏差，并提交经确认的技术配置表。'],
  ['example-dc-parameters','4.2','设备参数','设备参数清单须列明额定电压、容量和设备型号，并注明各参数的依据。'],
  ['example-dc-interface','4.3','接口定义','请提交直流接口确认表，说明接口定义、接线要求及双方确认情况。'],
  ['commercial','6.1','商务文件','商务标应包含报价、商务条款响应、偏差清单及所需签章材料，并提交完整版本。'],
  ['sample-dc-payment','6.2','付款条件','对预付款、到货款、验收款及质保金分别列明支付条件、验收节点和所需凭证。'],
  ['sample-dc-deviations','6.3','质保条款与偏差','投标人须明确承诺的质保期限和起算条件。存在商务偏差时，逐条列明条款编号、招标要求、响应内容和差异。'],
  ['sample-dc-validity','6.4','报价有效期','报价有效期自投标截止日起不少于 90 个自然日。书面承诺须注明适用标段及起算日期。'],
  ['sample-dc-qualification','6.5','资质材料','请提供营业执照副本、质量管理体系证书和授权委托书，提交列有版本、有效期的资质清单。'],
  ['sample-ac-payment','6.2','付款条件','逐项说明付款节点、验收条件及所需凭证，提交付款响应表复核。'],
  ['sample-ac-deviations','6.3','质保条款与偏差','在商务偏差表中列明承诺的质保期限、起算日和与招标要求的差异。'],
  ['sample-ac-qualification','6.5','资质材料','提供营业执照、质量管理体系证书及授权委托书，附已确认的文件清单。'],
  ['sample-ac-supply','6.6','供货边界','交流侧应明确供货设备、现场服务及接线端子分界，并提交双方责任分工确认单。'],
  ['atb','7.1','ATB 评审','提交 ATB 评审结论，列明审批意见、遗留问题及关闭记录。'],
  ['stage-6','7.2','投标提交','按公告截止时间提交正式投标版本，保留平台回执、接收时间和凭证编号。'],
  ['feedback','8.1','评标反馈','按通知收集评标意见，记录反馈日期、待回复事项及责任人。'],
  ['bafo','8.2','最终报价','按最终报价邀请提交 BAFO 版本，保留报价确认单及提交凭证。'],
];

export function referenceDocument(key: string): DeliverySource[] {
  if (key==='template') return tenderMilestones('2026-11-05').map(s=>({
    id:s.key,anchor:s.key,documentKey:key,name:'公共里程碑计划模板',section:s.name,text:s.requirement,
  }));
  const side = key === 'AC' ? 'AC' : 'DC';
  return clauses.filter(([id])=>!(side==='AC' && (id.includes('-dc-'))) && !(side==='DC' && id.includes('-ac-')))
    .map(([id,no,heading,text])=>({id,anchor:id,documentKey:key,example:true,
      name:side+'侧储能项目招标要求（示例）',section:'第 '+no+' 条 · '+heading,text}));
}
export function sampleSource(side:TenderSide, key:string) {
  return referenceDocument(side).find(s=>s.anchor===key);
}

export function sourceDocumentHtml(key:string) {
  const sections=referenceDocument(key);
  const escape=(value:string)=>value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+escape(sections[0].name)+'</title><style>body{max-width:48rem;margin:3rem auto;padding:0 1.2rem 70vh;color:#253d50;font:16px/1.7 system-ui}h1{font-size:1.6rem}h2{font-size:1.05rem}section{padding:.4rem 1rem;border-bottom:1px solid #dae3e8;scroll-margin-top:1.5rem}section:target{background:#fff2ba;border-left:4px solid #ae7100}</style><main><h1>'+escape(sections[0].name)+'</h1>'+
    sections.map(s=>'<section id="'+escape(s.anchor!)+'"><h2>'+escape(s.section)+'</h2><p>'+escape(s.text)+'</p></section>').join('')+'</main></html>';
}
